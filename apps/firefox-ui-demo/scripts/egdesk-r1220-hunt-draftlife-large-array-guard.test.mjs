import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('canonicalJson rejects oversized dense arrays before enumerating keys', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const bigArray = new Array(1_000_000).fill(0)
    const start = performance.now()
    assert.throws(
      () => store.createDraft({ targetId: 'concept:big-arr', statement: 'big', changes: bigArray, evidenceRefs: ['source:1'] }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
    )
    const elapsedMs = performance.now() - start
    assert.ok(elapsedMs < 25, `Expected O(1) oversized array rejection (<25ms), got ${elapsedMs.toFixed(1)}ms`)
  } finally {
    store.close()
  }
})
