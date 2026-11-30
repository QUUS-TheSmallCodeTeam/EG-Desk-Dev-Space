import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { openBoundOntologyStore } from './egdesk-ontology-http.mjs'
import { seedScopeFromEnv, filterSystemSeedGraph, filterSystemSeedDocuments, scopeSeed } from './egdesk-ontology-seed-scope.mjs'

const bundled = fileURLToPath(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const raw = readFileSync(bundled)
const graph = JSON.parse(raw.toString('utf8'))
const REMOVED = ['computer', 'macbook', 'macos', 'server', 'server-rack', 'snapshot.company_server.future', 'snapshot.company_server.present', 'windows-os']

function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'egdesk-seed-scope-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // the baseline file is only read through this fake path layout
  return root
}
function openScoped(t, scope, baselineBytes = raw) {
  const root = setup(t)
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const profileDir = path.join(root, 'ontology', 'profiles', binding.profileId)
  return { root, binding, profileDir, baselineBytes, open: (s = scope) => openBoundOntologyStore({ binding, dataDir: root, openStore: openOntologyStore, seedScope: s }) }
}
import { mkdirSync, writeFileSync } from 'node:fs'
function prepared(t, scope) {
  const ctx = openScoped(t, scope)
  mkdirSync(ctx.profileDir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(ctx.profileDir, 'legacy-graph.json'), raw, { mode: 0o600 })
  return ctx
}

test('seedScopeFromEnv: only the exact value system selects the system scope', () => {
  assert.equal(seedScopeFromEnv({ EGDESK_ONTOLOGY_SEED_SCOPE: 'system' }), 'system')
  for (const v of [undefined, '', 'full', 'System', 'on', 'all']) assert.equal(seedScopeFromEnv({ EGDESK_ONTOLOGY_SEED_SCOPE: v }), 'full')
  assert.equal(seedScopeFromEnv({}), 'full')
})

test('system scope: pinned counts and removed ids, remaining graph is consistent', () => {
  const f = filterSystemSeedGraph(graph)
  assert.equal(graph.nodes.length, 102); assert.equal(graph.snapshots.length, 2); assert.equal(graph.occurrences.length, 14); assert.equal(graph.referenceEdges.length, 8); assert.equal(graph.edges.length, 383)
  assert.equal(f.nodes.length, 94); assert.equal(f.edges.length, 381); assert.equal(f.nodeCount, 94); assert.equal(f.edgeCount, 381)
  assert.equal(f.snapshots.length, 0); assert.equal(f.occurrences.length, 0); assert.equal(f.referenceEdges.length, 0)
  const ids = new Set(f.nodes.map(n => n.id))
  assert.deepEqual(graph.nodes.map(n => n.id).filter(id => !ids.has(id)).sort(), REMOVED)
  assert.ok(!f.nodes.some(n => ['snapshot', 'composite_snapshot'].includes(n.type)))
  for (const e of f.edges) assert.ok(ids.has(e.source) && ids.has(e.target))
  for (const n of f.nodes) for (const v of Object.values(n.relations || {})) for (const id of v) assert.ok(ids.has(id))
  assert.ok(ids.has('cpu') && ids.has('ram') && ids.has('disk'), 'hardware concepts still used by system maps stay')
  assert.ok(f.nodes.some(n => n.layer === 'ontology') && f.nodes.some(n => n.layer === 'projection'))
  // input untouched
  assert.equal(graph.nodes.length, 102)
})

test('system scope: source documents of removed concepts are dropped', () => {
  const docs = graph.nodes.filter(n => n.path).map(n => ({ path: n.path, bytes: Buffer.from(n.id) }))
  const kept = filterSystemSeedDocuments(docs, graph)
  assert.equal(docs.length - kept.length, 8)
  assert.ok(!kept.some(d => /snapshots\/|concepts\/(server|macbook|macos|windows-os|computer|server-rack)\.md$/.test(d.path)))
})

test('system scope import passes the integrity check and is stored', t => {
  const ctx = prepared(t, 'system')
  const store = ctx.open('system')
  try {
    const status = store.status()
    assert.equal(status.initialized, true)
    assert.equal(store.integrity().ok, true)
    const g = store.readGraph()
    assert.equal(g.nodes.length, 94); assert.equal(g.snapshots.length, 0); assert.equal(g.occurrences.length, 0)
    assert.equal(status.counts.snapshots, 0)
  } finally { store.close() }
})

test('default and unknown scope import the exact whole seed (bytes identical to no scope option)', t => {
  const outputs = []
  for (const scope of [undefined, 'full', 'whatever']) {
    const ctx = prepared(t, scope)
    const store = scope === undefined ? openBoundOntologyStore({ binding: ctx.binding, dataDir: ctx.root, openStore: openOntologyStore }) : ctx.open(scope)
    try {
      const s = store.status()
      const g = store.readGraph()
      outputs.push(JSON.stringify([s.import.rawGraphHash, s.import.graphHash, s.counts, g]))
      assert.equal(g.nodes.length, 102); assert.equal(g.snapshots.length, 2)
      assert.equal(s.import.rawGraphHash, store.status().import.rawGraphHash)
    } finally { store.close() }
  }
  assert.equal(new Set(outputs).size, 1)
  const full = scopeSeed({ graph, rawGraphJson: raw, sourceDocuments: [] }, 'full')
  assert.equal(full.graph, graph); assert.equal(full.rawGraphJson, raw)
})

test('an already initialized store is not reseeded when the scope differs later', t => {
  const ctx = prepared(t, 'full')
  let store = ctx.open('full')
  const before = JSON.stringify([store.status(), store.readGraph()].map(x => x))
  store.close()
  store = ctx.open('system')
  try {
    assert.equal(JSON.stringify([store.status(), store.readGraph()]), before)
    assert.equal(store.readGraph().nodes.length, 102)
  } finally { store.close() }
  const ctx2 = prepared(t, 'system')
  const s1 = ctx2.open('system'); const sys = JSON.stringify([s1.status().import.graphHash, s1.readGraph()]); s1.close()
  const s2 = ctx2.open('full')
  try { assert.equal(JSON.stringify([s2.status().import.graphHash, s2.readGraph()]), sys); assert.equal(s2.readGraph().nodes.length, 94) } finally { s2.close() }
})
