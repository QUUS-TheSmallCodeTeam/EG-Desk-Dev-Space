import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { isExpiredNode, isPutAwayNode, toldGraph, validExpiresAt } from './egdesk-memory-expiry.mjs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { priorFacts } from './egdesk-membrain-conflict.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { ontologyItemFingerprint } from './egdesk-evidence-fp.mjs'
import { createTurnMemoryConfig, turnMemoryFlagsFromEnv } from './egdesk-turn-memory-wiring.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { windowLogRevert } from './egdesk-ontology-window-log.mjs'

// Memory upkeep, part 1 (flag EGDESK_MEMORY_UPKEEP): a memory whose date has passed is left out of reads at once and put away by code, never deleted.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = value => JSON.parse(JSON.stringify(value))
function conceptsOnly() {
  const g = clone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
function tempDir(t, name) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), name)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function fixture(t) {
  const dir = tempDir(t, 'egdesk-expiry-')
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => store.close())
  const about = store.readGraph().nodes.find(n => n.type !== 'fact' && n.snapshotId == null && n.scope == null && n.label).id
  let n = 0
  const note = (text, extra = {}) => store.applyFactNote({ aboutConceptId: about, label: '메모', text, provenance: { confirmationId: `t-${++n}`, auto: true, turn: { conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` } }, ...extra })
  return { store, about, note, node: id => store.readGraph().nodes.find(item => item.id === id) }
}
const DUE = '2026-12-20T00:00:00.000Z'
const BEFORE = Date.parse('2026-12-19T00:00:00.000Z')
const AFTER = Date.parse('2026-12-21T00:00:00.000Z')
const has = (list, id) => list.some(c => c.id === `ontology:${id}`)

test('expiry: only a full date and time with a zone is a due time', () => {
  for (const ok of [DUE, '2026-12-20T09:00:00+09:00', '2026-12-20T00:00Z']) assert.equal(validExpiresAt(ok), true, ok)
  for (const bad of [undefined, null, 5, '', '2026-12-20', '2026-13-40T00:00:00Z', '2026-12-20T00:00:00', `2026-12-20T00:00:00Z\0`, 'tomorrow', '2026-12-20T00:00:00Z\n']) assert.equal(validExpiresAt(bad), false, String(bad))
  assert.equal(isExpiredNode({ expiresAt: DUE }, AFTER), true)
  assert.equal(isExpiredNode({ expiresAt: DUE }, Date.parse(DUE)), true)
  assert.equal(isExpiredNode({ expiresAt: DUE }, BEFORE), false)
  for (const node of [null, {}, { expiresAt: null }, { expiresAt: 'x' }]) assert.equal(isExpiredNode(node, AFTER), false)
  assert.equal(isPutAwayNode({ status: 'expired' }), false, 'a status without the mark of the upkeep is not its own')
  assert.equal(isPutAwayNode({ status: 'expired', expiredAt: DUE }), true)
  assert.equal(isPutAwayNode({ status: 'shelved', shelvedAt: DUE }), true)
})

test('expiry: a fact keeps its due time when given, and has no such key when it is not', t => {
  const fx = fixture(t)
  const plain = fx.node(fx.note('기한이 없는 메모').nodeId)
  assert.equal('expiresAt' in plain, false)
  assert.equal(fx.node(fx.note('기한이 있는 메모', { expiresAt: DUE }).nodeId).expiresAt, DUE)
  const said = fx.store.recordPersonFact({ subjectId: fx.about, factText: '사람이 적은 메모' })
  assert.equal('expiresAt' in fx.node(said.factId), false)
  const saidDue = fx.store.recordPersonFact({ subjectId: fx.about, factText: '사람이 적은 기한 메모', expiresAt: DUE })
  assert.equal(fx.node(saidDue.factId).expiresAt, DUE)
  const rows = fx.store.changeLog().length
  assert.throws(() => fx.note('잘못된 기한', { expiresAt: '내일' }), e => e?.code === 'INVALID_ONTOLOGY_CHANGE')
  assert.throws(() => fx.store.recordPersonFact({ subjectId: fx.about, factText: '잘못된 기한', expiresAt: '2026-12-20' }), e => e?.code === 'INVALID_ONTOLOGY_CHANGE')
  assert.equal(fx.store.changeLog().length, rows)
})

test('expiry: a passed fact is out of every read at once, before anything was tidied, and only with the option', async t => {
  const fx = fixture(t)
  const id = fx.note('행사 기간에는 정문으로 들어간다', { expiresAt: DUE }).nodeId
  const graph = fx.store.readGraph()
  const on = nowMs => ({ excludeExpired: true, nowMs })
  assert.equal(has(candidatesFromOntologyGraph(graph), id), true, 'without the option nothing changes')
  assert.equal(has(candidatesFromOntologyGraph(graph, { nowMs: AFTER }), id), true)
  assert.equal(has(candidatesFromOntologyGraph(graph, on(BEFORE)), id), true)
  assert.equal(has(candidatesFromOntologyGraph(graph, on(AFTER)), id), false)
  assert.equal(has(candidatesFromOntologyGraph(graph, { ...on(AFTER), conflictRead: true }), id), false)
  assert.ok(ontologyItemFingerprint(graph, `ontology:${id}`))
  assert.equal(ontologyItemFingerprint(graph, `ontology:${id}`, on(AFTER)), null)
  assert.equal(toldGraph(graph, { excludeExpired: true, nowMs: BEFORE }), graph, 'the same graph when nothing has passed')
  const left = toldGraph(graph, { excludeExpired: true, nowMs: AFTER })
  assert.equal(left.edges.some(e => e.source === id || e.target === id), false)
  assert.equal(left.nodes.length, graph.nodes.length - 1)
  const collect = async extra => (await collectDecisionCandidates({ ontologyStore: fx.store, ...extra })).candidates
  const long = fx.note('이미 지난 옛 행사', { expiresAt: '2020-01-01T00:00:00.000Z' }).nodeId
  assert.equal(has(await collect({}), long), true)
  assert.equal(has(await collect({ ontologyExcludeExpired: true }), long), false)
  assert.equal(has(await collect({ ontologyExcludeExpired: true, ontologyConflictRead: true, ontologyAmbiguityHint: true, ontologyEvidenceFingerprint: true }), long), false)
})

test('expiry: the turn memory reads the switch of the upkeep, and nothing else turns it on', async t => {
  assert.equal('ontologyExcludeExpired' in turnMemoryFlagsFromEnv({}), false)
  assert.equal('ontologyExcludeExpired' in turnMemoryFlagsFromEnv({ EGDESK_MEMORY_UPKEEP: 'true' }), false)
  assert.equal(turnMemoryFlagsFromEnv({ EGDESK_MEMORY_UPKEEP: 'on' }).ontologyExcludeExpired, true)
  assert.equal(turnMemoryFlagsFromEnv({ EGDESK_MEMORY_UPKEEP: 'on' }).ontologyConflictRead, true, 'a disagreement the upkeep wrote down is told as one')
  assert.equal('ontologyConflictRead' in turnMemoryFlagsFromEnv({}), false)
  const fx = fixture(t)
  const id = fx.note('이미 지난 옛 행사', { expiresAt: '2020-01-01T00:00:00.000Z' }).nodeId
  const seen = async flags => {
    let graph = null
    const config = createTurnMemoryConfig({ settings: { turnMemory: { mode: 'on' } }, ontologyStore: fx.store, getAdapter: () => ({ snapshot: async input => { graph = input.graph } }), ...flags })
    await config.wiki({})
    return graph.nodes.some(n => n.id === id)
  }
  assert.equal(await seen({}), true)
  assert.equal(await seen(turnMemoryFlagsFromEnv({ EGDESK_MEMORY_UPKEEP: 'on' })), false)
})

test('expiry: putting passed facts away is one change that can be taken back byte for byte; with nothing due the store is not written', t => {
  const fx = fixture(t)
  const keep = fx.note('늘 맞는 메모').nodeId
  const later = fx.note('나중에 끝나는 메모', { expiresAt: '2027-01-01T00:00:00.000Z' }).nodeId
  const a = fx.note('끝난 메모 하나', { expiresAt: DUE }).nodeId
  const b = fx.note('끝난 메모 둘', { expiresAt: DUE }).nodeId
  const before = JSON.stringify(fx.store.readGraph().nodes)
  const whole = JSON.stringify(fx.store.readGraph())
  assert.deepEqual(fx.store.expireOverdueFacts({ nowMs: BEFORE }), { status: 'noop', expiredCount: 0, expiredIds: [] })
  assert.equal(JSON.stringify(fx.store.readGraph()), whole)
  const rows = fx.store.changeLog().length
  const done = fx.store.expireOverdueFacts({ nowMs: AFTER, provenance: { source: 'memory-upkeep', auto: true } })
  assert.equal(done.status, 'expired'); assert.equal(done.expiredCount, 2)
  assert.deepEqual([...done.expiredIds].sort(), [a, b].sort())
  assert.equal(fx.store.changeLog().length, rows + 1)
  const row = fx.store.changeLog().at(-1)
  assert.equal(row.kind, 'expire_overdue'); assert.equal(row.changeId, done.changeId)
  assert.equal(row.provenance.auto, true)
  for (const id of [a, b]) {
    const node = fx.node(id)
    assert.equal(node.status, 'expired'); assert.equal(node.expiredAt, new Date(AFTER).toISOString())
    assert.match(node.value, /끝난 메모/, 'the words stay')
  }
  for (const id of [keep, later]) assert.equal('status' in fx.node(id), false)
  assert.equal(fx.store.expireOverdueFacts({ nowMs: AFTER }).status, 'noop', 'once is enough')
  assert.equal(has(candidatesFromOntologyGraph(fx.store.readGraph(), { excludeExpired: true, nowMs: BEFORE }), a), false, 'put away stays out')
  fx.store.revertChange(done.changeId)
  assert.equal(JSON.stringify(fx.store.readGraph().nodes), before)
})

test('expiry: replaced, forgotten and already put away facts are left alone', t => {
  const fx = fixture(t)
  const old = fx.note('옛 값', { expiresAt: DUE }).nodeId
  fx.note('새 값', { conflict: { mode: 'replace', priors: [{ id: old, source: null }] } })
  assert.equal(fx.store.expireOverdueFacts({ nowMs: AFTER }).status, 'noop')
  assert.equal('status' in fx.node(old), false)
})

test('expiry: what the person took back is not put away again, and is told again', t => {
  const fx = fixture(t)
  const id = fx.note('연장된 행사', { expiresAt: DUE }).nodeId
  const done = fx.store.expireOverdueFacts({ nowMs: AFTER })
  fx.store.revertChange(done.changeId, { provenance: { source: 'person' } })
  const again = fx.store.expireOverdueFacts({ nowMs: AFTER + 1000 })
  assert.equal(again.expiredCount, 0)
  assert.deepEqual(again.keptIds, [id])
  assert.equal(fx.node(id).expiresAt, null, 'the person overruled the due time')
  assert.equal('status' in fx.node(id), false)
  assert.equal(has(candidatesFromOntologyGraph(fx.store.readGraph(), { excludeExpired: true, nowMs: AFTER }), id), true)
  assert.equal(fx.store.expireOverdueFacts({ nowMs: AFTER + 2000 }).status, 'noop')
})

test('expiry: the same words can be told again after they were put away', t => {
  const fx = fixture(t)
  fx.store.recordPersonFact({ subjectId: fx.about, factText: '휴무 안내를 붙인다', expiresAt: DUE })
  assert.equal(fx.store.recordPersonFact({ subjectId: fx.about, factText: '휴무 안내를 붙인다' }).status, 'duplicate')
  const auto = fx.note('휴무는 이틀이다', { expiresAt: DUE }).nodeId
  assert.ok(priorFacts(fx.store.readGraph(), fx.about).some(f => f.id === auto))
  fx.store.expireOverdueFacts({ nowMs: AFTER })
  assert.equal(fx.store.recordPersonFact({ subjectId: fx.about, factText: '휴무 안내를 붙인다' }).status, 'recorded')
  assert.equal(priorFacts(fx.store.readGraph(), fx.about).some(f => f.id === auto), false)
})

test('expiry: the Agent wiki puts passed pages away, raises its epoch only then, and opens no store that is not open', t => {
  const dataDir = tempDir(t, 'egdesk-wiki-expiry-')
  let nowMs = BEFORE
  const rt = createAgentWikiRuntime({ dataDir, defaultAgentId: 'agent-a', now: () => nowMs })
  t.after(() => rt.close())
  assert.deepEqual(rt.expireOverdueOpenStores(), { archivedPageCount: 0, agents: [] })
  assert.deepEqual(rt.listOpenAgentIds(), [])
  const files = () => (existsSync(rt.rootDir) ? readdirSync(rt.rootDir).filter(name => name.endsWith('.sqlite') && name.startsWith('agent-')) : [])
  assert.deepEqual(files(), [], 'nothing was opened to look')
  rt.putPage({ agentId: 'agent-a', id: 'page/due', title: '행사 안내', body: '행사는 스무날까지', expiresAt: DUE })
  rt.putPage({ agentId: 'agent-a', id: 'page/keep', title: '늘 맞는 쪽', body: '본문' })
  assert.deepEqual(rt.listOpenAgentIds(), ['agent-a'])
  const epoch = rt.getStateEpoch().stateEpoch
  assert.equal(rt.expireOverdue({ agentId: 'agent-a' }).archivedPageCount, 0)
  assert.equal(rt.getStateEpoch().stateEpoch, epoch)
  nowMs = AFTER
  assert.equal(rt.listIndex({ agentId: 'agent-a' }).items.some(i => i.id === 'page/due'), false, 'out of the list before it was put away')
  const swept = rt.expireOverdueOpenStores()
  assert.equal(swept.archivedPageCount, 1)
  assert.deepEqual(swept.agents.map(a => [a.agentId, a.archivedPageIds]), [['agent-a', ['page/due']]])
  assert.notEqual(rt.getStateEpoch().stateEpoch, epoch)
  const after = rt.getStateEpoch().stateEpoch
  assert.equal(rt.getStore('agent-a').getPage('page/due').state, 'archived')
  assert.equal(rt.getStore('agent-a').getPage('page/due').body, '행사는 스무날까지')
  assert.equal(rt.expireOverdue({ agentId: 'agent-a' }).archivedPageCount, 0)
  assert.equal(rt.getStateEpoch().stateEpoch, after)
  assert.equal(rt.expireOverdue({ agentId: 'agent-a', now: AFTER }).ok, true)
  assert.deepEqual(files(), ['agent-a.sqlite'])
})

test('expiry: taken back, it is told again at once, in every read, before anything is tidied again', async t => {
  const fx = fixture(t)
  const id = fx.note('연장된 행사', { expiresAt: '2020-01-01T00:00:00.000Z' }).nodeId
  const other = fx.note('정말 끝난 행사', { expiresAt: '2020-01-01T00:00:00.000Z' }).nodeId
  const done = fx.store.expireOverdueFacts({ nowMs: AFTER })
  const collect = async () => (await collectDecisionCandidates({ ontologyStore: fx.store, ontologyExcludeExpired: true })).candidates
  assert.equal(has(await collect(), id), false)
  fx.store.revertChange(done.changeId, { provenance: { source: 'person' } })
  const graph = fx.store.readGraph()
  assert.equal(graph.nodes.find(n => n.id === id).expiresAt, '2020-01-01T00:00:00.000Z', 'the change is taken back as it was')
  assert.equal(has(candidatesFromOntologyGraph(graph, { excludeExpired: true, nowMs: AFTER }), id), true)
  assert.equal(has(await collect(), id), true)
  assert.ok(ontologyItemFingerprint(graph, `ontology:${id}`, { excludeExpired: true, nowMs: AFTER }))
  let read = null
  await createTurnMemoryConfig({ settings: { turnMemory: { mode: 'on' } }, ontologyStore: fx.store, getAdapter: () => ({ snapshot: async input => { read = input.graph } }), ...turnMemoryFlagsFromEnv({ EGDESK_MEMORY_UPKEEP: 'on' }) }).wiki({})
  assert.equal(read.nodes.some(n => n.id === id), true)
  assert.equal(has(await collect(), other), true, 'one change, taken back whole')
  const fresh = fx.note('다른 끝난 행사', { expiresAt: '2020-01-01T00:00:00.000Z' }).nodeId
  assert.equal(has(await collect(), fresh), false, 'a date nobody took back still counts')
})

test('expiry: what the person brought back stays, also when its date had passed or passes later', t => {
  const fx = fixture(t)
  const read = (id, nowMs) => has(candidatesFromOntologyGraph(fx.store.readGraph(), { excludeExpired: true, nowMs }), id)
  const away = (text, expiresAt) => { const id = fx.note(text, { expiresAt }).nodeId; fx.store.shelveFacts({ items: [{ id, reason: 'source_missing' }] }); return id }
  const passed = away('지난 날짜가 있는 메모', DUE)
  assert.equal(fx.store.restoreFact({ factId: passed, keep: true, nowMs: AFTER }).status, 'restored')
  assert.equal(fx.node(passed).expiresAt, null)
  assert.equal(read(passed, AFTER), true)
  const later = away('나중에 날짜가 지나는 메모', '2026-12-25T00:00:00.000Z')
  fx.store.restoreFact({ factId: later, keep: true, nowMs: AFTER })
  assert.equal(fx.node(later).expiresAt, '2026-12-25T00:00:00.000Z', 'a date still to come is not thrown away')
  const long = Date.parse('2027-06-01T00:00:00.000Z')
  assert.equal(read(later, long), true)
  assert.equal(fx.store.expireOverdueFacts({ nowMs: long }).status, 'noop', 'what is read and what is put away say the same')
  const byItself = away('파일이 돌아온 메모', DUE)
  fx.store.restoreFact({ factId: byItself, keep: false, nowMs: AFTER })
  assert.equal(read(byItself, AFTER), false, 'nobody asked for this one: its date still counts')
  assert.deepEqual(fx.store.expireOverdueFacts({ nowMs: AFTER }).expiredIds, [byItself])
})

test('switched on and off again: what was put away stays away for reading and for writing alike, and the ordinary undo brings it back', async t => {
  const fx = fixture(t)
  const none = fx.store.readGraph()
  const due = fx.note('끝난 행사', { expiresAt: DUE }).nodeId, wrong = fx.note('틀려진 값').nodeId, fine = fx.note('맞는 값').nodeId
  const clean = fx.store.readGraph(), before = JSON.stringify(candidatesFromOntologyGraph(clean))
  assert.equal(JSON.stringify(candidatesFromOntologyGraph(clean, { excludeExpired: false })), before)
  assert.ok(has(candidatesFromOntologyGraph(clean), due), 'a store the upkeep never touched is read as ever, dates and all')
  assert.ok(none.nodes.length)
  const expired = fx.store.expireOverdueFacts({ nowMs: AFTER })
  const shelved = fx.store.shelveFacts({ items: [{ id: wrong, reason: 'said_outdated' }] })
  // From here on the switch is off: no option, and no upkeep.
  for (const options of [{}, { conflictRead: true }, { excludeExpired: false, conflictRead: true, ambiguityHint: true }]) {
    const list = candidatesFromOntologyGraph(fx.store.readGraph(), options)
    assert.deepEqual([due, wrong, fine].map(id => has(list, id)), [false, false, true], JSON.stringify(options))
  }
  const collected = (await collectDecisionCandidates({ ontologyStore: fx.store })).candidates
  assert.deepEqual([due, wrong, fine].map(id => has(collected, id)), [false, false, true])
  let turnRead = null
  await createTurnMemoryConfig({ settings: { turnMemory: { mode: 'on' } }, ontologyStore: fx.store, getAdapter: () => ({ snapshot: async input => { turnRead = input.graph } }), ...turnMemoryFlagsFromEnv({}) }).wiki({})
  assert.deepEqual([due, wrong, fine].map(id => turnRead.nodes.some(node => node.id === id)), [false, false, true], 'the memory of a turn too')
  assert.equal(ontologyItemFingerprint(fx.store.readGraph(), `ontology:${wrong}`), null)
  assert.deepEqual([due, wrong, fine].map(id => priorFacts(fx.store.readGraph(), fx.about).some(f => f.id === id)), [false, false, true])
  for (const changeId of [shelved.changeId, expired.changeId]) assert.equal(windowLogRevert({ store: fx.store, changeId }).status, 'reverted')
  const back = candidatesFromOntologyGraph(fx.store.readGraph(), { conflictRead: true })
  assert.deepEqual([due, wrong, fine].map(id => has(back, id)), [true, true, true])
  assert.deepEqual([due, wrong, fine].map(id => priorFacts(fx.store.readGraph(), fx.about).some(f => f.id === id)), [true, true, true])
})

test('a value the upkeep replaced is not told as a current one, whatever the other switches say; one that something else replaced is read as before', t => {
  const fx = fixture(t)
  const swap = (from, to, provenance) => { const old = fx.note(from).nodeId; const now = fx.note(to, { conflict: { mode: 'replace', priors: [{ id: old, source: null }] }, ...(provenance ? { provenance } : {}) }); return [old, now] }
  const [old, now] = swap('단가는 900원', '단가는 1,000원', { confirmationId: 'u-1', auto: true, source: 'memory-upkeep' })
  const [older, newer] = swap('납기는 3일', '납기는 5일')
  const read = options => { const list = candidatesFromOntologyGraph(fx.store.readGraph(), options); return [old, now.nodeId, older, newer.nodeId].map(id => has(list, id)) }
  assert.deepEqual(read({}), [false, true, true, true], 'without EGDESK_MEMBRAIN_CONFLICT the others are read as before')
  assert.deepEqual(read({ excludeExpired: true, nowMs: AFTER }), [false, true, true, true])
  assert.deepEqual(read({ conflictRead: true }), [false, true, false, true])
  const saved = JSON.stringify(fx.node(older))
  assert.equal(saved.includes('memory-upkeep'), false)
  fx.store.revertChange(now.changeId)
  assert.deepEqual(read({}), [true, false, true, true])
  assert.deepEqual(Object.keys(fx.node(old)).filter(key => key.startsWith('superseded')), [], 'taken back byte for byte')
})

test('leaving the passed ones out hands on every option it was given, also one this file does not know', t => {
  const fx = fixture(t)
  fx.note('끝난 행사', { expiresAt: DUE })
  const graph = fx.store.readGraph()
  let asked = 0
  const given = extra => Object.defineProperty({ conflictRead: true, nowMs: AFTER, ...extra }, 'whenToRead', { enumerable: true, get() { asked += 1; return true } })
  candidatesFromOntologyGraph(graph, given({}))
  const plain = asked
  candidatesFromOntologyGraph(graph, given({ excludeExpired: true }))
  assert.ok(asked > plain, 'handed on with the smaller graph')
  // Each option this function has does the same with and without a memory that is left out.
  const without = { ...graph, nodes: graph.nodes.filter(n => n.expiresAt !== DUE), edges: graph.edges.filter(e => graph.nodes.find(n => n.id === e.source)?.expiresAt !== DUE) }
  for (const extra of [{}, { selfSkip: true }, { snapshotParts: true }, { conflictRead: true }, { ambiguityHint: true }, { agentScope: { agentProfileId: 'agent-a' } }]) {
    assert.equal(JSON.stringify(candidatesFromOntologyGraph(graph, { ...extra, excludeExpired: true, nowMs: AFTER })), JSON.stringify(candidatesFromOntologyGraph(without, extra)), JSON.stringify(extra))
  }
})
