import test from 'node:test'
import assert from 'node:assert/strict'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

test('updateDraft rejects non-string targetId and statement instead of silently erasing saved values', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    const draft = store.createDraft({
      targetId: 'concept:keep-me',
      statement: 'Important policy statement.',
      evidenceRefs: ['source:doc-1'],
      author: 'editor-1',
    })

    for (const badTargetId of [null, 123, true, { id: 'x' }, ['concept:x']]) {
      assert.throws(
        () => store.updateDraft({ draftId: draft.draftId, targetId: badTargetId }),
        err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
      )
    }

    for (const badStatement of [null, 456, false, { text: 'x' }, ['statement']]) {
      assert.throws(
        () => store.updateDraft({ draftId: draft.draftId, statement: badStatement }),
        err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
      )
    }

    const preserved = store.getDraft(draft.draftId)
    assert.equal(preserved.targetId, 'concept:keep-me')
    assert.equal(preserved.statement, 'Important policy statement.')

    // Omitting targetId/statement (undefined) keeps existing values, and explicit string updates work.
    const updated = store.updateDraft({ draftId: draft.draftId, reason: 'minor note' })
    assert.equal(updated.targetId, 'concept:keep-me')
    assert.equal(updated.statement, 'Important policy statement.')
  } finally {
    store.close()
  }
})

test('createDraft rejects non-string targetId and statement while still allowing omitted or empty strings', () => {
  const store = openOntologyDraftLifecycleStore({ dbPath: ':memory:' })
  try {
    for (const badTargetId of [null, 123, true, { id: 'x' }, ['x']]) {
      assert.throws(
        () => store.createDraft({ targetId: badTargetId, statement: 'ok', evidenceRefs: ['source:1'] }),
        err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
      )
    }

    for (const badStatement of [null, 456, false, { text: 'x' }, ['x']]) {
      assert.throws(
        () => store.createDraft({ targetId: 'concept:ok', statement: badStatement, evidenceRefs: ['source:1'] }),
        err => err.code === 'ONTOLOGY_DRAFT_INVALID_INPUT',
      )
    }

    // Omitted (undefined) or empty string remains allowed so validateDraft catches incomplete drafts.
    const incomplete = store.createDraft({})
    assert.equal(incomplete.targetId, '')
    assert.equal(incomplete.statement, '')
    const val = store.validateDraft({ draftId: incomplete.draftId })
    assert.equal(val.ok, false)
    assert.equal(val.report.checks.structure, 'fail')
  } finally {
    store.close()
  }
})
