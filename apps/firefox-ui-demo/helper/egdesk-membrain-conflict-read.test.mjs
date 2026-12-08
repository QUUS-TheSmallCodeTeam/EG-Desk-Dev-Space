import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { conflictReadView, CONFLICT_READ_NOTE } from './egdesk-membrain-conflict-read.mjs'

// Round o, lane CONFLICTREAD (flag EGDESK_MEMBRAIN_CONFLICT, default off). Made-up graph, no model.
const thing = { id: 'srv', label: 'Server', type: 'thing', layer: 'virtual', summary: 'the server', body: 'A server.' }
const fact = (id, value, extra = {}) => ({ id, label: id, type: 'fact', layer: 'virtual', summary: value, body: `# ${id}\n\n${value}`, about: 'srv', value, ...extra })
const row = (changeId, nodeId, at, provenance) => ({ changeId, at, kind: 'fact_note', provenance, added: [{ collection: 'nodes', key: nodeId, record: {} }] })
const AUTO = { auto: true }
function graph({ nodes = [], edges = [], log = [] } = {}) {
  return { nodes: [thing, ...nodes], edges, snapshots: [], occurrences: [], referenceEdges: [], membrainLog: log }
}
const edge = (source, target, relation) => ({ id: `${source}:${relation}:${target}`, source, target, relation, kind: relation })
const ids = list => list.map(item => item.id)
const text = c => c.loadText?.() ?? ''

test('superseded fact is left out, the replacing one stays', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2', supersededAt: 't2' }), fact('f2', 'memory 64GB')],
    edges: [edge('f2', 'f1', 'supersedes')], log: [row('c1', 'f1', '2026-01-01T00:00:00Z', AUTO), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.ok(!ids(on).includes('ontology:f1')); assert.ok(ids(on).includes('ontology:f2'))
  assert.ok(!on.some(c => text(c).includes('32GB')))
})

test('scoped replace hides only the superseded fact while an unrelated sibling fact on the same thing stays visible', () => {
  const g = graph({
    nodes: [
      fact('mb1', 'backup Sunday 03:00', { supersededBy: 'mb3', supersededAt: 't3' }),
      fact('mb2', 'owner platform infra team'),
      fact('mb3', 'backup daily 04:00'),
    ],
    edges: [edge('mb3', 'mb1', 'supersedes')],
    log: [row('c1', 'mb1', 't1', AUTO), row('c2', 'mb2', 't2', AUTO), row('c3', 'mb3', 't3', AUTO)],
  })
  const view = conflictReadView(g)
  assert.equal(view.hidden.has('mb1'), true)
  assert.equal(view.hidden.has('mb2'), false)
  assert.equal(view.hidden.has('mb3'), false)
  assert.equal(view.notes.size, 0)
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.equal(ids(on).includes('ontology:mb1'), false)
  assert.equal(ids(on).includes('ontology:mb2'), true)
  assert.equal(ids(on).includes('ontology:mb3'), true)
})

test('person-confirmed fact is never hidden, even when it carries supersededBy', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'memory 64GB')],
    log: [row('c1', 'f1', '2026-01-01T00:00:00Z', { confirmationId: 'x' }), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  assert.ok(ids(candidatesFromOntologyGraph(g, { conflictRead: true })).includes('ontology:f1'))
  const noLog = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'x')] })
  assert.ok(ids(candidatesFromOntologyGraph(noLog, { conflictRead: true })).includes('ontology:f1'), 'no change record: counts as the person\'s')
})

test('contradicting facts are given together with as-of time and source, marked for the engine', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB'), fact('f2', 'memory 64GB')], edges: [edge('f2', 'f1', 'contradicts')],
    log: [row('c1', 'f1', '2026-01-01T00:00:00Z', { confirmationId: 'x' }), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  const one = on.find(c => c.id === 'ontology:f1'), two = on.find(c => c.id === 'ontology:f2')
  for (const c of [one, two]) {
    const t = text(c)
    assert.ok(t.includes(CONFLICT_READ_NOTE)); assert.match(t, /32GB/); assert.match(t, /64GB/)
    assert.match(t, /2026-01-01T00:00:00Z/); assert.match(t, /2026-02-01T00:00:00Z/)
    assert.match(t, /confirmed by the person/); assert.match(t, /recorded automatically/)
    assert.match(c.summary, /Disagreement/)
  }
  assert.ok(!on.find(c => c.id === 'ontology:srv').summary.includes('Disagreement'), 'other nodes untouched')
})

test('a contradiction whose other side is superseded later is no disagreement any more', () => {
  const g = graph({ nodes: [fact('f1', 'a'), fact('f2', 'b', { supersededBy: 'f3' }), fact('f3', 'c')], edges: [edge('f2', 'f1', 'contradicts')],
    log: [row('c1', 'f1', 't1', AUTO), row('c2', 'f2', 't2', AUTO), row('c3', 'f3', 't3', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.ok(!text(on.find(c => c.id === 'ontology:f1')).includes(CONFLICT_READ_NOTE))
  assert.equal(conflictReadView(g).notes.size, 0)
})

test('flag off: the candidates are identical (superseded and contradicting facts as before)', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'memory 64GB'), fact('f3', 'x'), fact('f4', 'y')],
    edges: [edge('f2', 'f1', 'supersedes'), edge('f4', 'f3', 'contradicts')], log: [row('c1', 'f1', 't', AUTO)] })
  const strip = list => JSON.stringify(list.map(c => ({ ...c, text: c.loadText?.() ?? null, loadText: undefined })))
  const off = candidatesFromOntologyGraph(g), explicit = candidatesFromOntologyGraph(g, { conflictRead: false })
  assert.equal(strip(off), strip(explicit)); assert.ok(ids(off).includes('ontology:f1'))
  assert.ok(!off.some(c => text(c).includes(CONFLICT_READ_NOTE)))
  // a graph with no such mark: the same candidates with the flag on
  const plain = graph({ nodes: [fact('f1', 'a')], log: [row('c1', 'f1', 't', AUTO)] })
  assert.equal(strip(candidatesFromOntologyGraph(plain, { conflictRead: true })), strip(candidatesFromOntologyGraph(plain)))
})

test('collectDecisionCandidates passes the option only when asked; the bridge reads the same flag', async () => {
  const g = graph({ nodes: [fact('f1', 'old', { supersededBy: 'f2' }), fact('f2', 'new')], log: [row('c1', 'f1', 't', AUTO)] })
  const store = { readGraph: async () => g }
  const off = await collectDecisionCandidates({ ontologyStore: store })
  const on = await collectDecisionCandidates({ ontologyStore: store, ontologyConflictRead: true })
  assert.ok(off.candidates.some(c => c.id === 'ontology:f1')); assert.ok(!on.candidates.some(c => c.id === 'ontology:f1'))
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /ontologyConflictRead: process\.env\.EGDESK_MEMBRAIN_CONFLICT === 'on'/)
})

test('off identity against the base commit: only flag lines were added to the candidate collector and to the setup mapper', t => {
  const dir = new URL('.', import.meta.url)
  const show = file => { try { return execGitSyncCached(['show', `bd306cdd:apps/firefox-ui-demo/helper/${file}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
  const files = ['egdesk-decision-candidates.mjs', 'egdesk-context-setup.mjs']
  const bases = files.map(show)
  if (bases.some(b => b === null)) return t.skip('base commit not in this checkout')
  files.forEach((file, i) => {
    const added = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').split('\n').filter(l => !bases[i].split('\n').includes(l))
    assert.ok(added.every(l => /onflict|CONFLICT|disagreement|Disagreement|mbiguit|AMBIGUITY|quotedEvent|QuotedEvent|QUOTED_EVENT|EvidenceFingerprint|FINGERPRINT|ontologySnapshotParts = false|snapshotParts: true|candidatesFromOntologyGraph\(|const known|^\s*$|^ \* /.test(l)), `${file}: unexpected added lines: ${added.join(' || ')}`)
  })
})
