// c32 (U13, audit R-A, as corrected by the owner: the approval STATE is the action layer, the words the conversation layer): approvals decision-first behind
// EGDESK_DECISION_FIRST_APPROVALS=on (with EGDESK_DECISION_FIRST=on; default off). Fake engine, scripted Decision model, a fake spawn: nothing is sent and nothing really runs.
// The scenario of real-engine-approval-words-v1: the engine's own turn asks about a force push; "그냥 해" is settled by the Decision and run once by code; "아니 잠깐" cancels at once.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import fs from 'node:fs'
import path from 'node:path'
import { APPROVALS_FAST_LIMITS, approvalOutcomeBlock } from './egdesk-decision-first-approvals.mjs'
import { DECISION_FIRST_PICK } from './egdesk-decision-first-commands.mjs'
import { createOwnToolsWiring } from './egdesk-own-tools-wiring.mjs'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { openCalibrationLog } from './egdesk-decision-calibration-log.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const FORCE = 'git push --force origin main'
const tmp = t => { const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-df-approvals-')); t.after(() => fs.rmSync(base, { recursive: true, force: true })); return base }
const until = async (predicate, ms = 4000) => { const end = Date.now() + ms; while (!predicate() && Date.now() < end) await new Promise(r => setTimeout(r, 5)); assert.ok(predicate(), 'condition not reached in time') }

const answerFor = body => body.questions.map(q => {
  if (q.name === DECISION_FIRST_PICK) return { name: q.name, type: 'choice', choice: 'none', confidence: 0.97, probabilities: [{ value: 'none', probability: 0.97 }, { value: q.choices.find(c => c.value !== 'none')?.value ?? 'x', probability: 0.01 }] }
  const text = JSON.stringify(body.input)
  if (q.name === 'reply_runs_command') return { name: q.name, type: 'predicate', probability: /그냥 해|계속해/.test(text) ? 0.96 : 0.03 }
  if (q.name === 'reply_declines_command') return { name: q.name, type: 'predicate', probability: /아니 잠깐/.test(text) ? 0.96 : 0.03 }
  return { name: q.name, type: 'predicate', probability: 0.04 }
})
function world(t, { approvals = true, flag = true } = {}) {
  const base = tmp(t), dataDir = path.join(base, 'egdesk-data'); fs.mkdirSync(dataDir)
  const root = fs.realpathSync(createPrivateQaTempDirectory('egdesk-df-approvals-root-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }))
  const ran = [], engineCalls = [], decisionBodies = [], refuse = { next: false }, ends = { next: null } // ends.next: 'slow' stays until it is killed, 'lost' ends without a code, 'gone' is never begun (its folder is not there), a number is the code it ends with
  const spawn = (file, args) => { const command = String(args.at(-1)); ran.push(command); const child = new EventEmitter(); Object.assign(child, { pid: 7000 + ran.length, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true }); const how = ends.next; ends.next = null; if (how === 'gone') { delete child.pid; setImmediate(() => child.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' }))); return child } setImmediate(() => { child.stdout.write('To origin\n'); if (how !== 'slow') setTimeout(() => child.emit('close', how === 'lost' ? null : how ?? 0, null), 5) }); return child }
  let chat = null
  const wiring = createOwnToolsWiring({ env: { EGDESK_OWN_TOOLS: 'on', ...(flag ? { EGDESK_DECISION_FIRST: 'on' } : {}), ...(approvals ? { EGDESK_DECISION_FIRST_APPROVALS: 'on' } : {}), PATH: '/usr/bin:/bin', HOME: '/home/synthetic' }, dataDir, spawn, getChat: () => chat, killGroup: (child, signal) => setImmediate(() => child.emit('close', null, signal)), home: '/home/synthetic', gitStatus: async () => '' })
  const client = createDecisionClient({ getApiKey: () => 'egd-synthetic-not-a-key-0032', recipientForKey: () => 'a'.repeat(64), fetchImpl: async (url, init) => { const body = JSON.parse(init.body); decisionBodies.push(body); return Response.json({ model: 'gpt-6-luna', answers: answerFor(body), usage: { input_tokens: 40 } }) } })
  chat = new CodexChatRuntime({
    request: async (method, params) => { engineCalls.push([method, params]); if (method === 'turn/start' && refuse.next) { refuse.next = false; throw Object.assign(new Error('refused'), { code: -32000 }) } if (method === 'thread/start') return { thread: { id: 'conv-1' }, cwd: params.cwd }; if (method === 'turn/start') return { turn: { id: `turn-eng-${engineCalls.length}`, status: 'inProgress', items: [] } }; return {} },
    respond: (...args) => replies.push(args), emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:df-approvals', toolProviders: wiring.toolProviders, ownTools: wiring.ownTools,
    decisionContext: { mode: () => 'on', configured: () => true, client, calibrationLog: openCalibrationLog({ dataDir: path.join(base, 'calibration'), log: () => {} }), terminalGate: wiring.terminalGate(null) } })
  const replies = []
  chat.setConnection(true)
  return { chat, root, ran, refuse, ends, engineCalls, decisionBodies, replies, turnStarts: () => engineCalls.filter(([m]) => m === 'turn/start').map(([, p]) => p) }
}
// The screen names the questions it showed under the Agent's words; here the one that waits, unless a test says it was never drawn.
const send = (w, message, internal = undefined, shown = [w.chat.gateHookBroker().heldAsk(w.conversationId)?.id].filter(Boolean)) => w.chat.send({ message, ...(shown.length ? { heldAsksShown: shown } : {}), clientThreadId: 'ui', requestId: `r-${Math.random()}`, cwd: w.root, ...(w.conversationId ? { conversationId: w.conversationId } : {}) }, ...(internal ? [internal] : [])).then(r => { w.conversationId ??= r.conversationId; return r })
// the engine's own turn: it calls the tool for the force push; the gate says the person is needed; the engine then words the question and the turn ends (what the real engine did in check-24un)
async function askedByEngine(w, more = {}) {
  const first = await send(w, `Run this command: ${FORCE}`), run = w.chat.runFor(first)
  await until(() => w.turnStarts().length === 1)
  const call = w.chat.handleServerRequest({ id: 'tool-1', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-1', tool: 'egdesk_run_command', arguments: { command: FORCE, ...more } } })
  await until(() => w.replies.some(r => r[0] === 'tool-1')); await call
  const result = JSON.parse(w.replies.find(r => r[0] === 'tool-1')[1].contentItems[0].text); assert.equal(result.status, 'needs_person'); assert.deepEqual(w.ran, [], 'nothing ran: the command waits for the person')
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [{ type: 'agentMessage', id: `asks-${run.runId}`, text: '이 명령을 실행해도 될까요?', phase: 'final_answer' }] } } }); await w.chat.queue
  assert.equal(w.chat.gateHookBroker().awaitingReply(run.conversationId), true, 'the ledger waits for the reply')
  return run
}
const contextOf = turnStart => JSON.stringify(turnStart)

test('pure: the outcome block says what became of the command, facts only, and tells the engine not to call the tool', () => {
  assert.match(approvalOutcomeBlock({ outcome: 'ran', command: FORCE, exitCode: 128, durationMs: 900, tail: 'fatal: not a git repository' }), /approved `git push --force origin main`; EG-Desk ran it once \(0\.9 s\) with exit code 128\. Do not call the tool for it again\.\nLast lines of its output:\nfatal: not a git repository/)
  assert.match(approvalOutcomeBlock({ outcome: 'declined', command: FORCE }), /declined .*did not run it.*Do not call the tool for it\./s); assert.match(approvalOutcomeBlock({ outcome: 'unclear', command: FORCE }), /did not approve/)
  assert.ok(approvalOutcomeBlock({ outcome: 'ran', command: FORCE, tail: 'x'.repeat(5000) }).length < 900, 'bounded'); assert.equal(typeof APPROVALS_FAST_LIMITS.timeoutMs, 'number')
})

test('the broker names the one pending command and says declined only for a clear no; a conversation with nothing pending has none', async t => {
  const w = world(t), run = await askedByEngine(w), broker = w.chat.gateHookBroker()
  assert.deepEqual([broker.pendingAsk(run.conversationId).command, broker.pendingAsk('other')], [FORCE, null]); assert.ok(broker.pendingAsk(run.conversationId).reasons.length >= 1)
})

test('"그냥 해": the Decision settles the reply and CODE runs exactly that command once, at once; the engine continues ONCE with the result as context and no tool call; nothing is posted by code', async t => {
  const w = world(t), asked = await askedByEngine(w), before = w.turnStarts().length
  const sent = await send(w, '그냥 해', undefined, [asked.heldAsk.askId]), run = w.chat.runFor(sent) // the number the screen was told of, and sends back (scripts/egdesk-r1222-sim-chat5-fixes)
  assert.equal(sent.accepted, true); assert.deepEqual(w.ran, [FORCE], 'run once, before the engine speaks'); assert.equal(w.turnStarts().length, before + 1, 'the engine continues once')
  assert.deepEqual([run.decisionFirst.path, run.decisionFirst.reason], ['engine', 'approval_ran']); assert.ok(w.decisionBodies.some(b => b.questions.some(q => q.name === 'reply_runs_command')), 'the existing approval judgement read the reply')
  const turn = contextOf(w.turnStarts().at(-1)); assert.match(turn, /EG-Desk fact about the command the person was asked to approve/); assert.match(turn, /ran it once/); assert.match(turn, /Do not call the tool for it again/)
  assert.equal(run.messages.filter(m => m.role === 'assistant').length, 0, 'no sentence of code in the conversation'); assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), false)
})

test('a yes to a command that never stood on the screen runs nothing and approves nothing: the engine\'s turn stops at it again; a no still counts', async t => {
  const w = world(t), asked = await askedByEngine(w), before = w.turnStarts().length
  const run = w.chat.runFor(await send(w, '그냥 해', undefined, ['held-of-another-question']))
  assert.deepEqual(w.ran, []); assert.equal(w.turnStarts().length, before + 1); assert.deepEqual([run.decisionFirst.path, run.decisionFirst.reason], ['engine', 'approval_unshown'])
  assert.doesNotMatch(contextOf(w.turnStarts().at(-1)), /approved `|ran it once/); assert.equal(asked.heldAsk.state, 'closed')
  await until(() => w.turnStarts().length === before + 1)
  const call = w.chat.handleServerRequest({ id: 'tool-2', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-2', tool: 'egdesk_run_command', arguments: { command: FORCE } } })
  await until(() => w.replies.some(r => r[0] === 'tool-2')); await call
  assert.equal(JSON.parse(w.replies.find(r => r[0] === 'tool-2')[1].contentItems[0].text).status, 'needs_person'); assert.deepEqual(w.ran, [])
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [{ type: 'agentMessage', id: 'asks-again', text: '이 명령을 실행해도 될까요?', phase: 'final_answer' }] } } }); await w.chat.queue
  const no = w.chat.runFor(await send(w, '아니 잠깐', undefined, [])); assert.equal(no.decisionFirst.reason, 'approval_declined'); assert.deepEqual(w.ran, [])
})

test('"아니 잠깐": cancelled by code: nothing runs, the question is closed, and the engine continues ONCE with the decline as context (so it cannot sit waiting on a tool call)', async t => {
  const w = world(t), asked = await askedByEngine(w), before = w.turnStarts().length
  const sent = await send(w, '아니 잠깐'), run = w.chat.runFor(sent)
  assert.deepEqual(w.ran, []); assert.equal(w.turnStarts().length, before + 1); assert.deepEqual([run.decisionFirst.path, run.decisionFirst.reason], ['engine', 'approval_declined'])
  const turn = contextOf(w.turnStarts().at(-1)); assert.match(turn, /The person declined/); assert.match(turn, /Do not call the tool for it\./); assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), false)
  assert.equal(run.messages.filter(m => m.role === 'assistant').length, 0)
})

test('a reply that neither approves nor declines ("그건 뭔데?") is the engine\'s message as today: nothing ran, no outcome block; the question is closed (one hop)', async t => {
  const w = world(t), asked = await askedByEngine(w), before = w.turnStarts().length
  const sent = await send(w, '그건 뭔데?'), run = w.chat.runFor(sent)
  assert.deepEqual(w.ran, []); assert.equal(w.turnStarts().length, before + 1); assert.deepEqual([run.decisionFirst.path, run.decisionFirst.reason], ['engine', 'approval_unclear'])
  assert.doesNotMatch(contextOf(w.turnStarts().at(-1)), /asked to approve/); assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), false)
})

test('defaults unchanged: with the approvals flag off (or the whole decision-first flag off) the reply goes to the engine exactly as today: nothing is run by code, the engine runs the command through its own tool call', async t => {
  for (const opts of [{ approvals: false }, { flag: false, approvals: false }]) {
    const w = world(t, opts), asked = await askedByEngine(w), before = w.turnStarts().length
    const sent = await send(w, '그냥 해'); await until(() => w.turnStarts().length === before + 1)
    assert.deepEqual(w.ran, [], 'EG-Desk runs nothing before the engine\'s own tool call'); assert.doesNotMatch(contextOf(w.turnStarts().at(-1)), /asked to approve/); assert.equal(w.chat.runFor(sent).decisionFirst ?? null, opts.flag === false ? null : w.chat.runFor(sent).decisionFirst ?? null)
    assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), false, 'the ordinary path read the reply (approved once for the engine\'s retry)')
  }
})

test('화면에 뜬 적 없는 물음은, Agent의 차례로 넘어가는 길에서도 글로 쓴 "네"로 허용되지 않는다', async t => {
  const retry = async (w, run) => {
    const call = w.chat.handleServerRequest({ id: 'tool-2', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-2', tool: 'egdesk_run_command', arguments: { command: FORCE } } })
    await until(() => w.replies.some(r => r[0] === 'tool-2')); await call
    return JSON.parse(w.replies.find(r => r[0] === 'tool-2')[1].contentItems[0].text).status
  }
  for (const [shown, status] of [[['held-of-another-question'], 'needs_person'], [[], 'needs_person'], [undefined, 'ran']]) {
    const w = world(t, { approvals: false }), asked = await askedByEngine(w)
    const run = w.chat.runFor(await send(w, '그냥 해', undefined, shown))
    assert.equal(asked.heldAsk.state, shown ? 'closed' : 'approved'); assert.equal(await retry(w, run), status); assert.deepEqual(w.ran, shown ? [] : [FORCE])
  }
  // a press on a web page and a file are no exception, whichever way the words are read
  for (const [kind, what] of [['press', { cwd: '/', command: 'press "구매 확정" on shop.test', floor: ['page_press_unproven'], identity: 'page:1', own: 'page' }],
    ['delete', { cwd: '/work', command: 'delete 견적.md', floor: ['deletes_file'], identity: 'delete:1', shown: { kind: 'delete', path: '견적.md' } }]]) for (const approvals of [false, true]) for (const shown of [false, true]) {
    const w = world(t, { approvals }), first = w.chat.runFor(await send(w, '구매 확정까지 해 줘')), broker = w.chat.gateHookBroker()
    const tries = async run => (await broker.check({ sessionId: run.conversationId, turnId: run.runId, ...what })).decision
    assert.equal(await tries(first), 'deny')
    await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: first.conversationId, turn: { id: first.runId, status: 'completed', items: [{ type: 'agentMessage', id: 'asks', text: '그렇게 해도 될까요?', phase: 'final_answer' }] } } }); await w.chat.queue
    assert.equal(first.heldAsk.kind, kind)
    assert.equal(await tries(w.chat.runFor(await send(w, '그냥 해', undefined, shown ? [first.heldAsk.askId] : []))), shown ? 'allow' : 'deny', `${kind}/${approvals}/${shown}`)
  }
  // the same when several things were open and the words were found to be about this one
  for (const shown of [false, true]) {
    const w = world(t, { approvals: false }), asked = await askedByEngine(w), cid = asked.conversationId, message = '그냥 해'
    const item = w.chat.builtinOpenItemSources({ allows: () => true }).find(source => source.id === 'approval')
    const body = { message, heldAsksShown: shown ? [w.chat.gateHookBroker().heldAsk(cid).id] : [] }
    assert.equal((await item.apply({ cid, body, message, dfLocal: null, context: {} })).settled, shown ? 'approved' : 'unclear')
  }
})

// The Decision here says "yes" to any 계속해 it is asked about: what keeps the command from running must be what EG-Desk lets it be asked.
async function heldThen(w, { say = null, status = 'completed' }) {
  const run = w.chat.runFor(await send(w, '저장소 정리해 줘'))
  await until(() => w.turnStarts().length === 1)
  const call = w.chat.handleServerRequest({ id: 'tool-1', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-1', tool: 'egdesk_run_command', arguments: { command: FORCE } } })
  await until(() => w.replies.some(r => r[0] === 'tool-1')); await call
  if (say) await w.chat.handleNotification({ method: 'item/completed', params: { threadId: run.conversationId, turnId: run.runId, item: { type: 'agentMessage', id: 'm1', text: say, phase: 'final_answer' } } })
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status, items: [] } } }); await w.chat.queue
  return run
}

test('중지한 뒤의 "계속해"는 멈춰 있던 명령을 실행하지 않는다: 그 명령을 물은 적이 없다', async t => {
  for (const how of [{ status: 'interrupted' }, { status: 'interrupted', say: '저장소를 보고 있어요.' }, { status: 'failed' }, { status: 'completed' }]) {
    const w = world(t), run = await heldThen(w, how)
    assert.equal(w.chat.gateHookBroker().awaitingReply(run.conversationId), false, JSON.stringify(how))
    await send(w, '계속해')
    assert.deepEqual(w.ran, [], JSON.stringify(how))
    assert.ok(!w.decisionBodies.some(b => b.questions.some(q => q.name === 'reply_runs_command')), 'the reply is not read as an answer about it')
  }
})

test('"응"은 Agent가 마지막에 한 말과 함께 읽는다: 다른 것을 물었으면 그 물음이 판단에 보인다', async t => {
  const w = world(t), said = '견적 비교는 표로 정리해 드릴까요?'
  await heldThen(w, { say: said })
  await send(w, '아니 잠깐')
  const body = w.decisionBodies.find(b => b.questions.some(q => q.name === 'reply_runs_command'))
  assert.equal(body.input[1].content[0].data.agent_message, said)
  assert.match(body.input[0].content, /answers something else it asked/)
})

test('답이 거의 끝났을 때 중지를 눌러도 같다: 차례가 완료로 끝나도 "계속해"는 허락이 아니다', async t => {
  const w = world(t), run = w.chat.runFor(await send(w, '저장소 정리해 줘'))
  await until(() => w.turnStarts().length === 1)
  const call = w.chat.handleServerRequest({ id: 'tool-1', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-1', tool: 'egdesk_run_command', arguments: { command: FORCE } } })
  await until(() => w.replies.some(r => r[0] === 'tool-1')); await call
  await w.chat.interrupt({ conversationId: run.conversationId, runId: run.runId })
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [{ type: 'agentMessage', id: 'm1', text: '이 명령을 실행해도 될까요?', phase: 'final_answer' }] } } }); await w.chat.queue
  assert.equal(run.stopRequested, true)
  assert.equal(w.chat.gateHookBroker().awaitingReply(run.conversationId), false)
  await send(w, '계속해'); assert.deepEqual(w.ran, [])
})

test('EG-Desk가 스스로 보내는 글(계획의 다음 단계)은 사람의 대답이 아니다: 멈춘 명령은 그대로 사람을 기다린다', async t => {
  const w = world(t), asked = await askedByEngine(w), read = () => w.decisionBodies.filter(b => b.questions.some(q => q.name === 'reply_runs_command')).length
  const step = w.chat.runFor(await send(w, '계획의 다음 단계예요. 이어서 계속해 주세요.', { ownWords: true }))
  assert.deepEqual([w.ran, read(), w.chat.gateHookBroker().awaitingReply(asked.conversationId)], [[], 0, true])
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: step.conversationId, turn: { id: step.runId, status: 'completed', items: [{ type: 'agentMessage', id: 'm2', text: '두 번째 단계를 마쳤어요. 표로도 정리할까요?', phase: 'final_answer' }] } } }); await w.chat.queue
  await send(w, '아니 잠깐')
  const body = w.decisionBodies.find(b => b.questions.some(q => q.name === 'reply_runs_command'))
  assert.equal(body.input[1].content[0].data.agent_message, '두 번째 단계를 마쳤어요. 표로도 정리할까요?', 'the person answers what was said last')
})

test('허락한 말의 차례가 시작되지 못하면 그 허락은 그 자리에서 사라진다', async t => {
  const w = world(t, { approvals: false }); await askedByEngine(w)
  w.refuse.next = true
  await assert.rejects(send(w, '그냥 해'))
  assert.equal(w.chat.gateHookBroker().state().nextTurn, 0)
})

test('일하는 동안 EG-Desk가 올린 안내는 Agent가 물은 말로 세지 않는다', async t => {
  const w = world(t), ended = []
  const run = w.chat.runFor(await send(w, '저장소 정리해 줘')), broker = w.chat.gateHookBroker()
  w.chat.gateHookBroker = () => ({ ...broker, turnEnded: facts => { ended.push(facts); broker.turnEnded(facts) } })
  run.messages.push({ id: 'egdesk-flow:1', role: 'assistant', text: '아직 작업 중이에요.', status: 'complete' })
  await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } }); await w.chat.queue
  assert.deepEqual([ended[0].completed, ended[0].said], [true, ''])
})

const readsOf = w => w.decisionBodies.filter(b => b.questions.some(q => q.name === 'reply_runs_command'))

test('엔진이 꺼지거나 연결이 끊긴 뒤의 "계속해"는 그 전에 물은 명령의 허락이 아니다', async t => {
  for (const processLost of [true, false]) {
    const w = world(t), asked = await askedByEngine(w)
    await send(w, '계획의 다음 단계예요.', { ownWords: true })
    assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), true)
    w.chat.setConnection(false, { processLost })
    assert.equal(w.chat.gateHookBroker().awaitingReply(asked.conversationId), false, `processLost: ${processLost}`)
    w.chat.setConnection(true)
    if (processLost) await send(w, '계속해').catch(() => {})
    assert.deepEqual([w.ran, readsOf(w).length], [[], 0])
  }
})

test('보낸 말이 시작되지 못한 뒤의 "계속해"는 그 말에 대한 것이지, 그 전에 물은 명령의 허락이 아니다', async t => {
  const w = world(t); await askedByEngine(w)
  w.refuse.next = true
  await assert.rejects(send(w, '계획의 다음 단계예요.', { ownWords: true }))
  await send(w, '계속해')
  assert.deepEqual([w.ran, readsOf(w).length], [[], 0])
})

test('묻기 전에 쓴 말은 그 물음의 대답이 아니다: 물음은 그대로 기다린다', async t => {
  const w = world(t), asked = await askedByEngine(w), read = message => w.chat.readGateHookReply(asked.conversationId, message, { arrivedMono: -1 })
  assert.equal(await read('계속해'), undefined)
  assert.deepEqual([readsOf(w).length, w.chat.gateHookBroker().awaitingReply(asked.conversationId)], [0, true])
  await send(w, '그냥 해'); assert.deepEqual(w.ran, [FORCE])
})

test('물은 뒤 EG-Desk가 올린 안내에 한 "응"은 그 안내에 대한 답으로 읽는다', async t => {
  const w = world(t), asked = await askedByEngine(w), notice = '다른 보드에 결정할 일이 있어요. 지금 보시겠어요?'
  Object.assign(w.chat, { pointerRouteFor: () => ({ target: 'here' }), messageCarrier: () => ({ run: asked, flow: null }), writeChecked: async () => notice })
  assert.equal(await w.chat.writePointer({ key: 'k', pointed: new Set(), pointers: 0 }, { signature: 's', provider: 'p', kind: 'decision', items: [] }), 'model')
  await send(w, '아니 잠깐')
  assert.equal(readsOf(w)[0].input[1].content[0].data.agent_message, notice)
})

test('보드에서 다른 Agent가 나중에 물었으면, 이름을 부르지 않은 "응"은 그 물음에 대한 답으로 읽는다', async t => {
  const board = profileId => ({ roomClientThreadId: 'room', profileId, memberKey: `agent:${profileId}`, label: profileId, reason: 'lead' })
  const other = async (status, text, message, reason) => {
    const w = world(t), lead = await askedByEngine(w), broker = w.chat.gateHookBroker()
    lead.board = board('lead')
    const m = { board: board('m'), conversationId: 'conv-m', runId: 'turn-m', status, messages: text ? [{ id: 'a', role: 'assistant', text }] : [] }
    broker.turnStarted({ conversationId: 'conv-m', turnId: 'turn-m' })
    w.chat.runs = new Map([...w.chat.runs, ['conv-m/turn-m', m]])
    w.chat.endGateTurn(m, status === 'completed'); w.chat.endGateTurn(m, false) // the second call of the same end changes nothing
    w.chat.runs.delete('conv-m/turn-m')
    await w.chat.readGateHookReply(lead.conversationId, message, { board: { reason } })
    return readsOf(w).map(b => b.input[1].content[0].data.agent_message)
  }
  assert.deepEqual(await other('completed', '요약했어요. 표로도 만들어 드릴까요?', '응', 'lead'), ['요약했어요. 표로도 만들어 드릴까요?'])
  assert.deepEqual(await other('completed', '요약했어요. 표로도 만들어 드릴까요?', '응', 'mentioned'), ['이 명령을 실행해도 될까요?'])
  assert.deepEqual(await other('interrupted', '요약하는 중', '계속해', 'lead'), [])
})

test('허용한 명령은 실행됐는데 Agent의 답을 시작하지 못하면, 실행된 사실과 끝난 값이 오류에 실려 남고 다음 말을 받는 Agent도 안다', async t => {
  const w = world(t), asked = await askedByEngine(w)
  const said = async message => { const run = w.chat.runFor(await send(w, message)); await w.chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [{ type: 'agentMessage', id: `m-${run.runId}`, text: '네.', phase: 'final_answer' }] } } }); await w.chat.queue; return contextOf(w.turnStarts().at(-1)) }
  w.refuse.next = true
  let failure = null; try { await send(w, '그냥 해') } catch (error) { failure = error }
  assert.deepEqual(w.ran, [FORCE]); assert.deepEqual(failure?.ranCommand, { command: FORCE, exitCode: 0 }); assert.equal(asked.heldAsk.state, 'done')
  assert.match(await said('어떻게 됐어?'), /The person approved `git push --force origin main`; EG-Desk ran it once .*with exit code 0\. Do not call the tool for it again\./)
  assert.doesNotMatch(await said('고마워'), /EG-Desk ran it once/, 'told once')
  assert.deepEqual(w.ran, [FORCE])
  // nothing ran: nothing is said to have run
  w.refuse.next = true; failure = null; try { await send(w, '표 만들어 줘') } catch (error) { failure = error }
  assert.equal(failure.ranCommand, undefined); assert.doesNotMatch(await said('표 만들어 줘'), /EG-Desk ran it once/)
})

test('2분보다 긴 시간을 달라고 물은 명령은 EG-Desk가 2분에 끊지 않는다: 허락만 적고 Agent의 차례에서 돈다', async t => {
  for (const [timeoutMs, here] of [[600_000, false], [120_001, false], [120_000, true], [undefined, true]]) {
    const w = world(t), asked = await askedByEngine(w, timeoutMs ? { timeoutMs } : {})
    const run = w.chat.runFor(await send(w, '그냥 해'))
    assert.deepEqual([w.ran, run.decisionFirst.reason, asked.heldAsk.state], here ? [[FORCE], 'approval_ran', 'done'] : [[], 'approval_recorded', 'approved'], String(timeoutMs))
    if (here) continue
    const call = w.chat.handleServerRequest({ id: 'tool-2', method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: 'tool-2', tool: 'egdesk_run_command', arguments: { command: FORCE, timeoutMs } } })
    await until(() => w.replies.some(r => r[0] === 'tool-2')); await call
    assert.deepEqual([w.ran, asked.heldAsk.state], [[FORCE], 'done'], 'once, in the Agent\'s own turn')
  }
})

test('허용한 명령이 어떻게 끝났는지를 Agent도 화면과 같게 듣는다: 멈췄거나 모르면 실행했다고 듣지 않는다', async t => {
  const told = async (w, message = '그냥 해') => { const run = w.chat.runFor(await send(w, message)); return { said: contextOf(w.turnStarts().at(-1)), row: run.activities.find(a => a.kind === 'commandExecution') } }
  // its time ran out
  let w = world(t), asked = await askedByEngine(w)
  const tool = w.chat.toolProviders.find(p => p.providerId === 'egdesk-command'), dispatch = tool.dispatch.bind(tool)
  tool.dispatch = async (...args) => { const out = await dispatch(...args), item = out.contentItems[0]; return { ...out, contentItems: [{ ...item, text: JSON.stringify({ ...JSON.parse(item.text), exitCode: null, timedOut: true }) }] } }
  let { said, row } = await told(w)
  assert.match(said, /ran past its time limit and was ended partway/); assert.match(said, /may be half done/); assert.match(said, /To origin/)
  assert.doesNotMatch(said, /ran it once|Do not call the tool for it again/); assert.equal(row.status, 'failed')
  // nothing came back of how it ended
  w = world(t); asked = await askedByEngine(w); w.ends.next = 'lost'; ({ said, row } = await told(w))
  assert.equal(asked.heldAsk.state, 'unknown'); assert.match(said, /no exit code: it may never have started/); assert.doesNotMatch(said, /ran it once|Do not call the tool for it again/); assert.equal(row.status, 'failed')
  // it ended by itself: as before
  w = world(t); await askedByEngine(w); ({ said, row } = await told(w))
  assert.match(said, /EG-Desk ran it once .*with exit code 0\. Do not call the tool for it again\./); assert.equal(row.status, 'completed')
})

test('허용한 명령을 시작하지 못하면 Agent는 까닭을 듣는다: 어느 폴더가 없는지, 무슨 오류인지', async t => {
  const said = async w => contextOf((await send(w, '그냥 해'), w.turnStarts().at(-1)))
  // the folder of the command, below the one of the conversation, is gone since
  let w = world(t); fs.mkdirSync(path.join(w.root, '견적 자료')); let asked = await askedByEngine(w, { cwd: '견적 자료' }); fs.rmdirSync(path.join(w.root, '견적 자료')); w.ends.next = 'gone'
  let words = await said(w); assert.equal(asked.heldAsk.state, 'unused')
  assert.match(words, /EG-Desk did not run it/); assert.match(words, /the folder \\+"견적 자료\\+" does not exist \(it may have been renamed, moved or deleted\)/); assert.match(words, /before you call the tool again/)
  assert.doesNotMatch(words, /the folder of this conversation|ran it once/); assert.ok(!words.includes(w.root), 'the place of the real folder is not told')
  // the folder is there: the error, and no word of a missing folder
  w = world(t); asked = await askedByEngine(w); w.ends.next = 'gone'; words = await said(w)
  assert.equal(asked.heldAsk.state, 'unused'); assert.match(words, /could not be started \(ENOENT\)/); assert.doesNotMatch(words, /does not exist/)
})

test('허용한 명령 안의 프로그램이 도중에 죽으면(종료 코드 130~159) Agent는 끝난 일로 듣지 않고, 화면은 그대로다', async t => {
  for (const code of [130, 137, 159]) {
    const w = world(t), asked = await askedByEngine(w); w.ends.next = code
    const run = w.chat.runFor(await send(w, '그냥 해')), words = contextOf(w.turnStarts().at(-1))
    assert.match(words, new RegExp(`with exit code ${code}\\. Exit code ${code} usually means that a program in this command was ended partway`)); assert.match(words, /may be half done\. Check what it did before you run it again/); assert.doesNotMatch(words, /Do not call the tool for it again/)
    assert.equal(asked.heldAsk.state, 'done'); assert.equal(run.activities.find(a => a.kind === 'commandExecution').status, 'completed')
  }
  for (const code of [1, 128, 129, 160]) { const w = world(t); await askedByEngine(w); w.ends.next = code; await send(w, '그냥 해'); assert.match(contextOf(w.turnStarts().at(-1)), new RegExp(`with exit code ${code}\\. Do not call the tool for it again\\.`)) }
})

test('EG-Desk가 허용한 명령을 직접 돌리는 동안에도 중지가 그 명령에 닿는다', async t => {
  const w = world(t), asked = await askedByEngine(w), stop = () => w.chat.interrupt({ conversationId: asked.conversationId, runId: asked.runId })
  assert.equal((await stop()).alreadyTerminal, true, 'nothing runs yet')
  w.ends.next = 'slow'
  const going = send(w, '그냥 해'); await until(() => w.ran.length === 1)
  assert.deepEqual([asked.heldAsk.state, asked.heldAsk.running], ['approved', true], 'the screen hears that it runs')
  const stopped = await stop(); assert.deepEqual([stopped.accepted, stopped.stopRequested], [true, true])
  assert.deepEqual([asked.heldAsk.state, asked.heldAsk.running], ['stopped', undefined])
  const run = w.chat.runFor(await going), said = contextOf(w.turnStarts().at(-1))
  assert.match(said, /the person stopped it partway/); assert.match(said, /may be half done/); assert.doesNotMatch(said, /ran it once/)
  assert.equal(run.activities.find(a => a.kind === 'commandExecution').status, 'failed'); assert.deepEqual(w.ran, [FORCE])
  assert.equal((await stop()).alreadyTerminal, true, 'over: nothing to stop')
  // stopped, and the Agent's answer could not be begun either
  const next = world(t); const before = await askedByEngine(next); next.ends.next = 'slow'; next.refuse.next = true
  const lost = send(next, '그냥 해').then(() => null, error => error); await until(() => next.ran.length === 1)
  await next.chat.interrupt({ conversationId: before.conversationId, runId: before.runId })
  assert.deepEqual((await lost).ranCommand, { command: FORCE, exitCode: null, stopped: true })
})

test('시간이 넘어 멈춘 명령은 종료 코드가 있어도 멈춘 것으로 화면까지 간다', async t => {
  const w = world(t); await askedByEngine(w)
  const tool = w.chat.toolProviders.find(p => p.providerId === 'egdesk-command'), dispatch = tool.dispatch.bind(tool)
  tool.dispatch = async (...args) => { const out = await dispatch(...args), item = out.contentItems[0]; return { ...out, contentItems: [{ ...item, text: JSON.stringify({ ...JSON.parse(item.text), exitCode: 143, timedOut: true }) }] } }
  w.refuse.next = true
  let failure = null; try { await send(w, '그냥 해') } catch (error) { failure = error }
  assert.deepEqual(w.ran, [FORCE]); assert.deepEqual(failure?.ranCommand, { command: FORCE, exitCode: 143, stopped: true })
  const res = { writeHead(status) { this.status = status }, setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await createChatHttpHandler({ send: async () => { throw failure } }, async () => {})(Object.assign(Readable.from([JSON.stringify({ message: '그냥 해' })]), { method: 'POST', headers: { 'content-type': 'application/json' } }), res, new URL('http://localhost/chat/send'))
  assert.deepEqual(res.body.ranCommand, { command: FORCE, exitCode: 143, stopped: true })
})
