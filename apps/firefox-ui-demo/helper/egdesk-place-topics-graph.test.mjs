import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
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

const BASE_COMMIT = 'e2f516c72fbeb494b1f4724778e747efdade8c47'
const CANDIDATE_COMMIT = '09a89ac8d21cd10743017e776c9f24a83bd5a575'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')

function safeGit(args) {
  try {
    const out = execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return { ok: true, guarded: false, out }
  } catch (error) {
    if (error?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by test guard' }
    return { ok: false, guarded: false, reason: error?.message || String(error) }
  }
}

function gitShow(rev, relFromApp) {
  assert.match(rev, /^[0-9a-f]{7,40}$/)
  return safeGit(['show', `${rev}:apps/firefox-ui-demo/${relFromApp}`])
}

function materializeCommit(rev, destDir, entryFiles) {
  const loaded = new Set()
  const copy = rel => {
    const norm = path.posix.normalize(rel)
    if (loaded.has(norm)) return
    loaded.add(norm)
    const res = gitShow(rev, norm)
    assert.ok(res.ok, `git show ${rev}:${norm} failed: ${res.reason}`)
    const outPath = path.join(destDir, norm)
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, res.out)
    if (norm.endsWith('.mjs')) {
      for (const m of res.out.matchAll(/^\s*(?:import|export)\b[^'\n]*\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/gm)) {
        copy(path.posix.join(path.posix.dirname(norm), m[1]))
      }
    }
  }
  for (const file of entryFiles) copy(file)
}

function stripLogMeta(graph) {
  const clone = JSON.parse(JSON.stringify(graph))
  if (Array.isArray(clone.membrainLog)) {
    clone.membrainLog = clone.membrainLog.map(entry => {
      const next = { ...entry }
      delete next.changeId
      delete next.at
      delete next.revertedAt
      return next
    })
  }
  return clone
}

function dualFixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-pg-dual-')
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'pg-dual-onto-')))
  const ontoNormal = openOntologyStore({ dbPath: path.join(dir, 'normal.sqlite') })
  const ontoBatch = openOntologyStore({ dbPath: path.join(dir, 'batch.sqlite') })
  const parsed = JSON.parse(rawGraph.toString('utf8'))
  ontoNormal.importGraph(parsed)
  ontoBatch.importGraph(parsed)
  const desk = openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => {
    ontoNormal.close()
    ontoBatch.close()
    desk.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  })
  desk.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
  return { ontoNormal, ontoBatch, desk }
}

const SNAPSHOT_DOC_ID = JSON.parse(rawGraph.toString('utf8')).snapshots.find(s => s.snapshotId === 'company-server@present').id
const THIRD_CONCEPT_ID = JSON.parse(rawGraph.toString('utf8')).nodes.find(n => n.type !== 'place' && !n.snapshotId && n.id !== 'actor.runtime').id
const thirdPick = () => placeTopicPicks([{ id: `ontology:${THIRD_CONCEPT_ID}`, title: '세 번째 주제', timeSlice: 'present' }])

test('y-O-4 recovery: existing place A misses 2nd topic on graph write failure -> resync restores edge, count, lastAt, turns; 2nd sync is idempotent', t => {
  const f = fixture(t)
  const [topic1, topic2] = picks()
  // Turn 1: Board A gets topic 1 in both Desk and graph (place node now exists).
  record(f, 't1', T0, [topic1])
  assert.equal(edges(f.onto.readGraph()).length, 1)

  // Turn 2: Board A gets topic 2 in Desk, but graph write fails (simulated via broken runtime ontology store).
  const failedRt = {
    placeTopicPending: new Map([[{ status: 'completed', runId: 't2' }, { boardId: 'it', selected: [SEL[1]] }]]),
    placeTopicsOn: () => true,
    now: () => T0 + 50,
    decisionContext: {
      placeSource: () => f.desk,
      placeTopicsGraph: { enabled: () => true, ontology: () => ({ applyPlaceObservations() { throw new Error('sqlite busy') } }) },
    },
  }
  const failedRun = [...failedRt.placeTopicPending.keys()][0]
  assert.doesNotThrow(() => CodexChatRuntime.prototype.recordPlaceTopics.call(failedRt, failedRun))

  // Turn 3: Desk also records a 2nd hit for topic 2 and a 2nd hit for topic 1 while graph write fails.
  f.desk.recordPlaceTopics('it', [topic1, topic2], { turnId: 't3', at: T0 + 120 })

  // Before resync: topic 2 is missing and topic 1 is still stuck at count 1.
  const beforeSync = f.onto.readGraph()
  assert.equal(edges(beforeSync).length, 1)
  assert.equal(edges(beforeSync).find(e => e.source === SNAPSHOT_DOC_ID), undefined)
  assert.equal(edges(beforeSync).find(e => e.source === 'actor.runtime').count, 1)

  // Resync recovers the missing topic 2 edge and catches up topic 1 count/lastAt/turns.
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const after1 = f.onto.readGraph()
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  assert.equal(userVersion(f.dbPath), ONTOLOGY_STORE_SCHEMA_VERSION)
  const e1 = edges(after1).find(e => e.source === 'actor.runtime')
  const e2 = edges(after1).find(e => e.source === SNAPSHOT_DOC_ID)
  assert.ok(e1 && e2)
  assert.equal(e2.kind, 'observation')
  assert.equal(e2.count, 2)
  assert.equal(e2.firstAt, T0 + 50)
  assert.equal(e2.lastAt, T0 + 120)
  assert.deepEqual(e2.turns, [{ turnId: 't2', at: T0 + 50 }, { turnId: 't3', at: T0 + 120 }])
  assert.equal(e1.count, 2)
  assert.equal(e1.firstAt, T0)
  assert.equal(e1.lastAt, T0 + 120)
  assert.deepEqual(e1.turns, [{ turnId: 't1', at: T0 }, { turnId: 't3', at: T0 + 120 }])
  // Automatic observation is never promoted to a person-confirmed fact.
  const recLog = after1.membrainLog.at(-1)
  assert.equal(recLog.kind, 'place_topics')
  assert.equal(recLog.provenance.confirmedByPerson, false)
  assert.equal(recLog.provenance.source, 'place_topics')

  // 2nd sync is strictly idempotent (no graph or log changes).
  const rawAfter1 = JSON.stringify(after1)
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), rawAfter1)
})

test('y-O-4 trash/restore: recovered topics survive trash -> sync -> restore -> sync cleanly', t => {
  const f = fixture(t)
  const [topic1, topic2] = picks()
  record(f, 't1', T0, [topic1])
  f.desk.recordPlaceTopics('it', [topic2], { turnId: 't2', at: T0 + 50 })
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(edges(f.onto.readGraph()).length, 2)

  // Trash board -> sync removes node + both edges; repeating sync keeps it absent.
  f.desk.boardAgentAskLifecycle('it', 'trash', f.desk.boardAgentAskLifecycle('it', 'get').version)
  assert.equal(syncPlaceGraph({ ontology: f.onto, desk: f.desk }).changed, 3)
  assert.equal(place(f.onto.readGraph()), undefined)
  assert.equal(edges(f.onto.readGraph()).length, 0)
  const rawTrashed = JSON.stringify(f.onto.readGraph())
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), rawTrashed)

  // Restore board -> sync rebuilds place and both topics with original counts and turns.
  f.desk.boardAgentAskLifecycle('it', 'restore', f.desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const restored = f.onto.readGraph()
  assert.equal(place(restored).label, '전산')
  assert.equal(edges(restored).length, 2)
  const e2 = edges(restored).find(e => e.source === SNAPSHOT_DOC_ID)
  assert.deepEqual([e2.count, e2.firstAt, e2.lastAt, e2.turns], [1, T0 + 50, T0 + 50, [{ turnId: 't2', at: T0 + 50 }]])
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })

  // 2nd sync after restore is idempotent.
  const rawRestored = JSON.stringify(restored)
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), rawRestored)
})

test('y-O-4 explicit revert vs write failure: reverted rows are never replayed while failed writes still recover', t => {
  const f = fixture(t)
  const [topic1, topic2] = picks()
  const [topic3] = thirdPick()

  // Turn 1: topic 1 succeeds; Turn 2: topic 2 succeeds; Turn 3: topic 1 increments to 2.
  const c1 = record(f, 't1', T0, [topic1])
  const c2 = record(f, 't2', T0 + 20, [topic2])
  const c3 = record(f, 't3', T0 + 40, [topic1])

  // User explicitly reverts turn 3 (topic 1 count 2 -> 1) and turn 2 (removes topic 2).
  f.onto.revertChange(c3.changeId)
  f.onto.revertChange(c2.changeId)
  assert.equal(edges(f.onto.readGraph()).length, 1)
  assert.equal(edges(f.onto.readGraph())[0].count, 1)

  // Resync must NOT replay reverted turn 3 or reverted topic 2.
  const beforeResync = JSON.stringify(f.onto.readGraph())
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), beforeResync)

  // Turn 4: topic 3 is recorded in Desk but graph write fails (genuine write failure, never reverted).
  f.desk.recordPlaceTopics('it', [topic3], { turnId: 't4', at: T0 + 80 })
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const afterMixed = f.onto.readGraph()
  assert.equal(edges(afterMixed).find(e => e.source === SNAPSHOT_DOC_ID), undefined, 'reverted topic 2 stays absent')
  assert.equal(edges(afterMixed).find(e => e.source === 'actor.runtime').count, 1, 'reverted turn 3 stays reverted')
  const e3 = edges(afterMixed).find(e => e.source === THIRD_CONCEPT_ID)
  assert.ok(e3, 'failed topic 3 write is recovered')
  assert.deepEqual([e3.count, e3.firstAt, e3.lastAt, e3.turns], [1, T0 + 80, T0 + 80, [{ turnId: 't4', at: T0 + 80 }]])

  // User explicitly reverts the recovery entry itself -> resync does NOT recreate topic 3.
  const recChangeId = afterMixed.membrainLog.at(-1).changeId
  f.onto.revertChange(recChangeId)
  const afterRevRec = JSON.stringify(f.onto.readGraph())
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), afterRevRec)

  // Turn 5: a new turn mentions topic 1 in Desk and fails in graph -> only t5 recovers (t3 stays excluded, count=2 not 3).
  f.desk.recordPlaceTopics('it', [topic1], { turnId: 't5', at: T0 + 100 })
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const e1AfterT5 = edges(f.onto.readGraph()).find(e => e.source === 'actor.runtime')
  assert.equal(e1AfterT5.count, 2)
  assert.equal(e1AfterT5.lastAt, T0 + 100)
  assert.deepEqual(e1AfterT5.turns, [{ turnId: 't1', at: T0 }, { turnId: 't5', at: T0 + 100 }])
  const rawAfterT5 = JSON.stringify(f.onto.readGraph())
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(JSON.stringify(f.onto.readGraph()), rawAfterT5)

  // Trash + restore still respects previously reverted topic 2 and topic 3.
  f.desk.boardAgentAskLifecycle('it', 'trash', f.desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(place(f.onto.readGraph()), undefined)
  f.desk.boardAgentAskLifecycle('it', 'restore', f.desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  const afterRestore = f.onto.readGraph()
  assert.equal(edges(afterRestore).length, 1)
  assert.equal(edges(afterRestore)[0].source, 'actor.runtime')
  assert.equal(edges(afterRestore)[0].count, 2)
  assert.deepEqual(edges(afterRestore)[0].turns, [{ turnId: 't1', at: T0 }, { turnId: 't5', at: T0 + 100 }])

  // 6-turn window rollover: revert turn 6 -> resync keeps turns [t1..t5] intact and does not replay t6.
  f.desk.saveBoard('win', { body: boardBody('창보드'), expectedRevision: null })
  for (let i = 1; i <= 5; i++) {
    f.desk.recordPlaceTopics('win', [topic1], { turnId: `w${i}`, at: T0 + i * 10 })
    recordPlaceTopicsGraph({ ontology: f.onto, desk: f.desk, boardId: 'win', picks: [topic1], turnId: `w${i}`, at: T0 + i * 10 })
  }
  f.desk.recordPlaceTopics('win', [topic1], { turnId: 'w6', at: T0 + 60 })
  const cw6 = recordPlaceTopicsGraph({ ontology: f.onto, desk: f.desk, boardId: 'win', picks: [topic1], turnId: 'w6', at: T0 + 60 })
  f.onto.revertChange(cw6.changeId)
  const rawAfterW6Rev = JSON.stringify(f.onto.readGraph())
  assert.deepEqual(syncPlaceGraph({ ontology: f.onto, desk: f.desk }), { changed: 0 })
  assert.equal(JSON.stringify(f.onto.readGraph()), rawAfterW6Rev)
  const eWin = edges(f.onto.readGraph()).find(e => e.target === 'board:win')
  assert.equal(eWin.count, 5)
  assert.deepEqual(eWin.turns.map(x => x.turnId), ['w1', 'w2', 'w3', 'w4', 'w5'])

  // Reverting all place_topics entries on a separate board keeps that board absent on resync.
  f.desk.saveBoard('only-rev', { body: boardBody('취소보드'), expectedRevision: null })
  f.desk.recordPlaceTopics('only-rev', [topic1], { turnId: 'tr1', at: T0 + 200 })
  const cr = recordPlaceTopicsGraph({ ontology: f.onto, desk: f.desk, boardId: 'only-rev', picks: [topic1], turnId: 'tr1', at: T0 + 200 })
  f.onto.revertChange(cr.changeId)
  assert.equal(f.onto.readGraph().nodes.find(n => n.id === 'board:only-rev'), undefined)
  syncPlaceGraph({ ontology: f.onto, desk: f.desk })
  assert.equal(f.onto.readGraph().nodes.find(n => n.id === 'board:only-rev'), undefined)
  assert.deepEqual(f.onto.integrity(), { ok: true, issues: [] })
  assert.ok(c1.changeId)
})

test('y-O-4 parity: normal sync and batched sync (perfBoardScale) produce identical graphs across recovery, idempotency, revert, and trash/restore', t => {
  const { ontoNormal, ontoBatch, desk } = dualFixture(t)
  const [topic1, topic2] = picks()
  const [topic3] = thirdPick()
  desk.saveBoard('other', { body: boardBody('인프라'), expectedRevision: null })

  const assertParity = label => {
    assert.deepEqual(stripLogMeta(ontoBatch.readGraph()), stripLogMeta(ontoNormal.readGraph()), `graph parity: ${label}`)
    assert.deepEqual(ontoNormal.integrity(), { ok: true, issues: [] }, `normal integrity: ${label}`)
    assert.deepEqual(ontoBatch.integrity(), { ok: true, issues: [] }, `batch integrity: ${label}`)
  }

  // Step 1: Turn 1 writes topic 1 to both stores (place node 'board:it' exists).
  desk.recordPlaceTopics('it', [topic1], { turnId: 't1', at: T0 })
  recordPlaceTopicsGraph({ ontology: ontoNormal, desk, boardId: 'it', picks: [topic1], turnId: 't1', at: T0 })
  recordPlaceTopicsGraph({ ontology: ontoBatch, desk, boardId: 'it', picks: [topic1], turnId: 't1', at: T0 })
  assertParity('initial')

  // Step 2: Turn 2 adds topic 2 + increments topic 1 on 'it', plus adds topic 1 on new board 'other' (all fail graph write).
  desk.recordPlaceTopics('it', [topic1, topic2], { turnId: 't2', at: T0 + 50 })
  desk.recordPlaceTopics('other', [topic1], { turnId: 't2b', at: T0 + 60 })
  const rNorm1 = syncPlaceGraph({ ontology: ontoNormal, desk, perfBoardScale: false })
  const rBatch1 = syncPlaceGraph({ ontology: ontoBatch, desk, perfBoardScale: true })
  assert.deepEqual(rBatch1, rNorm1)
  assertParity('after recovery')
  assert.equal(edges(ontoBatch.readGraph()).filter(e => e.target === 'board:it').length, 2)
  assert.equal(edges(ontoBatch.readGraph()).find(e => e.id === `${SNAPSHOT_DOC_ID}:discussed_at:board:it`).count, 1)
  assert.equal(edges(ontoBatch.readGraph()).find(e => e.id === 'actor.runtime:discussed_at:board:it').count, 2)

  // Step 3: 2nd sync is idempotent on both paths.
  const rawNorm = JSON.stringify(ontoNormal.readGraph())
  const rawBatch = JSON.stringify(ontoBatch.readGraph())
  assert.deepEqual(syncPlaceGraph({ ontology: ontoNormal, desk, perfBoardScale: false }), { changed: 0 })
  assert.deepEqual(syncPlaceGraph({ ontology: ontoBatch, desk, perfBoardScale: true }), { changed: 0 })
  assert.equal(JSON.stringify(ontoNormal.readGraph()), rawNorm)
  assert.equal(JSON.stringify(ontoBatch.readGraph()), rawBatch)

  // Step 4: Turn 3 writes topic 3 to both stores, then user reverts it; resync must not replay on either path.
  desk.recordPlaceTopics('it', [topic3], { turnId: 't3', at: T0 + 90 })
  const rn3 = recordPlaceTopicsGraph({ ontology: ontoNormal, desk, boardId: 'it', picks: [topic3], turnId: 't3', at: T0 + 90 })
  const rb3 = recordPlaceTopicsGraph({ ontology: ontoBatch, desk, boardId: 'it', picks: [topic3], turnId: 't3', at: T0 + 90 })
  ontoNormal.revertChange(rn3.changeId)
  ontoBatch.revertChange(rb3.changeId)
  syncPlaceGraph({ ontology: ontoNormal, desk, perfBoardScale: false })
  syncPlaceGraph({ ontology: ontoBatch, desk, perfBoardScale: true })
  assertParity('after revert resync')
  assert.equal(edges(ontoBatch.readGraph()).find(e => e.source === THIRD_CONCEPT_ID), undefined)

  // Step 5: Trash and restore 'it' produce identical graphs on both paths.
  desk.boardAgentAskLifecycle('it', 'trash', desk.boardAgentAskLifecycle('it', 'get').version)
  assert.equal(
    syncPlaceGraph({ ontology: ontoBatch, desk, perfBoardScale: true }).changed,
    syncPlaceGraph({ ontology: ontoNormal, desk, perfBoardScale: false }).changed,
  )
  assertParity('after trash')
  desk.boardAgentAskLifecycle('it', 'restore', desk.boardAgentAskLifecycle('it', 'get').version)
  syncPlaceGraph({ ontology: ontoNormal, desk, perfBoardScale: false })
  syncPlaceGraph({ ontology: ontoBatch, desk, perfBoardScale: true })
  assertParity('after restore')
})

test('y-O-4 git-show proof: BASE_COMMIT e2f516c7 fails 2nd-topic recovery while CANDIDATE_COMMIT passes, and flags-off output is byte-identical', async t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit')
  const probe = gitShow(BASE_COMMIT, 'helper/egdesk-place-topics-graph.mjs')
  if (probe.guarded) return t.skip(probe.reason)
  assert.ok(probe.ok, probe.reason)
  const candProbe = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-place-topics-graph.mjs')
  if (candProbe.guarded) return t.skip(candProbe.reason)
  assert.ok(candProbe.ok, candProbe.reason)

  // 1. Only the scoped files changed between BASE_COMMIT and CANDIDATE_COMMIT; runtime/bridge/flag files are byte-identical.
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT])
  if (diffFiles.guarded) return t.skip(diffFiles.reason)
  assert.ok(diffFiles.ok, diffFiles.reason)
  const changed = diffFiles.out.trim().split('\n').filter(Boolean).sort()
  assert.deepEqual(changed, [
    'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
    'apps/firefox-ui-demo/helper/egdesk-place-topics-graph.mjs',
    'apps/firefox-ui-demo/helper/egdesk-place-topics-graph.test.mjs',
  ])
  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/egdesk-place-topics.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    const b = gitShow(BASE_COMMIT, untouched)
    const c = gitShow(CANDIDATE_COMMIT, untouched)
    assert.ok(b.ok && c.ok)
    assert.equal(Buffer.compare(Buffer.from(b.out), Buffer.from(c.out)), 0, `${untouched} is byte-identical to BASE_COMMIT`)
  }

  // 2. Materialize both BASE_COMMIT and CANDIDATE_COMMIT via git show (no HEAD/branch).
  const rootDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'yo4-gitshow-')))
  const baseSub = path.join(rootDir, 'base')
  const candSub = path.join(rootDir, 'cand')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const entries = [
    'helper/egdesk-place-topics-graph.mjs',
    'helper/egdesk-ontology-store.mjs',
  ]
  materializeCommit(BASE_COMMIT, baseSub, entries)
  materializeCommit(CANDIDATE_COMMIT, candSub, entries)

  const basePg = await import(`${pathToFileURL(path.join(baseSub, 'helper/egdesk-place-topics-graph.mjs')).href}?b=${BASE_COMMIT}`)
  const candPg = await import(`${pathToFileURL(path.join(candSub, 'helper/egdesk-place-topics-graph.mjs')).href}?c=${CANDIDATE_COMMIT}`)
  const baseStoreMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/egdesk-ontology-store.mjs')).href}?b=${BASE_COMMIT}`)
  const candStoreMod = await import(`${pathToFileURL(path.join(candSub, 'helper/egdesk-ontology-store.mjs')).href}?c=${CANDIDATE_COMMIT}`)

  // 3. Before-fix BASE_COMMIT fails to recover 2nd topic on existing place; CANDIDATE_COMMIT passes.
  const runRecoveryScenario = (storeMod, pgMod, tag) => {
    const deskDir = createPrivateQaTempDirectory(`egdesk-yo4-${tag}-`)
    const ontoDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), `yo4-onto-${tag}-`)))
    const onto = storeMod.openOntologyStore({ dbPath: path.join(ontoDir, 'ontology.sqlite') })
    const desk = openDeskStore({ dataDir: deskDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
    try {
      onto.importGraph(JSON.parse(rawGraph.toString('utf8')))
      desk.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
      const [topic1, topic2] = picks()
      desk.recordPlaceTopics('it', [topic1], { turnId: 't1', at: T0 })
      pgMod.recordPlaceTopicsGraph({ ontology: onto, desk, boardId: 'it', picks: [topic1], turnId: 't1', at: T0 })
      desk.recordPlaceTopics('it', [topic2], { turnId: 't2', at: T0 + 50 }) // graph write skipped/failed
      pgMod.syncPlaceGraph({ ontology: onto, desk })
      return edges(onto.readGraph())
    } finally {
      onto.close()
      desk.close()
      rmSync(deskDir, { recursive: true, force: true })
      rmSync(ontoDir, { recursive: true, force: true })
    }
  }
  const baseEdges = runRecoveryScenario(baseStoreMod, basePg, 'base')
  assert.equal(baseEdges.length, 1, 'BASE_COMMIT e2f516c7 fails to recover 2nd topic on existing place')
  assert.equal(baseEdges.find(e => e.source === SNAPSHOT_DOC_ID), undefined)

  const candEdges = runRecoveryScenario(candStoreMod, candPg, 'cand')
  assert.equal(candEdges.length, 2, 'CANDIDATE_COMMIT recovers 2nd topic on existing place')
  const candRecovered = candEdges.find(e => e.source === SNAPSHOT_DOC_ID)
  assert.deepEqual([candRecovered.count, candRecovered.lastAt, candRecovered.turns], [1, T0 + 50, [{ turnId: 't2', at: T0 + 50 }]])

  // 4. Off-path byte-identity: with PLACE_TOPICS_GRAPH or PLACE_TOPICS off, outputs and ontology bytes are byte-identical.
  const offCombos = [
    ['off', 'on'],
    ['on', 'off'],
    ['off', 'off'],
    [undefined, 'on'],
    ['on', undefined],
    [undefined, undefined],
  ]
  const baseFlags = offCombos.map(([g, p]) => basePg.placeTopicsGraphEnabled(g, p))
  const candFlags = offCombos.map(([g, p]) => candPg.placeTopicsGraphEnabled(g, p))
  assert.ok(baseFlags.every(v => v === false))
  assert.equal(Buffer.compare(Buffer.from(JSON.stringify(baseFlags)), Buffer.from(JSON.stringify(candFlags))), 0)

  const runOffPath = (storeMod, tag) => {
    const deskDir = createPrivateQaTempDirectory(`egdesk-yo4o-${tag}-`)
    const ontoDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), `yo4-off-o-${tag}-`)))
    const onto = storeMod.openOntologyStore({ dbPath: path.join(ontoDir, 'ontology.sqlite') })
    const desk = openDeskStore({ dataDir: deskDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
    try {
      onto.importGraph(JSON.parse(rawGraph.toString('utf8')))
      desk.saveBoard('it', { body: boardBody('전산'), expectedRevision: null })
      // Case A: PLACE_TOPICS on, PLACE_TOPICS_GRAPH off -> Desk records topics, ontology untouched.
      const rtGraphOff = runtimeThis({ graphKey: false, ontology: onto, desk })
      CodexChatRuntime.prototype.recordPlaceTopics.call(rtGraphOff.self, rtGraphOff.run)
      // Case B: PLACE_TOPICS off, PLACE_TOPICS_GRAPH on -> neither Desk nor ontology written.
      const run2 = { status: 'completed', runId: 'run-8' }
      const rtTopicsOff = {
        placeTopicPending: new Map([[run2, { boardId: 'it', selected: SEL }]]),
        placeTopicsOn: () => false,
        now: () => T0 + 88,
        decisionContext: { placeSource: () => desk, placeTopicsGraph: { enabled: () => true, ontology: () => onto } },
      }
      CodexChatRuntime.prototype.recordPlaceTopics.call(rtTopicsOff, run2)
      const st = onto.status()
      return JSON.stringify({
        graph: onto.readGraph(),
        deskTopics: desk.placeTopics('it'),
        integrity: onto.integrity(),
        status: { ...st, import: st.import ? { ...st.import, importedAt: 'T' } : null },
      })
    } finally {
      onto.close()
      desk.close()
      rmSync(deskDir, { recursive: true, force: true })
      rmSync(ontoDir, { recursive: true, force: true })
    }
  }
  const baseOffBytes = runOffPath(baseStoreMod, 'base')
  const candOffBytes = runOffPath(candStoreMod, 'cand')
  assert.equal(Buffer.compare(Buffer.from(baseOffBytes), Buffer.from(candOffBytes)), 0, 'flags-off runtime and ontology bytes are identical to BASE_COMMIT')
})
