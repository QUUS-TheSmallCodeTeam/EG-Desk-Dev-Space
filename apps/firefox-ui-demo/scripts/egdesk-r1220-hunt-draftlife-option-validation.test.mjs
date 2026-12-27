import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('validateDraft rejects non-integer or negative expectedBaseRevision without mutating draft state', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:expected-base',
      statement: 'Validated statement.',
      evidenceRefs: ['source:doc-1'],
      author: 'editor-1',
    })
    assert.equal(store.validateDraft({ draftId: draft.draftId }).ok, true)
    const auditBefore = store.listAuditLog({ draftId: draft.draftId }).length

    for (const badExpected of ['0', -1, 1.5, Number.NaN, null, {}, []]) {
      assert.throws(
        () => store.validateDraft({ draftId: draft.draftId, expectedBaseRevision: badExpected }),
        err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
      )
    }

    // Draft must remain validated and no bogus validation_failed audit entry should be appended.
    assert.equal(store.getDraft(draft.draftId).status, 'validated')
    assert.equal(store.listAuditLog({ draftId: draft.draftId }).length, auditBefore)

    // Valid integer mismatch still records validation_failed as expected.
    const mismatch = store.validateDraft({ draftId: draft.draftId, expectedBaseRevision: 1 })
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.status, 'validation_failed')
    assert.ok(mismatch.report.issues.some(i => i.code === 'EXPECTED_BASE_REVISION_MISMATCH'))
  } finally {
    store.close()
  }
})

test('openOntologyDraftLifecycleStore and list queries reject null or non-plain-object options with ONTOLOGY_DRAFT_INVALID_INPUT', () => {
  for (const badOpts of [null, 'bad', 123, []]) {
    assert.throws(
      () => openOntologyDraftLifecycleStore(badOpts),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
    )
  }

  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    for (const badOpts of [null, 'bad', 123, []]) {
      assert.throws(() => store.listRevisions(badOpts), err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT')
      assert.throws(() => store.listDrafts(badOpts), err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT')
      assert.throws(() => store.listAuditLog(badOpts), err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT')
    }
  } finally {
    store.close()
  }
})
