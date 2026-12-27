import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('validateDraft blocks re-entrant promoteDraft on the same draft without corrupting status or audit log', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:reenter-promote',
      statement: 'Original validated statement.',
      evidenceRefs: ['source:doc-1'],
      author: 'editor-1',
    })
    assert.equal(store.validateDraft({ draftId: draft.draftId }).ok, true)

    assert.throws(
      () => store.validateDraft({
        draftId: draft.draftId,
        validator: () => {
          store.promoteDraft({ draftId: draft.draftId, promotedBy: 'sneaky' })
          return { semantic: 'fail', issues: [{ message: 'failed after promote' }] }
        },
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )

    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.getDraft(draft.draftId).status, 'validated')
    assert.deepEqual(
      store.listAuditLog({ draftId: draft.draftId }).map(e => e.action),
      ['draft_created', 'draft_validated'],
    )
  } finally {
    store.close()
  }
})

test('validateDraft blocks re-entrant updateDraft metadata or field mutation during validation', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:reenter-update',
      statement: 'Valid statement.',
      evidenceRefs: ['source:doc-2'],
      metadata: { safe: true },
      author: 'editor-1',
    })

    assert.throws(
      () => store.validateDraft({
        draftId: draft.draftId,
        validator: () => {
          store.updateDraft({ draftId: draft.draftId, metadata: { safe: false, injected: true } })
          return { semantic: 'pass' }
        },
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )

    const after = store.getDraft(draft.draftId)
    assert.equal(after.status, 'draft')
    assert.deepEqual(after.metadata, { safe: true })
  } finally {
    store.close()
  }
})

test('validateDraft blocks re-entrant promotion of another draft and store.close while still allowing read-only queries', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const d1 = store.createDraft({
      targetId: 'concept:other',
      statement: 'First draft.',
      evidenceRefs: ['source:doc-3'],
    })
    const d2 = store.createDraft({
      targetId: 'concept:checked',
      statement: 'Second draft.',
      evidenceRefs: ['source:doc-4'],
    })
    assert.equal(store.validateDraft({ draftId: d1.draftId }).ok, true)

    assert.throws(
      () => store.validateDraft({
        draftId: d2.draftId,
        validator: () => {
          store.promoteDraft({ draftId: d1.draftId, promotedBy: 'owner' })
          return { semantic: 'pass' }
        },
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.getDraft(d2.draftId).status, 'draft')

    assert.throws(
      () => store.validateDraft({
        draftId: d2.draftId,
        validator: () => {
          store.close()
          return { semantic: 'pass' }
        },
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )

    // Store must remain open and usable, and read-only queries inside validator must still work.
    const seen = []
    const okRes = store.validateDraft({
      draftId: d2.draftId,
      validator: () => {
        seen.push(store.getLatestRevision(), store.listRevisions().length, store.listDrafts().length)
        return { semantic: 'pass', impact: 'pass' }
      },
    })
    assert.equal(okRes.ok, true)
    assert.deepEqual(seen, [0, 0, 2])
  } finally {
    store.close()
  }
})
