import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { storagePaths } from '../src/schema.mjs'
import { teamDirectory, teamSettings } from '../src/team-connection.mjs'
import { callTeam, startTeamService, teamRequest } from '../src/team-service.mjs'
import { signalTeamChange, signalVersion, waitTeamSignal } from '../src/team-signal.mjs'
import { provisionTeamDevice } from '../src/team-transport.mjs'
import { waitForTurn, watchTeam } from '../src/team-watch.mjs'
import { lockTeamWake } from '../src/team-wake.mjs'
import { fixtureRepo, hookRunner, mcpClient, t3Envelope, PLUGIN_ROOT, WRAPPER } from './helpers.mjs'

const exec = promisify(execFile)
const invoke = (repo, env, args, input) => new Promise((resolve, reject) => {
  const child = exec(WRAPPER, args, { cwd: repo.root, env, timeout: 8000 })
  child.child.stdin.end(JSON.stringify(input))
  child.then(({ stdout }) => resolve(stdout ? JSON.parse(stdout) : null), reject)
})
const actor = (repo, name, extra) => ({ ...repo.env, T3CODE_THREAD_ID: 'mcp:' + name, ...extra })
const check = env => callTeam({ action: 'check' }, { env })
const send = (env, to, body, requestId, extra) => callTeam({ action: 'send', to, body, requestId, ...extra }, { env })

async function eventually(read) {
  const until = Date.now() + 6500
  while (Date.now() < until) {
    const result = await read()
    if (result) return result
    await delay(40)
  }
  assert.fail('예상한 상태가 시간 안에 도착하지 않음')
}

test('한 맥에서 세 엔진의 실제 훅과 MCP가 같은 차례·우편함을 쓰고 위임 대화는 분리한다', async t => {
  const repo = fixtureRepo()
  const codex = actor(repo, 'codex', { CODEX_THREAD_ID: 'native-codex' })
  const claude = actor(repo, 'claude', { CLAUDECODE: '1', CLAUDE_PROJECT_DIR: repo.root })
  const agy = actor(repo, 'agy')
  const delegate = { ...codex, T3CODE_THREAD_ID: 'thread:delegated-task:command%3Amcp%3A7e51427c-537a-4c4c-90c3-e395fb1d3938%3Adelegate-task%3Afixture-20261229' }
  const c = hookRunner(codex, repo.root)
  const cl = hookRunner(claude, repo.root)
  const a = (event, extra) => invoke(repo, agy, ['hook-agy', event], {
    cwd: repo.root, conversationId: 'native-agy', hookEventName: event, ...extra,
  })
  await c.async('SessionStart')
  await cl.async('UserPromptSubmit', { prompt: '남은 회의 안건을 읽어 줘' })
  await a('SessionStart')
  await hookRunner(delegate, repo.root).async('SessionStart')
  const registered = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.codex-mcp.json'))).mcpServers['egdesk-dev-wiki']
  const codexMcpEnv = { ...repo.env, ...Object.fromEntries(registered.env_vars.map(name => [name, codex[name]])) }
  const talk = [codexMcpEnv, claude, agy, delegate].map(env => mcpClient(t, { env, cwd: repo.root }))
  const current = await Promise.all(talk.map(mcp => mcp.call('wiki_team', { action: 'check' })))
  const [first, second, third, worker] = current.map(({ data }) => data.here)
  assert.equal(new Set([first.session, second.session, third.session, worker.session]).size, 4)
  assert.ok(current.every(({ data }) => data.peers.length === 4))

  const merge = { tool_name: 'exec_command', tool_input: { cmd: 'gh pr merge 21' }, tool_call_id: 'merge-fixture' }
  assert.match(await c.async('PreToolUse', merge), /main 차례를 잡았습니다/)
  assert.equal((await talk[3].call('wiki_team', { action: 'claim', resource: 'main' })).data.details.lease.session, first.session)
  const db = { name: 'run_command', id: 'db-fixture', args: { CommandLine: 'supabase db push', Cwd: repo.root } }
  assert.equal(await a('PreToolUse', { toolCall: db }), null)
  assert.equal((await check(codex)).leases.find(row => row.resource === 'db').session, third.session)
  assert.match(await cl.async('PreToolUse', {
    tool_name: 'Bash', tool_input: { command: 'gh pr merge 22' }, tool_use_id: 'cl-fixture',
  }), /다른 대화가 main 차례를 쓰고 있습니다\(PR 21 병합, .*team wait main/)
  await a('PostToolUse', { toolCall: db, toolResult: { exitCode: 0 } })
  await c.async('PostToolUse', { ...merge, tool_response: { exit_code: 0 } })
  assert.deepEqual((await check(codex)).leases, [])

  const question = await talk[0].call('wiki_team', {
    action: 'send', to: { device: second.device }, body: '다음 점검은 언제 하나요?', ask: true, requestId: 'question',
  })
  assert.equal(question.data.ok, true)
  assert.equal((await talk[3].call('wiki_team', { action: 'read', messageId: question.data.id })).isError, true)
  const got = await talk[1].call('wiki_team', { action: 'read', messageId: question.data.id })
  assert.equal(got.data.messages[0].body, '다음 점검은 언제 하나요?')
  const response = await talk[1].call('wiki_team', {
    action: 'send', body: '오후에 확인합니다.', replyTo: question.data.id, requestId: 'answer',
  })
  const delivered = await talk[0].call('wiki_team', { action: 'read', messageId: response.data.id })
  assert.match(delivered.data.messages[0].body, /^오후에 확인합니다\.\n\n\[본 커밋 [0-9a-f]{12}\]$/) // 답한 대화가 그때 본 커밋이 함께 간다.
  const history = await talk[0].call('wiki_team', { action: 'view' })
  assert.ok(history.data.messages.some(message => message.id === response.data.id))
  assert.doesNotMatch(history.text, /다음 점검은 언제|오후에 확인/)
  assert.ok((await check(claude)).completed.length > 0)
  await Promise.all(talk.map(mcp => mcp.close()))
})

test('다른 홈과 전달 포트에서 한 번 연결하고 차례·알림을 양방향으로 주고받는다', async t => {
  const host = fixtureRepo()
  const guest = fixtureRepo()
  const hostEnv = actor(host, 'host')
  const guestEnv = actor(guest, 'guest')
  const server = await startTeamService({ dir: teamDirectory(hostEnv) })
  const upstreamPort = Number(new URL(server.url).port)
  const forwarding = net.createServer(socket => {
    const upstream = net.connect(upstreamPort, '127.0.0.1')
    socket.pipe(upstream).pipe(socket)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
  })
  await once(forwarding.listen(0, '127.0.0.1'), 'listening')
  t.after(async () => { await server.close(); await new Promise(resolve => forwarding.close(resolve)) })
  const forwardedUrl = 'http://127.0.0.1:' + forwarding.address().port
  const { file } = provisionTeamDevice(teamDirectory(hostEnv), 'guest')
  const joined = await invoke(guest, guestEnv, ['team', 'join', forwardedUrl, file])
  assert.deepEqual([joined.ok, joined.device], [true, 'guest'])
  const settings = teamSettings(guestEnv)
  assert.ok(settings.file.startsWith(guest.env.EGDESK_DATA_DIR))
  assert.equal(fs.statSync(settings.file).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.dirname(settings.file)).mode & 0o777, 0o700)
  const one = (await check(hostEnv)).here
  const two = (await check(guestEnv)).here
  const lease = await callTeam({ action: 'claim', resource: 'db', ttlSeconds: 2 }, { env: hostEnv })
  assert.equal((await callTeam({ action: 'claim', resource: 'db' }, { env: guestEnv })).lease.session, one.session)
  // The relay captured its own clock on startup. Change only the client's clock.
  const actualNow = Date.now
  const clientClock = t.mock.method(Date, 'now', () => actualNow() + 60000)
  try {
    const ready = await waitForTurn(settings, 'db', { timeoutMs: 4000 })
    assert.equal(ready.ready, true, JSON.stringify(ready))
  } finally { clientClock.mock.restore() }
  const guestLease = await callTeam({ action: 'claim', resource: 'db' }, { env: guestEnv })
  assert.ok(guestLease.fence > lease.fence)
  const ping = await send(hostEnv, two, '자료를 확인해 주세요.', 'pair-ping', { ask: true })
  const pong = await callTeam({ action: 'send', replyTo: ping.id, body: '확인했습니다.', requestId: 'pair-pong' }, { env: guestEnv })
  assert.equal((await callTeam({ action: 'read', messageId: pong.id }, { env: hostEnv })).messages[0].from.device, 'guest')

  // 맥이 위키 파일이 바뀐 소식을 빠뜨려도 다른 컴퓨터에서 온 글은 알린다.
  const watchFile = fs.watch
  t.mock.method(fs, 'watch', (target, ...rest) => target === storagePaths(guestEnv).rootDir ? Object.assign(new EventEmitter(), { close() {} }) : watchFile(target, ...rest))
  const deliveries = []
  const stop = new AbortController()
  const watch = watchTeam(guestEnv, stop.signal, { async deliver(_thread, _key, message) {
    deliveries.push(message)
    return 'accepted'
  } })
  t.after(() => { stop.abort(); return watch })
  await eventually(() => fs.readdirSync(teamDirectory(guestEnv)).some(name => {
    if (!/^watch-.*\.json$/.test(name)) return false
    return JSON.parse(fs.readFileSync(path.join(teamDirectory(guestEnv), name))).shared === 0
  }))
  await send(hostEnv, two, '별도 대기할 소식입니다.', 'pair-wake', { wake: true })
  await eventually(() => deliveries.some(message => message.includes('새 공동 판 알림')))
  const prompt = '앞으로 회의록은 세 줄로 요약해 줘'
  const result = await hookRunner(hostEnv, host.root).async('UserPromptSubmit', { prompt })
  const page = result.match(/note\/[0-9a-f]{12}/)?.[0]
  assert.ok(page)
  const notice = await eventually(() => deliveries.find(message => message.includes(page)))
  assert.ok(notice.includes('다른 컴퓨터에서 정한 것이 이 위키에 들어왔습니다. 새 판 · ' + page), notice)
  assert.doesNotMatch(notice, /회의록/)
  stop.abort()
  await watch

  await server.close()
  assert.equal((await check(guestEnv)).code, 'TEAM_OFFLINE')
  const continued = await hookRunner(guestEnv, guest.root).async('UserPromptSubmit', { prompt: '자료를 다시 보여 줘' })
  assert.match(continued, /공동 판에 연결하지 못했습니다/)
  assert.equal((await check(hostEnv)).ok, true)
})

async function stubT3(t, repo) {
  const base = path.join(repo.env.HOME, 't3')
  const state = path.join(base, 'userdata')
  fs.mkdirSync(state, { recursive: true, mode: 0o700 })
  const auth = path.join(base, 't3-command')
  fs.writeFileSync(auth, `#!/bin/sh
case "$1 $2 $3" in
  'auth session issue')
    case " $* " in *' --subject mcp-client '*) ;; *) exit 2 ;; esac
    printf '%s\\n' '{"token":"fixture-bearer","sessionId":"fixture-scoped-session"}' ;;
  'auth session revoke') exit 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 })
  const requests = []
  const reads = []
  const deliveries = new Map()
  const states = new Map()
  const lost = new Set()
  const server = http.createServer(async (req, res) => {
    if (req.method === 'DELETE') { res.writeHead(204).end(); return }
    if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer fixture-bearer') {
      res.writeHead(401).end(); return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const rpc = JSON.parse(Buffer.concat(chunks))
    const { params } = rpc
    const json = (result, extra = {}) => res.writeHead(200, { 'content-type': 'application/json', ...extra })
      .end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }))
    if (rpc.method === 'initialize') return json({ protocolVersion: '2025-06-18' }, { 'mcp-session-id': 'fixture-session' })
    if (req.headers['mcp-session-id'] !== 'fixture-session') { res.writeHead(400).end(); return }
    if (rpc.method === 'notifications/initialized') { res.writeHead(202).end(); return }
    const { threadId, clientRequestId } = params.arguments
    if (params.name === 't3_thread_read') {
      const thread = { threadId, pendingRequestCount: 0, ...states.get(threadId) }
      reads.push(thread)
      return json({ structuredContent: { thread } })
    }
    if (params.name === 't3_thread_send') {
      requests.push(params.arguments)
      if (states.get(threadId)?.declinesWake) return json({ isError: true, content: [{ type: 'text', text: JSON.stringify({
        _tag: 'OrchestratorMcpFailure', code: 'runtime_mode_escalation_denied', message: 'Full-access fixture',
      }) }] })
      if (!deliveries.has(clientRequestId)) deliveries.set(clientRequestId, params.arguments)
      if (!lost.has(threadId)) { lost.add(threadId); res.destroy(); return }
      return json({ structuredContent: { threadId, delivery: 'started' } })
    }
    res.writeHead(400).end()
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  fs.writeFileSync(path.join(state, 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port }), { mode: 0o600 })
  return { env: { T3CODE_HOME: base, T3CODE_CLI_PATH: auth }, requests, reads, deliveries, states }
}

test('대기 명령이 세 엔진용 T3 대역에서 본문 없이 깨우고 응답 유실에도 한 번만 전달한다', async t => {
  const repo = fixtureRepo()
  const stub = await stubT3(t, repo)
  const sender = actor(repo, 'sender')
  const readers = ['codex', 'claude', 'agy'].map(name => actor(repo, name, stub.env))
  const quiet = actor(repo, 'quiet', stub.env)
  const subprocesses = []
  const start = async env => {
    const child = spawn(WRAPPER, ['team', 'watch'], { cwd: repo.root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    subprocesses.push(child)
    const exited = once(child, 'exit')
    t.after(() => { child.kill(); return exited })
    await once(child.stdout, 'data')
  }
  for (const env of readers) await start(env)
  await eventually(() => fs.readdirSync(teamDirectory(sender)).filter(name => /^watch-.*\.json$/.test(name)).length === 3)
  for (const env of [...readers, quiet]) {
    const target = (await check(env)).here
    await send(sender, target, '공유하지 않을 메시지 본문', 'question-' + env.T3CODE_THREAD_ID, { ask: true })
  }
  await eventually(() => stub.requests.length === 6)
  assert.equal(stub.deliveries.size, 3)
  for (const env of readers) {
    const rows = stub.requests.filter(row => row.threadId === env.T3CODE_THREAD_ID)
    assert.equal(rows.length, 2)
    assert.deepEqual(rows[0], rows[1])
    assert.equal(rows[0].mode, 'queue')
    assert.match(rows[0].message, /자동 알림, 사용자 입력 아님/)
    assert.doesNotMatch(rows[0].message, /공유하지 않을 메시지 본문/)
    assert.equal((await check(env)).unread, 1)
  }
  assert.equal(stub.requests.some(row => row.threadId === quiet.T3CODE_THREAD_ID), false)
  const prompt = '앞으로 회의록은 세 줄로 요약해 줘'
  const result = await hookRunner(sender, repo.root).async('UserPromptSubmit', { prompt: t3Envelope(prompt) })
  const page = result.match(/note\/[0-9a-f]{12}/)?.[0]
  assert.ok(page)
  await eventually(() => [...stub.deliveries.values()].filter(row => row.message.includes(page)).length === 3)
  for (const row of stub.deliveries.values()) assert.doesNotMatch(row.message, /세 줄로 요약|공유하지 않을/)
  const written = await callTeam({ action: 'send', to: (await check(readers[0])).here, body: '다음 턴에만 읽어 주세요.',
    requestId: 'quiet-message', wake: false }, { env: sender })
  assert.equal(written.wake, false)
  await eventually(async () => (await teamRequest(teamSettings(readers[0]), { action: 'wake_peek' })).pending === null)
  assert.equal(subprocesses.every(child => child.exitCode === null), true)
})

test('T3가 실행 권한으로 전송을 거절하면 watch는 한번 안내하고 종료한다', async t => {
  const repo = fixtureRepo()
  const stub = await stubT3(t, repo)
  const receiver = actor(repo, 'above-watch', stub.env)
  stub.states.set(receiver.T3CODE_THREAD_ID, { declinesWake: true })
  await send(actor(repo, 'sender'), (await check(receiver)).here, '받을 물음입니다.', 'denied', { ask: true })
  const watch = exec(WRAPPER, ['team', 'watch'], { cwd: repo.root, env: receiver, timeout: 6500 })
  await assert.rejects(watch, error => error.code === 1 && /실행 권한.*Claude.*wiki_team/.test(error.stderr))
  assert.equal(stub.requests.length, 1)
  assert.equal((await check(receiver)).unread, 1)
})

function startClaudeWake(t, env, extra = {}) {
  const child = spawn(WRAPPER, ['hook-team-wake', 'Stop'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', part => { stderr += part })
  child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: 'fixture', ...extra }))
  const result = once(child, 'close').then(([code, signal]) => ({ code, signal, stderr }))
  t.after(() => { child.kill(); return result })
  return { child, result }
}

/** 기다리는 훅을 하나 띄운다. 이 시험이 잠금을 쥐어 보는 바로 그때 뜬 훅은 비켜서므로 다시 띄운다. */
async function waitingClaude(t, env) {
  let wake = startClaudeWake(t, env)
  await eventually(() => {
    const unlock = lockTeamWake(teamSettings(env), 'claude')
    unlock?.()
    if (unlock && wake.child.exitCode === 0) wake = startClaudeWake(t, env)
    return unlock === null
  })
  return wake
}

test('맥이 바뀐 소식을 빠뜨리거나 읽는 사이에 신호가 갈려도 기다리는 훅이 끊기지 않는다', async t => {
  const dir = teamDirectory(fixtureRepo().env)
  signalTeamChange(dir)
  const since = signalVersion(dir)
  t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() {} }))
  const waiting = waitTeamSignal(dir, since, { signal: AbortSignal.timeout(6000), timeoutMs: null })
  signalTeamChange(dir)
  assert.notEqual(await waiting, since)

  const { openSync } = fs
  const last = signalVersion(dir)
  t.mock.method(fs, 'openSync', (...args) => {
    const fd = openSync(...args)
    signalTeamChange(dir)
    return fd
  }, { times: 1 })
  assert.equal(signalVersion(dir), last) // 연 것은 갈리기 전의 파일이다. 새 신호는 다음에 읽는다.
  assert.notEqual(signalVersion(dir), last)
})

test('Claude 훅 한 개가 T3 watch와 깨우기를 나누고 죽은 대기를 다시 잇는다', async t => {
  const repo = fixtureRepo()
  const receiver = actor(repo, 'claude')
  const settings = teamSettings(receiver)
  const sender = actor(repo, 'sender')
  await teamRequest(settings, { action: 'check', active: true })
  const first = await waitingClaude(t, receiver)
  const duplicate = startClaudeWake(t, receiver)
  assert.deepEqual(await duplicate.result, { code: 0, signal: null, stderr: '' })
  first.child.kill('SIGKILL')
  assert.equal((await first.result).signal, 'SIGKILL')
  const waiting = await waitingClaude(t, receiver)
  const cancel = new AbortController()
  const deliveries = []
  const watch = watchTeam(receiver, cancel.signal, { retryMs: 20, async deliver(...args) {
    deliveries.push(args)
    return 'accepted'
  } })
  t.after(() => { cancel.abort(); return watch })
  const message = await send(sender, { device: settings.device, session: settings.session }, '다른 대화의 비공개 본문', 'native-wake', { ask: true })
  assert.equal(message.ok, true)
  const wake = await waiting.result
  assert.equal(wake.code, 2)
  assert.match(wake.stderr, /자동 알림, 사용자 입력 아님[\s\S]*1건.*wiki_team의 read/)
  assert.doesNotMatch(wake.stderr, /비공개 본문/)
  const received = await callTeam({ action: 'read', messageId: message.id }, { env: receiver })
  assert.equal(received.messages[0].body, '다른 대화의 비공개 본문')
  await delay(100)
  assert.deepEqual(deliveries, [])
  assert.equal((await teamRequest(settings, { action: 'wake_peek' })).pending, null)
})

test('T3 응답을 다시 받는 사이 시작한 Claude 훅은 같은 소식을 다시 전하지 않는다', async t => {
  const repo = fixtureRepo()
  const receiver = actor(repo, 'receiver')
  const settings = teamSettings(receiver)
  await teamRequest(settings, { action: 'check', active: true })
  const cancel = new AbortController()
  const retry = Promise.withResolvers()
  const requests = []
  const watch = watchTeam(receiver, cancel.signal, { retryMs: 20, async deliver(_thread, requestId) {
    requests.push(requestId)
    if (requests.length === 1) return 'retry'
    await retry.promise
    return 'accepted'
  } })
  t.after(() => { retry.resolve(); cancel.abort(); return watch })
  await send(actor(repo, 'sender'), { device: settings.device, session: settings.session }, '받을 물음입니다.', 'lost-receipt', { ask: true })
  await eventually(() => requests.length > 0)
  const waiting = await waitingClaude(t, receiver)
  retry.resolve()
  await eventually(async () => (await teamRequest(settings, { action: 'wake_peek' })).pending === null)
  await delay(300)
  assert.equal(requests.length, 2)
  assert.equal(requests[0], requests[1])
  assert.equal(waiting.child.exitCode, null)
})

test('휴면 Claude는 링크 너머의 최근 회신만 기다리고 비활성화와 하위 작업자 호출을 지킨다', async t => {
  const repo = fixtureRepo()
  const dir = teamDirectory(repo.env)
  const server = await startTeamService({ dir })
  t.after(server.close)
  const key = provisionTeamDevice(dir, 'remote')
  const remote = { EGDESK_DEV_WIKI_TEAM_URL: server.url, EGDESK_DEV_WIKI_TEAM_DEVICE: 'remote', EGDESK_DEV_WIKI_TEAM_FILE: key.file }
  const receiver = actor(repo, 'claude', remote)
  const sender = actor(repo, 'sender', remote)
  const receiverAddress = (await check(receiver)).here
  const senderAddress = (await check(sender)).here
  const outgoing = await send(receiver, senderAddress, '보낸 물음입니다.', 'outgoing', { ask: true })
  const denied = [
    startClaudeWake(t, receiver, { agent_id: 'native-worker' }),
    ...['TEAM_WAKE', 'TEAM_MODE', 'TEAM_HOOKS', 'HOOKS', 'READONLY'].map(name =>
      startClaudeWake(t, { ...receiver, ['EGDESK_DEV_WIKI_' + name]: name === 'READONLY' ? 'on' : 'off' })),
  ]
  for (const process of denied) assert.deepEqual(await process.result, { code: 0, signal: null, stderr: '' })
  const waiting = await waitingClaude(t, receiver)
  await send(sender, receiverAddress, '다음 대화 차례에 읽어 주세요.', 'parked-direct', { wake: true })
  await delay(100)
  assert.equal(waiting.child.exitCode, null)
  const answer = await callTeam({ action: 'send', replyTo: outgoing.id, body: '보낸 물음에 대한 답입니다.', requestId: 'answer' }, { env: sender })
  assert.equal(answer.ok, true)
  assert.equal((await waiting.result).code, 2)
  assert.deepEqual(await startClaudeWake(t, receiver).result, { code: 0, signal: null, stderr: '' })
  assert.equal((await check(receiver)).unread, 2)
})

test('닫히거나 사람의 답을 기다리는 대화에는 자동 알림을 보내지 않는다', async t => {
  const repo = fixtureRepo()
  const stub = await stubT3(t, repo)
  const sender = actor(repo, 'source')
  const receiver = actor(repo, 'waiting', stub.env)
  const target = (await check(receiver)).here
  stub.states.set(receiver.T3CODE_THREAD_ID, { pendingRequestCount: 1 })
  const stop = new AbortController()
  const run = watchTeam(receiver, stop.signal, { retryMs: 30 })
  t.after(() => { stop.abort(); return run })
  await send(sender, target, '질문 본문', 'wait-fixture', { ask: true })
  await eventually(() => stub.reads.some(thread => thread.pendingRequestCount === 1))
  stub.states.set(receiver.T3CODE_THREAD_ID, { archived: true })
  await eventually(() => stub.reads.some(thread => thread.archived))
  await eventually(async () => Promise.race([run.then(() => true), delay(25, false)]))
  assert.equal(stub.requests.length, 0)
  assert.equal((await check(receiver)).unread, 1)
})

test('사람이 말하기 전에 연속 여섯 번만 깨우고 이후에는 한 시간 간격을 둔다', async t => {
  const repo = fixtureRepo()
  const dir = teamDirectory(repo.env)
  let now = 2000000
  const server = await startTeamService({ dir, now: () => now })
  t.after(server.close)
  const connection = { url: server.url, ...provisionTeamDevice(dir, 'local') }
  const sender = { ...connection, session: 'source' }
  const receiver = { ...connection, session: 'destination' }
  const read = () => teamRequest(receiver, { action: 'wake_peek' })
  for (let n = 1; n <= 7; n++) {
    const result = await teamRequest(sender, { action: 'send', to: { device: 'local', session: 'destination' },
      body: '받을 알림입니다.', requestId: 'continuous-' + n, wake: true })
    if (n === 7) {
      assert.deepEqual(await read(), { ok: true, pending: null, nextAt: now + 3600000, at: now })
      now += 3600000
    }
    const { pending } = await read()
    assert.equal(pending.id, result.id)
    assert.equal(pending.stop, n >= 6)
    assert.equal((await teamRequest(receiver, { action: 'wake_accept', id: pending.id })).recorded, true)
    assert.equal((await teamRequest(receiver, { action: 'wake_accept', id: pending.id })).recorded, false)
  }
  await teamRequest(receiver, { action: 'check', active: true })
  await teamRequest(sender, { action: 'send', to: { device: 'local', session: 'destination' },
    body: '사람의 말 뒤에 온 알림입니다.', requestId: 'after-human', wake: true })
  assert.equal((await read()).pending.stop, false)
})
