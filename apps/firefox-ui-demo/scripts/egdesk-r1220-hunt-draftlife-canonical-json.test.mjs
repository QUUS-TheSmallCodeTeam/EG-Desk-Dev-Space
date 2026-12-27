import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('canonicalJson aborts shared-reference DAG expansion early once MAX_JSON_BYTES is exceeded', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    let dag = { a: 1 }
    for (let i = 0; i < 20; i += 1) {
      dag = [dag, dag]
    }
    const start = performance.now()
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:dag-budget',
        statement: 'DAG budget check',
        changes: dag,
        evidenceRefs: ['source:dag-1'],
      }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
    )
    const elapsedMs = performance.now() - start
    assert.ok(elapsedMs < 100, `Expected early byte-budget rejection (<100ms), got ${elapsedMs.toFixed(1)}ms`)

    // Exact 65536-byte JSON payload must still be accepted losslessly.
    const exactPayload = 'a'.repeat(65534)
    const okDraft = store.createDraft({
      targetId: 'concept:exact-limit',
      statement: 'Exact limit check',
      changes: exactPayload,
      evidenceRefs: ['source:exact-1'],
    })
    assert.equal(okDraft.changes.length, 65534)
  } finally {
    store.close()
  }
})

test('canonicalJson rejects arrays with symbol properties or accessor getters without invoking getters', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const arrWithSymbol = [1, 2]
    arrWithSymbol[Symbol('hidden')] = 'dropped'
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:arr-sym',
        statement: 'Array symbol check',
        changes: arrWithSymbol,
        evidenceRefs: ['source:sym-1'],
      }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
    )

    const arrWithGetter = []
    let getterCalls = 0
    Object.defineProperty(arrWithGetter, 0, {
      enumerable: true,
      get() {
        getterCalls += 1
        return 'from-getter'
      },
    })
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:arr-getter',
        statement: 'Array getter check',
        changes: arrWithGetter,
        evidenceRefs: ['source:getter-1'],
      }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
    )
    assert.equal(getterCalls, 0, 'Array getter must not be invoked')
  } finally {
    store.close()
  }
})
