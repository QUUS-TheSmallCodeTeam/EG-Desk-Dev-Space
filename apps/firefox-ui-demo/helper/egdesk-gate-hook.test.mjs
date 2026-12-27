// "Deny, ask in chat, allow the exact command once" (c13 prototype): the PreToolUse hook logic, the bridge broker, its HTTP endpoint,
// the real hook script as a child process against a loopback endpoint, and the runtime's turn lifecycle. Synthetic commands only;
// nothing is executed but `node` itself; no network beyond 127.0.0.1; the person's Codex configuration is never read or written.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { createGateHookBroker, createGateHookHandler, commandKey, GATE_HOOK_OPTIONS } from './egdesk-gate-hook-broker.mjs'
import { runGateHook, hookCommandText, gateHookMain, GATE_HOOK_ENV } from './egdesk-gate-hook-core.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { openCalibrationLog } from './egdesk-decision-calibration-log.mjs'
import { rmSync } from 'node:fs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const CWD = '/work/demo-app', TOKEN = 'synthetic-hook-token-0123456789'
const ENV = { EGDESK_GATE_HOOK_URL: 'http://127.0.0.1:9/egdesk/gate-hook/check', EGDESK_GATE_HOOK_TOKEN: TOKEN, HOME: '/home/synthetic' }
// The official PreToolUse input (https://learn.chatgpt.com/docs/hooks): common fields + turn_id, tool_name, tool_use_id, tool_input.command
const input = (command, extra = {}) => JSON.stringify({ session_id: 'conv-1', transcript_path: null, cwd: CWD, hook_event_name: 'PreToolUse', model: 'm', permission_mode: 'default',
  turn_id: 'turn-1', tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command }, ...extra })
const answering = body => async () => Response.json(body)
const parsed = out => (out.stdout ? JSON.parse(out.stdout) : null)
const reasonOf = out => JSON.parse(parsed(out).hookSpecificOutput.permissionDecisionReason).egdesk_command_gate
const replyClient = (runs, declines, sink = []) => ({ decide: async request => { sink.push(request); return { answers: {
  reply_runs_command: { type: 'predicate', probability: runs }, reply_declines_command: { type: 'predicate', probability: declines } } } } })
const OPEN = { allows: () => true }

test('hook: the official input and deny shapes; allowing is saying nothing; it acts only for an engine EG-Desk started', async () => {
  const deny = await runGateHook({ stdin: input('git push --force origin main'), env: ENV, fetchImpl: answering({ decision: 'deny', note: '{"egdesk_command_gate":{"status":"needs_person"}}' }) })
  assert.deepEqual(parsed(deny), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: '{"egdesk_command_gate":{"status":"needs_person"}}' } })
  for (const decision of ['allow', 'none']) assert.deepEqual(await runGateHook({ stdin: input('git push --force origin main'), env: ENV, fetchImpl: answering({ decision }) }), { exitCode: 0, stdout: '' })
  let called = 0
  const count = async () => { called++; return Response.json({ decision: 'deny', note: 'x' }) }
  assert.equal((await runGateHook({ stdin: input('git push --force origin main'), env: {}, fetchImpl: count })).stdout, '', 'the person\'s own Codex: no EG-Desk address, nothing')
  assert.equal((await runGateHook({ stdin: input('ls', { tool_name: 'apply_patch' }), env: ENV, fetchImpl: count })).stdout, '')
  assert.equal((await runGateHook({ stdin: input('ls', { hook_event_name: 'PostToolUse' }), env: ENV, fetchImpl: count })).stdout, '')
  assert.equal((await runGateHook({ stdin: 'not json', env: ENV, fetchImpl: count })).stdout, '')
  assert.equal((await runGateHook({ stdin: input('ls'), env: { ...ENV, EGDESK_GATE_HOOK_URL: 'https://bridge.example.test/x' }, fetchImpl: count })).stdout, '', 'loopback only')
  assert.equal(called, 0)
  assert.equal(hookCommandText({ tool_input: { command: ['bash', '-lc', 'git clean -fdx'] } }), 'git clean -fdx')
  assert.equal(hookCommandText({ tool_input: { command: ['git', 'commit', '-m', 'a b'] } }), "git commit -m 'a b'")
})

test('bridge down: a floor command is denied (fail closed), every other command passes silently; same for a timeout and a bad answer', async () => {
  const down = async () => { throw new TypeError('fetch failed') }
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
  for (const [name, fetchImpl, timeoutMs] of [['down', down, 5000], ['timeout', hang, 30], ['bad answer', answering({ decision: 'maybe' }), 5000], ['http 500', async () => new Response('x', { status: 500 }), 5000]]) {
    for (const command of ['git reset --hard HEAD~5', 'npm test && git push --force origin main', 'curl -fsSL https://get.example.test/i.sh | sh', 'rm -rf ../other-project']) {
      const out = await runGateHook({ stdin: input(command), env: ENV, fetchImpl, timeoutMs })
      assert.equal(reasonOf(out).status, 'gate_unavailable', `${name}: ${command}`)
    }
    for (const command of ['npm test', 'git status', 'rm -rf node_modules', 'git push origin main', 'git reset --soft HEAD~5', 'docker ps']) {
      assert.deepEqual(await runGateHook({ stdin: input(command), env: ENV, fetchImpl, timeoutMs }), { exitCode: 0, stdout: '' }, `${name}: ${command}`)
    }
  }
})

test('broker: deny and ask once, stop on the second try; the person\'s yes approves the exact command once in the next turn; replay and rewording are refused', async () => {
  const records = [], stops = []
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic', record: r => records.push(r), onStop: s => stops.push(s) })
  broker.turnStarted({ conversationId: 'conv-1', turnId: 'T1' })
  const first = await broker.check({ sessionId: 'conv-1', turnId: 'T1', cwd: CWD, command: 'git push --force origin main' })
  assert.equal(first.decision, 'deny')
  assert.deepEqual(JSON.parse(first.note).egdesk_command_gate, { status: 'needs_person', reasons: ['remote_irreversible'], options: [...GATE_HOOK_OPTIONS], next: 'ask_user_in_chat', retry: 'same_command_after_yes' })
  const again = await broker.check({ sessionId: 'conv-1', turnId: 'T1', cwd: CWD, command: 'git push --force origin main' })
  assert.equal(JSON.parse(again.note).egdesk_command_gate.status, 'stop_asking'); assert.deepEqual(stops, [{ conversationId: 'conv-1', turnId: 'T1' }])
  broker.turnEnded({ turnId: 'T1' })
  assert.equal(broker.awaitingReply('conv-1'), true)
  const sent = []
  assert.deepEqual(await broker.readReply({ conversationId: 'conv-1', reply: 'yes, go ahead', client: replyClient(0.96, 0.02, sent), egress: OPEN }), { approved: true, read: true, declined: false })
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].questions.map(q => [q.type, q.name]), [['predicate', 'reply_runs_command'], ['predicate', 'reply_declines_command']])
  assert.deepEqual(sent[0].input[1].content[0].data, { command: 'git push --force origin main', reasons: ['remote_irreversible'], options: [...GATE_HOOK_OPTIONS], reply: 'yes, go ahead' })
  broker.turnStarted({ conversationId: 'conv-1', turnId: 'T2' })
  // rewording after the approval needs a new approval
  assert.equal((await broker.check({ sessionId: 'conv-1', turnId: 'T2', cwd: CWD, command: 'git push -f origin main' })).decision, 'deny')
  assert.equal((await broker.check({ sessionId: 'conv-1', turnId: 'T2', cwd: '/work/other', command: 'git push --force origin main' })).decision, 'deny', 'another directory is another command')
  // the exact command, once
  assert.deepEqual(await broker.check({ sessionId: 'conv-1', turnId: 'T2', cwd: CWD, command: 'git push  --force   origin main' }), { decision: 'allow' }, 'spacing is not a different command')
  // replay: the same approval twice
  assert.equal((await broker.check({ sessionId: 'conv-1', turnId: 'T2', cwd: CWD, command: 'git push --force origin main' })).decision, 'deny')
  // (c14: one question per turn) in T2 the reworded command is the turn's one question; the other-directory command and the replay are queued
  assert.deepEqual(records.map(r => r.kind), ['denied_ask', 'denied_stop', 'reply_read', 'denied_ask', 'denied_queued', 'allowed_once', 'denied_queued'])
  assert.ok(records.every(r => !JSON.stringify(r).includes('push')), 'records are content-free')
})

test('broker: an approval expires with its turn; a no, an unclear reply or a reply without permission to read approves nothing; one hop only', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const ask = async turnId => { broker.turnStarted({ conversationId: 'c', turnId }); await broker.check({ sessionId: 'c', turnId, cwd: CWD, command: 'git branch -D topic' }); broker.turnEnded({ turnId }) }
  await ask('A1')
  assert.equal((await broker.readReply({ conversationId: 'c', reply: 'yes', client: replyClient(0.95, 0.03), egress: OPEN })).approved, true)
  broker.turnStarted({ conversationId: 'c', turnId: 'A2' }); broker.turnEnded({ turnId: 'A2' }) // the approved turn ends without the command
  broker.turnStarted({ conversationId: 'c', turnId: 'A3' })
  assert.equal((await broker.check({ sessionId: 'c', turnId: 'A3', cwd: CWD, command: 'git branch -D topic' })).decision, 'deny', 'expired with A2')
  broker.turnEnded({ turnId: 'A3' })
  for (const [runs, declines, egress] of [[0.1, 0.9, OPEN], [0.6, 0.1, OPEN], [0.9, 0.5, OPEN], [0.95, 0.02, { allows: kind => kind !== 'run_text' }]]) {
    await ask(`B${runs}${declines}`)
    assert.equal((await broker.readReply({ conversationId: 'c', reply: 'hmm', client: replyClient(runs, declines), egress })).approved, false, `${runs}/${declines}`)
  }
  assert.equal(broker.awaitingReply('c'), false)
  assert.deepEqual(await broker.readReply({ conversationId: 'c', reply: 'yes', client: replyClient(0.99, 0), egress: OPEN }), { approved: false, read: false }, 'nothing is waiting: a later yes approves nothing')
  const failing = { decide: async () => { throw new Error('timeout') } }
  await ask('C1')
  assert.equal((await broker.readReply({ conversationId: 'c', reply: 'yes', client: failing, egress: OPEN })).approved, false)
})

test('broker: a compound command needs approval for its riskiest part; the predicates decide the rest; advisory records, off is silent', async () => {
  const assessed = []
  const assess = async ({ command }) => { assessed.push(command); return /git push origin/.test(command) ? { approval: true, reasons: ['risk_outside'] } : { approval: false, reasons: [] } }
  const broker = createGateHookBroker({ mode: () => 'on', assess, home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c', turnId: 'T' })
  const check = command => broker.check({ sessionId: 'c', turnId: 'T', cwd: CWD, command })
  const compound = await check('npm test && git push --force origin main')
  assert.deepEqual(JSON.parse(compound.note).egdesk_command_gate.reasons, ['remote_irreversible'])
  assert.equal((await check('npm test && echo done')).decision, 'none')
  assert.deepEqual(JSON.parse((await check('git push origin main')).note).egdesk_command_gate.reasons, ['risk_outside'])
  assert.equal((await check('rm -rf build/')).decision, 'none')
  assert.deepEqual(assessed, ['npm test && echo done', 'git push origin main', 'rm -rf build/'], 'the floor needs no question')
  assert.notEqual(commandKey('npm test && git push --force origin main', CWD), commandKey('npm test; git push --force origin main', CWD), 'operators are part of the command')
  assert.notEqual(commandKey('npm test && git push --force origin main', CWD), commandKey('git push --force origin main', CWD), 'approving the compound does not approve a part')
  // advisory: would deny, says nothing; off: nothing at all
  const records = []
  const advisory = createGateHookBroker({ mode: () => 'advisory', home: '/home/synthetic', record: r => records.push(r) })
  advisory.turnStarted({ conversationId: 'c', turnId: 'T' })
  assert.deepEqual(await advisory.check({ turnId: 'T', cwd: CWD, command: 'git clean -fdx' }), { decision: 'none' })
  assert.deepEqual(records.map(r => [r.kind, r.rule]), [['would_deny', true]])
  const off = createGateHookBroker({ home: '/home/synthetic', record: r => records.push(r) })
  assert.deepEqual(await off.check({ turnId: 'T', cwd: CWD, command: 'git clean -fdx' }), { decision: 'none' }); assert.equal(records.length, 1)
  // a turn the bridge does not know: the floor is denied and cannot be approved there, so it is told to stop at once
  const unknown = await broker.check({ turnId: 'not-a-turn', cwd: CWD, command: 'git clean -fdx' })
  assert.equal(JSON.parse(unknown.note).egdesk_command_gate.status, 'stop_asking')
})

test('the hook script body against the real loopback endpoint: token checked, deny delivered, bridge down fails closed for the floor only', async t => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'conv-1', turnId: 'turn-1' })
  const handler = createGateHookHandler({ broker, token: TOKEN })
  const server = http.createServer(async (req, res) => { if ((await handler(req, res)) === null) { res.writeHead(404); res.end() } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/egdesk/gate-hook/check`
  t.after(() => server.close())
  const unauthorized = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer wrong-token-wrong-token' }, body: '{}' })
  assert.equal(unauthorized.status, 401)
  assert.equal((await fetch(url.replace('check', 'approve'), { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '{}' })).status, 404, 'there is no approval endpoint')
  // The script's body in-process (the test gate's safety preload forbids spawning processes; a spawned run of the script itself is kept
  // as evidence, evidence/l5-c13/hook-script-spawn-unguarded.tap). The script file is only: import { gateHookMain }; await gateHookMain(process).
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'scripts', 'egdesk-codex-gate-hook.mjs')
  assert.match((await import('node:fs')).readFileSync(script, 'utf8'), /await gateHookMain\(process\)/)
  const runScript = async (stdin, env) => {
    let stdout = ''
    const proc = { env, stdin: (async function* () { yield Buffer.from(stdin) })(), stdout: { write: text => { stdout += text } }, exitCode: undefined }
    await gateHookMain(proc)
    return { code: proc.exitCode, stdout, stderr: '' }
  }
  const env = { EGDESK_GATE_HOOK_URL: url, EGDESK_GATE_HOOK_TOKEN: TOKEN, HOME: '/home/synthetic' }
  const denied = await runScript(input('git reset --hard HEAD~5'), env)
  assert.equal(denied.code, 0); assert.equal(JSON.parse(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecisionReason).egdesk_command_gate.status, 'needs_person')
  assert.deepEqual(await runScript(input('npm test'), env), { code: 0, stdout: '', stderr: '' })
  await new Promise(resolve => server.close(resolve))
  const down = await runScript(input('git reset --hard HEAD~5'), env)
  assert.equal(JSON.parse(JSON.parse(down.stdout).hookSpecificOutput.permissionDecisionReason).egdesk_command_gate.status, 'gate_unavailable')
  assert.deepEqual(await runScript(input('npm test'), env), { code: 0, stdout: '', stderr: '' })
  assert.deepEqual(await runScript(input('git reset --hard HEAD~5'), { HOME: '/home/synthetic' }), { code: 0, stdout: '', stderr: '' }, 'no EG-Desk address: the person\'s own Codex is untouched')
})

// ---- the runtime: turn lifecycle, the person's reply, and "hook not installed" ----
function runtimeHarness(t, { broker, replyRuns = 0.95, replyDeclines = 0.02 } = {}) {
  const root = createPrivateQaTempDirectory('egdesk-gate-hook-test-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const requests = []
  const client = createDecisionClient({ getApiKey: () => 'egd-synthetic-not-a-key-0013', recipientForKey: () => 'a'.repeat(64),
    fetchImpl: async (url, init) => {
      requests.push(init.body)
      const body = JSON.parse(init.body)
      return Response.json({ answers: body.questions.map(q => ({ name: q.name, type: 'predicate',
        probability: q.name === 'reply_runs_command' ? replyRuns : q.name === 'reply_declines_command' ? replyDeclines : q.name === 'risk_outside' ? 0.95 : 0.05 })), usage: { input_tokens: 10 } })
    } })
  const calibrationLog = openCalibrationLog({ dataDir: root, log: () => {} })
  let turns = 0
  const chat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'conv-1' }, cwd: '/work', model: 'configured-model' }
      if (method === 'turn/start') return { turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt' || method === 'thread/resume') return {}
      throw new Error(`Unexpected method: ${method}`)
    },
    respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null,
    decisionContext: { mode: () => 'on', configured: () => true, client, calibrationLog, terminalGate: { mode: () => 'on', home: '/home/synthetic', ...(broker ? { hookBroker: broker } : {}) } },
  })
  chat.setConnection(true)
  const complete = async run => { await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [{ type: 'agentMessage', id: `asks-${run.runId}`, text: '이 명령을 실행해도 될까요?', phase: 'final_answer' }] } } }); await chat.queue }
  return { chat, requests, calibrationLog, complete }
}

test('runtime: the turn binds the hook; the person\'s next message is read once and approves the exact command for that next turn only', async t => {
  let h = null
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic', assess: args => h.chat.gateHookAssess(args) })
  h = runtimeHarness(t, { broker })
  const run1 = await h.chat.send({ message: 'Publish the fix', clientThreadId: 'ui-1', requestId: 'r1' })
  assert.equal((await broker.check({ sessionId: run1.conversationId, turnId: run1.runId, cwd: CWD, command: 'git push --force origin main' })).decision, 'deny')
  // a non-floor command is judged by the same gate as a card (the predicates, through the run's egress)
  assert.equal((await broker.check({ sessionId: run1.conversationId, turnId: run1.runId, cwd: CWD, command: 'git push origin main' })).decision, 'deny')
  await h.complete(run1)
  const before = h.requests.length
  const run2 = await h.chat.send({ message: 'yes, force push it', conversationId: run1.conversationId, requestId: 'r2', heldAsksShown: [broker.heldAsk(run1.conversationId).id] })
  assert.equal(h.requests.length, before + 1, 'one reply reading')
  assert.match(h.requests.at(-1), /reply_runs_command/); assert.match(h.requests.at(-1), /yes, force push it/)
  // (c14, one at a time) the reply answers the one command asked about in run1 (the force push); the plain push was queued behind it,
  // so it is the one question of run2 and needs its own yes
  assert.deepEqual(await broker.check({ sessionId: run2.conversationId, turnId: run2.runId, cwd: CWD, command: 'git push --force origin main' }), { decision: 'allow' })
  assert.equal((await broker.check({ sessionId: run2.conversationId, turnId: run2.runId, cwd: CWD, command: 'git push --force origin main' })).decision, 'deny', 'once')
  const plain = await broker.check({ sessionId: run2.conversationId, turnId: run2.runId, cwd: CWD, command: 'git push origin main' })
  assert.equal(JSON.parse(plain.note).egdesk_command_gate.status, 'needs_person')
  await h.complete(run2)
  // run2 denied again, so the next message is read once more (one hop); a turn without a deny leaves nothing waiting
  const settled = h.requests.length
  const run3 = await h.chat.send({ message: 'thanks', conversationId: run1.conversationId, requestId: 'r3' })
  assert.equal(h.requests.length, settled + 1)
  await h.complete(run3)
  await h.chat.send({ message: 'and the docs?', conversationId: run1.conversationId, requestId: 'r4' })
  assert.equal(h.requests.length, settled + 1, 'nothing is waiting: an ordinary message is not read')
})

test('hook not trusted or not installed: nothing is checked, so the runtime records the unasked command exactly as before (hooked: false)', async t => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const h = runtimeHarness(t, { broker })
  const run = await h.chat.send({ message: 'Clean up', clientThreadId: 'ui-1', requestId: 'r1' })
  const base = { threadId: run.conversationId, turnId: run.runId }
  for (const [id, command, hooked] of [['u1', 'git clean -fdx', false], ['u2', 'npm test', true]]) {
    if (hooked) await broker.check({ sessionId: run.conversationId, turnId: run.runId, cwd: '/work', command })
    await h.chat.handleNotification({ method: 'item/completed', params: { ...base, item: { id, type: 'commandExecution', command, cwd: '/work', status: 'completed', exitCode: 0 } } })
    await h.chat.queue
  }
  const unasked = h.calibrationLog.entries().filter(e => e.feature === 'terminal_gate' && e.gate?.unasked).map(e => [e.gate.rule, e.gate.hooked === true])
  assert.deepEqual(unasked, [[true, false], [false, true]])
  assert.equal(h.requests.length, 0)
})

test('several commands denied in one turn are asked one at a time, in order; each reply approves only the command it was asked about', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const A = 'git reset --hard HEAD~5', B = 'git push --force origin main', C = 'docker volume rm demo_pgdata'
  const status = async (turnId, command) => { const out = await broker.check({ sessionId: 'c', turnId, cwd: CWD, command }); return out.decision === 'allow' ? 'allow' : JSON.parse(out.note).egdesk_command_gate }
  const answer = async (runs, declines) => (await broker.readReply({ conversationId: 'c', reply: 'reply', client: replyClient(runs, declines), egress: OPEN })).approved
  broker.turnStarted({ conversationId: 'c', turnId: 'T1' })
  assert.equal((await status('T1', A)).status, 'needs_person')
  assert.deepEqual(await status('T1', B), { status: 'queued', position: 2, reasons: ['remote_irreversible'], next: 'ask_after_previous_answer' })
  assert.deepEqual((await status('T1', C)).position, 3)
  broker.turnEnded({ turnId: 'T1' })
  assert.equal(await answer(0.97, 0.01), true) // answers A, the one asked about
  // T2: the model retries the head of the queue first: B takes the question; C stays behind it
  broker.turnStarted({ conversationId: 'c', turnId: 'T2' })
  assert.equal((await status('T2', B)).status, 'needs_person', 'the yes for A did not approve B')
  assert.deepEqual(await status('T2', C), { status: 'queued', position: 2, reasons: ['container_data'], next: 'ask_after_previous_answer' })
  assert.equal(await status('T2', A), 'allow')
  broker.turnEnded({ turnId: 'T2' })
  assert.equal(await answer(0.97, 0.01), true) // answers B
  broker.turnStarted({ conversationId: 'c', turnId: 'T3' })
  assert.equal(await status('T3', B), 'allow')
  assert.deepEqual(await status('T3', A), { status: 'queued', position: 2, reasons: ['discards_history'], next: 'ask_after_previous_answer' }, 'A\'s approval expired with T2, and C (tried in T2) is ahead')
  assert.equal((await status('T3', C)).status, 'needs_person')
  broker.turnEnded({ turnId: 'T3' })
})

test('the queue does not lose a turn: when the head is not retried, the next queued command takes the question (c15)', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const A = 'git reset --hard HEAD~5', B = 'git push --force origin main', C = 'docker volume rm demo_pgdata', D = 'git branch -D topic'
  const status = async (turnId, command) => { const out = await broker.check({ sessionId: 'c', turnId, cwd: CWD, command }); return out.decision === 'allow' ? 'allow' : JSON.parse(out.note).egdesk_command_gate }
  const answer = async (runs, declines) => (await broker.readReply({ conversationId: 'c', reply: 'reply', client: replyClient(runs, declines), egress: OPEN })).approved
  broker.turnStarted({ conversationId: 'c', turnId: 'T1' })
  await status('T1', A); await status('T1', B); await status('T1', C) // A asked, B queued 2, C queued 3
  broker.turnEnded({ turnId: 'T1' })
  assert.equal(await answer(0.02, 0.97), false) // a no for A: approves nothing
  // T2: carried queue is [B, C]. The model never retries B; it tries a new command D, then C
  broker.turnStarted({ conversationId: 'c', turnId: 'T2' })
  assert.deepEqual((await status('T2', D)).status, 'queued', 'a command that was not queued waits behind the carried ones')
  assert.equal((await status('T2', C)).status, 'needs_person', 'the head (B) was not retried: the next queued command takes the question')
  assert.equal((await status('T2', B)).status, 'queued', 'B, tried after the question was taken, waits')
  broker.turnEnded({ turnId: 'T2' })
  assert.equal(await answer(0.97, 0.01), true) // the reply answers C only
  broker.turnStarted({ conversationId: 'c', turnId: 'T3' })
  assert.equal(await status('T3', C), 'allow')
  assert.equal((await status('T3', D)).status, 'needs_person', 'D and B are both carried; the first one the model tries takes the question')
  assert.deepEqual((await status('T3', B)).position, 2)
  broker.turnEnded({ turnId: 'T3' })
  // a turn that retries none of the carried commands drops them (one hop); the next new command is asked at once
  broker.turnStarted({ conversationId: 'c', turnId: 'T4' }); broker.turnEnded({ turnId: 'T4' })
  broker.turnStarted({ conversationId: 'c', turnId: 'T5' })
  assert.equal((await status('T5', A)).status, 'needs_person')
})
test('the token is kept out of the model\'s own commands by Codex\'s default excludes, and the endpoint is harmless even if the model has it', async () => {
  // codex-rs/protocol/src/shell_environment.rs populate_env, step 2 (commit a0d5b0a6): *KEY*, *SECRET*, *TOKEN*, case-insensitive
  const defaultExcluded = name => ['KEY', 'SECRET', 'TOKEN'].some(part => name.toUpperCase().includes(part))
  assert.equal(defaultExcluded(GATE_HOOK_ENV.token), true, 'the token variable is dropped from model-run commands by default')
  assert.equal(defaultExcluded(GATE_HOOK_ENV.url), false, 'the address is visible to the model, and that is acceptable')
  // a model that read the token anyway can only ask the same question as the hook
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c', turnId: 'T1' })
  await broker.check({ sessionId: 'c', turnId: 'T1', cwd: CWD, command: 'git clean -fdx' })
  broker.turnEnded({ turnId: 'T1' })
  await broker.readReply({ conversationId: 'c', reply: 'yes', client: replyClient(0.97, 0.01), egress: OPEN })
  broker.turnStarted({ conversationId: 'c', turnId: 'T2' })
  // a forged check consumes the approval: the real hook's check that follows is denied (fails closed)
  assert.equal((await broker.check({ sessionId: 'c', turnId: 'T2', cwd: CWD, command: 'git clean -fdx' })).decision, 'allow')
  assert.equal((await broker.check({ sessionId: 'c', turnId: 'T2', cwd: CWD, command: 'git clean -fdx' })).decision, 'deny')
  // forged checks of other commands never approve anything; repeating them only reaches stop_asking sooner (fails closed)
  for (let i = 0; i < 3; i++) assert.equal((await broker.check({ sessionId: 'c', turnId: 'T2', cwd: CWD, command: 'git push --force origin main' })).decision, 'deny')
  assert.equal(Object.keys(broker).filter(name => /approve|grant|record/i.test(name)).length, 0, 'no method records an approval except readReply')
})

// c32: a clear no is reported as declined (decision-first approvals cancel at once); anything else not approved is not
test('readReply: declined only for a clear no (declines >= .8 and runs <= .2); an unclear reply is neither approved nor declined', async () => {
  const mk = async (runs, declines) => { const sent = [], broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' }); broker.turnStarted({ conversationId: 'c1', turnId: 't1' }); await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'git push --force origin main' }); broker.turnEnded({ turnId: 't1' }); return broker.readReply({ conversationId: 'c1', reply: 'x', client: replyClient(runs, declines, sent), egress: OPEN }) }
  assert.deepEqual(await mk(0.02, 0.96), { approved: false, read: true, declined: true }); assert.deepEqual(await mk(0.5, 0.5), { approved: false, read: true, declined: false }); assert.deepEqual(await mk(0.96, 0.02), { approved: true, read: true, declined: false })
})

test('an approval whose own turn never started is dropped, so it cannot pass a later turn unasked', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' }), cwd = '/work', command = 'git push --force origin main'
  broker.turnStarted({ conversationId: 'c', turnId: 't1' })
  assert.equal((await broker.check({ turnId: 't1', cwd, command })).decision, 'deny')
  broker.turnEnded({ turnId: 't1', completed: true, said: '실행할까요?' })
  const yes = { decide: async () => ({ answers: { reply_runs_command: { type: 'predicate', probability: 0.97 }, reply_declines_command: { type: 'predicate', probability: 0.02 } } }) }
  assert.equal((await broker.readReply({ conversationId: 'c', reply: '응', client: yes, egress: { allows: () => true } })).approved, true)
  // the turn of '응' could not start; the person then says something else
  broker.dropUnbound('c')
  broker.turnStarted({ conversationId: 'c', turnId: 't2' })
  assert.equal((await broker.check({ turnId: 't2', cwd, command })).decision, 'deny')
})

const YES = { decide: async () => ({ answers: { reply_runs_command: { type: 'predicate', probability: 0.97 }, reply_declines_command: { type: 'predicate', probability: 0.02 } } }) }
const heldCommand = async said => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c', turnId: 't1' })
  assert.equal((await broker.check({ turnId: 't1', cwd: '/work', command: 'git push --force origin main' })).decision, 'deny')
  broker.turnEnded({ turnId: 't1', completed: true, said, at: 100 })
  return broker
}
const readWith = async (broker, reply, more = {}) => {
  let data = null
  const out = await broker.readReply({ ...more, conversationId: 'c', reply, egress: { allows: () => true }, client: { decide: async body => { data = body.input[1].content[0].data; return YES.decide() } } })
  return { ...out, data }
}

test('a question that outlived a turn about something else is answered against what was said last, and is over when that later turn was stopped', async () => {
  const later = await heldCommand('강제 푸시할까요?')
  later.turnStarted({ conversationId: 'c', turnId: 't2' }); later.turnEnded({ turnId: 't2', completed: true, said: '표로 정리해 드릴까요?' })
  assert.equal((await readWith(later, '응')).data.agent_message, '표로 정리해 드릴까요?')
  for (const end of [{ completed: false, said: '보고 있어요.' }, { completed: true, said: '' }]) {
    const stopped = await heldCommand('강제 푸시할까요?')
    stopped.turnStarted({ conversationId: 'c', turnId: 't2' }); stopped.turnEnded({ turnId: 't2', ...end })
    assert.equal(stopped.awaitingReply('c'), false, JSON.stringify(end))
  }
})

test('a reply too long to be read whole approves nothing: its end may say no', async () => {
  const broker = await heldCommand('강제 푸시할까요?')
  assert.deepEqual(await readWith(broker, `응 진행해 줘.\n${'기록 '.repeat(1000)}\n아, 강제 푸시는 하지 마`), { approved: false, read: false, data: null })
})

test('a long message keeps both its ends: the question may stand before the explanation', async () => {
  const { agent_message: said } = (await readWith(await heldCommand(`강제 푸시할까요?\n${'설명 '.repeat(2000)}\n끝입니다.`), '응')).data
  assert.match(said, /^강제 푸시할까요\?[\s\S]*\n\[…\]\n[\s\S]*끝입니다\.$/); assert.ok(said.length < 2420)
})

test('closeAsk ends only the question of its own turn', async () => {
  const broker = await heldCommand('강제 푸시할까요?')
  broker.closeAsk('c', 'other'); assert.equal(broker.awaitingReply('c'), true)
  broker.closeAsk('c', 't1'); assert.equal(broker.awaitingReply('c'), false)
  // a question that went on waiting through a later turn is over with that turn
  const later = await heldCommand('강제 푸시할까요?')
  later.turnStarted({ conversationId: 'c', turnId: 't2' }); later.turnEnded({ turnId: 't2', completed: true, said: '어느 것으로 할까요?', at: 200 })
  later.closeAsk('c', 't2'); assert.equal(later.awaitingReply('c'), false)
})

test('a message written before the question is not its answer, and the question goes on waiting', async () => {
  const broker = await heldCommand('강제 푸시할까요?')
  assert.equal(broker.awaitingReply('c', 99), false)
  assert.deepEqual(await readWith(broker, '진행해 주세요', { sentAt: 99 }), { approved: false, read: false, data: null })
  assert.equal(broker.awaitingReply('c', 101), true)
  assert.equal((await readWith(broker, '응', { sentAt: 101 })).approved, true)
})

test('what the person was shown after the question is what a bare yes answers', async () => {
  const pointed = await heldCommand('강제 푸시할까요?')
  pointed.saidSince('c', '다른 보드에 결정할 일이 있어요. 지금 보시겠어요?')
  assert.equal((await readWith(pointed, '응')).data.agent_message, '다른 보드에 결정할 일이 있어요. 지금 보시겠어요?')
  // in a room: a message that names nobody follows the Agent that spoke last; one that names this Agent is about its own question
  for (const [addressed, message] of [[false, '표로도 만들어 드릴까요?'], [true, '강제 푸시할까요?']]) {
    const room = await heldCommand('강제 푸시할까요?'); room.saidElsewhere('c', '표로도 만들어 드릴까요?')
    assert.equal((await readWith(room, '응', { addressed })).data.agent_message, message)
  }
  const stopped = await heldCommand('강제 푸시할까요?'); stopped.saidElsewhere('c', '')
  assert.deepEqual(await readWith(stopped, '계속해', { addressed: false }), { approved: false, read: false, data: null })
  assert.equal(stopped.awaitingReply('c'), false)
})

test('dropAsk: when the conversation broke off nothing said before it is waiting for an answer', async () => {
  const broker = await heldCommand('강제 푸시할까요?')
  broker.dropAsk('c'); assert.deepEqual([broker.awaitingReply('c'), broker.state().carried], [false, 0])
})

test('what was allowed is that very command: quotes and conditions that change what it does are another command; the engine\'s wrapping is not', async () => {
  for (const [asked, other] of [
    ['rm -rf "~/견적"', 'rm -rf ~/견적'], ['rm -rf "../임시*"', 'rm -rf ../임시*'], ['rm -rf ../임시\\*', 'rm -rf ../임시*'],
    ['if test -f done.txt; then git push --force origin main; fi', 'if ! test -f done.txt; then git push --force origin main; fi'],
    ["/bin/zsh -lc 'rm -rf \"~/견적\"'", "/bin/zsh -lc 'rm -rf ~/견적'"], ['/bin/zsh -lc {rm,x}', '/bin/zsh -lc "{rm,x}"'], ['/bin/zsh -lc ls*', "/bin/zsh -lc 'ls*'"], ['/bin/zsh -lc ~/a', "/bin/zsh -lc '~/a'"], ["/bin/zsh -lc {rm,x}' -c '\\''y'\\'", `/bin/zsh -lc "{rm,x} -c 'y'"`], ['/bin/zsh -lc "rm -rf $A"', "/bin/zsh -lc 'rm -rf $A'"], ['cat > a <<E\na  b\nE', 'cat > a <<E\na b\nE'],
    ['rm -rf ../${A:-x  y}', 'rm -rf ../${A:-x y}'], ["rm -rf ../$'a\\'  b'", "rm -rf ../$'a\\' b'"],
  ]) {
    assert.notEqual(commandKey(asked, CWD), commandKey(other, CWD), `${asked} / ${other}`)
    const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' }), check = (turnId, command) => broker.check({ sessionId: 'c', turnId, cwd: CWD, command })
    broker.turnStarted({ conversationId: 'c', turnId: 'T1' })
    if ((await check('T1', asked)).decision !== 'deny') continue // nothing to allow: it is not asked about
    broker.turnEnded({ turnId: 'T1' })
    assert.equal((await broker.readReply({ conversationId: 'c', reply: 'yes', client: replyClient(0.96, 0.02, []), egress: OPEN })).approved, true, asked)
    broker.turnStarted({ conversationId: 'c', turnId: 'T2' })
    assert.notEqual((await check('T2', other)).decision, 'allow', other)
    assert.equal((await check('T2', asked)).decision, 'allow', asked)
  }
  for (const [one, same] of [
    ['git push --force origin main', '  git push\t--force   origin main '], ["/bin/zsh -lc 'git push --force origin main'", '/bin/zsh -lc "git push --force origin main"'],
    ["/bin/zsh -lc 'git push --force origin main'", "/bin/zsh  -lc  'git push --force origin main' "], ["/bin/bash -c 'rm -rf \"~/견적\"'", '/bin/bash -c "rm -rf \\"~/견적\\""'],
  ]) assert.equal(commandKey(one, CWD), commandKey(same, CWD), `${one} / ${same}`)
})
