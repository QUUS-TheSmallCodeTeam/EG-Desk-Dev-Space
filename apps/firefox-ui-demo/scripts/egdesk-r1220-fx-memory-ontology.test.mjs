import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { graphForAgent, stripProhibitedFromGraph } from '../helper/egdesk-ontology-agent-scope.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs'
import { buildOntologyWorldModel, collectProhibitedRecords, filterProhibitedGraph } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'

const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url)))
const lists = ['added', 'removed', 'changes']
const a = { agentProfileId: 'a', agentLabel: 'A' }
const b = { agentProfileId: 'b', agentLabel: 'B' }
const marker = 'synthetic blocked text'
const row = (list, record, props = {}) => ({
  kind: 'conflict_resolve', changeId: 'log', provenance: { messageSnippet: marker },
  [list]: [{ collection: 'nodes', key: 'r', record: { id: 'r', body: marker, ...record } }], ...props,
})
const graph = (entry, prohibitions = []) => ({ nodes: [], edges: [], snapshots: [], occurrences: [], prohibitions, membrainLog: [entry] })
const projections = g => [stripProhibitedFromGraph(g), ...['b', null, 'a'].map(id => graphForAgent(g, id)), filterProhibitedGraph(g, collectProhibitedRecords(g).ids)]
function assertHidden(g, label) {
  const clean = { changeId: 'clean', kind: 'person_record', provenance: { messageSnippet: 'public text' } }
  const input = { ...g, membrainLog: [...g.membrainLog, clean] }
  const world = JSON.stringify(buildOntologyWorldModel(input))
  assert.equal(world.includes(marker), false, `world: ${label}`)
  assert.ok(world.includes('public text'), `clean row: ${label}`)
  for (const view of projections(input)) assert.deepEqual(view.membrainLog, [clean], label)
}

for (const list of lists) {
  test(`redacted: ${list} cannot carry a prohibited record`, () => {
    for (const kind of ['conflict_resolve', 'forbid']) {
      assertHidden(graph(row(list, { prohibited: true }, { kind, redacted: true })), kind)
    }
  })
}
const refs = ['sourceRef', 'targetRef', 'fromRef', 'toRef', 'factId', 'nodeId', 'conceptId', 'aboutConceptId',
  'targetId', 'subjectId', 'refId', 'source', 'target', 'declaredBy']
test('references: blocked IDs in all three log lists', () => {
  for (const ref of refs) for (const list of lists) {
    assertHidden(graph(row(list, { [ref]: 'x' }), [{ factId: 'x' }]), `${list}.${ref}`)
  }
})
test('changes: before and after are payloads even without record', () => {
  for (const side of ['before', 'after']) for (const fields of [{ prohibited: true }, { sourceRef: 'x' }]) {
    const entry = row('changes', {}, { redacted: true, changes: [{ key: 'r', [side]: { body: marker, ...fields } }] })
    assertHidden(graph(entry, fields.sourceRef ? [{ nodeId: 'x' }] : []), side)
  }
})
for (const flag of ['prohibited', 'forbidden', 'forbid', 'doNotRemember']) {
  test(`world: removed-only ${flag} activates filtering without a blocked ID`, () => {
    const g = graph(row('removed', { [flag]: true }))
    const collected = collectProhibitedRecords(g)
    assert.equal(collected.hasProhibited, true)
    assert.equal(collected.ids.size, 0)
    assertHidden(g, flag)
  })
}
test('world: forbid removed key blocks a different referencing row', () => {
  for (const list of ['removed', 'added', 'changes']) {
    const g = graph(row(list, {}, { kind: 'forbid' }))
    g.membrainLog.push(row('removed', {}, { changeId: 'other' }))
    assert.deepEqual([...collectProhibitedRecords(g).ids], ['r'])
    assertHidden(g, list)
  }
})
test('world: forbid record ID is not masked by a distinct removal key', () => {
  const g = graph(row('removed', { id: 'x' }, { kind: 'forbid' }))
  g.membrainLog.push(row('added', {}, { changeId: 'other', added: [{ key: 'other', record: { source: 'x' } }] }))
  assert.deepEqual(collectProhibitedRecords(g).ids, new Set(['r', 'x']))
  assertHidden(g, 'removed.record.id')
})

test('references: a second blocked rule ID is not masked by the first', () => {
  for (const field of ['subjectId', 'conceptId', 'targetId']) {
    assertHidden(graph(row('removed', { about: 'x' }), [{ factId: 'other', [field]: 'x' }]), field)
  }
})

test('redacted: a snippet is not an identifier-only audit entry', () => {
  const entry = { changeId: 'log', kind: 'forbid', redacted: true, removed: [{ key: 'r' }], provenance: { messageSnippet: marker } }
  assertHidden(graph(entry), 'snippet')
  const audit = { ...entry, provenance: {}, changes: [{ collection: 'nodes', key: 'r', before: {}, after: {} }] }
  for (const view of projections(graph(audit)).slice(0, 4)) assert.deepEqual(view.membrainLog, [audit])
})

function open(t, g = structuredClone(seed)) {
  const dir = mkdtempSync(join(tmpdir(), 'egd-memory-'))
  const store = openOntologyStore({ dbPath: join(dir, 'ontology.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.importGraph({ ...g, nodeCount: g.nodes.length, edgeCount: g.edges.length })
  return store
}
const fact = (id, props) => ({
  id, label: id, type: 'fact', layer: 'virtual', about: 'ram', summary: id, value: id, body: id,
  aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [], ...props,
})
const edge = (source, target, relation = 'contradicts') => ({ id: `edge-${source}-${target}`, source, target, relation, kind: 'conflict', declaredBy: null })
function pair(t, keep, peer, prohibitions = [], superseder = null) {
  const g = structuredClone(seed)
  g.nodes.push(fact('ka', keep), fact('pb', peer))
  if (superseder) {
    g.nodes.push(fact('x', superseder))
    g.edges.push(edge('x', 'ka', 'supersedes'), edge('ka', 'pb'))
  }
  return open(t, { ...g, prohibitions })
}
const resolve = (s, peers = ['pb']) => s.resolveFactConflict({ keepFactId: 'ka', supersedeFactIds: peers })
const read = (s, id) => s.readGraph().nodes.find(n => n.id === id)
function assertUnchanged(s, action, code, httpStatus = 409) {
  const before = s.readGraph()
  if (code) assert.throws(action, { code, httpStatus })
  else assert.equal(action().status, 'noop')
  assert.deepEqual(s.readGraph(), before)
  assert.equal(s.integrity().ok, true)
}
for (const [label, props] of [['other Agent', { scope: a }], ['prohibited', { prohibited: true }], ['invalid scope', { scope: {} }]]) {
  test(`superseder: ${label} leaves X -> K and P intact`, t => {
    const s = pair(t, { supersededBy: 'x' }, {}, [], props)
    assert.equal(read(s, 'ka').supersededBy, 'x')
    assert.ok(s.readGraph().edges.some(e => e.source === 'x' && e.target === 'ka' && e.relation === 'supersedes'))
    for (const peers of [['pb'], null]) assertUnchanged(s, () => resolve(s, peers), 'ONTOLOGY_CHANGE_REFUSED', 404)
  })
}
for (const [label, keep, rule] of [
  ['subjectId with about', { about: 'macbook', subjectId: 'ram' }, { nodeId: 'ram' }],
  ['aboutConceptId', { about: null, aboutConceptId: 'ram' }, { nodeId: 'ram' }],
  ['subjectId rule', {}, { subjectId: 'ram' }], ['conceptId rule', {}, { conceptId: 'ram' }],
  ['second rule ID', {}, { factId: 'other', targetId: 'ram' }],
]) {
  test(`subject: ${label} rejects both keep and peer`, t => {
    const clean = { about: 'macbook' }
    for (const s of [pair(t, keep, clean, [rule]), pair(t, clean, keep, [rule])]) {
      assertUnchanged(s, () => resolve(s), 'ONTOLOGY_CHANGE_REFUSED')
    }
  })
}
const record = (s, factText, subjectTitle = 'SynthU') => s.recordPersonFact({ subjectTitle, factText, timeSlice: 'present' })
const edit = (s, factId, newFactText, timeSlice = 'future') => s.editPersonFact({ factId, newFactText, timeSlice })
for (const value of ['Secret X', 'SECRET X', 'Secret   X', 'Ｓecret X', 'secret x']) {
  test(`peer: forbidden predecessor ${value}`, t => {
    const s = open(t)
    const first = record(s, 'Secret X')
    const keep = edit(s, first.factId, 'Other Y')
    const last = edit(s, keep.factId, value, 'past')
    s.applyMemoryForbid({ factId: last.factId })
    assert.ok(read(s, first.factId))
    assertUnchanged(s, () => s.resolveFactConflict({ keepFactId: keep.factId, supersedeFactIds: [first.factId] }), 'MEMORY_PROHIBITED')
  })
}
for (const manual of [true, false]) {
  test(`peer: forbidden active fact ${manual ? 'explicit' : 'automatic'}`, t => {
    const source = open(t)
    const note = text => source.applyFactNote({ aboutConceptId: 'ram', label: 'RAM', text, provenance: { confirmationId: 'c' } }).nodeId
    const peer = note('Secret X'), forbidden = note('secret x'), keep = note('safe Y')
    source.applyMemoryForbid({ factId: forbidden })
    const g = source.readGraph()
    g.edges.push(edge(peer, keep))
    const s = open(t, g)
    assert.ok(read(s, peer))
    assertUnchanged(s, () => s.resolveFactConflict({ keepFactId: keep, supersedeFactIds: manual ? [peer] : null }), manual ? 'MEMORY_PROHIBITED' : null)
  })
}

async function checkConfirmation(s, owner) {
  const answers = { plan: '회사 서버 · 미래', transition_kind: 'changed', plan_part: '해당 없음' }
  const client = { async decide({ questions }) {
    const result = Object.create(null)
    for (const q of questions) {
      const value = answers[q.name] ?? q.choices[0].value
      result[q.name] = { type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] }
    }
    return { answers: result, model: 'fake', usage: { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }, latencyMs: 1 }
  } }
  const m = createMembrainOntology({ enabled: () => true, store: () => s, client, writeText: async () => '# x\n\nNAS update.' })
  const { proposalId } = await m.propose({ message: 'Move server to NAS', turn: { conversationId: owner } })
  const confirm = id => m.confirm({ proposalId, turn: id === undefined ? undefined : { conversationId: id, runId: 'r' } })
  const first = confirm('a')
  assert.equal(first.status, 'running')
  assert.ok(first.jobId)
  const check = id => {
    const answer = confirm(id)
    const same = id === 'a' || id === undefined
    assert.equal(answer.status, same ? 'running' : 'turn_mismatch')
    assert.equal(answer.jobId, same ? first.jobId : undefined)
  }
  for (const id of ['a', 'b', 'c']) check(id)
  for (let i = 0; i < 200 && m.job(first.jobId)?.status === 'running'; i++) await delay(5)
  assert.equal(m.job(first.jobId).status, 'done')
  for (const id of ['a', 'b', 'c', 'A', 'd', undefined]) check(id)
}

test('normal: INT recording, same-scope conflicts, log views and confirmations (17 rows)', async t => {
  for (const value of ['Alpha', 'New Value', 'test  2', '수요일', 'Ｔa']) {
    const s = open(t), first = record(s, value)
    assert.equal(first.status, 'recorded')
    assert.equal(record(s, value).reason, 'duplicate_fact')
    assert.equal(edit(s, first.factId, value, 'present').reason, 'duplicate_fact')
    const changed = edit(s, first.factId, value + 'X')
    assert.equal(changed.status, 'edited')
    s.applyMemoryForbid({ factId: changed.factId })
    const other = record(s, 'other', 'SynthV')
    assert.equal(read(s, first.factId).supersededBy, null)
    assert.equal(s.mergeSubjects({ targetId: first.subjectId, sourceId: other.subjectId }).status, 'merged')
    assert.equal(s.integrity().ok, true)
  }
  for (const scope of [undefined, a, b, null, { agentProfileId: 'x' }]) {
    const props = scope === undefined ? {} : { scope }
    const s = pair(t, props, props)
    assert.equal(resolve(s).status, 'resolved')
    assert.equal(read(s, 'pb').supersededBy, 'ka')
    assert.equal(s.integrity().ok, true)
  }
  const counts = g => projections(g).map(v => v.membrainLog.length).join('')
  for (const list of lists) assert.equal(counts(graph(row(list, {}))), '11111')
  assert.equal(counts(graph({ changeId: 'log', kind: 'forbid', targetId: 'r', removed: [{ key: 'r' }], provenance: {} })), '11110')
  assert.equal(counts(graph(row('removed', { about: 'q' }), ['z'])), '11111')
  for (const owner of ['a', '']) await checkConfirmation(open(t), owner)
})

for (const kind of ['forbid', 'person_record']) {
  for (const [field, payload] of [
    ['about', { about: `SynthU: ${marker}` }],
    ['quote', { provenance: { evidence: [{ turnId: 'r' }, { turnId: 's', quote: marker }] } }],
  ]) {
    test(`audit: ${kind} with residual ${field} is not an identifier-only row`, () => {
      const audit = { kind, changeId: 'log', redacted: true, removed: [{ collection: 'nodes', key: 'blocked' }] }
      const rules = [{ factId: 'blocked' }]
      for (const view of projections(graph(audit, rules)).slice(0, 4)) assert.deepEqual(view.membrainLog, [audit])
      assertHidden(graph({ ...audit, ...payload }, rules), `${kind}.${field}`)
    })
  }
}

for (const kind of ['person_record', 'person_edit']) {
  test(`audit: partially redacted ${kind} cannot retain the stored summary in about`, t => {
    const s = open(t)
    const original = record(s, marker)
    if (kind === 'person_edit') edit(s, original.factId, `${marker} edited`)
    const entry = s.readGraph().membrainLog.find(item => item.kind === kind)
    assert.ok(entry.about.includes(marker))
    const added = entry.added.map(({ collection, key }) => ({ collection, key }))
    const partial = { kind, changeId: entry.changeId, redacted: true, about: entry.about, added }
    assertHidden(graph(partial, [{ factId: added.at(-1).key }]), kind)
  })
}

for (const side of ['before', 'after']) {
  for (const field of ['id', 'snapshotId', 'refId']) {
    test(`forbid changes: ${side}.${field} and the distinct key both block subsequent references`, () => {
      const changes = [{ collection: 'nodes', key: 'k', [side]: { [field]: 'blocked' } }]
      const g = graph({ kind: 'forbid', changeId: 'ban', changes })
      g.membrainLog.push(row('removed', { source: 'blocked' }), row('added', { target: 'k' }, { changeId: 'other' }))
      assertHidden(g, `${side}.${field}`)
      assert.deepEqual(collectProhibitedRecords(g).ids, new Set(['k', 'blocked']))
    })
  }
}
