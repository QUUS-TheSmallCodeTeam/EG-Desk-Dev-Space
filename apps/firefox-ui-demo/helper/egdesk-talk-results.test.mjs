// Round n (talkfacts, flag EGDESK_TALK_RESULTS_TO_ENGINE): each turn tells the engine the talk receipts the person saw in the conversation's last 3 turns.
// Fake engine only. Off: no reader, and the engine's requests are byte for byte the requests without the block.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { TALK_NOTE_KEY } from './egdesk-talk-note.mjs'
import { TALK_RESULT_KINDS, TALK_RESULTS_CHARS, TALK_RESULTS_FLAG, TALK_RESULTS_HEAD, TALK_RESULTS_KEY, TALK_RESULTS_LINE_CHARS, TALK_RESULTS_MAX_LINES, TALK_RESULTS_TAIL, TALK_RESULTS_TURNS, createTalkResults, receiptLine, talkResultFacts, talkResultsBlock, talkResultsOn } from './egdesk-talk-results.mjs'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = '2ccedf6e'
const ON = { [TALK_RESULTS_FLAG]: 'on' }
const ALL = { membership: true, bind: true, procedure: true, settings: true, membrain: true }
const REMOVED = '카드 Codex 149를 물류 Board에서 뺐어요'
const T = Date.UTC(2026, 11, 1, 15, 0, 0)
const iso = ms => new Date(ms).toISOString()

test('the flag: only the exact value on; the key is a plain context key', () => {
  assert.equal(TALK_RESULTS_FLAG, 'EGDESK_TALK_RESULTS_TO_ENGINE'); assert.equal(TALK_RESULTS_KEY, 'egdesk_talk_results'); assert.equal(TALK_RESULTS_TURNS, 3)
  assert.match(TALK_RESULTS_KEY, /^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  assert.equal(talkResultsOn({}), false); assert.equal(talkResultsOn({ [TALK_RESULTS_FLAG]: '1' }), false); assert.equal(talkResultsOn({ [TALK_RESULTS_FLAG]: 'off' }), false); assert.equal(talkResultsOn(ON), true)
  for (const text of [TALK_RESULTS_HEAD, TALK_RESULTS_TAIL]) { assert.doesNotMatch(text, /\u2014/); assert.doesNotMatch(text, /[\uAC00-\uD7A3]/) }
})

test('builder: off gives null whatever the facts; on gives the receipt words with state and time; nothing to say gives null', () => {
  const facts = talkResultFacts({ rows: [{ kind: 'chat.card.board.talk', ts: T, action: 'remove', text: REMOVED }], shown: ALL })
  assert.deepEqual(facts, [{ flow: 'membership', text: REMOVED, state: 'done', ts: T }])
  assert.equal(talkResultsBlock({ env: {}, facts }), null); assert.equal(talkResultsBlock({ env: { [TALK_RESULTS_FLAG]: 'true' }, facts }), null)
  assert.equal(talkResultsBlock({ env: ON, facts: [] }), null)
  assert.equal(talkResultsBlock({ env: ON, facts }), [TALK_RESULTS_HEAD, `- [${iso(T)}] done: ${REMOVED}`, TALK_RESULTS_TAIL].join('\n'))
})

test('builder: taken back state, order by time, flows that are off show nothing, only known record kinds', () => {
  const rows = [
    { kind: 'chat.card.board.talk', ts: T + 1, action: 'add', text: '카드 견적서를 물류 Board에 넣었어요' },
    { kind: 'chat.settings.talk', ts: T + 2, text: '이 대화는 더 꼼꼼하게 답해요' },
    { kind: 'chat.card.board.talk', ts: T + 3, action: 'undo', text: '카드 견적서를 되돌렸어요: Board 없음' },
    { kind: 'chat.card.board.talk', ts: T + 4, action: 'remove', text: REMOVED },
    { kind: 'chat.board.talk', ts: T + 5, action: 'bind', text: '이 대화를 영업 Board에 연결했어요' },
    { kind: 'chat.procedure.talk', ts: T + 6, text: '절차를 고쳤어요: 출고 점검' },
    { kind: 'chat.project.talk', ts: T + 7, text: '다른 프로젝트' }, { kind: 'message.accepted', ts: T + 8, text: '사람의 말' },
    { kind: 'chat.board.talk', ts: 0, action: 'bind', text: 'no time' }, { kind: 'chat.board.talk', ts: T + 9, action: 'bind', text: '' },
  ]
  const records = [
    { text: '기록을 되돌렸어요: 출고 마감', state: 'reverted', at: iso(T + 2) }, { text: '온톨로지에 기록했어요: 거래처', state: 'recorded', at: iso(T + 10) },
    { text: '온톨로지에 기록했어요: 오래된 것', state: 'recorded', at: iso(T - 5000) }, { text: '시간 없음', state: 'recorded' },
  ]
  const facts = talkResultFacts({ rows, records, fromTs: T, shown: ALL })
  assert.deepEqual(facts.map(f => [f.flow, f.state, f.ts - T]), [['membership', 'takenBack', 1], ['settings', 'done', 2], ['membrain', 'takenBack', 2], ['membership', 'done', 3], ['membership', 'done', 4], ['bind', 'done', 5], ['procedure', 'done', 6], ['membrain', 'done', 10]])
  const block = talkResultsBlock({ env: ON, facts })
  assert.ok(block.includes(`- [${iso(T + 1)}] taken back: 카드 견적서를 물류 Board에 넣었어요`)); assert.ok(block.includes(`- [${iso(T + 4)}] done: ${REMOVED}`))
  assert.ok(block.includes(`- [${iso(T + 2)}] taken back: 기록을 되돌렸어요: 출고 마감`)); assert.doesNotMatch(block, /다른 프로젝트|사람의 말|오래된 것|no time|시간 없음/)
  // an undo takes back only the receipt right before it in its own flow, and never another undo
  const twice = talkResultFacts({ rows: [{ kind: 'chat.board.talk', ts: T, action: 'bind', text: 'a' }, { kind: 'chat.card.board.talk', ts: T + 1, action: 'undo', text: 'b' }, { kind: 'chat.board.talk', ts: T + 2, action: 'undo', text: 'c' }, { kind: 'chat.board.talk', ts: T + 3, action: 'undo', text: 'd' }], shown: ALL })
  assert.deepEqual(twice.map(f => f.state), ['takenBack', 'done', 'done', 'done'])
  // a flow that is off showed the person nothing; MemBrain records need the window's start
  assert.deepEqual(talkResultFacts({ rows, records, fromTs: T, shown: { bind: true } }).map(f => f.flow), ['bind'])
  assert.deepEqual(talkResultFacts({ rows, records, fromTs: T, shown: {} }), [])
  assert.deepEqual(talkResultFacts({ rows: [], records, fromTs: null, shown: ALL }), [])
})

test('builder: one line per receipt, clipped; at most the newest lines within the size cap', () => {
  assert.equal(receiptLine('가\n나\t\u0000다  라\u2028마'), '가 나 다 라 마'); assert.equal(receiptLine(null), '')
  assert.equal(Array.from(receiptLine('가'.repeat(500))).length, TALK_RESULTS_LINE_CHARS)
  const many = Array.from({ length: 30 }, (_, i) => ({ flow: 'settings', text: `줄 ${i}`, state: 'done', ts: T + i }))
  const lines = talkResultsBlock({ env: ON, facts: many }).split('\n').slice(1, -1)
  assert.equal(lines.length, TALK_RESULTS_MAX_LINES); assert.ok(lines[0].endsWith('줄 18')); assert.ok(lines.at(-1).endsWith('줄 29'))
  const long = Array.from({ length: 30 }, (_, i) => ({ flow: 'settings', text: receiptLine(`${i} ${'긴'.repeat(400)}`), state: 'done', ts: T + i }))
  const capped = talkResultsBlock({ env: ON, facts: long })
  assert.ok(capped.length <= TALK_RESULTS_CHARS, String(capped.length)); assert.ok(capped.startsWith(TALK_RESULTS_HEAD)); assert.ok(capped.endsWith(TALK_RESULTS_TAIL))
  const kept = capped.split('\n').slice(1, -1); assert.ok(kept.length >= 1 && kept.length < TALK_RESULTS_MAX_LINES); assert.ok(kept.at(-1).includes('done: 29 '))
  // facts that are not facts are left out
  assert.equal(talkResultsBlock({ env: ON, facts: [{ text: 'x', state: 'maybe', ts: T }, { text: '', state: 'done', ts: T }, { text: 'x', state: 'done', ts: NaN }, null] }), null)
})

function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-talk-results-')
  const store = openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return store
}
let n = 0
const say = (store, clientThreadId, ts) => { n += 1; store.acceptRequest({ clientThreadId, requestId: `req-${n}`, fingerprint: `f-${n}`, ts, localMessageId: `msg-${n}`, message: { id: `msg-${n}`, text: 'fixture', role: 'user' } }); return `req-${n}` }
const card = (store, clientThreadId, runId, action, text, ts) => store.recordCardBoardTalk({ clientThreadId, runId, answerId: `ans-${runId}`, action, cardId: 'card-1', boardId: action === 'add' ? 'board-1' : null, prevBoardId: action === 'add' ? null : 'board-1', cardTitle: 'Codex 149', text, ts })

test('store window: the receipts of the last 3 turns before the current message, read only; another conversation is never read', async t => {
  const store = storeFor(t)
  for (const id of ['dm1', 'dm2']) store.createConversation({ clientThreadId: id, title: 't', createdAt: 1 })
  assert.deepEqual(store.listTalkReceiptWindow('nowhere'), { fromTs: null, rows: [] })
  say(store, 'dm1', 100); card(store, 'dm1', 'r1', 'add', '카드 Codex 149를 물류 Board에 넣었어요', 101)
  say(store, 'dm1', 200); card(store, 'dm1', 'r2', 'undo', '카드 Codex 149를 되돌렸어요: Board 없음', 201)
  say(store, 'dm1', 300); store.recordBoardBindTalk({ clientThreadId: 'dm1', runId: 'r3', answerId: null, action: 'bind', boardId: 'board-2', prevBoardId: null, text: '이 대화를 영업 Board에 연결했어요', ts: 301 })
  say(store, 'dm2', 310); card(store, 'dm2', 'x1', 'add', '다른 대화의 영수증', 311)
  say(store, 'dm1', 400); card(store, 'dm1', 'r4', 'remove', REMOVED, 401)
  // the 5th message is the current turn: turns 2, 3 and 4 are its last 3 turns, turn 1 is outside
  const current = say(store, 'dm1', 500)
  const window = store.listTalkReceiptWindow('dm1', { turns: 3, requestId: current })
  assert.equal(window.fromTs, 200)
  assert.deepEqual(window.rows.map(r => [r.kind, r.runId, r.action, r.ts, r.text]), [['chat.card.board.talk', 'r2', 'undo', 201, '카드 Codex 149를 되돌렸어요: Board 없음'], ['chat.board.talk', 'r3', 'bind', 301, '이 대화를 영업 Board에 연결했어요'], ['chat.card.board.talk', 'r4', 'remove', 401, REMOVED]])
  assert.deepEqual(store.listTalkReceiptWindow('dm1', { turns: 1, requestId: current }).rows.map(r => r.runId), ['r4'])
  assert.deepEqual(store.listTalkReceiptWindow('dm1', { turns: 20, requestId: current }).rows.map(r => r.runId), ['r1', 'r2', 'r3', 'r4'])
  assert.deepEqual(store.listTalkReceiptWindow('dm2', { turns: 3 }).rows.map(r => r.text), ['다른 대화의 영수증'])
  // reading twice gives the same and leaves the records as they were
  assert.deepEqual(store.listTalkReceiptWindow('dm1', { turns: 3, requestId: current }), window); assert.equal(store.listCardBoardTalk('dm1').length, 3)

  // the reader the bridge gives the runtime: the flows that are on, MemBrain records by the conversation's id inside the window
  const asked = []
  const reader = on => createTalkResults({ enabled: () => on, store: () => store, shown: () => ALL, records: async id => { asked.push(id); return [{ text: '온톨로지에 기록했어요: 거래처', state: 'recorded', at: iso(350) }, { text: '온톨로지에 기록했어요: 예전', state: 'recorded', at: iso(150) }] } })
  assert.equal(await reader(false)({ clientThreadId: 'dm1', conversationId: 'c1', requestId: current }), null); assert.deepEqual(asked, [])
  const block = await reader(true)({ clientThreadId: 'dm1', conversationId: 'c1', requestId: current })
  assert.deepEqual(asked, ['c1'])
  assert.equal(block, [TALK_RESULTS_HEAD, `- [${iso(201)}] done: 카드 Codex 149를 되돌렸어요: Board 없음`, `- [${iso(301)}] done: 이 대화를 영업 Board에 연결했어요`, `- [${iso(350)}] done: 온톨로지에 기록했어요: 거래처`, `- [${iso(401)}] done: ${REMOVED}`, TALK_RESULTS_TAIL].join('\n'))
  assert.doesNotMatch(block, /다른 대화|예전|card-1|board-1|board-2|ans-r/)
  assert.equal(await reader(true)({ clientThreadId: 'dm2', conversationId: null }), [TALK_RESULTS_HEAD, `- [${iso(311)}] done: 다른 대화의 영수증`, TALK_RESULTS_TAIL].join('\n'))
  assert.equal(await reader(true)({ clientThreadId: 'nowhere' }), null); assert.equal(await reader(true)({}), null)
  // a store that fails or is missing never stops the turn
  assert.equal(await createTalkResults({ enabled: () => true, store: () => { throw new Error('closed') } })({ clientThreadId: 'dm1' }), null)
  assert.equal(await createTalkResults({ enabled: () => true, store: () => null })({ clientThreadId: 'dm1' }), null)
})

const MESSAGE = '지금 이 대화방은 어떤 Board에 있어?'
async function turnStart({ talkResults, env = {} } = {}) {
  const names = [TALK_RESULTS_FLAG, 'EGDESK_BOARD_MEMBERSHIP_BY_TALK']
  const saved = Object.fromEntries(names.map(f => [f, process.env[f]]))
  for (const f of names) delete process.env[f]
  Object.assign(process.env, env)
  try {
    const calls = []
    const chat = new CodexChatRuntime({ decisionContext: { mode: () => 'on', configured: () => true }, // round o (fixready): the note needs a usable Decision model
     
      request: async (method, params) => { calls.push([method, params]); if (method === 'thread/start') return { thread: { id: 'conv-1' }, cwd: params.cwd }
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }; return {} },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:talkfacts', ...(talkResults === undefined ? {} : { talkResults }),
    })
    chat.setConnection(true)
    await chat.send({ message: MESSAGE, clientThreadId: 'ui', requestId: 'r1' })
    const starts = calls.filter(([m]) => m === 'turn/start').map(([, p]) => p)
    assert.equal(starts.length, 1)
    return { start: starts[0], calls }
  } finally { for (const f of names) { if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f] } }
}

test('turn: the block rides beside egdesk_talk_requests as its own item; without a reader (flag off) every request is byte for byte the same', async () => {
  const off = await turnStart()
  const offBytes = JSON.stringify(off.calls)
  assert.doesNotMatch(offBytes, /egdesk_talk_results|EG-Desk facts about this conversation/)
  // the environment flag alone changes nothing in the runtime (the bridge reads it), and a reader with nothing to say adds nothing
  assert.equal(JSON.stringify((await turnStart({ env: ON })).calls), offBytes)
  for (const reader of [null, 'text', async () => null, async () => '', async () => 7, async () => { throw new Error('no store') }]) assert.equal(JSON.stringify((await turnStart({ talkResults: reader })).calls), offBytes, String(reader))
  const block = talkResultsBlock({ env: ON, facts: [{ flow: 'membership', text: REMOVED, state: 'done', ts: T }] })
  const seen = []
  const on = await turnStart({ talkResults: async input => { seen.push(input); return block } })
  assert.deepEqual(seen.map(i => [i.clientThreadId, i.requestId]), [['ui', 'r1']])
  assert.deepEqual(on.start.additionalContext[TALK_RESULTS_KEY], { kind: 'application', value: block })
  assert.deepEqual(on.start.input, off.start.input, 'the person\'s message is untouched')
  const without = structuredClone(on.start); delete without.additionalContext[TALK_RESULTS_KEY]; if (!Object.keys(without.additionalContext).length) delete without.additionalContext
  assert.equal(JSON.stringify(without), JSON.stringify(off.start))
  assert.equal(JSON.stringify(on.calls.filter(([m]) => m !== 'turn/start')), JSON.stringify(off.calls.filter(([m]) => m !== 'turn/start')))
  // beside the requests note: two separate items, the note unchanged
  const noteOnly = await turnStart({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' } })
  const both = await turnStart({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' }, talkResults: async () => block })
  assert.deepEqual(Object.keys(both.start.additionalContext).filter(k => k.startsWith('egdesk_talk_')), [TALK_NOTE_KEY, TALK_RESULTS_KEY])
  assert.deepEqual(both.start.additionalContext[TALK_NOTE_KEY], noteOnly.start.additionalContext[TALK_NOTE_KEY]); assert.equal(both.start.additionalContext[TALK_RESULTS_KEY].value, block)
  // Claude: one EG-Desk context block before the message; off the content is the plain message
  assert.equal(claudeTurnContent(off.start), MESSAGE)
  assert.deepEqual(claudeTurnContent(on.start), [{ type: 'text', text: `[EG-Desk context: ${TALK_RESULTS_KEY}]\n${block}` }, { type: 'text', text: MESSAGE }])
})

test('wiring (static): the bridge reads the flag, gives the reader only while it is on and lists the capability; outside the added lines the files are the base', t => {
  const server = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')
  assert.match(server, /\.\.\.\(talkResultsOn\(\) \? \{ talkResults: input => talkResultsReader\(input\) \} : \{\}\),/)
  assert.match(server, /\.\.\.\(talkResultsOn\(\) \? \{ talkResultsToEngine: true \} : \{\}\),/)
  assert.match(server, /shown: \(\) => \(\{ membership: boardMembershipTalk !== null, bind: boardBindTalk !== null, procedure: procedureTalkOn\(\) && procedureTalk !== null, settings: chatSettingsTalk !== null, memo: memoByTalk !== null, membrain: membrainOntology !== null \}\)/)
  // Round n (Main): a checkout without the base commit (the gate's copy) skips the static comparison, as the other lanes' checks do
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: appDir, stdio: 'ignore' }) } catch { t.skip('base commit not in this checkout'); return }
  const base = file => execGitSyncCached(['show', `${BASE}:apps/firefox-ui-demo/${file}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  // narrowed range (the file moves with other lanes): from the talk requests note to the tool context, where the block is built and added
  const range = text => { const lines = text.split('\n'); const from = lines.findIndex(l => l.includes('// Round n (talknote): the engine is told')); const to = lines.findIndex((l, i) => i > from && l.includes('const toolContext = this.additionalToolContext(preparedProviders)')); assert.ok(from > 0 && to > from); return lines.slice(from, to + 1) }
  const mine = /talkResults|TALK_RESULTS|EGDESK_TALK_RESULTS_TO_ENGINE/
  const cur = range(readFileSync(path.join(appDir, 'helper/codex-chat-runtime.mjs'), 'utf8')), was = range(base('helper/codex-chat-runtime.mjs'))
  const added = ', ...(talkResults ? { [TALK_RESULTS_KEY]: talkResults } : {})'
  const otherProjectLines = new Set([
    "    // Design §4.3 (flag EGDESK_AGENT_PROJECTS): spoken-only lines from this Agent's other project rooms since the last message here. Off: nothing is read or added.",
    '    const otherProjectTalk = bounded ? null : this.recentOtherProjectTalk(context, body)',
    '      ...(otherProjectTalk ? { [AGENT_OTHER_PROJECT_TALK_KEY]: otherProjectTalk } : {}),',
  ])
  assert.equal(cur.filter(l => l.includes(added)).length, 1)
  for (const expectedLine of otherProjectLines) assert.equal(cur.filter(l => l === expectedLine).length, 1, expectedLine)
  assert.deepEqual(cur.map(l => l.replace(added, '').replace('usable: this.talkFlowsUsable(), ', '').replace("efforts: engine.id !== 'antigravity', ", '')
    .replace("...(untoldCommand ? { [APPROVAL_RESULT_KEY]: untoldCommand.join('\\n\\n') } : {}), ", '')).filter(l => !mine.test(l) && !otherProjectLines.has(l)), was, 'outside the added lines the range is the base') // 17e7bf583: a command that ran without an answer is told in the next turn; its key stands in the same line; 2f9f41039: EGDESK_AGENT_PROJECTS spoken-only other-project continuity lines
  assert.equal(was.some(l => mine.test(l)), false)
  const runtime = readFileSync(path.join(appDir, 'helper/codex-chat-runtime.mjs'), 'utf8')
  assert.match(runtime, /if \(!bounded && !context\.stateless && this\.talkResults\) \{/, 'nothing is read or awaited without a reader')
  assert.match(runtime, /this\.talkResults = typeof talkResults === 'function' \? talkResults : null/)
})

test('MemBrain receipts (static): the time of a record is given only when asked, so the screen\'s list is what it was', () => {
  const text = readFileSync(path.join(appDir, 'helper/egdesk-membrain-ontology.mjs'), 'utf8')
  assert.match(text, /async function receipts\(\{ conversationId, times = false \} = \{\}\) \{/)
  assert.match(text, /\.\.\.\(times === true \? \{ at: row\.at \?\? null \} : \{\}\) \}/)
  assert.equal(text.split('times === true').length, 2)
})

test('memo by talk (round p, TALKQA): the memo receipts are listed like the other talk receipts, with the receipt words only and the taken-back state; off shows nothing', async t => {
  assert.equal(TALK_RESULT_KINDS['chat.memo.talk'], 'memo')
  const store = storeFor(t)
  store.createConversation({ clientThreadId: 'dmm', title: 't', createdAt: 1 })
  say(store, 'dmm', 100)
  store.recordMemoTalk({ clientThreadId: 'dmm', runId: 'm1', answerId: 'ans-m1', action: 'create', memoId: 'memo-1', text: '메모로 남겼어요', ts: 101 })
  say(store, 'dmm', 200)
  store.recordMemoTalk({ clientThreadId: 'dmm', runId: 'm2', answerId: null, action: 'undo', memoId: 'memo-1', text: '메모를 지웠어요', ts: 201 })
  const current = say(store, 'dmm', 300)
  const window = store.listTalkReceiptWindow('dmm', { turns: 3, requestId: current })
  assert.deepEqual(window.rows.map(r => [r.kind, r.runId, r.action, r.text]), [['chat.memo.talk', 'm1', 'create', '메모로 남겼어요'], ['chat.memo.talk', 'm2', 'undo', '메모를 지웠어요']])
  assert.deepEqual(Object.keys(window.rows[0]).sort(), ['action', 'kind', 'runId', 'seq', 'text', 'ts'], 'no memo id, no memo text')
  const facts = talkResultFacts({ rows: window.rows, shown: { ...ALL, memo: true } })
  assert.deepEqual(facts.map(f => [f.flow, f.state, f.text]), [['memo', 'takenBack', '메모로 남겼어요'], ['memo', 'done', '메모를 지웠어요']])
  assert.deepEqual(talkResultFacts({ rows: window.rows, shown: { ...ALL, memo: false } }), [])
  assert.deepEqual(talkResultFacts({ rows: window.rows, shown: ALL }), [])
  assert.equal(talkResultsBlock({ env: {}, facts }), null)
  const reader = createTalkResults({ enabled: () => true, store: () => store, shown: () => ({ memo: true }) })
  const block = await reader({ clientThreadId: 'dmm', requestId: current })
  assert.ok(block.includes('taken back: 메모로 남겼어요') && block.includes('done: 메모를 지웠어요'))
  assert.equal(await createTalkResults({ enabled: () => false, store: () => store, shown: () => ({ memo: true }) })({ clientThreadId: 'dmm', requestId: current }), null)
})
