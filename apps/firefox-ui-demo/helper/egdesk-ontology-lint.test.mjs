import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { LINT_KINDS, lintOntologyGraph, lintOntologyStore, ontologyLintEnabled } from './egdesk-ontology-lint.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const bundled = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const node = (id, extra = {}) => ({ id, label: id, aliases: [], relations: {}, relationEdges: [], ...extra })
const clean = () => ({
  nodes: [node('a', { relations: { uses: ['b'] } }), node('b'), node('doc', { relationEdges: [{ source: 'a', relation: 'contains', target: 'b' }] })],
  edges: [{ id: 'a:uses:b', source: 'a', target: 'b', relation: 'uses', declaredBy: 'doc' }],
  snapshots: [], occurrences: [], referenceEdges: [],
})
const kinds = result => result.findings.map(item => item.kind)

test('a clean fixture has no findings; kinds are closed; the flag value is exactly on', () => {
  const out = lintOntologyGraph(clean())
  assert.deepEqual(out.findings, [])
  assert.deepEqual(Object.keys(out.counts), [...LINT_KINDS])
  assert.equal(ontologyLintEnabled('on'), true)
  for (const v of [undefined, '', '1', 'true', 'ON', 'off']) assert.equal(ontologyLintEnabled(v), false)
})

test('missing references: edge ends, map ends, relation targets, snapshot, occurrence and reference-edge ends', () => {
  const g = clean()
  g.edges.push({ id: 'e2', source: 'a', target: 'ghost', relation: 'uses' })
  g.nodes[0].relations.owns = ['ghost2']
  g.nodes[2].relationEdges.push({ source: 'ghost3', relation: 'x', target: 'a' })
  g.snapshots.push({ snapshotId: 's1', id: 'ghost4', continuesFrom: 's0', rootRef: 'r-missing' })
  g.occurrences.push({ refId: 'r1', conceptId: 'ghost5', snapshotId: 'ghost-snap', parentRef: 'ghost-ref' })
  g.referenceEdges.push({ id: 're1', sourceRef: 'r1', targetRef: 'ghost-ref2', declaredBy: 'ghost6', relation: 'x' })
  const out = lintOntologyGraph(g)
  const refs = out.findings.filter(item => item.kind === 'missing_ref').flatMap(item => item.refs).sort()
  assert.deepEqual(refs, ['ghost', 'ghost-ref', 'ghost-ref2', 'ghost-snap', 'ghost2', 'ghost3', 'ghost4', 'ghost5', 'ghost6', 'r-missing', 's0'])
})

test('orphans: a concept nothing reaches; snapshot documents and occurrence concepts are reached', () => {
  const g = clean()
  g.nodes.push(node('lonely'), node('inocc'), node('snapdoc'))
  g.snapshots.push({ snapshotId: 's1', id: 'snapdoc', rootRef: 'r1' })
  g.occurrences.push({ refId: 'r1', conceptId: 'inocc', snapshotId: 's1', parentRef: null })
  const orphans = lintOntologyGraph(g).findings.filter(item => item.kind === 'orphan').map(item => item.subject)
  assert.deepEqual(orphans, ['lonely'])
})

test('one alias or label claimed by several concepts (case and width folded); one concept repeating its own is fine', () => {
  const g = clean()
  g.nodes[0].aliases = ['MOQ', 'moq']
  g.nodes[1].aliases = ['ｍｏｑ ']
  g.nodes[2].label = 'b'
  const shared = lintOntologyGraph(g).findings.filter(item => item.kind === 'shared_name')
  assert.deepEqual(shared.map(item => [item.detail, item.refs]), [['moq', ['a', 'b']], ['b', ['b', 'doc']]])
})

test('same-concept relations, duplicates and parent cycles are facts', () => {
  const g = clean()
  g.edges.push({ id: 'self', source: 'a', target: 'a', relation: 'uses', declaredBy: 'doc' })
  g.edges.push({ id: 'dup', source: 'a', target: 'b', relation: 'uses', declaredBy: 'doc' })
  g.nodes[1].relations = { loops: ['b'] }
  g.occurrences.push({ refId: 'o1', conceptId: 'a', snapshotId: null, parentRef: 'o2' }, { refId: 'o2', conceptId: 'b', snapshotId: null, parentRef: 'o1' })
  g.referenceEdges.push({ id: 'rs', sourceRef: 'o1', targetRef: 'o1', declaredBy: 'doc', relation: 'x' })
  const out = lintOntologyGraph(g)
  assert.equal(out.counts.self_relation, 3)
  assert.equal(out.counts.duplicate_relation, 1)
  assert.equal(out.counts.parent_cycle, 1)
  assert.deepEqual(out.findings.find(item => item.kind === 'parent_cycle').refs, ['o1', 'o2'])
})

test('ids are stable, unique, ordered by kind, and the input is not changed', () => {
  const g = clean(); g.nodes.push(node('lonely')); g.edges.push({ id: 'self', source: 'a', target: 'a', relation: 'x' })
  const frozen = JSON.stringify(g)
  const one = lintOntologyGraph(g), two = lintOntologyGraph(JSON.parse(frozen))
  assert.equal(JSON.stringify(g), frozen)
  assert.deepEqual(one, two)
  assert.equal(new Set(one.findings.map(item => item.id)).size, one.findings.length)
  for (const item of one.findings) assert.match(item.id, /^[a-z_]+:[0-9a-f]{12}$/)
  assert.deepEqual(kinds(one), ['orphan', 'self_relation'])
  assert.deepEqual(lintOntologyGraph(null).findings, [])
  assert.deepEqual(lintOntologyGraph({ nodes: 5, edges: [null, 3] }).findings, [])
})

test('a real store is read, not written: file bytes and mtime are identical after the lint', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-ontology-lint-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.importGraph(JSON.parse(bundled.toString('utf8')), { rawGraphJson: bundled, sourceDocuments: [] })
  const snapshot = () => readdirSync(dir).filter(name => !name.endsWith('-shm')).sort().map(name => [name, statSync(path.join(dir, name)).mtimeMs, createHash('sha256').update(readFileSync(path.join(dir, name))).digest('hex')])
  const before = snapshot(), changes = store.changeLog().length
  const out = await lintOntologyStore(store)
  assert.equal(out.status, 'ok')
  assert.ok(Array.isArray(out.findings))
  assert.deepEqual(snapshot(), before)
  assert.equal(store.changeLog().length, changes)
  assert.deepEqual((await lintOntologyStore({ readGraph: () => { throw new Error('x') } })).status, 'unavailable')
  assert.deepEqual((await lintOntologyStore(null)).status, 'unavailable')
})

test('the lint module has no write, model, network or word-list calls', () => {
  const code = readFileSync(path.join(here, 'egdesk-ontology-lint.mjs'), 'utf8').split('\n').filter(line => !line.trim().startsWith('//')).join('\n')
  assert.doesNotMatch(code, /\b(writeFile|appendFile|exec|spawn|fetch|http|INSERT|UPDATE|DELETE|DROP|importGraph|revertChange)\b/)
})

// ---- route ----
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
async function call(options, method, url, headers = { 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token }) {
  const sent = []
  const req = Readable.from([]); req.method = method; req.url = url; req.headers = { host: '127.0.0.1:39218', ...headers }; req.socket = { remoteAddress: '127.0.0.1' }
  await handleOntologyHttp(req, new URL(url, 'http://127.0.0.1:39218'), { binding, runtime: {}, ...options, send: (status, data, h) => sent.push({ status, data, headers: h }) })
  return sent[0]
}
const brokenGraph = () => ({ schemaVersion: 3, ...clean(), nodes: [...clean().nodes, node('lonely')] })
const fakeStore = graph => ({ readGraph: async () => graph, health: () => ({}) })

test('route: off is an unknown route and the graph body is unchanged; on returns findings with ids, local and authorized only', async () => {
  const graph = brokenGraph()
  const off = await call({ store: fakeStore(graph) }, 'GET', '/ontology/lint')
  assert.equal(off.status, 404)
  assert.equal(off.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')
  const offFlag = await call({ store: fakeStore(graph), lint: () => false }, 'GET', '/ontology/lint')
  assert.equal(offFlag.status, 404)
  const g0 = await call({ store: fakeStore(graph) }, 'GET', '/ontology/graph')
  assert.deepEqual(g0.data, graph)
  assert.equal('lint' in g0.data, false)
  const on = await call({ store: fakeStore(graph), lint: () => true }, 'GET', '/ontology/lint')
  assert.equal(on.status, 200)
  assert.deepEqual(Object.keys(on.data).sort(), ['counts', 'findings', 'status'])
  assert.deepEqual(on.data.findings.map(item => [item.kind, item.subject]), [['orphan', 'lonely']])
  assert.deepEqual(Object.keys(on.data.findings[0]).sort(), ['detail', 'id', 'kind', 'refs', 'subject'])
  const g1 = await call({ store: fakeStore(graph), lint: () => true }, 'GET', '/ontology/graph')
  assert.deepEqual(g1.data.lint, on.data.findings)
  assert.equal((await call({ store: fakeStore(graph), lint: () => true }, 'POST', '/ontology/lint')).status, 404)
  assert.equal((await call({ store: fakeStore(graph), lint: () => true }, 'GET', '/ontology/lint?x=1')).status, 404)
  assert.equal((await call({ store: fakeStore(graph), lint: () => true }, 'GET', '/ontology/lint', { 'x-egdesk-ontology-profile': binding.profileId })).status, 403)
  assert.equal((await call({ store: fakeStore(null), lint: () => true }, 'GET', '/ontology/lint')).status, 503)
  const outside = await (async () => { const sent = []; const req = Readable.from([]); req.method = 'GET'; req.url = '/ontology/lint'; req.headers = { host: 'evil.example' }; req.socket = { remoteAddress: '203.0.113.5' }
    await handleOntologyHttp(req, new URL('http://evil.example/ontology/lint'), { binding, lint: () => true, send: (s, d) => sent.push({ status: s, data: d }) }); return sent[0] })()
  assert.equal(outside.status, 403)
})

// ---- wiring (static) ----
const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
test('bridge reads the flag once per use and lists the capability; the window shows rows only from graph.lint', () => {
  const bridge = read('./codex-bridge-server.mjs')
  assert.match(bridge, /lint: \(\) => (?:isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_LINT\)|process\.env\.EGDESK_ONTOLOGY_LINT === 'on')/)
  assert.match(bridge, /\.\.\.\((?:isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_LINT\)|process\.env\.EGDESK_ONTOLOGY_LINT === 'on') \? \{ ontologyLint: true \} : \{\}\),/)
  const surface = read('../overlay/resources/surface/EGDeskSurfaceOntology.mjs')
  assert.match(surface, /if \(!Array\.isArray\(graph\?\.lint\)\) return \[\];/)
  assert.equal((surface.match(/ONTOLOGY_LINT_TEXT = Object\.freeze/g) || []).length, 1)
  assert.doesNotMatch(read('./egdesk-ontology-lint.mjs'), /[가-힣]/)
})

test('off identity: outside the lint lines the files equal base 7434b26f', t => {
  const show = rel => { try { return execGitSyncCached(['show', `7434b26f:apps/firefox-ui-demo/${rel}`], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
  const strip = (text, pattern) => text.replace(/  \} else if \(windowLogOn\(lint\) && req\.method === 'GET'[^\n]*\n(?:(?!  \} else if \(req\.method !== 'GET')[^\n]*\n)*/, '').split('\n').filter(line => !pattern.test(line)).join('\n')
  for (const [rel, pattern] of [['helper/egdesk-ontology-http.mjs', /lint|Lint|LINT|recordLinks \? \{ \.\.\.(marked|linted)|boardMembershipTalk = null|boardMembershipTalk, (lint, )?send/], ['helper/codex-bridge-server.mjs', /LINT|ontologyLint|windowLog: \(\) => process\.env\.EGDESK_ONTOLOGY_WINDOW_LOG/]]) {
    const base = show(rel)
    if (base === null) return t.skip('base commit not in this checkout')
    // Round o (Main, after merging): the lane's own commit, not the merged tree (other lanes change these files too)
    let lane; try { lane = execGitSyncCached(['show', `da7350c5:apps/firefox-ui-demo/${rel}`], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('lane commit not in this checkout') }
    assert.equal(strip(lane, pattern), strip(base, pattern), rel)
  }
})
