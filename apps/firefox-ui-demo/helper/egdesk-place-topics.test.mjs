import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { placeCandidates } from './egdesk-decision-candidates.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { handleDeskHttp } from './egdesk-desk-http.mjs'
import * as P from './egdesk-place-topics.mjs'
import * as Screen from '../overlay/resources/EGDeskPlaceTopics.sys.mjs'

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const T0 = Date.UTC(2026, 10, 30, 9)
const SEL = [
  { id: 'ontology:server', title: '회사 서버 · 현재 MacBook', timeSlice: 'present' },
  { id: 'ontology:rack', title: '계획 랙 서버', timeSlice: 'planned' },
  { id: 'place:it', title: 'A사 › 전산', timeSlice: 'present' },
  { id: 'selected:s1', title: 'snap', timeSlice: 'present' }, // L74: was ontology-snapshot:s1 (not a topic then); a non-topic stand-in keeps every old expectation as it was
  { id: 'ontology:server', title: 'dup', timeSlice: 'present' },
]

test('placeTopicPicks: only ontology: and ontology-snapshot: items, once each, slice kept, bad slice becomes unknown', () => {
  const picks = P.placeTopicPicks([...SEL, { id: 'ontology:x', timeSlice: 'weird' }, null, { id: 'ontology:' }])
  assert.deepEqual(picks.map(p => [p.id, p.timeSlice]), [['ontology:server', 'present'], ['ontology:rack', 'planned'], ['ontology:x', 'unknown']])
  assert.equal(picks[2].title, 'x')
  assert.deepEqual(P.placeTopicPicks([{ id: 'ontology-snapshot:' }, { id: 'place:it' }, { id: 'ontology-snapshot:a@b', title: '회사 서버 · 계획', timeSlice: 'planned' }]).map(p => [p.id, p.title, p.timeSlice]), [['ontology-snapshot:a@b', '회사 서버 · 계획', 'planned']])
  assert.deepEqual(P.placeTopicPicks(undefined), [])
})

test('mergeTopics: count and turns, a repeated turn id counts once, most recent first, bounded', () => {
  const picks = P.placeTopicPicks(SEL)
  let list = P.mergeTopics([], picks, { turnId: 't1', at: 10 })
  assert.deepEqual(list.map(t => [t.id, t.count]), [['ontology:rack', 1], ['ontology:server', 1]])
  list = P.mergeTopics(list, [picks[0]], { turnId: 't1', at: 11 })
  assert.equal(list.find(t => t.id === 'ontology:server').count, 1)
  list = P.mergeTopics(list, [picks[0]], { turnId: 't2', at: 20 })
  assert.deepEqual(list.map(t => t.id), ['ontology:server', 'ontology:rack'])
  const server = list[0]
  assert.deepEqual([server.count, server.firstAt, server.lastAt, server.turns.map(t => t.turnId)], [2, 10, 20, ['t1', 't2']])
  for (let i = 0; i < 10; i++) list = P.mergeTopics(list, [picks[0]], { turnId: `n${i}`, at: 30 + i })
  assert.equal(list[0].turns.length, P.PLACE_TOPIC_TURNS_KEPT)
  const many = P.mergeTopics([], Array.from({ length: 50 }, (_, i) => ({ id: `ontology:c${i}`, title: `c${i}`, timeSlice: 'present' })), { turnId: 'big', at: 1, limit: 30 })
  assert.equal(many.length, 30)
  assert.deepEqual(P.mergeTopics([], picks, { turnId: '', at: 1 }), [])
})

test('normalizeTopics drops broken entries, never throws', () => {
  assert.deepEqual(P.normalizeTopics('{nope'), [])
  assert.deepEqual(P.normalizeTopics(null), [])
  assert.deepEqual(P.normalizeTopics({ topics: [1, { id: 'doc:x' }, { id: 'ontology:ok', count: -3, turns: [{ turnId: 'a', at: 1 }, { at: 2 }] }] }).map(t => [t.id, t.count, t.turns.length]), [['ontology:ok', 1, 1]])
})

test('labels: title and time slice, summary line', () => {
  const list = P.mergeTopics([], P.placeTopicPicks(SEL), { turnId: 't', at: 1 })
  assert.equal(P.topicLabel({ title: '회사 서버', timeSlice: 'present' }), '회사 서버 · 현재')
  assert.equal(P.topicSummaryLine(list), '이 장소의 주제: 계획 랙 서버 (계획), 회사 서버 · 현재 MacBook (현재)')
  assert.equal(P.topicSummaryLine([]), '')
  assert.equal(P.conceptIdOfTopic({ id: 'ontology:server' }), 'server')
})

test('screen words equal helper words; the screen flag reads only the bridge capability', () => {
  assert.deepEqual(Screen.PLACE_TOPIC_TEXT.slices, P.PLACE_TOPIC_TEXT.slices)
  assert.equal(Screen.PLACE_TOPIC_TEXT.groupLabel, P.PLACE_TOPIC_TEXT.groupLabel)
  assert.equal(Screen.PLACE_TOPIC_TEXT.chipHint, P.PLACE_TOPIC_TEXT.chipHint)
  assert.equal(Screen.PLACE_TOPIC_SHOWN, P.PLACE_TOPIC_SHOWN)
  for (const state of [null, {}, { capabilities: {} }, { capabilities: { placeTopics: 'on' } }]) assert.equal(Screen.placeTopicsEnabled(state), false)
  assert.equal(Screen.placeTopicsEnabled({ capabilities: { placeTopics: true } }), true)
  assert.deepEqual(Screen.topicChips([{ id: 'ontology:server', title: '서버', timeSlice: 'planned' }, { id: 'doc:x', title: 'n' }, {}]).map(c => [c.conceptId, c.label]), [['server', '계획']])
  assert.equal(Screen.topicChips(Array.from({ length: 9 }, (_, i) => ({ id: `ontology:c${i}` }))).length, 4)
})

function fixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-place-topics-test-')
  const stores = []
  t.after(() => { for (const s of stores) s.close(); assert.equal(realpathSync.native(dataDir), dataDir); rmSync(dataDir, { recursive: true, force: true }) })
  const open = () => { const s = openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 }); stores.push(s); return s }
  return { open }
}
const boardBody = title => ({ version: 1, savedAt: T0, agenda: { id: 'it', title, memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] })

test('store: topics live in store_meta, no Board revision, no version change, survive reopen', t => {
  const { open } = fixture(t)
  const store = open()
  store.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
  const before = { board: store.board('it'), revisions: store.boardRevisions('it'), boards: store.listBoards(), current: store.current() }
  assert.deepEqual(store.placeTopics('it'), [])
  const list = store.recordPlaceTopics('it', P.placeTopicPicks(SEL), { turnId: 't1', at: T0 })
  assert.equal(list.length, 2)
  store.recordPlaceTopics('it', P.placeTopicPicks(SEL).slice(0, 1), { turnId: 't2', at: T0 + 5 })
  assert.deepEqual({ board: store.board('it'), revisions: store.boardRevisions('it'), boards: store.listBoards(), current: store.current() }, before)
  assert.equal(store.placeTopics('it')[0].count, 2)
  assert.throws(() => store.recordPlaceTopics('missing', P.placeTopicPicks(SEL), { turnId: 't', at: 1 }), { code: 'BOARD_NOT_FOUND' })
  assert.deepEqual(store.placeTopics('nothing-here'), [])
  store.close()
  const again = open()
  assert.deepEqual(again.placeTopics('it').map(x => [x.id, x.count]), [['ontology:server', 2], ['ontology:rack', 1]])
})

async function http(store, flag, url) {
  const req = Readable.from([]); req.method = 'GET'; req.url = url; req.headers = { host: '127.0.0.1:39218' }; req.socket = { remoteAddress: '127.0.0.1' }
  const sent = []
  await handleDeskHttp(req, new URL(url, 'http://127.0.0.1:39218'), { store, placeTopics: flag, send: (status, data) => sent.push({ status, data }) })
  return sent[0]
}

test('HTTP route: 404 route while the flag is off, topics while on, unknown Board 404', async t => {
  const { open } = fixture(t)
  const store = open()
  store.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
  store.recordPlaceTopics('it', P.placeTopicPicks(SEL), { turnId: 't1', at: T0 })
  for (const off of [undefined, false, () => false, 'off']) assert.equal((await http(store, off, '/v1/boards/it/place-topics')).status, 404)
  assert.equal((await http(store, undefined, '/v1/boards/it/place-topics')).data.code, 'DESK_ROUTE_NOT_FOUND')
  const on = await http(store, () => true, '/v1/boards/it/place-topics')
  assert.equal(on.status, 200)
  assert.deepEqual(on.data.topics.map(x => x.id), ['ontology:rack', 'ontology:server'])
  assert.equal((await http(store, true, '/v1/boards/none/place-topics')).status, 404)
})

const BOARDS = {
  co: { id: 'co', title: 'A사', head: { body: { cards: [{ type: 'browser', title: '매출 표' }], memos: [] } } },
  it: { id: 'it', title: '전산', head: { body: { cards: [{ type: 'browser', title: '서버 현황' }], memos: [] } } },
  zz: { id: 'zz', title: '남', head: { body: { cards: [], memos: [] } } },
}
const source = (extra = {}) => ({
  visibleBoardsForAgent: () => ['co', 'it', 'zz'], board: id => BOARDS[id] ?? null,
  boardPath: id => id === 'it' ? [{ boardId: 'co', title: 'A사' }, { boardId: 'it', title: '전산' }] : [{ boardId: id, title: BOARDS[id].title }], ...extra })
const topicsOf = id => ({ it: P.mergeTopics([], P.placeTopicPicks(SEL), { turnId: 't', at: 5 }), co: P.mergeTopics([], [{ id: 'ontology:corp', title: '회사', timeSlice: 'present' }], { turnId: 't', at: 5 }), zz: P.mergeTopics([], [{ id: 'ontology:other', title: '남의 주제', timeSlice: 'present' }], { turnId: 't', at: 5 }) }[id] ?? [])

test('placeCandidates: the origin Board and visible Boards above it carry the topic line, others and flag off do not', () => {
  const on = placeCandidates({ placeSource: source(), profileId: 'a', originBoardId: 'it', topicsOf })
  const byId = Object.fromEntries(on.map(c => [c.id, c.summary]))
  assert.match(byId['place:it'], /^이번 장소 · 이 장소의 주제: 계획 랙 서버 \(계획\), 회사 서버 · 현재 MacBook \(현재\)$/) // round k (decision 3): no card names in the summary
  assert.match(byId['place:co'], /^이 장소의 주제: 회사 \(현재\)$/)
  assert.ok(!byId['place:zz'].includes('남의 주제'))
  const off = placeCandidates({ placeSource: source(), profileId: 'a', originBoardId: 'it' })
  assert.ok(off.every(c => !c.summary.includes('이 장소의 주제')))
  const strip = list => list.map(({ loadText, ...rest }) => rest)
  assert.deepEqual(strip(off), strip(placeCandidates({ placeSource: source(), profileId: 'a', originBoardId: 'it', topicsOf: null })))
  const broken = placeCandidates({ placeSource: source(), profileId: 'a', originBoardId: 'it', topicsOf: () => { throw new Error('x') } })
  assert.equal(broken.length, 3)
  assert.equal(placeCandidates({ placeSource: source(), profileId: 'a', originBoardId: null, topicsOf }).every(c => !c.summary.includes('이 장소의 주제')), true)
})

function rig({ topics = true, place = true, recorded = [], store = null } = {}) {
  const requests = []
  const client = { async decide(request) {
    requests.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = q.name === 'answer_type' || q.name === 'time_intent'
      ? { type: 'choice', choice: q.name === 'answer_type' ? 'answer' : 'present', confidence: 0.9, probabilities: [{ value: 'answer', probability: 0.9 }] }
      : { type: 'predicate', probability: 0.1 }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
  const src = store ?? source({ placeTopics: topicsOf, recordPlaceTopics: (...args) => { recorded.push(args) } })
  const setup = { client, mode: () => 'on', configured: () => true, budgetMs: 2000, collect: async () => [],
    placeContext: () => place, placeSource: () => src, ...(topics === null ? {} : { placeTopics: () => topics }) }
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, decisionContext: setup })
  // the activity row and its event are not under test here
  chat.put = () => {}; chat.emit = () => {}; chat.recordCalibration = () => {}
  return { chat, requests, recorded }
}
const catalog = request => request.input[1].content[0].text.split('\n').slice(1)
const ctx = { clientThreadId: 't1', profileRun: { binding: { profileId: 'a1' } } }

test('runtime: flag on, the model sees "이 장소의 주제" for the origin Board', async () => {
  const { chat, requests } = rig()
  await chat.prepareDecisionContext({ message: '서버 얘기', boardId: 'it' }, ctx)
  const lines = catalog(requests[0])
  assert.match(lines.find(l => l.includes('A사 › 전산')), /이번 장소 · 이 장소의 주제: 계획 랙 서버 \(계획\)/)
})

test('runtime: flag off or absent, the request is identical to the one without topics', async t => {
  const plain = rig({ topics: null }), off = rig({ topics: false }), on = rig()
  // Keep the remaining decision budget identical for all three requests.
  const clock = t.mock.method(performance, 'now', () => 0)
  await plain.chat.prepareDecisionContext({ message: '서버 얘기', boardId: 'it' }, ctx)
  await off.chat.prepareDecisionContext({ message: '서버 얘기', boardId: 'it' }, ctx)
  await on.chat.prepareDecisionContext({ message: '서버 얘기', boardId: 'it' }, ctx)
  clock.mock.restore()
  assert.deepEqual(off.requests, plain.requests)
  assert.notDeepEqual(on.requests, plain.requests)
  const out = await off.chat.prepareDecisionContext({ message: 'x', boardId: 'it' }, ctx)
  assert.equal(out.placeOrigin, undefined)
  assert.equal((await rig().chat.prepareDecisionContext({ message: 'x', boardId: 'it' }, ctx)).placeOrigin, 'it')
  assert.equal((await rig().chat.prepareDecisionContext({ message: 'x', placeBoardId: 'co', boardId: 'it' }, ctx)).placeOrigin, 'co')
  assert.equal((await rig().chat.prepareDecisionContext({ message: 'x' }, ctx)).placeOrigin, undefined)
})

const readyResult = selected => ({ status: 'ready', selected, extraContext: {}, receipt: null })
const fakeRun = () => ({ runId: 'turn-9', answerId: 'a9', status: 'completed', requestId: 'r9' })

test('runtime: a completed turn records the ontology items the model attached to the origin Board', () => {
  const { chat, recorded } = rig()
  const run = fakeRun()
  chat.noteDecisionContext(run, { mode: 'on', result: readyResult(SEL), placeOrigin: 'it' })
  assert.deepEqual(recorded, [], 'nothing is written before the turn ends')
  chat.recordPlaceTopics(run)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0][0], 'it')
  assert.deepEqual(recorded[0][1].map(p => p.id), ['ontology:server', 'ontology:rack'])
  assert.equal(recorded[0][2].turnId, 'turn-9')
  chat.recordPlaceTopics(run)
  assert.equal(recorded.length, 1, 'once per turn')
})

test('runtime: failed/interrupted turn, advisory, no origin, no ontology items, flag off: nothing recorded', () => {
  for (const [label, setup] of [
    ['failed', run => { run.status = 'failed' }], ['interrupted', run => { run.status = 'interrupted' }],
  ]) {
    const { chat, recorded } = rig(); const run = fakeRun()
    chat.noteDecisionContext(run, { mode: 'on', result: readyResult(SEL), placeOrigin: 'it' }); setup(run); chat.recordPlaceTopics(run)
    assert.equal(recorded.length, 0, label)
  }
  const a = rig(); const advisory = fakeRun()
  a.chat.noteDecisionContext(advisory, { mode: 'advisory', result: readyResult(SEL), placeOrigin: 'it' }); a.chat.recordPlaceTopics(advisory)
  const b = rig(); const noOrigin = fakeRun()
  b.chat.noteDecisionContext(noOrigin, { mode: 'on', result: readyResult(SEL) }); b.chat.recordPlaceTopics(noOrigin)
  const c = rig(); const none = fakeRun()
  c.chat.noteDecisionContext(none, { mode: 'on', result: readyResult([{ id: 'place:it', title: 'x', timeSlice: 'present' }]), placeOrigin: 'it' }); c.chat.recordPlaceTopics(none)
  const d = rig({ topics: false }); const off = fakeRun()
  d.chat.noteDecisionContext(off, { mode: 'on', result: readyResult(SEL), placeOrigin: 'it' }); d.chat.recordPlaceTopics(off)
  const e = rig({ topics: null }); const absent = fakeRun()
  e.chat.noteDecisionContext(absent, { mode: 'on', result: readyResult(SEL), placeOrigin: 'it' }); e.chat.recordPlaceTopics(absent)
  for (const x of [a, b, c, d, e]) assert.equal(x.recorded.length, 0)
})

test('runtime: a throwing store never breaks the turn path', () => {
  const { chat } = rig({ store: source({ placeTopics: topicsOf, recordPlaceTopics() { throw new Error('disk') } }) })
  const run = fakeRun()
  chat.noteDecisionContext(run, { mode: 'on', result: readyResult(SEL), placeOrigin: 'it' })
  assert.doesNotThrow(() => chat.recordPlaceTopics(run))
})

test('bridge wiring: flag read once per place, listed as capability and in the real-engine check', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /placeTopics: \(\) => process\.env\.EGDESK_PLACE_TOPICS === 'on'/)
  assert.match(bridge, /\.\.\.\(process\.env\.EGDESK_PLACE_TOPICS === 'on' \? \{ placeTopics: true \} : \{\}\)/)
  assert.match(readFileSync(new URL('./egdesk-desk-http.mjs', import.meta.url), 'utf8'), /placeTopics = \(\) => process\.env\.EGDESK_PLACE_TOPICS === 'on' \} = \{\}\) \{/)
  const runtime = readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
  assert.match(runtime, /this\.startTurnMemoryWrite\(run\)[^\n]*\n\s*this\.recordPlaceTopics\(run\)/)
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /if \(state\.codex\?\.placeTopicsUi === true\) syncBoardRegionTopics\(region, projection\)/)
})

const SNAP = { id: 'ontology-snapshot:company-server@present', title: '회사 서버 · 현재', timeSlice: 'present' }
const SNAP_F = { id: 'ontology-snapshot:company-server@future', title: '회사 서버 · 미래', timeSlice: 'planned' }

test('L74 snapshot topics: recorded with their slice, merged, old concept-only records read unchanged', () => {
  const list = P.mergeTopics([], P.placeTopicPicks([SNAP, SNAP_F, { id: 'ontology:server', title: '회사 서버', timeSlice: 'unknown' }]), { turnId: 't', at: 1 })
  assert.deepEqual(list.map(t => [t.id, t.timeSlice, t.count]).sort(), [['ontology-snapshot:company-server@future', 'planned', 1], ['ontology-snapshot:company-server@present', 'present', 1], ['ontology:server', 'unknown', 1]])
  const again = P.mergeTopics(list, P.placeTopicPicks([SNAP]), { turnId: 't2', at: 5 })
  assert.equal(again.find(t => t.id === SNAP.id).count, 2)
  const old = JSON.stringify({ topics: [{ id: 'ontology:server', title: '회사 서버', timeSlice: 'unknown', count: 2, firstAt: 1, lastAt: 2, turns: [{ turnId: 'a', at: 1 }] }] })
  assert.deepEqual(P.normalizeTopics(old).map(t => [t.id, t.title, t.count]), [['ontology:server', '회사 서버', 2]])
  assert.equal(P.snapshotIdOfTopic(SNAP), 'company-server@present')
  assert.equal(P.conceptIdOfTopic(SNAP), '')
  assert.equal(P.snapshotIdOfTopic({ id: 'ontology:server' }), '')
})

test('L74 labels: the snapshot time tail is said once; the summary line too', () => {
  assert.equal(P.topicLabel(SNAP), '회사 서버 · 현재')
  assert.equal(P.topicLabel(SNAP_F), '회사 서버 · 계획')
  assert.equal(P.topicLabel({ id: 'ontology-snapshot:x', title: '배포', timeSlice: 'unknown' }), '배포 · 시점 불명')
  assert.equal(P.topicLabel({ id: 'ontology:server', title: '회사 서버 · 현재 MacBook', timeSlice: 'present' }), '회사 서버 · 현재 MacBook · 현재')
  assert.equal(P.topicSummaryLine([{ ...SNAP, count: 1, lastAt: 1 }]), '이 장소의 주제: 회사 서버 (현재)')
})

test('L74 chips: snapshot as name · time once, unknown time shows only the name, snapshot wins over the same-name concept, at most 4, same tail rule as the helper', () => {
  const concept = { id: 'ontology:server', title: '회사 서버', timeSlice: 'unknown' }
  const chips = Screen.topicChips([concept, SNAP, SNAP_F, { id: 'ontology:macbook', title: 'MacBook', timeSlice: 'unknown' }])
  assert.deepEqual(chips.map(c => [c.kind, c.title, c.label, c.snapshotId, c.conceptId]), [
    ['snapshot', '회사 서버', '현재', 'company-server@present', ''], ['snapshot', '회사 서버', '계획', 'company-server@future', ''], ['concept', 'MacBook', '', '', 'macbook']])
  assert.equal(Screen.topicChips([concept]).length, 1)
  assert.equal(Screen.topicChips([concept])[0].label, '')
  assert.equal(Screen.topicChips(Array.from({ length: 9 }, (_, i) => ({ id: `ontology-snapshot:s${i}@present`, title: `s${i} · 현재`, timeSlice: 'present' }))).length, 4)
  for (const t of [SNAP, SNAP_F, { id: 'ontology-snapshot:q', title: 'Q · future', timeSlice: 'past' }, { id: 'ontology-snapshot:r', title: 'R', timeSlice: 'present' }])
    assert.equal(Screen.topicChips([t])[0].title, P.topicName(t))
  assert.deepEqual(Screen.topicChips([{ id: 'ontology:server', title: '서버', timeSlice: 'planned' }, { id: 'ontology-snapshot:', title: 'x' }]).map(c => [c.conceptId, c.label]), [['server', '계획']])
})

test('L74 snapshot ids line up with the ontology graph and the candidate ids; the window knows pendingSnapshotId', async () => {
  const { candidatesFromOntologyGraph } = await import('./egdesk-context-setup.mjs')
  const graph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  const cands = candidatesFromOntologyGraph(graph).filter(c => c.id.startsWith('ontology-snapshot:'))
  assert.ok(cands.length >= 2)
  for (const c of cands) {
    const snap = graph.snapshots.find(x => x.snapshotId === P.snapshotIdOfTopic(c))
    assert.ok(snap, c.id)
    assert.ok(graph.snapshots.find(x => x.rootRef === snap.rootRef && x.snapshotId === snap.snapshotId))
    const chip = Screen.topicChips(P.placeTopicPicks([c]))[0]
    assert.equal(chip.snapshotId, snap.snapshotId)
    assert.ok(chip.label === '' || chip.label === P.PLACE_TOPIC_TEXT.slices[c.timeSlice])
  }
  const win = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
  assert.match(win, /pendingSnapshotId[\s\S]{0,200}snapshotId === localState\.pendingSnapshotId/)
})
