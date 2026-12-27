// Round 20261220 lane/memory: regression tests for confirmed ontology forbid,
// prior-version resurrection, cross-scope conflict resolution, agent-scope log
// redaction, and confirm() turn isolation bugs. Synthetic fixtures only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { graphForAgent, stripProhibitedFromGraph } from '../helper/egdesk-ontology-agent-scope.mjs'
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs'
import { collectProhibitedRecords, filterProhibitedGraph } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const SEED = JSON.parse(readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))

const makeFixture = (t) => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-mem-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(structuredClone(SEED))
  t.after(() => {
    try { store.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store }
}

const waitJob = async (m, jobId) => {
  for (let i = 0; i < 200; i++) {
    const j = m.job(jobId)
    if (j && j.status !== 'running') return j
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('job did not finish')
}

test('memory-1: recordPersonFact and editPersonFact reject prohibited value with MEMORY_PROHIBITED before duplicate_fact', (t) => {
  const { store } = makeFixture(t)
  const u = store.recordPersonFact({ subjectTitle: 'SynthUserU', factText: 'Monday morning', timeSlice: 'present' })
  assert.equal(u.status, 'recorded')
  const f0 = u.factId
  const f1 = store.editPersonFact({ factId: f0, newFactText: 'Monday morning', timeSlice: 'future' })
  assert.equal(f1.status, 'edited')

  store.applyMemoryForbid({ factId: f1.factId })

  // Re-recording the forbidden value must throw MEMORY_PROHIBITED (409), never duplicate_fact leaking an existing id.
  assert.throws(
    () => store.recordPersonFact({ subjectId: u.subjectId, factText: 'Monday   morning' }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )

  // Editing another fact on the same subject to the forbidden value must also throw MEMORY_PROHIBITED (409).
  const other = store.recordPersonFact({ subjectId: u.subjectId, factText: 'Wednesday afternoon', timeSlice: 'present' })
  assert.equal(other.status, 'recorded')
  assert.throws(
    () => store.editPersonFact({ factId: other.factId, newFactText: 'monday morning' }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )
})

test('memory-2: applyMemoryForbid does not resurrect identical-value predecessor F0 when forbidding F1, while preserving different-value predecessor and other user V', (t) => {
  const { store } = makeFixture(t)
  const u = store.recordPersonFact({ subjectTitle: 'SynthUserU', factText: 'Monday morning', timeSlice: 'present' })
  const v = store.recordPersonFact({ subjectTitle: 'SynthUserV', factText: 'Monday morning', timeSlice: 'present' })
  const f1 = store.editPersonFact({ factId: u.factId, newFactText: 'Monday morning', timeSlice: 'future' })

  store.applyMemoryForbid({ factId: f1.factId })

  const after = store.readGraph()
  assert.equal(after.nodes.some(n => n.id === f1.factId), false, 'forbidden F1 removed')
  assert.equal(after.nodes.some(n => n.id === u.factId), false, 'identical-value predecessor F0 must not be resurrected')
  assert.equal(after.nodes.some(n => n.id === v.factId), true, 'independent user V fact must remain intact')
  assert.equal(store.integrity().ok, true)

  const prohibited = collectProhibitedRecords(after)
  const filtered = filterProhibitedGraph(after, prohibited.ids)
  assert.equal(filtered.nodes.some(n => n.id === u.factId || n.id === f1.factId), false)
  assert.equal(filtered.nodes.some(n => n.id === v.factId), true)
  assert.equal(graphForAgent(after, null).nodes.some(n => n.id === u.factId || n.id === f1.factId), false)

  // Different-value predecessor must still be restored to active.
  const w0 = store.recordPersonFact({ subjectTitle: 'SynthUserW', factText: '32GB', timeSlice: 'present' })
  const w1 = store.editPersonFact({ factId: w0.factId, newFactText: '64GB', timeSlice: 'present' })
  store.applyMemoryForbid({ factId: w1.factId })
  const wAfter = store.readGraph()
  assert.equal(wAfter.nodes.some(n => n.id === w1.factId), false)
  const w0After = wAfter.nodes.find(n => n.id === w0.factId)
  assert.ok(w0After, 'different-value predecessor must remain')
  assert.equal(w0After.supersededBy, null, 'different-value predecessor restored to active')
})

test('memory-3: stripProhibitedFromGraph and graphForAgent hide unredacted membrainLog.removed records', (t) => {
  const { store } = makeFixture(t)
  const graph = store.readGraph()
  const secretBody = 'synth-removed-secret-canary-4821'
  const privateBody = 'synth-agent-a-removed-private-9137'
  const prohibitedNode = {
    id: 'fact-removed-prohibited',
    type: 'fact',
    about: 'macbook',
    value: secretBody,
    body: secretBody,
    prohibited: true,
  }
  const agentANode = {
    id: 'fact-removed-agent-a',
    type: 'fact',
    about: 'macbook',
    value: privateBody,
    body: privateBody,
    scope: { agentProfileId: 'agent-a', agentLabel: 'Agent A' },
  }
  graph.prohibitions = [{ factId: prohibitedNode.id }]
  graph.membrainLog = [
    {
      changeId: 'chg-removed-prohibited',
      kind: 'conflict_resolve',
      removed: [{ collection: 'nodes', key: prohibitedNode.id, record: prohibitedNode }],
      added: [],
      changes: [],
    },
    {
      changeId: 'chg-removed-agent-a',
      kind: 'conflict_resolve',
      removed: [{ collection: 'nodes', key: agentANode.id, record: agentANode }],
      added: [],
      changes: [],
    },
  ]

  const stripped = stripProhibitedFromGraph(graph)
  assert.equal(JSON.stringify(stripped.membrainLog).includes(secretBody), false, 'stripProhibitedFromGraph must hide removed prohibited record')

  const forB = graphForAgent(graph, 'agent-b')
  assert.equal(JSON.stringify(forB.membrainLog).includes(secretBody), false, 'graphForAgent must hide removed prohibited record')
  assert.equal(JSON.stringify(forB.membrainLog).includes(privateBody), false, 'graphForAgent must hide removed Agent A record from Agent B')
})

test('memory-4: resolveFactConflict refuses cross-scope superseding and prohibited facts', (t) => {
  const { store } = makeFixture(t)
  const commonFact = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM',
    text: 'Common value 16GB',
    provenance: { confirmationId: 'conf-c1' },
  })
  const agentAFact = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM',
    text: 'Agent A private value 32GB',
    scope: { agentProfileId: 'agent-a', agentLabel: 'Agent A' },
    provenance: { confirmationId: 'conf-a1' },
  })
  const agentBFact = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM',
    text: 'Agent B private value 64GB',
    scope: { agentProfileId: 'agent-b', agentLabel: 'Agent B' },
    provenance: { confirmationId: 'conf-b1' },
  })

  // Agent A fact must not supersede common or Agent B fact.
  assert.throws(
    () => store.resolveFactConflict({ keepFactId: agentAFact.nodeId, supersedeFactIds: [commonFact.nodeId] }),
    err => err?.code === 'ONTOLOGY_CHANGE_REFUSED',
  )
  assert.throws(
    () => store.resolveFactConflict({ keepFactId: agentAFact.nodeId, supersedeFactIds: [agentBFact.nodeId] }),
    err => err?.code === 'ONTOLOGY_CHANGE_REFUSED',
  )
  const after = store.readGraph()
  assert.equal(after.nodes.find(n => n.id === commonFact.nodeId)?.supersededBy ?? null, null)
  assert.equal(after.nodes.find(n => n.id === agentBFact.nodeId)?.supersededBy ?? null, null)
})

test('memory-5: confirm() returns turn_mismatch for another conversation even after the proposal was already confirmed', async (t) => {
  const { store } = makeFixture(t)
  const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }
  const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] })
  const client = {
    decide: async req => {
      const answers = Object.create(null)
      for (const q of req.questions) {
        const values = q.choices.map(c => c.value)
        answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice('changed') : q.name === 'plan_part' ? choice('해당 없음') : choice(values[0])
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = createMembrainOntology({
    enabled: () => true,
    store: () => store,
    client,
    writeText: async () => '# x\n\nNAS migration plan update.',
  })
  const p = await m.propose({ message: 'Move server to NAS', turn: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' } })
  assert.equal(p.status, 'proposal')

  const first = m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' } })
  assert.equal(first.status, 'running')
  await waitJob(m, first.jobId)

  // Same conversation retry returns the existing jobId.
  const sameRetry = m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'conv-1', runId: 'r2', answerId: 'a2' } })
  assert.equal(sameRetry.status, 'running')
  assert.equal(sameRetry.jobId, first.jobId)

  // Different conversation must get turn_mismatch, never the first conversation's jobId.
  const otherConv = m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'conv-2', runId: 'r9', answerId: 'a9' } })
  assert.equal(otherConv.status, 'turn_mismatch')
  assert.equal(otherConv.jobId, undefined)
})

test('memory-6: active duplicate alongside prohibition still throws MEMORY_PROHIBITED independently of predecessor removal', (t) => {
  const { store } = makeFixture(t)
  const f1 = store.applyFactNote({ aboutConceptId: 'ram', label: 'RAM', text: '128GB custom synth', provenance: { confirmationId: 'conf-r6-1' } })
  const f2 = store.applyFactNote({ aboutConceptId: 'ram', label: 'RAM', text: '128GB custom synth', provenance: { confirmationId: 'conf-r6-2' } })
  store.applyMemoryForbid({ factId: f2.nodeId })
  assert.ok(store.readGraph().nodes.some(n => n.id === f1.nodeId), 'independent active duplicate remains for this isolated test')

  assert.throws(
    () => store.recordPersonFact({ subjectId: 'ram', factText: '128GB custom synth' }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )
  assert.throws(
    () => store.editPersonFact({ factId: f1.nodeId, newFactText: '128GB custom synth' }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )
})

test('memory-7: mergeSubjects refuses moving a fact whose value is prohibited on targetId', (t) => {
  const { store } = makeFixture(t)
  const a = store.recordPersonFact({ subjectTitle: 'MergeTargetA', factText: 'Secret Merge Value', timeSlice: 'present' })
  store.applyMemoryForbid({ factId: a.factId })
  const target = store.recordPersonFact({ subjectTitle: 'MergeTargetA', factText: 'Keep Benign', timeSlice: 'present' })
  const b = store.recordPersonFact({ subjectTitle: 'MergeSourceB', factText: 'Secret Merge Value', timeSlice: 'present' })

  assert.throws(
    () => store.mergeSubjects({ targetId: target.subjectId, sourceId: b.subjectId }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )
  const after = store.readGraph()
  assert.equal(after.nodes.find(n => n.id === b.factId)?.about, b.subjectId, 'fact must stay on source after refused merge')
})

test('memory-8: applyMemoryForbid checks existing prohibitions on F0(X)->F1(Y)->F2(X) and summary-only legacy F0', (t) => {
  const { store } = makeFixture(t)
  const f0 = store.recordPersonFact({ subjectTitle: 'ChainUserU', factText: 'Secret X', timeSlice: 'past' })
  const f1 = store.editPersonFact({ factId: f0.factId, newFactText: 'Benign Y', timeSlice: 'present' })
  const f2 = store.editPersonFact({ factId: f1.factId, newFactText: 'Secret X', timeSlice: 'future' })

  store.applyMemoryForbid({ factId: f2.factId })
  assert.equal(store.readGraph().nodes.some(n => n.id === f1.factId), true)
  store.applyMemoryForbid({ factId: f1.factId })
  assert.equal(store.readGraph().nodes.some(n => n.id === f0.factId), false, 'already-forbidden F0(X) must not resurrect when F1(Y) is forbidden')

  // Summary-only legacy fact without value/displayFact
  const legacySeed = structuredClone(SEED)
  legacySeed.nodes.push({
    id: 'fact-legacy-summary-only',
    label: 'Legacy',
    type: 'fact',
    layer: 'virtual',
    summary: 'Legacy Monday morning',
    about: 'ram',
    subjectId: 'ram',
    timeSlice: 'present',
    body: '# Legacy',
    aliases: [],
    abbreviations: {},
    relations: {},
    relationEdges: [],
    viewCells: [],
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
  })
  legacySeed.nodeCount = legacySeed.nodes.length
  const dir2 = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-leg-')))
  const store2 = openOntologyStore({ dbPath: path.join(dir2, 'ontology.sqlite') })
  store2.importGraph(legacySeed)
  t.after(() => { try { store2.close() } catch {} rmSync(dir2, { recursive: true, force: true }) })

  const edited = store2.editPersonFact({ factId: 'fact-legacy-summary-only', newFactText: 'Legacy Monday morning', timeSlice: 'future' })
  store2.applyMemoryForbid({ factId: edited.factId })
  assert.equal(store2.readGraph().nodes.some(n => n.id === 'fact-legacy-summary-only'), false, 'summary-only predecessor F0 must not resurrect')
})

test('memory-9: resolveFactConflict rejects malformed scope, prohibited subject, hash-forbidden F0, common->agent, and ignores cross-scope BFS', (t) => {
  const { store } = makeFixture(t)
  const commonFact = store.applyFactNote({ aboutConceptId: 'ram', label: 'RAM', text: 'Common value A', provenance: { confirmationId: 'c9-1' } })
  const agentAFact = store.applyFactNote({ aboutConceptId: 'ram', label: 'RAM', text: 'Agent A value B', scope: { agentProfileId: 'agent-a', agentLabel: 'A' }, provenance: { confirmationId: 'c9-2' } })

  // Common -> agent explicit supersede refused
  assert.throws(
    () => store.resolveFactConflict({ keepFactId: commonFact.nodeId, supersedeFactIds: [agentAFact.nodeId] }),
    err => err?.code === 'ONTOLOGY_CHANGE_REFUSED' && err?.httpStatus === 404,
  )

  // Cross-scope contradicts edge ignored by auto BFS
  const gBfs = store.readGraph()
  gBfs.edges.push({ id: 'cross-contradicts-r9', source: commonFact.nodeId, target: agentAFact.nodeId, relation: 'contradicts', declaredBy: null, kind: 'conflict' })
  gBfs.edgeCount = gBfs.edges.length
  const dirBfs = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-bfs-')))
  const storeBfs = openOntologyStore({ dbPath: path.join(dirBfs, 'ontology.sqlite') })
  storeBfs.importGraph(gBfs)
  t.after(() => { try { storeBfs.close() } catch {} rmSync(dirBfs, { recursive: true, force: true }) })
  assert.equal(storeBfs.resolveFactConflict({ keepFactId: commonFact.nodeId }).status, 'noop')

  // Malformed scope: {} fails closed
  const gMal = structuredClone(SEED)
  gMal.nodes.push(
    { id: 'fact-mal-scope', label: 'Bad', type: 'fact', layer: 'virtual', summary: 'bad', value: 'bad', about: 'ram', scope: {}, body: 'bad', aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [] },
    { id: 'fact-good-common', label: 'Good', type: 'fact', layer: 'virtual', summary: 'good', value: 'good', about: 'ram', body: 'good', aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [] },
  )
  gMal.nodeCount = gMal.nodes.length
  const dirMal = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-mal-')))
  const storeMal = openOntologyStore({ dbPath: path.join(dirMal, 'ontology.sqlite') })
  storeMal.importGraph(gMal)
  t.after(() => { try { storeMal.close() } catch {} rmSync(dirMal, { recursive: true, force: true }) })
  assert.throws(
    () => storeMal.resolveFactConflict({ keepFactId: 'fact-mal-scope', supersedeFactIds: ['fact-good-common'] }),
    err => err?.code === 'ONTOLOGY_CHANGE_REFUSED',
  )

  // Prohibited subject blocks conflict resolution on its facts
  const gPs = structuredClone(SEED)
  gPs.prohibitions = [{ nodeId: 'ram' }]
  gPs.nodes.push(
    { id: 'fact-ps-1', label: 'P1', type: 'fact', layer: 'virtual', summary: 'p1', value: 'p1', about: 'ram', body: 'p1', aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [] },
    { id: 'fact-ps-2', label: 'P2', type: 'fact', layer: 'virtual', summary: 'p2', value: 'p2', about: 'ram', body: 'p2', aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [] },
  )
  gPs.nodeCount = gPs.nodes.length
  const dirPs = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-ps-')))
  const storePs = openOntologyStore({ dbPath: path.join(dirPs, 'ontology.sqlite') })
  storePs.importGraph(gPs)
  t.after(() => { try { storePs.close() } catch {} rmSync(dirPs, { recursive: true, force: true }) })
  assert.throws(
    () => storePs.resolveFactConflict({ keepFactId: 'fact-ps-1', supersedeFactIds: ['fact-ps-2'] }),
    err => err?.code === 'ONTOLOGY_CHANGE_REFUSED' && err?.httpStatus === 409,
  )

  // Hash-forbidden F0 cannot be resurrected by resolveFactConflict
  const f0 = store.recordPersonFact({ subjectTitle: 'ResUser', factText: 'Secret R9', timeSlice: 'past' })
  const f1 = store.editPersonFact({ factId: f0.factId, newFactText: 'Other R9', timeSlice: 'present' })
  const f2 = store.editPersonFact({ factId: f1.factId, newFactText: 'Secret R9', timeSlice: 'future' })
  store.applyMemoryForbid({ factId: f2.factId })
  assert.throws(
    () => store.resolveFactConflict({ keepFactId: f0.factId }),
    err => err?.code === 'MEMORY_PROHIBITED' && err?.httpStatus === 409,
  )
})

test('memory-10: agent-scope short-circuit, unredacted forbid removed, removed edge links, and MapV2 filterProhibitedGraph', (t) => {
  const { store } = makeFixture(t)
  const privateBody = 'synth-short-circuit-private-a-8142'
  const prohibitedBody = 'synth-short-circuit-prohibited-2291'
  const edgeSnippet = 'synth-removed-edge-snippet-6653'

  // 1) graphForAgent short-circuit when NO prohibitions and NO active scoped nodes exist
  const gScopedOnly = store.readGraph()
  gScopedOnly.prohibitions = []
  gScopedOnly.membrainLog = [{
    changeId: 'chg-only-removed-scoped',
    kind: 'conflict_resolve',
    removed: [{ collection: 'nodes', key: 'fact-sc-a', record: { id: 'fact-sc-a', type: 'fact', body: privateBody, scope: { agentProfileId: 'agent-a', agentLabel: 'A' } } }],
    added: [],
    changes: [],
  }]
  assert.notEqual(graphForAgent(gScopedOnly, 'agent-b'), gScopedOnly)
  assert.equal(JSON.stringify(graphForAgent(gScopedOnly, 'agent-b').membrainLog).includes(privateBody), false)
  assert.equal(JSON.stringify(graphForAgent(gScopedOnly, null).membrainLog).includes(privateBody), false)

  // 2) stripProhibitedFromGraph & graphForAgent short-circuit when prohibitions: [] and only removed record is prohibited
  const gProhOnly = store.readGraph()
  gProhOnly.prohibitions = []
  gProhOnly.membrainLog = [{
    changeId: 'chg-only-removed-proh',
    kind: 'conflict_resolve',
    removed: [{ collection: 'nodes', key: 'fact-sc-p', record: { id: 'fact-sc-p', type: 'fact', body: prohibitedBody, prohibited: true } }],
    added: [],
    changes: [],
  }]
  assert.equal(JSON.stringify(stripProhibitedFromGraph(gProhOnly).membrainLog).includes(prohibitedBody), false)
  assert.equal(JSON.stringify(graphForAgent(gProhOnly, null).membrainLog).includes(prohibitedBody), false)

  // 3) Unredacted kind:'forbid' row with removed[].record
  const gUnredForbid = store.readGraph()
  gUnredForbid.prohibitions = [{ factId: 'fact-uf-1' }]
  gUnredForbid.membrainLog = [{
    changeId: 'chg-unred-forbid',
    kind: 'forbid',
    targetId: 'fact-uf-1',
    removed: [{ collection: 'nodes', key: 'fact-uf-1', record: { id: 'fact-uf-1', type: 'fact', body: prohibitedBody } }],
    added: [],
    changes: [],
  }]
  assert.equal(JSON.stringify(stripProhibitedFromGraph(gUnredForbid).membrainLog).includes(prohibitedBody), false)

  // 4) Removed contradicts edge referencing blocked fact via source/target
  const gEdge = store.readGraph()
  gEdge.prohibitions = [{ factId: 'fact-edge-proh' }]
  gEdge.membrainLog = [{
    changeId: 'chg-rem-edge',
    kind: 'conflict_resolve',
    removed: [{ collection: 'edges', key: 'e1', record: { id: 'e1', source: 'fact-edge-proh', target: 'other', relation: 'contradicts', oldSource: { snippet: edgeSnippet } } }],
    added: [],
    changes: [],
  }]
  assert.equal(JSON.stringify(stripProhibitedFromGraph(gEdge).membrainLog).includes(edgeSnippet), false)
  assert.equal(JSON.stringify(filterProhibitedGraph(gEdge, collectProhibitedRecords(gEdge).ids).membrainLog).includes(edgeSnippet), false)

  // 5) MapV2 filterProhibitedGraph hides membrainLog.removed prohibited node record
  const mapFiltered = filterProhibitedGraph(gProhOnly, collectProhibitedRecords(gProhOnly).ids)
  assert.equal(JSON.stringify(mapFiltered.membrainLog).includes(prohibitedBody), false)
})

test('memory-11: confirm() binds turnUsed conversationId when propose omitted conversationId', async (t) => {
  const { store } = makeFixture(t)
  const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }
  const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] })
  const client = {
    decide: async req => {
      const answers = Object.create(null)
      for (const q of req.questions) {
        const values = q.choices.map(c => c.value)
        answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice('changed') : q.name === 'plan_part' ? choice('해당 없음') : choice(values[0])
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => '# x\n\nNAS update.' })
  const p = await m.propose({ message: 'Move server to NAS', turn: {} })
  assert.equal(p.status, 'proposal')

  const first = m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' } })
  assert.equal(first.status, 'running')
  await waitJob(m, first.jobId)

  const other = m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'conv-2', runId: 'r2', answerId: 'a2' } })
  assert.equal(other.status, 'turn_mismatch')
  assert.equal(other.jobId, undefined)
})
