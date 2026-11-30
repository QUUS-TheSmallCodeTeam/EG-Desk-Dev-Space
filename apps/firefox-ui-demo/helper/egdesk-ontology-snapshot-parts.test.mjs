// Round l (L145): flag EGDESK_ONTOLOGY_SNAPSHOT_PARTS. A seeded past snapshot's body is one general sentence; its parts live in occurrences.
import test from 'node:test'
import assert from 'node:assert/strict'
import { candidatesFromOntologyGraph, snapshotPartsText, SNAPSHOT_PARTS_MAX_CHARS, SNAPSHOT_PARTS_MAX_LINES } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'

const occ = (snapshotId, refId, conceptId, parentRef, relation, label) => ({ refId, conceptId, snapshotId, parentRef, relation, layer: 'physical', label })
const doc = (id, snapshotId, body, summary) => ({ id, label: id, type: 'composite_snapshot', layer: 'runtime', summary, body, snapshotId, timeSlice: 'past', snapshotStatus: 'superseded' })
const seeded = () => ({
  nodes: [doc('snapshot.cs.present', 'cs@present', '# 회사 서버 · 과거\n\nThe real subject is `company-server`.', 'Observed present composition.'), { id: 'macbook', label: 'MacBook', type: 'device', layer: 'physical', body: '' }],
  snapshots: [{ snapshotId: 'cs@present', label: '회사 서버 · 과거', timeSlice: 'past', status: 'superseded' }],
  occurrences: [occ('cs@present', 'p.server', 'server', null, 'contains', '회사 서버'), occ('cs@present', 'p.computer', 'computer', 'p.server', 'runs_on', '컴퓨터'), occ('cs@present', 'p.mb', 'macbook', 'p.computer', 'instance_of', 'MacBook'), occ('cs@present', 'p.cpu', 'cpu', 'p.mb', 'composed_of', 'CPU')],
  edges: [],
})
const text = c => c.loadText?.()

test('flag on: the past snapshot document and timeline item carry the parts', () => {
  const list = candidatesFromOntologyGraph(seeded(), { snapshotParts: true })
  const d = list.find(c => c.id === 'ontology:snapshot.cs.present')
  assert.match(text(d), /The real subject is/)
  assert.match(text(d), /- MacBook \(instance_of of 컴퓨터\)/)
  assert.match(text(d), /- CPU \(composed_of of MacBook\)/)
  assert.match(d.summary, /^Observed present composition\. \| Snapshot holds: 회사 서버, 컴퓨터, MacBook, CPU$/)
  const t = list.find(c => c.id === 'ontology-snapshot:cs@present')
  assert.match(t.summary, /MacBook/); assert.match(text(t), /MacBook/)
})
test('flag off or absent: candidates are byte identical', () => {
  const base = JSON.stringify(candidatesFromOntologyGraph(seeded()).map(c => ({ ...c, t: text(c) })))
  assert.equal(JSON.stringify(candidatesFromOntologyGraph(seeded(), { snapshotParts: false }).map(c => ({ ...c, t: text(c) }))), base)
  assert.doesNotMatch(base, /MacBook\s*\(|Snapshot holds/)
})
test('a snapshot whose body already names every part is unchanged (made in conversation)', () => {
  const g = seeded(); g.nodes[0].body = '회사 서버 · 컴퓨터 MacBook CPU'
  const on = candidatesFromOntologyGraph(g, { snapshotParts: true }).find(c => c.id === 'ontology:snapshot.cs.present')
  const off = candidatesFromOntologyGraph(g).find(c => c.id === 'ontology:snapshot.cs.present')
  assert.equal(text(on), text(off)); assert.equal(on.summary, off.summary)
})
test('length limits', () => {
  const g = seeded()
  for (let i = 0; i < 80; i++) g.occurrences.push(occ('cs@present', `x${i}`, 'cpu', 'p.mb', 'composed_of', `Part number ${i} ${'x'.repeat(100)}`))
  const out = snapshotPartsText(g, 'cs@present')
  assert.ok(out.length <= SNAPSHOT_PARTS_MAX_CHARS + 20); assert.ok(out.split('\n').length - 1 <= SNAPSHOT_PARTS_MAX_LINES)
  const d = candidatesFromOntologyGraph(g, { snapshotParts: true }).find(c => c.id === 'ontology:snapshot.cs.present')
  assert.ok(d.summary.length <= 'Observed present composition. | '.length + 200)
})
test('collectDecisionCandidates passes the flag', async () => {
  const run = async flag => (await collectDecisionCandidates({ body: {}, ontologyStore: { readGraph: async () => seeded() }, ...(flag ? { ontologySnapshotParts: true } : {}) })).candidates.find(c => c.id === 'ontology:snapshot.cs.present')
  assert.match(text(await run(true)), /MacBook/); assert.doesNotMatch(text(await run(false)), /MacBook/)
})
