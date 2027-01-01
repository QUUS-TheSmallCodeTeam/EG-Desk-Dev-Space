import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { once } from 'node:events'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { shellIntents, teamShellArgv } from '../src/team-command-intent.mjs'
import { projectedCommandEnd, transcriptCommandEnd } from '../src/team-command-evidence.mjs'
import { teamCommand } from '../src/team-hooks.mjs'
import { teamDirectory, teamSettings } from '../src/team-connection.mjs'
import { callTeam, startTeamService, teamRequest } from '../src/team-service.mjs'
import { provisionTeamDevice } from '../src/team-transport.mjs'
import { fixtureRepo, hookRunner, mcpClient, WRAPPER } from './helpers.mjs'

const leases = async env => (await callTeam({ action: 'check' }, { env })).leases
const context = (repo, name) => ({ ...repo.env, T3CODE_THREAD_ID: 'mcp:' + name })
const done = { done: true, successful: true }
const stopped = { done: true, successful: false }
const terminal = 'Chunk ID: abc123\nWall time: 1.0 seconds\nProcess exited with code 0\nFinal output:\nready'
const backgroundResult = 'Chunk ID: def456\nWall time: 0.1 seconds\nProcess running with session ID 72\nOriginal token count: 0\nOutput:\n'
const push = { kind: 'database', resource: 'db' }

test('복합 셸에서 실행할 명령만 잡고 두 차례는 모두 반납한다', async () => {
  const command = 'npm test && cd app && MODE=prod pnpm dlx supabase db push; npx -y gh pr merge 74 --squash # vercel deploy'
  assert.deepEqual(shellIntents(command).intents, [push, { kind: 'merge', resource: 'main', about: '#74' }])
  for (const quoted of [
    'echo "gh pr merge 74 && supabase db push"', 'echo there >& gh pr merge 74', '# gh pr merge 74',
    'cd app && env MODE=prod pnpm dlx supabase db push --dry-run', 'gh pr merge 74 --help',
    'printf "%s" "deploy; supabase db push" # gh pr merge 2', 'cat <<EOF\ngh pr merge 74\nEOF',
    'python -c "vercel deploy --prod"', 'npm test && make verify',
  ]) assert.deepEqual(shellIntents(quoted).intents, [], quoted)
  assert.deepEqual(shellIntents(teamShellArgv(['echo', 'gh pr merge 74'])).intents, [])
  assert.equal(shellIntents("sh -c 'cd app && vercel deploy --prod'").intents[0].kind, 'deploy')
  const repo = fixtureRepo()
  const env = context(repo, 'codex')
  const hook = hookRunner(env, repo.root)
  await hook.async('SessionStart')
  const input = { tool_name: 'exec_command', tool_call_id: 'twice', tool_input: { cmd: command } }
  const notice = await hook.async('PreToolUse', input)
  assert.match(notice, /db 차례를 잡았습니다/)
  assert.match(notice, /main 차례를 잡았습니다/)
  assert.deepEqual((await leases(env)).map(row => row.resource), ['db', 'main'])
  await hook.async('PostToolUse', { ...input, tool_response: terminal })
  assert.deepEqual(await leases(env), [])
  const mixed = { tool_name: 'exec_command', tool_call_id: 'separate-bg',
    tool_input: { cmd: 'supabase db push & gh pr merge 75' } }
  assert.match(await hook.async('PreToolUse', mixed), /db 차례를 잡았습니다.*main 차례를 잡았습니다/)
  assert.equal((await leases(env)).find(lease => lease.resource === 'db').until -
    (await leases(env)).find(lease => lease.resource === 'db').since, 900_000)
  await hook.async('PostToolUse', { ...mixed, tool_response: terminal })
  assert.deepEqual((await leases(env)).map(lease => lease.resource), ['db'])
  const mcp = { tool_name: 'mcp__t3-code__tool_call', tool_call_id: 'broker',
    tool_input: { name: 'pull_request_merge', arguments: { number: 75 } } }
  assert.match(await hook.async('PreToolUse', mcp), /main 차례를 잡았습니다/)
  assert.equal((await leases(env)).find(lease => lease.resource === 'main').about, '#75')
})

function stateFixture(repo, t) {
  const state = path.join(repo.dir, 't3-state.sqlite')
  const db = new DatabaseSync(state)
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE projection_projects(project_id TEXT,workspace_root TEXT,deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT,updated_at TEXT,deleted_at TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages(message_id TEXT,thread_id TEXT,run_id TEXT,created_at TEXT,role TEXT,streaming INTEGER,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT,driver TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs(run_id TEXT,thread_id TEXT,provider_thread_id TEXT,status TEXT,payload_json TEXT,requested_at TEXT,completed_at TEXT,ordinal INTEGER);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,type TEXT,status TEXT,run_id TEXT,ordinal INTEGER,updated_at TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,subagent_id TEXT,provider_thread_id TEXT,child_thread_id TEXT,status TEXT,started_at TEXT,updated_at TEXT,payload_json TEXT);
  `)
  const now = () => new Date().toISOString()
  db.prepare('INSERT INTO projection_projects VALUES (?,?,NULL)').run('p', repo.root)
  for (const name of ['current', 'other', 'test']) {
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p', ?, ?, NULL, '{}')").run('mcp:' + name, '배포 확인 ' + name, now())
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'running', '{}', ?, NULL, 1)").run(name, 'mcp:' + name, 'native-' + name, now())
  }
  const input = (name, id, text, extras = {}) => db.prepare(`INSERT INTO orchestration_v2_projection_messages
    VALUES (?, ?, ?, ?, 'user', 0, ?)`).run(id, 'mcp:' + name, name, now(),
    JSON.stringify({ text, createdBy: 'user', creationSource: 'web', ...extras }))
  const tool = (type, status, seq, data) => db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
    VALUES ('mcp:test', ?, ?, 'test', ?, ?, ?)`).run(type, status, seq, now(), JSON.stringify(data))
  return { state, db, input, tool, now }
}

test('MCP 긴급 인계는 현재 대화의 직접 발언만 사용하고 앞 주인의 번호와 재사용을 거절한다', async t => {
  const repo = fixtureRepo()
  const { state, input } = stateFixture(repo, t)
  const first = context(repo, 'other')
  const current = { ...context(repo, 'current'), EGDESK_DEV_WIKI_T3_STATE: state }
  const owner = mcpClient(t, { env: first, cwd: repo.root })
  const requester = mcpClient(t, { env: current, cwd: repo.root })
  const claim = (await owner.call('wiki_team', { action: 'claim', resource: 'main', what: '배포 검수' })).data
  const reason = '운영 장애라 긴급합니다. main 차례를 넘겨받아 복구해 주세요.'
  const request = { action: 'takeover', resource: 'main', fence: claim.fence, quote: reason }
  const take = () => requester.call('wiki_team', request)
  input('other', 'm1', reason)
  assert.equal((await take()).data.code, 'direct_input_required')
  input('current', 'm2', reason, { creationSource: 'server', senderThreadId: 'mcp:other' })
  assert.equal((await take()).data.code, 'direct_input_required')
  input('current', 'm3', '> ' + reason)
  assert.equal((await take()).data.code, 'direct_input_required')
  input('current', 'm35', '다른 기기에서 긴급하니 main 차례를 넘겨받아 달라고 했습니다.')
  assert.equal((await take()).data.code, 'direct_input_required')
  input('current', 'm4', reason)
  const switched = (await take()).data
  assert.equal(switched.fence, claim.fence + 1)
  assert.equal((await take()).data.fence, switched.fence)
  for (const action of ['validate', 'renew', 'release']) {
    assert.equal((await owner.call('wiki_team', { action, resource: 'main', fence: claim.fence })).data.code, 'stale_fence')
  }
  const mail = (await owner.call('wiki_team', { action: 'read' })).data
  assert.equal(mail.messages.length, 1)
  assert.match(mail.messages[0].body, /운영 장애라 긴급합니다/)
  assert.equal(mail.messages[0].wake, true)
  const server = await startTeamService({ dir: teamDirectory(current) })
  t.after(server.close)
  const file = provisionTeamDevice(teamDirectory(current), 'remote').file
  const remote = { dir: teamDirectory(current), device: 'remote', session: 'remote', url: server.url, file }
  const forged = await teamRequest(remote, { action: 'takeover', resource: 'main', requestId: 'remote', fence: switched.fence, reason })
  assert.equal(forged.code, 'direct_input_required')
  input('current', 'm5', '앞의 요청을 취소합니다.')
  assert.equal((await take()).data.code, 'direct_input_required')
})

test('Claude 알림과 Codex 이어 읽기의 같은 실행 번호에서만 종료를 찾는다', () => {
  const claude = { channel: 'claude', session: 'native-c', id: 'tool-original', background: true }
  const row = (role, job, status) => ({ type: 'api-request-blob', sessionId: 'native-c', message: {
    role, content: [{ text: '<task-notification><tool-use-id>' + job + '</tool-use-id><task-id>t12</task-id><status>' + status + '</status></task-notification>' }],
  } })
  assert.equal(transcriptCommandEnd([row('user', 'tool-original', 'completed'), row('system', 'other', 'completed')], claude), null)
  assert.deepEqual(transcriptCommandEnd([row('system', 'tool-original', 'completed')], claude), done)
  // 쉬는 대화에 온 알림은 다음에 전할 것을 두는 줄에 글로 남는다. 넣은 줄만 읽고, 남의 번호와 남의 대화는 지나친다.
  const queued = (job, status, more) => ({ type: 'queue-operation', operation: 'enqueue', sessionId: 'native-c', content: row('', job, status).message.content[0].text, ...more })
  assert.equal(transcriptCommandEnd([queued('other', 'completed'), queued('tool-original', 'completed', { sessionId: 'native-d' }),
    queued('tool-original', 'running'), { ...queued('', ''), content: undefined }], claude), null)
  assert.deepEqual(transcriptCommandEnd([queued('tool-original', 'completed')], claude), done)
  for (const status of ['killed', 'stopped', 'failed']) assert.deepEqual(transcriptCommandEnd([queued('tool-original', status)], claude), stopped, status)
  const taskPoll = [
    { type: 'user', sessionId: 'native-c', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-original' }] }, toolUseResult: { backgroundTaskId: 't12' } },
    { type: 'assistant', sessionId: 'native-c', message: { content: [{ type: 'tool_use', name: 'TaskOutput', id: 'poll', input: { task_id: 't12' } }] } },
    { type: 'user', sessionId: 'native-c', message: { content: [{ type: 'tool_result', tool_use_id: 'poll' }] }, toolUseResult: { retrieval_status: 'success', task: { status: 'completed', output: 'Merged' } } },
  ]
  assert.deepEqual(transcriptCommandEnd(taskPoll, claude), { ...done, output: 'Merged' })
  const output = (id, output) => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: id, output } })
  const read = (id, session) => ({ type: 'response_item', payload: { type: 'function_call', name: 'write_stdin',
    call_id: id, arguments: JSON.stringify({ session_id: session }) } })
  const codex = { id: 'start', session: 'native-x', channel: 'common' }
  assert.equal(transcriptCommandEnd([output('start', backgroundResult), read('read', 73), output('read', terminal)], codex), null)
  assert.deepEqual(transcriptCommandEnd([output('start', backgroundResult), read('read', 72), output('read', terminal)], codex), { ...done, output: terminal })
})

test('Antigravity 명령 상태와 T3 작업자 종료 및 멈춤 요청을 해당 차례에만 연결한다', async t => {
  const repo = fixtureRepo()
  const { state, db, tool, now } = stateFixture(repo, t)
  const env = { ...context(repo, 'test'), EGDESK_DEV_WIKI_T3_STATE: state }
  const native = { channel: 'antigravity', session: 'native-test', id: 'ag-command', at: Date.now(), explicitBackground: true }
  tool('command_execution', 'running', 1, { nativeItemRef: { nativeId: 'ag-command' } })
  tool('command_execution', 'completed', 2, { nativeItemRef: { nativeId: 'another' }, exitCode: 0 })
  assert.equal(projectedCommandEnd(env, native), null)
  tool('command_execution', 'completed', 3, { nativeItemRef: { nativeId: 'ag-command' }, exitCode: 0, output: 'Merged' })
  assert.deepEqual(projectedCommandEnd(env, native), { ...done, output: 'Merged' })
  db.prepare("INSERT INTO orchestration_v2_projection_subagents VALUES ('mcp:test','subagent-7',NULL,NULL,'completed',?,?,?)")
    .run(now(), now(), JSON.stringify({ nativeTaskRef: { nativeId: 'worker-7' } }))
  assert.deepEqual(projectedCommandEnd(env, { ...native, id: 'worker-job', worker: 'worker-7' }), stopped)
  const hook = hookRunner(env, repo.root)
  await hook.async('SessionStart')
  const guard = { tool_name: 'exec_command', tool_call_id: 'will-stop', tool_input: { cmd: 'gh pr merge 15', run_in_background: true } }
  assert.match(await hook.async('PreToolUse', guard), /main 차례를 잡았습니다/)
  assert.equal((await leases(env)).length, 1)
  tool('command_execution', 'running', 4, { nativeItemRef: { nativeId: 'will-stop' } })
  tool('run_interrupt_request', 'completed', 5, {})
  assert.deepEqual(projectedCommandEnd(env, { ...native, id: 'will-stop' }), stopped)
  for (let i = 0; i < 35 && (await leases(env)).length; i++) await delay(100)
  assert.deepEqual(await leases(env), [])
})

test('Claude가 실패한 명령에 남기는 기록과 상태 칸이 없는 성공을 각각 끝으로 읽는다', async t => {
  const repo = fixtureRepo()
  const { state, tool, db } = stateFixture(repo, t)
  const env = { ...context(repo, 'test'), EGDESK_DEV_WIKI_T3_STATE: state }
  const job = { channel: 'claude', session: 'native-test', id: 'toolu_1', at: Date.now() }
  const ended = (part, toolUseResult) => [{ type: 'user', sessionId: 'native-test',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', ...part }] }, toolUseResult }]
  const failure = ended({ is_error: true, content: 'Exit code 1\nnot mergeable' }, 'Error: Exit code 1\nnot mergeable')
  assert.deepEqual(transcriptCommandEnd(failure, job), stopped)
  // 뒤에서 돌리려다 시작도 못 한 명령은 끝났고, 셸의 &로 보낸 부분은 아직 돌 수 있다.
  assert.deepEqual(transcriptCommandEnd(failure, { ...job, background: true, explicitBackground: true }), stopped)
  assert.equal(transcriptCommandEnd(failure, { ...job, background: true, shellBackground: true }), null)
  const plain = { stdout: 'Merged', stderr: '', interrupted: false, isImage: false }
  assert.deepEqual(transcriptCommandEnd(ended({ content: 'Merged' }, plain), job), { ...done, output: 'Merged' })
  assert.equal(transcriptCommandEnd(ended({ content: 'started' }, { ...plain, backgroundTaskId: 'bg1' }), job), null)
  assert.deepEqual(transcriptCommandEnd(ended({ content: 'stopped' }, { ...plain, interrupted: true }), job), { ...stopped, output: 'Merged' })

  tool('command_execution', 'failed', 1, { nativeItemRef: { nativeId: 'toolu_1' }, output: 'Error: Exit code 1\nnot mergeable' })
  assert.deepEqual(projectedCommandEnd(env, job), stopped)
  // T3가 엔진을 끄면 명령에는 끝이 남지 않고 그 차례만 실패로 남는다.
  const unseen = { ...job, id: 'toolu_unseen' }
  assert.equal(projectedCommandEnd(env, unseen), null)
  db.exec("UPDATE orchestration_v2_projection_runs SET status='failed' WHERE run_id='test'")
  assert.deepEqual(projectedCommandEnd(env, unseen), stopped)
  assert.equal(projectedCommandEnd(env, { ...unseen, background: true }), null)
})

test('맡긴 대화에 일을 다시 시켜도 앞 차례의 늦은 갱신을 지금 명령의 끝으로 읽지 않는다', t => {
  const repo = fixtureRepo()
  const { state, db } = stateFixture(repo, t)
  const env = { ...context(repo, 'test'), EGDESK_DEV_WIKI_T3_STATE: state }
  const at = Date.now()
  const time = ms => new Date(at + ms).toISOString()
  const task = (id, status, started, updated) => db.prepare(`INSERT INTO orchestration_v2_projection_subagents
    VALUES ('mcp:current',?,NULL,'mcp:test',?,?,?,'{}')`).run(id, status, time(started), time(updated))
  const setRun = (status, delegatedTaskId) => db.prepare("UPDATE orchestration_v2_projection_runs SET status=?,payload_json=? WHERE run_id='test'")
    .run(status, JSON.stringify({ delegatedTaskId }))
  db.prepare("UPDATE orchestration_v2_projection_runs SET requested_at=? WHERE run_id='test'").run(time(-5000))
  task('first', 'completed', -60_000, 2000)
  const job = { channel: 'claude', session: 'native-test', id: 'toolu_running', at }
  // 이어 시킨 말에는 맡긴 일의 줄이 따로 없을 때도 있다.
  setRun('running')
  assert.equal(projectedCommandEnd(env, job), null)
  assert.equal(projectedCommandEnd(env, { ...job, session: 'unknown' }), null)
  task('second', 'running', -5000, -5000)
  setRun('running', 'second')
  assert.equal(projectedCommandEnd(env, job), null)
  setRun('completed', 'second')
  assert.equal(projectedCommandEnd(env, job), null)
  db.exec("UPDATE orchestration_v2_projection_subagents SET status='completed' WHERE subagent_id='second'")
  assert.deepEqual(projectedCommandEnd(env, job), stopped)
})

async function agyHook(repo, env, event, input = {}) {
  const child = spawn(WRAPPER, ['hook-agy', event], { cwd: repo.root, env, stdio: ['pipe', 'ignore', 'pipe'] })
  const exit = once(child, 'close')
  const messages = []
  child.stderr.on('data', chunk => messages.push(chunk))
  child.stdin.end(JSON.stringify({ cwd: repo.root, conversationId: 'native-test', hookEventName: event, ...input }))
  assert.equal((await exit)[0], 0, Buffer.concat(messages).toString())
}

function trackTranscript(repo, engine) {
  const home = repo.env.HOME
  const session = 'native-test'
  const dir = engine === 'claude' ? path.join(home, '.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/gu, '-'))
    : engine === 'codex' ? path.join(home, '.codex', 'sessions')
    : path.join(home, '.gemini', 'antigravity', 'brain', session, '.system_generated', 'logs')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, engine === 'codex' ? 'rollout-fixture-' + session + '.jsonl'
    : engine === 'claude' ? session + '.jsonl' : 'transcript_full.jsonl')
  fs.writeFileSync(file, '')
  return { file, record: (...rows) => fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n') }
}

async function awaitReturn(env) {
  // 바쁜 컴퓨터에서는 훅 프로세스가 뜨는 데만 몇 초가 걸린다. 반납되면 바로 끝난다.
  for (let i = 0; i < 150; i++) {
    if (!(await leases(env)).length) return
    await delay(100)
  }
  assert.deepEqual(await leases(env), [])
}

for (const engine of ['claude', 'codex', 'antigravity']) {
  test(engine + '의 CLI 훅은 실제 종료 신호의 형식에 맞춰 뒤에서 돌던 차례를 반납한다', async t => {
    const repo = fixtureRepo()
    const { state } = stateFixture(repo, t)
    const env = { ...context(repo, 'test'), EGDESK_DEV_WIKI_T3_STATE: state,
      ...(engine === 'claude' ? { CLAUDECODE: '1' } : engine === 'codex' ? { CODEX_THREAD_ID: 'native-test' } : {}) }
    const { file, record } = trackTranscript(repo, engine)
    const id = 'background-protected'
    const command = 'gh pr merge 91'
    if (engine === 'antigravity') {
      await agyHook(repo, env, 'SessionStart')
      const toolCall = { name: 'run_command', id, args: { CommandLine: command, WaitMsBeforeAsync: 500 } }
      await agyHook(repo, env, 'PreToolUse', { toolCall })
      await agyHook(repo, env, 'PostToolUse', { toolCall, toolResult: { CommandStatus: 'RUNNING', CommandId: 'command-91' } })
      const call = { type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: new Date().toISOString(), step_index: 9,
        tool_calls: [{ name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 500 } }] }
      const result = { type: 'GENERIC', source: 'MODEL', status: 'DONE', step_index: 10, exit_code: 0 }
      record(call, { ...result, status: 'RUNNING', exit_code: undefined })
      assert.equal((await leases(env))[0].until - (await leases(env))[0].since, 900_000)
      record(call, result)
    } else {
      const hook = hookRunner(env, repo.root)
      const meta = { session_id: 'native-test', transcript_path: file }
      await hook.async('SessionStart', meta)
      const input = engine === 'claude'
        ? { ...meta, tool_name: 'Bash', tool_use_id: id, tool_input: { command, run_in_background: true } }
        : { ...meta, tool_name: 'exec_command', tool_call_id: id, tool_input: { cmd: command, yield_time_ms: 1000 } }
      assert.match(await hook.async('PreToolUse', input), /main 차례를 잡았습니다/)
      await hook.async('PostToolUse', { ...input, tool_response: engine === 'claude' ? { backgroundTaskId: 'task-91' } : backgroundResult })
      const [waiting] = await leases(env)
      assert.equal(waiting.until - waiting.since, 900_000)
      if (engine === 'claude') {
        record({ type: 'api-request-blob', sessionId: 'native-test', message: { role: 'system',
          content: [{ text: '<task-notification><tool-use-id>' + id + '</tool-use-id><task-id>task-91</task-id><status>completed</status></task-notification>' }] } })
      } else {
        const read = { type: 'response_item', payload: { type: 'function_call', name: 'write_stdin', call_id: 'continue', arguments: '{"session_id":72}' } }
        const result = (call_id, output) => ({ type: 'response_item', payload: { type: 'function_call_output', call_id, output } })
        record(result(id, backgroundResult), read, result('continue', terminal))
      }
    }
    await awaitReturn(env)
  })
}

test('Claude에서 병합이 실패하면 차례가 곧 돌아오고 다시 성공하면 다른 대화가 소식을 받는다', async t => {
  const repo = fixtureRepo()
  const { state } = stateFixture(repo, t)
  const env = { ...context(repo, 'test'), EGDESK_DEV_WIKI_T3_STATE: state, CLAUDECODE: '1' }
  const other = context(repo, 'other')
  const { file, record } = trackTranscript(repo, 'claude')
  const hook = hookRunner(env, repo.root)
  const meta = { session_id: 'native-test', transcript_path: file }
  await hook.async('SessionStart', meta)
  await hookRunner(other, repo.root).async('SessionStart')
  const merge = id => ({ ...meta, tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'gh pr merge 91 --squash' } })
  assert.match(await hook.async('PreToolUse', merge('toolu_a')), /main 차례를 잡았습니다/)
  // Claude Code는 실패한 도구에 PostToolUse를 부르지 않는다. 기록만 남는다.
  record({ type: 'user', sessionId: 'native-test', toolUseResult: 'Error: Exit code 1\nnot mergeable',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a', is_error: true, content: 'Exit code 1\nnot mergeable' }] } })
  await awaitReturn(env)
  const news = async () => (await callTeam({ action: 'check' }, { env: other })).completed
  assert.deepEqual(await news(), [])
  const again = merge('toolu_b')
  assert.match(await hook.async('PreToolUse', again), /main 차례를 잡았습니다/)
  await hook.async('PostToolUse', { ...again, tool_response: { stdout: 'Merged', stderr: '', interrupted: false, isImage: false } })
  assert.deepEqual(await leases(env), [])
  assert.equal((await news()).length, 1)
  const deploy = { ...meta, tool_name: 'Bash', tool_use_id: 'toolu_c', tool_input: { command: 'vercel deploy --prod' } }
  await hook.async('PreToolUse', deploy)
  await hook.async('PostToolUse', { ...deploy, tool_response: { stdout: 'ready', stderr: '', interrupted: false } })
  const [grace] = await leases(env)
  assert.ok(grace.until - Date.now() > 100_000 && grace.until - Date.now() <= 120_000)
  assert.equal((await news()).length, 2)
})

async function decisionStub(t) {
  const calls = []
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/v1/decision/select') return res.writeHead(404).end()
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks))
    calls.push(input)
    if (input.latestMessage.includes('지연') || input.latestMessage.includes('slow')) {
      const timer = setTimeout(() => res.end(), 4000)
      res.on('close', () => clearTimeout(timer))
      return
    }
    const isCommand = input.pages.some(page => page.id === 'db')
    const pages = isCommand ? { merge: 0.1, deploy: 0.37, db: 0.04, both: 0.42 }
      : /기다리던|장애/u.test(input.latestMessage) ? { request: 0.05, urgent: 0.82 } : { request: 0.02, urgent: 0.04 }
    res.end(JSON.stringify({ ok: true, stage: 'body', model: 'fixture', usage: { inputTokens: 10 },
      picks: [{ pages, none: 1 - Object.values(pages).reduce((a, b) => a + b, 0) }] }))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { calls, url: 'http://127.0.0.1:' + server.address().port }
}

test('글자로 모를 때만 중계에 묻고 명령 재실행과 종료에서 분류를 다시 하지 않는다', async t => {
  const fixture = await decisionStub(t)
  const repo = fixtureRepo()
  const env = { ...context(repo, 'model'), EGDESK_BRIDGE_URL: fixture.url }
  const hook = hookRunner(env, repo.root)
  await hook.async('SessionStart')
  for (const cmd of ['make test', 'rg -n release', './scripts/verify.sh', 'SECRET=local ./scripts/release.sh']) {
    await hook.async('PreToolUse', { tool_name: 'exec_command', tool_call_id: cmd, tool_input: { cmd } })
  }
  assert.deepEqual(fixture.calls, [])
  for (const id of ['run-a', 'run-b']) {
    const input = { tool_name: 'exec_command', tool_call_id: id, tool_input: { cmd: './scripts/release.sh arbitrary-value' } }
    assert.match(await hook.async('PreToolUse', input), /main 차례를 잡았습니다/)
    const [lease] = await leases(env)
    assert.equal(lease.resource, 'main')
    await hook.async('PostToolUse', { ...input, tool_response: { exit_code: 1 } })
  }
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].latestMessage, 'release.sh')
  const clock = performance.now()
  await teamCommand({ env, root: repo.root, cwd: repo.root, delivery: { agentKey: 'main', sessionId: 'a', recording: true },
    payload: { tool_name: 'exec_command', tool_call_id: 'slow-1', tool_input: { cmd: 'make slow' } } }, 'PreToolUse', 'make slow')
  assert.ok(performance.now() - clock < 1000)
  assert.equal((await leases(env)).length, 0)
})

test('일반 소식은 중계 결과대로 보내고 질문·답·명시 wake와 장애 때의 동작을 지킨다', async t => {
  const fixture = await decisionStub(t)
  const repo = fixtureRepo()
  const env = { ...context(repo, 'writer'), EGDESK_BRIDGE_URL: fixture.url }
  const recipient = context(repo, 'reader')
  const to = { device: 'local', session: teamSettings(recipient).session }
  await teamRequest(teamSettings(recipient), { action: 'check', active: true })
  const send = (requestId, body, extra) => callTeam({ action: 'send', requestId, body, to, ...extra }, { env })
  assert.equal((await send('ordinary', '회의록을 보관했습니다.')).wake, false)
  assert.equal((await send('ordinary', '회의록을 보관했습니다.')).wake, false)
  assert.equal((await send('ready', '기다리던 작업이 끝났습니다.', { about: 'done' })).wake, true)
  assert.equal((await send('opt-out', '운영 장애입니다.', { wake: false })).wake, false)
  const ask = await send('ask', '회신을 부탁합니다.', { ask: true, wake: false })
  assert.equal(ask.wake, true)
  const reply = await callTeam({ action: 'send', requestId: 'reply', body: '답을 확인했습니다.', replyTo: ask.id, wake: false }, { env: recipient })
  assert.equal(reply.wake, true)
  assert.equal((await send('credentials', '계좌번호: 기록을 확인해 주세요.')).code, 'TEAM_PRIVATE')
  assert.equal(fixture.calls.length, 2)
  assert.equal((await send('unavailable', '지연 시간 시험용 메시지입니다.')).wake, true)
  assert.equal(fixture.calls.length, 3)
})
