// A command (or a whole-file change) EG-Desk's own tools stopped is shown exactly as it will run under the Agent's question, and a press on the answer there
// reaches that one thing only. The bridge's own wiring with a fake engine and a FAKE spawn in a temp folder: no process is ever started, no model is asked.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createOwnToolsWiring } from './egdesk-own-tools-wiring.mjs'
import { createGateHookBroker } from './egdesk-gate-hook-broker.mjs'
import { heldAnswerOf, heldAskFact, heldAskVeryWords } from './egdesk-held-ask.mjs'
import { COMMAND_TOOL_NAME } from './egdesk-command-executor.mjs'
import { FILE_TOOL_NAMES, previewDiff } from './egdesk-file-tools.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const RM = 'git push --force origin release', PUSH = 'git push --force origin main'
const status = out => (out.note ? JSON.parse(out.note).egdesk_command_gate.status : out.decision)

function ledger() {
  const facts = [], decided = []
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic', onHeld: f => facts.push([f.conversationId, f.ask.command, f.state]) })
  const client = { decide: async ({ questions }) => { decided.push(1); return { answers: Object.fromEntries(questions.map(q => [q.name, { type: 'predicate', probability: q.name === 'reply_runs_command' ? 0.97 : 0.02 }])) } } }
  const check = (turnId, command, cwd = '/work') => broker.check({ turnId, cwd, command })
  const turn = async (cid, turnId, ...commands) => { broker.turnStarted({ conversationId: cid, turnId }); const out = []; for (const c of commands) out.push(status(await check(turnId, c))); broker.turnEnded({ turnId }); return out }
  return { broker, facts, decided, client, check, turn, egress: { allows: () => true } }
}

test('a press lets through that one command, in that folder and that conversation, once, and no words are read for it', async () => {
  const s = ledger()
  assert.deepEqual(await s.turn('a', 'a1', RM), ['needs_person'])
  assert.deepEqual(await s.turn('b', 'b1', RM), ['needs_person'])
  const ask = s.broker.heldAsk('a')
  assert.notEqual(ask.id, s.broker.heldAsk('b').id, 'the same command asked in two conversations is two questions')
  const out = await s.broker.readReply({ conversationId: 'a', reply: '이번만 허용', client: s.client, egress: s.egress, press: { askId: ask.id, decision: 'accept' } })
  assert.deepEqual([out.approved, s.decided.length], [true, 0])
  s.broker.turnStarted({ conversationId: 'b', turnId: 'b2' }); s.broker.turnStarted({ conversationId: 'a', turnId: 'a2' })
  assert.equal(status(await s.check('b2', RM)), 'needs_person', 'the other conversation is still not allowed')
  assert.equal(status(await s.check('a2', RM, '/elsewhere')), 'needs_person', 'nor the same words in another folder')
  assert.equal(status(await s.check('a2', `${RM} --tags`)), 'queued', 'nor a wider command')
  assert.equal((await s.check('a2', RM)).decision, 'allow')
  assert.notEqual((await s.check('a2', RM)).decision, 'allow', 'once')
})

test('a press that names another question approves nothing, and its words are not read as an answer to this one', async () => {
  const s = ledger()
  await s.turn('a', 'a1', RM)
  const old = s.broker.heldAsk('a').id
  await s.broker.readReply({ conversationId: 'a', reply: '다른 얘기', client: null })
  await s.turn('a', 'a2', PUSH)
  const out = await s.broker.readReply({ conversationId: 'a', reply: '이번만 허용', client: s.client, egress: s.egress, press: { askId: old, decision: 'accept' } })
  assert.deepEqual([out.approved, out.read, s.decided.length], [false, false, 0])
  assert.deepEqual(await s.turn('a', 'a3', RM, PUSH), ['needs_person', 'queued'])
})

test('one question at a time, and the screen hears when each begins and ends to wait', async () => {
  const s = ledger()
  assert.deepEqual(await s.turn('a', 'a1', RM, PUSH), ['needs_person', 'queued'])
  assert.deepEqual(s.facts, [['a', RM, 'waiting']], 'the second one is not asked yet')
  await s.broker.readReply({ conversationId: 'a', reply: '거절', press: { askId: s.broker.heldAsk('a').id, decision: 'decline' } })
  assert.deepEqual(await s.turn('a', 'a2', PUSH), ['needs_person'])
  await s.broker.readReply({ conversationId: 'a', reply: '응', client: s.client, egress: s.egress })
  await s.turn('a', 'a3') // the Agent did not run it after all: the yes ended with that turn
  assert.deepEqual(s.facts.slice(1), [['a', RM, 'declined'], ['a', PUSH, 'waiting'], ['a', PUSH, 'approved'], ['a', PUSH, 'unused']])
  assert.deepEqual(await s.turn('a', 'a4', PUSH), ['needs_person'], 'and it reaches no later turn')
  await s.broker.readReply({ conversationId: 'a', reply: '그건 됐고 다른 얘기', client: null }) // no judgement: words approve nothing, as before
  assert.deepEqual(s.facts.at(-1), ['a', PUSH, 'closed'])
})

test('what is shown: the exact text without its secrets; a change too long to show whole says so; a press on a page names the control', () => {
  const shown = heldAskFact({ id: 'held-1', command: 'curl -H "Authorization: Bearer abcdefghijklmnop123456" https://x.test && rm -rf build', cwd: '/work' })
  assert.match(shown.text, /&& rm -rf build$/)
  assert.doesNotMatch(shown.text, /abcdefghijklmnop/)
  assert.deepEqual([shown.kind, shown.cwd, shown.whole, shown.state], ['command', '/work', true, 'waiting'])
  const over = extra => heldAskFact({ id: 'held-2', command: 'overwrite file a.md', cwd: '/work', own: 'identity', shown: { kind: 'overwrite', path: 'a.md', diff: '-가\n+나', truncated: false, ...extra } })
  assert.deepEqual([over().kind, over().text, over().detail, over().whole], ['overwrite', 'a.md', '-가\n+나', true])
  assert.equal(over({ truncated: true }).whole, false)
  assert.equal(over({ diff: 'x'.repeat(30_000) }).whole, false)
  const at = cwd => heldAskFact({ id: 'held-4', command: 'rm a', cwd })
  assert.deepEqual([at(`/work/${'가'.repeat(2100)}`).whole, at('/work/a\n작업 위치: /b').cwd, at('/work/a\n작업 위치: /b').whole], [false, '/work/a\\u000a작업 위치: /b', true], 'where it is done is shown whole and on one line')
  assert.equal(heldAskFact({ id: 'held-5', command: 'delete', cwd: '/work', own: 'identity', shown: { kind: 'delete', path: 'a\u202etxt.md' } }).text, 'a\\u202etxt.md')
  assert.deepEqual(heldAskFact({ id: 'held-3', command: 'press "구매 확정" on shop.test', cwd: '/', own: 'page' }), { askId: 'held-3', state: 'waiting', kind: 'press', text: '구매 확정', place: 'shop.test', whole: true })
  assert.equal(heldAnswerOf({}), null)
  for (const bad of [null, {}, { askId: 'held-x', decision: 'accept' }, { askId: `held-${'a'.repeat(32)}`, decision: 'acceptForSession' }]) assert.equal(heldAnswerOf({ heldAnswer: bad }), undefined)
})

const pressed = (s, cid, askId, more = {}) => s.broker.readReply({ conversationId: cid, reply: '이번만 허용', client: s.client, egress: s.egress, press: { askId, decision: 'accept' }, ...more })

test('a turn that was stopped, failed or said nothing leaves no question: the screen hears it, and a press on the old one allows nothing', async () => {
  for (const how of [{ completed: false, said: '보고 있어요.' }, { completed: true, said: '' }]) {
    const s = ledger()
    await s.turn('a', 'a1', RM)
    const old = s.broker.heldAsk('a').id
    s.broker.turnStarted({ conversationId: 'a', turnId: 'a2' }); s.broker.turnEnded({ turnId: 'a2', ...how }) // an older question ends with it too
    assert.deepEqual(s.facts, [['a', RM, 'waiting'], ['a', RM, 'closed']], JSON.stringify(how))
    assert.deepEqual([s.broker.heldAsk('a'), (await pressed(s, 'a', old)).approved], [null, false])
    assert.deepEqual(await s.turn('a', 'a3', RM), ['needs_person'])
  }
})

test('a question that goes on waiting through a turn about something else stays the same question, under the words of the turn that asked', async () => {
  const s = ledger()
  await s.turn('a', 'a1', RM)
  const before = s.broker.heldAsk('a')
  s.broker.turnStarted({ conversationId: 'a', turnId: 'a2' }); s.broker.turnEnded({ turnId: 'a2', completed: true, said: '표로 정리해 드릴까요?', at: 50 })
  assert.deepEqual([s.broker.heldAsk('a'), before.turnId, s.facts], [before, 'a1', [['a', RM, 'waiting']]], 'nothing is told as ended')
  assert.equal((await pressed(s, 'a', before.id, { sentAt: 10 })).approved, true, 'and a press still answers it')
  assert.deepEqual(s.facts.at(-1), ['a', RM, 'approved'])
})

test('a question closed in the ledger is closed on the screen: the run stopped, the conversation broke off, the next turn did not start, another took its place', async () => {
  const over = async close => {
    const s = ledger(); await s.turn('a', 'a1', RM)
    const old = s.broker.heldAsk('a').id
    await close(s)
    assert.deepEqual(s.facts[1], ['a', RM, 'closed'], String(close))
    assert.equal((await pressed(s, 'a', old)).approved, false, String(close))
    assert.equal((await s.turn('a', 'z', RM))[0], 'needs_person', String(close))
  }
  await over(s => s.broker.closeAsk('a', 'a1'))
  await over(s => s.broker.dropAsk('a'))
  await over(s => s.turn('a', 'a2', PUSH))
  const s = ledger(); await s.turn('a', 'a1', RM); s.broker.closeAsk('a', 'another-turn')
  assert.deepEqual(s.facts, [['a', RM, 'waiting']])
  // allowed, but the turn it was for did not start: the bubble may not go on saying it is allowed
  await pressed(s, 'a', s.broker.heldAsk('a').id)
  assert.equal(s.broker.dropUnbound('a'), true)
  assert.deepEqual(s.facts.slice(1), [['a', RM, 'approved'], ['a', RM, 'unused']])
  assert.deepEqual(await s.turn('a', 'a2', RM), ['needs_person'])
})

test('a press is heard whatever is written with it; words too long to read are not, and the question is over', async () => {
  const s = ledger(), long = '기록 '.repeat(1000)
  await s.turn('a', 'a1', RM)
  assert.equal((await pressed(s, 'a', s.broker.heldAsk('a').id, { reply: long })).approved, true)
  await s.turn('b', 'b1', RM)
  assert.equal((await s.broker.readReply({ conversationId: 'b', reply: `응 ${long}`, client: s.client, egress: s.egress })).approved, false)
  assert.deepEqual([s.facts.at(-1), s.decided.length], [['b', RM, 'closed'], 0])
})

function desk(t, { profiles = null } = {}) {
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-held-ask-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const dataDir = path.join(base, 'data'), project = path.join(base, 'demo')
  fs.mkdirSync(project); fs.mkdirSync(dataDir); fs.writeFileSync(path.join(project, 'note.md'), '하나\n둘\n')
  const spawned = [], replies = [], events = [], started = []
  const spawn = (file, args) => {
    if (lose.next) { lose.next = false; throw new Error('not started') }
    const how = lose.how ?? {}, child = Object.assign(new EventEmitter(), { pid: 5000 + spawned.length, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true }); lose.how = null
    spawned.push(args[1]); if (!how.slow) setImmediate(() => child.emit('close', how.signal || how.lost ? null : 0, how.signal ?? null)); return child
  }
  let chat = null, turns = 0, threads = 0, n = 0
  const refuse = { next: false }, lose = { next: false }
  const wiring = createOwnToolsWiring({ env: { EGDESK_OWN_TOOLS: 'on', PATH: '/usr/bin:/bin', HOME: '/home/synthetic' }, dataDir, spawn, getChat: () => chat, killGroup: (child, signal) => setImmediate(() => child.emit('close', null, signal)), home: '/home/synthetic', gitStatus: async () => null })
  chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `conv-${++threads}` }, cwd: params.cwd }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd }
      if (method !== 'turn/start') return {}
      if (refuse.next) { refuse.next = false; throw Object.assign(new Error('refused'), { code: -32000 }) }
      started.push(params.input.map(i => i.text).join(''))
      return { turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] } }
    },
    respond: (...args) => replies.push(args), emit: event => events.push(event), emitLegacy: () => {}, verifyFile: async () => null, toolProviders: wiring.toolProviders, ownTools: wiring.ownTools, ...(profiles ? { profiles } : {}),
    decisionContext: { mode: () => 'off', configured: () => false, client: null, terminalGate: wiring.terminalGate(null) }, // the person's words cannot be read here
  })
  chat.setConnection(true)
  const tool = async (run, name, args) => {
    const id = `call-${++n}`
    await chat.handleServerRequest({ id, method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: id, tool: name, arguments: args } })
    const until = Date.now() + 3000
    while (!replies.some(r => r[0] === id) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5))
    return JSON.parse(replies.find(r => r[0] === id)[1].contentItems[0].text)
  }
  const end = async (run, { status = 'completed', say = '이렇게 해도 될까요?' } = {}) => { await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status, items: say ? [{ type: 'agentMessage', id: `m-${run.runId}`, text: say, phase: 'final_answer' }] : [] } } }); await chat.queue }
  const heldOf = run => chat.snapshot(run.conversationId).runs.find(r => r.runId === run.runId).heldAsk
  return { chat, project, spawned, events, started, refuse, lose, tool, end, heldOf }
}

test('the run that asked carries the exact command before it ends; the press sends the words and that command runs once', async t => {
  const s = desk(t), command = `${RM} && echo done`
  const one = await s.chat.send({ message: '빌드 폴더 지워 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
  const asked = await s.tool(one, COMMAND_TOOL_NAME, { command })
  assert.deepEqual([asked.status, asked.executed, Object.keys(asked).sort().join()], ['needs_person', false, 'executed,next,options,reasons,retry,status'], 'what the model is told is as before')
  await s.end(one)
  const names = s.events.filter(e => e.runId === one.runId).map(e => e.event)
  assert.ok(names.indexOf('heldAsk.changed') >= 0 && names.indexOf('heldAsk.changed') < names.indexOf('run.completed'))
  const held = s.heldOf(one)
  assert.deepEqual([held.kind, held.text, held.cwd, held.state], ['command', command, s.project, 'waiting'])
  // another conversation, with its own question about the same command
  const other = await s.chat.send({ message: '여기도', clientThreadId: 'room-2', requestId: 'r2', cwd: s.project })
  await s.tool(other, COMMAND_TOOL_NAME, { command }); await s.end(other)

  const press = { askId: held.askId, decision: 'accept' }, turnsBefore = s.started.length
  await assert.rejects(s.chat.send({ message: '이번만 허용', conversationId: other.conversationId, clientThreadId: 'room-2', requestId: 'x1', heldAnswer: press }), e => e.code === 'HELD_ASK_GONE' && e.httpStatus === 409)
  await assert.rejects(s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'x2', heldAnswer: { askId: held.askId, decision: 'always' } }), e => e.code === 'HELD_ASK_GONE')
  assert.deepEqual([s.started.length, s.heldOf(one).state, s.heldOf(other).state], [turnsBefore, 'waiting', 'waiting'], 'a refused press starts nothing and settles nothing')

  const two = await s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r3', heldAnswer: press })
  assert.deepEqual([s.started.at(-1), s.heldOf(one).state, s.heldOf(other).state], ['이번만 허용', 'approved', 'waiting'])
  assert.equal((await s.tool(two, COMMAND_TOOL_NAME, { command })).status, 'ran')
  assert.equal((await s.tool(two, COMMAND_TOOL_NAME, { command })).status, 'needs_person', 'once')
  assert.deepEqual(s.spawned, [command])
  await s.end(two)
  await assert.rejects(s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r4', heldAnswer: press }), e => e.code === 'HELD_ASK_GONE', 'the old bubble cannot answer the new question')
})

test('words that cannot be read allow nothing, as before, and the shown question no longer waits; replacing a file shows what will change', async t => {
  const s = desk(t)
  const one = await s.chat.send({ message: '메모 새로 써 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
  const write = { path: 'note.md', mode: 'write', content: '하나\n셋\n' }
  assert.equal((await s.tool(one, FILE_TOOL_NAMES.edit, write)).status, 'needs_person')
  await s.end(one)
  const held = s.heldOf(one)
  assert.deepEqual([held.kind, held.text, held.cwd, held.whole], ['overwrite', 'note.md', s.project, true])
  assert.match(held.detail, /-둘\n\+셋/)
  const two = await s.chat.send({ message: '응', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r2' })
  assert.equal(s.heldOf(one).state, 'closed')
  assert.equal((await s.tool(two, FILE_TOOL_NAMES.edit, write)).status, 'needs_person')
  await s.end(two)
  const three = await s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r3', heldAnswer: { askId: s.heldOf(two).askId, decision: 'accept' } })
  assert.notEqual((await s.tool(three, FILE_TOOL_NAMES.edit, { ...write, content: '하나\n넷\n' })).status, 'edited', 'a yes to one content is not a yes to another')
  assert.equal((await s.tool(three, FILE_TOOL_NAMES.edit, write)).status, 'edited')
  assert.equal((await s.tool(three, FILE_TOOL_NAMES.edit, { path: 'note.md', mode: 'delete' })).written, false)
  assert.equal(fs.readFileSync(path.join(s.project, 'note.md'), 'utf8'), '하나\n셋\n')
})

test('a button left on the screen runs nothing: after a stop, a lost connection, a message that did not start, or another question', async t => {
  const over = {
    '중지': async (s, one) => { const two = await s.chat.send({ message: '표도 봐 줘', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'n1' }, { ownWords: true }); await s.chat.interrupt({ conversationId: two.conversationId, runId: two.runId }); await s.end(two, { status: 'interrupted', say: '보고 있어요.' }) },
    '끊김': async (s, one) => { await s.chat.send({ message: '표도 봐 줘', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'n1' }, { ownWords: true }); s.chat.setConnection(false, { processLost: true }); s.chat.setConnection(true) },
    '시작 실패': async (s, one) => { s.refuse.next = true; await assert.rejects(s.chat.send({ message: '표도 봐 줘', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'n1' }, { ownWords: true })) },
    '다음 물음': async (s, one) => { const two = await s.chat.send({ message: '표도 봐 줘', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'n1' }, { ownWords: true }); await s.tool(two, COMMAND_TOOL_NAME, { command: PUSH }); await s.end(two) },
  }
  for (const [name, close] of Object.entries(over)) {
    const s = desk(t)
    const one = await s.chat.send({ message: '빌드 폴더 지워 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
    await s.tool(one, COMMAND_TOOL_NAME, { command: RM }); await s.end(one)
    const askId = s.heldOf(one).askId
    assert.equal(s.heldOf(one).state, 'waiting', name)
    await close(s, one)
    assert.deepEqual([s.heldOf(one).state, s.chat.gateHookBroker().heldAsk(one.conversationId)?.id === askId], ['closed', false], name)
    const before = s.started.length
    await assert.rejects(s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'p1', heldAnswer: { askId, decision: 'accept' } }), e => e.code === 'HELD_ASK_GONE', name)
    assert.deepEqual([s.started.length, s.spawned], [before, []], name)
  }
})

test('in a Board room a press goes to the Agent that asked and to no other; sent anywhere else, nothing of it goes', async t => {
  const s = desk(t, { profiles: { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) } })
  const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }, { kind: 'agent', profileId: 'water', label: '물결', role: 'member' }]
  const say = (message, requestId, more = {}) => s.chat.sendBoard({ clientThreadId: 'room', members, leadProfileId: 'sol', cwd: s.project, requestId, message, ...more })
  const runs = (await say('@솔빛 @물결 빌드 폴더 봐 줘', 'b1')).recipients
  assert.deepEqual(runs.map(r => r.status), ['started', 'started'])
  for (const run of runs) await s.tool(run, COMMAND_TOOL_NAME, { command: RM })
  for (const run of runs) await s.end(run)
  const [sol, water] = runs, press = { askId: s.heldOf(water).askId, decision: 'accept' }, before = s.started.length
  assert.notEqual(press.askId, s.heldOf(sol).askId)
  for (const [message, requestId, heldAnswer] of [['@솔빛 이번만 허용', 'p1', press], ['이번만 허용', 'p2', press], ['@솔빛 @물결 이번만 허용', 'p3', press], ['@물결 이번만 허용', 'p4', { ...press, decision: 'always' }], ['@물결 이번만 허용', 'p5', { askId: s.heldOf(sol).askId, decision: 'accept' }]]) {
    await assert.rejects(say(message, requestId, { heldAnswer }), e => e.code === 'HELD_ASK_GONE' && e.httpStatus === 409, message)
  }
  assert.deepEqual([s.started.length, s.heldOf(sol).state, s.heldOf(water).state], [before, 'waiting', 'waiting'])
  const [answered] = (await say('@물결 이번만 허용', 'p6', { heldAnswer: press })).recipients
  assert.equal(answered.status, 'started', JSON.stringify(answered))
  assert.deepEqual([answered.profileId, answered.conversationId, s.heldOf(water).state, s.heldOf(sol).state], ['water', water.conversationId, 'approved', 'waiting'])
  assert.equal((await s.tool(answered, COMMAND_TOOL_NAME, { command: RM })).status, 'ran')
  assert.equal((await s.tool(answered, COMMAND_TOOL_NAME, { command: RM })).status, 'needs_person', 'once')
  assert.deepEqual(s.spawned, [RM])
  await s.end(answered)
  await assert.rejects(say('@물결 이번만 허용', 'p7', { heldAnswer: press }), e => e.code === 'HELD_ASK_GONE', 'the old button cannot answer the new question')
})

// Masking hides parts of a command (a made-up password argument, or a name that reads as a key: "sk-…"). What a yes lets through is the very command, so the person sees
// that before a yes counts: pressed or written. What is kept and sent to every screen stays masked.
const MASKED = [
  ['git push --force origin sk-telecom-2026', /origin \[redacted\]/i, /telecom/],
  ['rm -rf /work/sk-telecom-2026', /rm -rf \/work\/\[redacted\]/i, /telecom/],
  ['curl -u kim:hunter2hunter2 -X DELETE https://shop.test/orders', /-u \[REDACTED\] -X DELETE/i, /hunter2/],
]
test('a yes to a command whose words are partly masked counts only after the very words were handed to the person', async () => {
  for (const [command, masked, hidden] of MASKED) {
    const s = ledger(), asks = turnId => s.broker.check({ turnId, cwd: '/work', command, floor: ['unresolved_target'] })
    const stop = async turnId => { s.broker.turnStarted({ conversationId: 'a', turnId }); assert.equal(status(await asks(turnId)), 'needs_person'); s.broker.turnEnded({ turnId }) }
    await stop('a1')
    const fact = heldAskFact({ id: s.broker.heldAsk('a').id, command, cwd: '/work' })
    assert.equal((await pressed(s, 'a', s.broker.heldAsk('a').id)).approved, false, `${command}: pressed`)
    assert.match(fact.text, masked); assert.doesNotMatch(JSON.stringify(fact), hidden); assert.equal(fact.masked, true, command)
    await stop('a2')
    const words = await s.broker.readReply({ conversationId: 'a', reply: '네', client: s.client, egress: s.egress })
    assert.deepEqual([words.approved, words.unseen], [false, true], `${command}: written`)
    await stop('a3')
    const ask = s.broker.heldAsk('a')
    assert.equal(s.broker.readAsk('b', ask.id), null); assert.equal(s.broker.readAsk('a', `held-${'0'.repeat(32)}`), null, 'only the question that waits there')
    assert.deepEqual(s.broker.readAsk('a', ask.id), { text: command }, 'the parts that were masked, as they are')
    assert.equal((await s.broker.readReply({ conversationId: 'a', reply: '네', client: s.client, egress: s.egress })).approved, true)
    s.broker.turnStarted({ conversationId: 'a', turnId: 'a4' }); assert.equal((await asks('a4')).decision, 'allow')
  }
  const plain = heldAskFact({ id: 'held-1', command: 'git push --force origin main', cwd: '/work' })
  assert.equal(Object.hasOwn(plain, 'masked'), false)
  // the same for a file, for where it is done, and for a press on a page; "no" needs nothing read
  for (const [own, parts, item] of [
    ['identity', { text: '견적/sk-telecom-2026.csv' }, { command: 'delete file 견적/sk-telecom-2026.csv', cwd: '/work', identity: 'i', shown: { kind: 'delete', path: '견적/sk-telecom-2026.csv' } }],
    ['identity', { cwd: '/work/sk-telecom-2026' }, { command: 'delete file a.csv', cwd: '/work/sk-telecom-2026', identity: 'i', shown: { kind: 'delete', path: 'a.csv' } }],
    ['identity', { detail: '-password=hunter2hunter2\n+password=' }, { command: 'overwrite file a.env', cwd: '/work', identity: 'i', shown: { kind: 'overwrite', path: 'a.env', diff: '-password=hunter2hunter2\n+password=', truncated: false } }],
    ['page', { text: 'sk-telecom-2026 삭제' }, { command: 'press "sk-telecom-2026 삭제" on shop.test', cwd: '/', identity: 'i' }],
  ]) {
    const s = ledger()
    const stop = async turnId => { s.broker.turnStarted({ conversationId: 'a', turnId }); await s.broker.check({ turnId, floor: ['unresolved_target'], own, ...item }); s.broker.turnEnded({ turnId }) }
    await stop('a1'); assert.equal((await s.broker.readReply({ conversationId: 'a', reply: '네', client: s.client, egress: s.egress })).approved, false, item.command)
    await stop('a2'); assert.deepEqual(s.broker.readAsk('a', s.broker.heldAsk('a').id), parts); assert.equal((await pressed(s, 'a', s.broker.heldAsk('a').id)).approved, true)
    s.broker.dropUnbound('a'); await stop('a3')
    assert.equal((await s.broker.readReply({ conversationId: 'a', reply: '거절', press: { askId: s.broker.heldAsk('a').id, decision: 'decline' } })).declined, true)
  }
})

test('a file whose line ends all change: the question shows the lines whose words change, and says the rest once', () => {
  const lines = ['품목,금액', ...Array.from({ length: 40 }, (_, i) => `부품 ${i + 1},${i + 1}000`), '설치비,1200000', '합계,2020000', ''], changed = lines.with(41, '설치비,1000000').with(42, '합계,1820000')
  const asked = (before, after) => heldAskFact({ id: 'held-1', command: 'x', cwd: '/work', own: 'identity', identity: 'i', shown: { kind: 'overwrite', path: '견적.csv', ...previewDiff('견적.csv', before, after, 200_000) } })
  const names = '--- a/견적.csv\n+++ b/견적.csv', toMac = '줄바꿈이 Windows 방식(CRLF)에서 Mac 방식(LF)으로 바뀝니다', said = asked(lines.join('\r\n'), changed.join('\n'))
  assert.equal(said.detail, `${toMac}\n${names}\n@@ -39,6 +39,6 @@\n 부품 38,38000\n 부품 39,39000\n 부품 40,40000\n-설치비,1200000\n-합계,2020000\n+설치비,1000000\n+합계,1820000\n `)
  assert.deepEqual([said.whole, said.masked], [true, undefined])
  // Nothing but the line ends: it says so, and shows no line as if it were another one.
  assert.equal(asked(lines.join('\r\n'), lines.join('\n')).detail, `${toMac}\n글자는 바뀌지 않습니다`)
  // A file that was not there, or was empty, has no line that stays.
  assert.equal(asked('', '가\r\n나\r\n').detail, `줄바꿈이 Windows 방식(CRLF)으로 바뀝니다\n${names}\n@@ -1,1 +1,3 @@\n+가\n+나\n `)
})

test('a Korean name as a Mac keeps it, or a file with the line ends of Windows, is not masked: a yes to it counts at once', async () => {
  const name = '견적/바다산업 견적.csv', apart = name.normalize('NFD'); assert.notEqual(apart, name)
  const rows = end => [' 품목,단가', '-납기,3주', '+납기,2주'].map(row => row + end).join('\n') + '\n ', all = (before, after) => `-품목,단가${before}\n-납기,3주${before}\n+품목,단가${after}\n+납기,2주${after}\n `
  const head = `--- a/${name}\n+++ b/${name}\n@@ -1,3 +1,3 @@\n`
  const file = (path, diff) => ({ command: `x file ${path}`, cwd: '/work', own: 'identity', identity: 'i', shown: diff === undefined ? { kind: 'delete', path } : { kind: 'overwrite', path, diff, truncated: false } })
  for (const [item, text, detail] of [
    [{ command: `rm "${apart}"`, cwd: '/work'.normalize('NFD') }, `rm "${name}"`], [file(apart), name], [{ command: `press "${'구매 확정'.normalize('NFD')}" on shop.test`, cwd: '/', own: 'page' }, '구매 확정'],
    [file(name, head + rows('\r')), name, head + rows('')], [file(apart, head.normalize('NFD') + rows('')), name, head + rows('')],
    // How lines end is said once, when that itself changes, and not at each line.
    [file(name, head + all('\r', '')), name, `줄바꿈이 Windows 방식(CRLF)에서 Mac 방식(LF)으로 바뀝니다\n${head}${rows('')}`], [file(name, head + all('', '\r')), name, `줄바꿈이 Mac 방식(LF)에서 Windows 방식(CRLF)으로 바뀝니다\n${head}${rows('')}`],
    [file(name, `${head}-가\n+가\r\n+나\r\n+`), name, `줄바꿈이 Windows 방식(CRLF)으로 바뀝니다\n${head.replace('1,3', '1,1')} 가\n+나\n+`], [file(name, `${head}-가\r\n-\n+나`), name, `${head}-가\n-\n+나`],
  ]) {
    const fact = heldAskFact({ id: 'held-1', ...item })
    assert.deepEqual([fact.text, fact.detail, fact.masked, fact.whole], [text, detail, undefined, true], item.command)
    const s = ledger()
    s.broker.turnStarted({ conversationId: 'a', turnId: 'a1' }); await s.broker.check({ turnId: 'a1', floor: ['unresolved_target'], identity: 'i', ...item }); s.broker.turnEnded({ turnId: 'a1' })
    assert.equal(s.broker.heldAsk('a').unread, undefined, item.command); assert.equal((await pressed(s, 'a', s.broker.heldAsk('a').id)).approved, true, item.command)
  }
  // What masking or a character nobody sees did change is still read first, and still written out.
  for (const [item, words] of [
    [{ command: `rm "${apart}/sk-telecom-2026"`, cwd: '/work' }, { text: `rm "${apart}/sk-telecom-2026"` }], [{ command: 'rm a\r\nrm b', cwd: '/work' }, { text: 'rm a\\u000d\nrm b' }], [{ command: 'ls \u001b[8mrm -rf a\u001b[0m', cwd: '/work' }, { text: 'ls \\u001b[8mrm -rf a\\u001b[0m' }],
    [file(name, '-password=hunter2hunter2\r\n+password=\r\n '), { detail: '-password=hunter2hunter2\n+password=\n ' }],
    [file(name, ' 가\r\n-나\n-다\r\n+나\r\n+다\r\n '), { detail: ' 가\\u000d\n-나\n-다\\u000d\n+나\\u000d\n+다\\u000d\n ' }], // line ends of both kinds: each as it is
  ]) { assert.equal(heldAskFact({ id: 'held-1', ...item }).masked, true, item.command); assert.deepEqual(heldAskVeryWords(item), words) }
  for (const [diff, detail] of [['-가\r나\r\n+가\r다\r\n ', '-가\\u000d나\n+가\\u000d다\n '], ['-가\n+가\r', '-가\n+가\\u000d']]) assert.equal(heldAskFact({ id: 'held-1', ...file(name, diff) }).detail, detail, 'a return that ends no line is written out')
})

test('the very words are handed out only on request and stay out of events and snapshots; a press before that is refused and settles nothing', async t => {
  const s = desk(t), command = 'git push --force origin sk-telecom-2026'
  const one = await s.chat.send({ message: '올려 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
  await s.tool(one, COMMAND_TOOL_NAME, { command }); await s.end(one)
  const held = s.heldOf(one), press = { askId: held.askId, decision: 'accept' }, before = s.started.length
  const ids = { conversationId: one.conversationId, runId: one.runId, approvalId: held.askId }
  const say = (requestId, more) => s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId, ...more })
  await assert.rejects(say('p1', { heldAnswer: press }), e => e.code === 'APPROVAL_TEXT_UNREAD')
  assert.deepEqual([s.started.length, s.heldOf(one).state, s.spawned], [before, 'waiting', []])
  assert.throws(() => s.chat.approvalText({ ...ids, approvalId: `held-${'0'.repeat(32)}` }), e => e.code === 'STALE_APPROVAL')
  assert.deepEqual(s.chat.approvalText(ids), { protocolVersion: 1, ...ids, text: command })
  assert.doesNotMatch(JSON.stringify([s.events, s.chat.snapshot(one.conversationId).runs.map(r => r.heldAsk)]), /telecom/)
  const two = await say('p2', { heldAnswer: press })
  assert.equal((await s.tool(two, COMMAND_TOOL_NAME, { command })).status, 'ran'); assert.deepEqual(s.spawned, [command])
  await s.end(two); assert.throws(() => s.chat.approvalText(ids), e => e.code === 'STALE_APPROVAL', 'answered: nothing more to read')
  // nothing is masked: there is nothing to hand out
  const three = await s.chat.send({ message: '다시', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r3' }, { ownWords: true })
  await s.tool(three, COMMAND_TOOL_NAME, { command: RM }); await s.end(three)
  assert.throws(() => s.chat.approvalText({ ...ids, runId: three.runId, approvalId: s.heldOf(three).askId }), e => e.code === 'STALE_APPROVAL')
})

test('a question too long to be shown whole is allowed neither by a press nor by words, and the Agent is told to ask in smaller parts', async t => {
  const line = '한 줄 '.repeat(8), long = Array.from({ length: 1200 }, (_, i) => `${i} ${line}`).join('\n') + '\n'
  // the ledger: "네" that reads as a yes
  const s = ledger(), item = { cwd: '/work', command: 'overwrite file a.md', floor: ['unresolved_target'], identity: 'i', shown: { kind: 'overwrite', path: 'a.md', diff: long.slice(0, 6000), truncated: true } }
  const stop = async turnId => { s.broker.turnStarted({ conversationId: 'a', turnId }); const out = await s.broker.check({ turnId, ...item }); s.broker.turnEnded({ turnId }); return JSON.parse(out.note).egdesk_command_gate }
  const told = await stop('a1')
  assert.deepEqual([told.status, told.too_long_to_allow, told.retry], ['needs_person', true, 'in_smaller_parts'])
  const said = await s.broker.readReply({ conversationId: 'a', reply: '네', client: s.client, egress: s.egress })
  assert.deepEqual([said.approved, said.unseen], [false, true])
  await stop('a2'); assert.equal((await pressed(s, 'a', s.broker.heldAsk('a').id)).approved, false)
  await stop('a3'); assert.equal((await s.broker.readReply({ conversationId: 'a', reply: '거절', press: { askId: s.broker.heldAsk('a').id, decision: 'decline' } })).declined, true, 'no is always heard')
  s.broker.turnStarted({ conversationId: 'a', turnId: 'a4' }); assert.equal(status(await s.broker.check({ turnId: 'a4', ...item })), 'needs_person')
  // a command longer than the screen holds, or done in a folder whose path is: the same; one that fits is asked as before
  const q = ledger(), asks = async (cid, more) => { q.broker.turnStarted({ conversationId: cid, turnId: cid }); const out = JSON.parse((await q.broker.check({ turnId: cid, cwd: '/work', floor: ['unresolved_target'], command: RM, ...more })).note).egdesk_command_gate; q.broker.turnEnded({ turnId: cid }); return [out.retry, (await q.broker.readReply({ conversationId: cid, reply: '네', client: q.client, egress: q.egress })).approved] }
  assert.deepEqual(await asks('c1', { cwd: `/work/${'가'.repeat(2100)}` }), ['in_smaller_parts', false]); assert.deepEqual(await asks('c2', {}), ['same_command_after_yes', true])
  // the bridge: the press is refused before anything is stored or sent, and the question goes on waiting
  const d = desk(t); fs.writeFileSync(path.join(d.project, 'note.md'), long)
  const one = await d.chat.send({ message: '새로 써 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: d.project })
  await d.tool(one, FILE_TOOL_NAMES.edit, { path: 'note.md', mode: 'write', content: '끝\n' }); await d.end(one)
  const held = d.heldOf(one), before = d.started.length; assert.equal(held.whole, false)
  await assert.rejects(d.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r2', heldAnswer: { askId: held.askId, decision: 'accept' } }), e => e.code === 'APPROVAL_NOT_WHOLE')
  assert.deepEqual([d.started.length, d.heldOf(one).state], [before, 'waiting'])
})

test('in a Board room too a press waits for the very words', async t => {
  const s = desk(t, { profiles: { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) } })
  const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }]
  const say = (message, requestId, more = {}) => s.chat.sendBoard({ clientThreadId: 'room', members, leadProfileId: 'sol', cwd: s.project, requestId, message, ...more })
  const [run] = (await say('올려 줘', 'b1')).recipients
  await s.tool(run, COMMAND_TOOL_NAME, { command: 'git push --force origin sk-telecom-2026' }); await s.end(run)
  const heldAnswer = { askId: s.heldOf(run).askId, decision: 'accept' }
  await assert.rejects(say('이번만 허용', 'b2', { heldAnswer }), e => e.code === 'APPROVAL_TEXT_UNREAD')
  s.chat.approvalText({ conversationId: run.conversationId, runId: run.runId, approvalId: heldAnswer.askId })
  assert.equal((await say('이번만 허용', 'b3', { heldAnswer })).recipients[0].status, 'started')
})

test('a file saved again after the question is asked about again, with what would be lost now; nothing is written over it or deleted', async t => {
  const note = 'note.md'
  for (const change of [{ path: note, mode: 'write', content: '하나\n셋\n' }, { path: note, mode: 'delete' }]) {
    const s = desk(t), file = path.join(s.project, note)
    const one = await s.chat.send({ message: '메모 정리해 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
    assert.equal((await s.tool(one, FILE_TOOL_NAMES.edit, change)).status, 'needs_person'); await s.end(one)
    fs.writeFileSync(file, '하나\n둘\n대표님이 적은 줄\n')
    const two = await s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r2', heldAnswer: { askId: s.heldOf(one).askId, decision: 'accept' } })
    const again = await s.tool(two, FILE_TOOL_NAMES.edit, change)
    assert.deepEqual([again.status, again.written], ['needs_person', false], change.mode); assert.equal(fs.readFileSync(file, 'utf8'), '하나\n둘\n대표님이 적은 줄\n'); await s.end(two)
    const held = s.heldOf(two); assert.notEqual(held.askId, s.heldOf(one).askId)
    if (change.mode === 'write') assert.match(held.detail, /-대표님이 적은 줄/, 'the new difference is what is asked about')
    const three = await s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r3', heldAnswer: { askId: held.askId, decision: 'accept' } })
    assert.equal((await s.tool(three, FILE_TOOL_NAMES.edit, change)).status, 'edited')
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, change.content ?? null)
  }
})

test('an old Korean file (CP949) saved again after the question is another file too, although its letters read the same broken way', async t => {
  // "매출" and "매입" in CP949: read as UTF-8 both become the same four broken letters
  const sales = Buffer.from([0xb8, 0xc5, 0xc3, 0xe2, 0x0a]), bought = Buffer.from([0xb8, 0xc5, 0xc0, 0xd4, 0x0a])
  assert.equal(sales.toString('utf8'), bought.toString('utf8'))
  for (const change of [{ path: 'old.csv', mode: 'write', content: '합계\n' }, { path: 'old.csv', mode: 'delete' }]) {
    const s = desk(t), file = path.join(s.project, 'old.csv'); fs.writeFileSync(file, sales)
    const one = await s.chat.send({ message: '정리해 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
    assert.equal((await s.tool(one, FILE_TOOL_NAMES.edit, change)).status, 'needs_person'); await s.end(one)
    fs.writeFileSync(file, bought)
    const two = await s.chat.send({ message: '이번만 허용', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r2', heldAnswer: { askId: s.heldOf(one).askId, decision: 'accept' } })
    const again = await s.tool(two, FILE_TOOL_NAMES.edit, change)
    assert.deepEqual([again.status, again.written], ['needs_person', false], change.mode); assert.deepEqual(fs.readFileSync(file), bought, change.mode)
  }
})

test('what was allowed says what came of it: done, not done, or not known', async t => {
  const s = desk(t), room = { clientThreadId: 'room-1' }, held = new Map()
  let n = 0
  const stop = async (tool, args) => { const run = await s.chat.send({ message: `부탁 ${++n}`, ...room, ...(held.cid ? { conversationId: held.cid } : { cwd: s.project }), requestId: `q${n}` }, { ownWords: true }); held.cid = run.conversationId; assert.equal((await s.tool(run, tool, args)).status, 'needs_person'); await s.end(run); return run }
  const allow = asked => s.chat.send({ message: '이번만 허용', ...room, conversationId: held.cid, requestId: `a${++n}`, heldAnswer: { askId: s.heldOf(asked).askId, decision: 'accept' } })
  const states = asked => s.events.filter(e => e.event === 'heldAsk.changed' && e.runId === asked.runId).map(e => e.details.heldAsk.state)
  // the Agent does it: done, whatever the command answers
  let asked = await stop(COMMAND_TOOL_NAME, { command: RM }), run = await allow(asked)
  assert.equal(s.heldOf(asked).state, 'approved'); await s.tool(run, COMMAND_TOOL_NAME, { command: RM })
  assert.equal(s.heldOf(asked).state, 'done'); await s.end(run); assert.deepEqual(states(asked), ['waiting', 'approved', 'done'], 'and its turn ending changes nothing')
  // the Agent ends its turn without it
  asked = await stop(COMMAND_TOOL_NAME, { command: RM }); run = await allow(asked); await s.end(run, { say: '알겠습니다.' })
  assert.equal(s.heldOf(asked).state, 'unused')
  // the answer could not be begun
  asked = await stop(COMMAND_TOOL_NAME, { command: RM }); s.refuse.next = true; await assert.rejects(allow(asked)); assert.equal(s.heldOf(asked).state, 'unused')
  // a file
  asked = await stop(FILE_TOOL_NAMES.edit, { path: 'note.md', mode: 'delete' }); run = await allow(asked); await s.tool(run, FILE_TOOL_NAMES.edit, { path: 'note.md', mode: 'delete' })
  assert.equal(s.heldOf(asked).state, 'done'); await s.end(run)
  // it could not be started at all (its folder is gone, say): nothing was begun. Started, and nothing came back of how it ended: not known
  for (const [lose, state] of [[{ next: true }, 'unused'], [{ how: { lost: true } }, 'unknown']]) {
    Object.assign(s.lose, lose); asked = await stop(COMMAND_TOOL_NAME, { command: RM }); run = await allow(asked); await s.tool(run, COMMAND_TOOL_NAME, { command: RM })
    assert.equal(s.heldOf(asked).state, state); await s.end(run)
  }
  // begun and cut off: its time ran out, or something ended it
  for (const how of [{ slow: true }, { signal: 'SIGKILL' }]) {
    s.lose.how = how; asked = await stop(COMMAND_TOOL_NAME, { command: RM }); run = await allow(asked); await s.tool(run, COMMAND_TOOL_NAME, { command: RM, ...(how.slow ? { timeoutMs: 30 } : {}) })
    assert.equal(s.heldOf(asked).state, 'stopped', JSON.stringify(how)); await s.end(run)
  }
  // the person pressed stop while it ran
  s.lose.how = { slow: true }; asked = await stop(COMMAND_TOOL_NAME, { command: RM }); run = await allow(asked)
  const wait = () => new Promise(resolve => setTimeout(resolve, 5)), begun = s.spawned.length
  s.tool(run, COMMAND_TOOL_NAME, { command: RM }).catch(() => null) // its turn is over: the tool's answer goes to nobody
  while (s.spawned.length === begun) await wait()
  await s.chat.interrupt({ conversationId: run.conversationId, runId: run.runId }); await s.end(run, { status: 'interrupted', say: '' })
  for (let i = 0; i < 200 && s.heldOf(asked).state !== 'stopped'; i++) await wait()
  assert.deepEqual([s.heldOf(asked).state, states(asked).at(-1)], ['stopped', 'stopped'])
})

test('the ledger alone: what a tool never told is not known, and what it tells later counts', async () => {
  const s = ledger()
  await s.turn('a', 'a1', RM); await pressed(s, 'a', s.broker.heldAsk('a').id); s.broker.turnStarted({ conversationId: 'a', turnId: 'a2' })
  assert.equal((await s.check('a2', RM)).decision, 'allow'); s.broker.turnEnded({ turnId: 'a2' })
  assert.deepEqual(s.facts.at(-1), ['a', RM, 'unknown'])
  s.broker.came({ turnId: 'a2', cwd: '/work', command: RM, outcome: 'done' }); assert.deepEqual(s.facts.at(-1), ['a', RM, 'done'])
  s.broker.came({ turnId: 'a2', cwd: '/work', command: RM, outcome: 'unused' }); assert.deepEqual(s.facts.at(-1), ['a', RM, 'done'], 'told once')
  s.broker.came({ turnId: 'a1', cwd: '/work', command: PUSH, outcome: 'done' }); assert.deepEqual(s.facts.at(-1), ['a', RM, 'done'], 'nobody allowed that one')
})

test('a question goes on waiting on its own run however much is done in other conversations, and its answer is shown there', async t => {
  const s = desk(t)
  const one = await s.chat.send({ message: '올려 줘', clientThreadId: 'room-1', requestId: 'r1', cwd: s.project })
  await s.tool(one, COMMAND_TOOL_NAME, { command: RM }); await s.end(one)
  const askId = s.heldOf(one).askId
  const others = async from => { for (let i = from; i < from + 40; i++) { const run = await s.chat.send({ message: `일 ${i}`, clientThreadId: `other-${i % 3}`, requestId: `o${i}`, cwd: s.project, ...(others[i % 3] ? { conversationId: others[i % 3] } : {}) }); others[i % 3] = run.conversationId; await s.end(run, { say: '끝냈습니다.' }) } }
  await others(0)
  assert.equal(s.heldOf(one)?.state, 'waiting')
  await s.chat.send({ message: '거절', conversationId: one.conversationId, clientThreadId: 'room-1', requestId: 'r2', heldAnswer: { askId, decision: 'decline' } })
  assert.deepEqual(s.events.filter(e => e.event === 'heldAsk.changed').map(e => [e.runId, e.details.heldAsk.state]), [[one.runId, 'waiting'], [one.runId, 'declined']])
  await others(40); assert.equal(s.chat.runs.has(`${one.conversationId}/${one.runId}`), false, 'answered, it goes like any other')
})
