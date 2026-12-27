import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('validateDraft blocks re-entrant updateDraft from custom validator return getter (P1A)', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:p1a',
      statement: 'Valid statement.',
      evidenceRefs: ['source:p1a'],
      metadata: { safe: true },
      author: 'editor-1',
    })

    assert.throws(
      () => store.validateDraft({
        draftId: draft.draftId,
        validator: () => ({
          get semantic() {
            store.updateDraft({
              draftId: draft.draftId,
              statement: '',
              evidenceRefs: [],
              metadata: { safe: false, injectedByGetter: true },
            })
            return 'pass'
          },
        }),
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )

    const after = store.getDraft(draft.draftId)
    assert.equal(after.status, 'draft')
    assert.equal(after.statement, 'Valid statement.')
    assert.deepEqual(after.evidenceRefs, ['source:p1a'])
    assert.deepEqual(after.metadata, { safe: true })
  } finally {
    store.close()
  }
})

test('validateDraft blocks re-entrant store.close from custom validator impact getter (P1B)', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:p1b',
      statement: 'Valid statement.',
      evidenceRefs: ['source:p1b'],
    })

    assert.throws(
      () => store.validateDraft({
        draftId: draft.draftId,
        validator: () => ({
          get impact() {
            store.close()
            return 'pass'
          },
        }),
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )

    // Store must remain open and usable after blocked close attempt.
    assert.equal(store.getDraft(draft.draftId).status, 'draft')
    assert.equal(store.validateDraft({ draftId: draft.draftId }).ok, true)
  } finally {
    store.close()
  }
})

test('validateDraft blocks one-shot issue message getter promotion and reads each issue field once (P1C-ONCE)', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const d1 = store.createDraft({
      targetId: 'concept:p1c-1',
      statement: 'First draft.',
      evidenceRefs: ['source:p1c-1'],
    })
    const d2 = store.createDraft({
      targetId: 'concept:p1c-2',
      statement: 'Second draft.',
      evidenceRefs: ['source:p1c-2'],
    })
    assert.equal(store.validateDraft({ draftId: d1.draftId }).ok, true)

    let promoGetterCalls = 0
    assert.throws(
      () => store.validateDraft({
        draftId: d2.draftId,
        validator: () => ({
          semantic: 'pass',
          issues: [{
            get message() {
              promoGetterCalls += 1
              if (promoGetterCalls === 1) {
                store.promoteDraft({ draftId: d1.draftId, promotedBy: 'sneaky' })
              }
              return 'note'
            },
          }],
        }),
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.getDraft(d1.draftId).status, 'validated')
    assert.equal(store.getDraft(d2.draftId).status, 'draft')

    // Legitimate getter-backed issue fields should only be evaluated once each.
    let msgReads = 0
    const res = store.validateDraft({
      draftId: d2.draftId,
      validator: () => ({
        semantic: 'pass',
        issues: [{
          get message() {
            msgReads += 1
            return 'advisory note'
          },
        }],
      }),
    })
    assert.equal(res.ok, true)
    assert.equal(msgReads, 1)
    assert.equal(res.report.issues[0].message, 'advisory note')
  } finally {
    store.close()
  }
})

test('now() callback cannot re-entrantly close or mutate the store mid-transaction (P1D)', () => {
  let storeRef = null
  let mode = 'idle'
  const store = openOntologyDraftLifecycleStore({
    dbPath: ':memory:',
    now: () => {
      if (mode === 'close' && storeRef) {
        mode = 'idle'
        storeRef.close()
      } else if (mode === 'mutate' && storeRef) {
        mode = 'idle'
        storeRef.createDraft({
          targetId: 'concept:nested',
          statement: 'Nested from now()',
          evidenceRefs: ['source:nested'],
        })
      }
      return Date.now()
    },
  })
  storeRef = store
  try {
    mode = 'close'
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:p1d-close',
        statement: 'Should roll back on close in now()',
        evidenceRefs: ['source:p1d'],
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.equal(store.listDrafts().length, 0)

    mode = 'mutate'
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:p1d-mutate',
        statement: 'Should roll back on mutate in now()',
        evidenceRefs: ['source:p1d'],
      }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.equal(store.listDrafts().length, 0)

    // Store remains open and functional for normal calls afterwards.
    const okDraft = store.createDraft({
      targetId: 'concept:p1d-ok',
      statement: 'Normal draft after blocked now() re-entrancy.',
      evidenceRefs: ['source:p1d-ok'],
    })
    assert.equal(okDraft.status, 'draft')
  } finally {
    store.close()
  }
})
