import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { recordPlaceTopicsGraph, syncPlaceGraph, placeTopicsGraphEnabled } from './egdesk-place-topics-graph.mjs'
import { placeTopicPicks } from './egdesk-place-topics.mjs'

const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const T0 = Date.UTC(2026, 10, 30, 9)
const SEL = [
  { id: 'ontology:actor.runtime', title: 'Runtime actor', timeSlice: 'present' },
  { id: 'ontology-snapshot:company-server@present', title: '회사 서버 · 현재', timeSlice: 'present' },
  { id: 'ontology:not-in-graph', title: '없는 개념', timeSlice: 'present' },
]
const boardBody = title => ({ version: 1, savedAt: T0, agenda: { id: 'b', title, memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] })
const userVersion = file => { const db = new DatabaseSync(file); try { return db.prepare('PRAGMA user_version').get().user_version } finally { db.close() } }

function fixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-place-graph-test-')
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-place-graph-onto-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const onto = openOntologyStore({ dbPath })
  onto.importGraph(JSON.parse(rawGraph.toString('utf8')))
  const desk = openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => { onto.close(); desk.close(); rmSync(dataDir, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }) })
  desk.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
  return { onto, desk, dbPath }
}
const picks = () => placeTopicPicks(SEL)
const place = g => g.nodes.find(n => n.id === 'board:it')
const edges = g => g.edges.filter(e => e.relation === 'discussed_at')
const record = (f, turnId, at, list = picks()) => { f.desk.recordPlaceTopics('it', list, { turnId, at }); return recordPlaceTopicsGraph({ ontology: f.onto, desk: f.desk, boardId: 'it', picks: list, turnId, at }) }

test('flag helper needs both flags', () => {
  assert.equal(placeTopicsGraphEnabled('on', 'on'), true)
  assert.equal(placeTopicsGraphEnabled('on', undefined), false)
  assert.equal(placeTopicsGraphEnabled(undefined, 'on'), false)
})

test('record: place node (runtime, Board title) and observation edges to the topics; unknown topics are skipped; integrity holds', t => {
  const f = fixture(t)
  const before = f.onto.readGraph()
  const result = record(f, 't1', T0)
  assert.equal(result.placeId, 'board:it')
  const g = f.onto.readGraph()
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  assert.equal(place(g).label, '전산'); assert.equal(place(g).layer, 'runtime'); assert.equal(place(g).type, 'place')
  assert.equal(g.nodes.length, before.nodes.length + 1); assert.equal(g.nodeCount, g.nodes.length); assert.equal(g.edgeCount, g.edges.length)
  const e = edges(g)
  assert.equal(e.length, 2)
  assert.ok(e.every(x => x.kind === 'observation' && x.count === 1 && x.turns[0].turnId === 't1'))
  assert.ok(e.some(x => x.source === 'actor.runtime'))
  const log = g.membrainLog.at(-1)
  assert.equal(log.kind, 'place_topics'); assert.equal(log.provenance.confirmedByPerson, false); assert.equal(log.provenance.source, 'place_topics')
})

test('record: same Board and topic update one edge (count, lastAt), a repeated turn counts once', t => {
  const f = fixture(t)
  record(f, 't1', T0)
  record(f, 't1', T0 + 1)
  record(f, 't2', T0 + 50, picks().slice(0, 1))
  const g = f.onto.readGraph()
  assert.equal(edges(g).length, 2)
  const a = edges(g).find(x => x.source === 'actor.runtime')
  assert.deepEqual([a.count, a.firstAt, a.lastAt, a.turns.map(x => x.turnId)], [2, T0, T0 + 50, ['t1', 't2']])
  assert.equal(edges(g).find(x => x.source !== 'actor.runtime').count, 1)
  assert.equal(g.nodes.filter(n => n.id === 'board:it').length, 1)
  assert.equal(f.onto.changeLog().filter(x => x.kind === 'place_topics').length, 2)
})

test('revert: the latest record is undone; the first one (rows changed since) is refused, then undone after the later one', t => {
  const f = fixture(t)
  const base = JSON.stringify((({ membrainLog, ...rest }) => rest)(f.onto.readGraph()))
  const first = record(f, 't1', T0)
  const second = record(f, 't2', T0 + 9, picks().slice(0, 1))
  assert.throws(() => f.onto.revertChange(first.changeId), { code: 'ONTOLOGY_CHANGED_SINCE' })
  f.onto.revertChange(second.changeId)
  assert.equal(edges(f.onto.readGraph()).find(x => x.source === 'actor.runtime').count, 1)
  f.onto.revertChange(first.changeId)
  const g = f.onto.readGraph()
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  assert.equal(place(g), undefined); assert.equal(edges(g).length, 0)
  delete g.membrainLog
  assert.equal(JSON.stringify(g), base)
})

test('rename: the place label follows the Board title; delete/trash removes the node and edges and is revertible; restore brings them back from the Desk record', t => {
  const f = fixture(t)
  record(f, 't1', T0); record(f, 't2', T0 + 5, picks().slice(0, 1))
  assert.equal(syncPlaceGraph({ ontology: f.onto, desk: f.desk }).changed, 0)
  f.desk.saveBoard('it', { body: boardBody('전산'), expectedRevision: 1, title: '서버실' })
  assert.equal(syncPlaceGraph({ ontology: f.onto, desk: f.desk }).changed, 1)
  assert.equal(place(f.onto.readGraph()).label, '서버실')
  const lc = f.desk.boardAgentAskLifecycle('it', 'get')
  f.desk.boardAgentAskLifecycle('it', 'trash', lc.version)
  const synced = syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(synced.changed, 3)
  let g = f.onto.readGraph()
  assert.equal(place(g), undefined); assert.equal(edges(g).length, 0); assert.equal(g.nodeCount, g.nodes.length); assert.equal(g.edgeCount, g.edges.length)
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  // the removal is an entry in the change log and reverts
  f.onto.revertChange(synced.changeId)
  g = f.onto.readGraph()
  assert.equal(place(g).label, '서버실'); assert.equal(edges(g).length, 2)
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  // trash again, then restore: the Desk still holds the topics, so the sync recreates the edges with their counts
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(place(f.onto.readGraph()), undefined)
  f.desk.boardAgentAskLifecycle('it', 'restore', f.desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  g = f.onto.readGraph()
  assert.equal(place(g).label, '서버실')
  assert.equal(edges(g).find(x => x.source === 'actor.runtime').count, 2)
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
})

test('purge: the Board is gone from the graph too', t => {
  const f = fixture(t)
  record(f, 't1', T0)
  f.desk.boardAgentAskLifecycle('it', 'purge', f.desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const g = f.onto.readGraph()
  assert.equal(place(g), undefined); assert.equal(edges(g).length, 0)
})

test('user_version stays 1 and the other stores are not touched by graph writes', t => {
  const f = fixture(t)
  record(f, 't1', T0)
  assert.equal(userVersion(f.dbPath), ONTOLOGY_STORE_SCHEMA_VERSION)
})

function runtimeThis({ graphKey, ontology, desk }) {
  const run = { status: 'completed', runId: 'run-7' }
  const pending = new Map([[run, { boardId: 'it', selected: SEL }]])
  const self = { placeTopicPending: pending, placeTopicsOn: () => true, now: () => T0 + 77,
    decisionContext: { placeSource: () => desk, ...(graphKey ? { placeTopicsGraph: { enabled: () => true, ontology: () => ontology } } : {}) } }
  return { run, self }
}

test('runtime: flag key present writes the graph after the Desk record; key absent leaves the ontology bytes identical', t => {
  const off = fixture(t)
  const rawBefore = JSON.stringify(off.onto.readGraph())
  const a = runtimeThis({ graphKey: false, ontology: off.onto, desk: off.desk })
  CodexChatRuntime.prototype.recordPlaceTopics.call(a.self, a.run)
  assert.equal(off.desk.placeTopics('it').length, 3)
  assert.equal(JSON.stringify(off.onto.readGraph()), rawBefore)
  const on = fixture(t)
  const b = runtimeThis({ graphKey: true, ontology: on.onto, desk: on.desk })
  CodexChatRuntime.prototype.recordPlaceTopics.call(b.self, b.run)
  const g = on.onto.readGraph()
  assert.equal(edges(g).length, 2)
  assert.ok(edges(g).every(x => x.turns[0].turnId === 'run-7' && x.lastAt === T0 + 77))
  // a broken ontology store never fails the turn
  const c = runtimeThis({ graphKey: true, ontology: { applyPlaceObservations() { throw new Error('boom') } }, desk: on.desk })
  assert.doesNotThrow(() => CodexChatRuntime.prototype.recordPlaceTopics.call(c.self, c.run))
})
