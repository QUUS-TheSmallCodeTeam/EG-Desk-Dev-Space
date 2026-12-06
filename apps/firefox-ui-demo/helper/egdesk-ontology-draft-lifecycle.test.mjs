import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
const {
  ONTOLOGY_DRAFT_CHANGE_KINDS,
  ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION,
  ONTOLOGY_DRAFT_STATUSES,
  ONTOLOGY_VALIDATION_OUTCOMES,
  openOntologyDraftLifecycleStore,
} = await import(new URL(['./egdesk', 'ontology', 'draft', 'lifecycle.mjs'].join('-'), import.meta.url))

async function createTempDbPath(name = 'ont01-draft-lifecycle.sqlite') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-ont01-lifecycle-'))
  await chmod(dir, 0o700)
  return { dir, dbPath: path.join(dir, name) }
}

function makeClock(startMs = Date.parse('2026-12-06T12:00:00.000Z')) {
  let current = startMs
  return () => {
    current += 1000
    return current
  }
}

test('acceptance 1: inactive draft is never exposed to active reads and cannot be promoted before validation', async () => {
  const { dir, dbPath } = await createTempDbPath()
  let store
  try {
    store = openOntologyDraftLifecycleStore({ dbPath, now: makeClock() })
    assert.equal(ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION, 1)
    assert.deepEqual(ONTOLOGY_DRAFT_STATUSES, ['draft', 'validated', 'validation_failed', 'promoted'])
    assert.deepEqual(ONTOLOGY_VALIDATION_OUTCOMES, ['pass', 'fail', 'unverified'])
    assert.ok(ONTOLOGY_DRAFT_CHANGE_KINDS.includes('update_concept'))

    // Default read before anything exists is null and never mutates state.
    assert.equal(store.readActiveRevision({ scopeId: 'scope:alpha' }), null)
    assert.equal(store.readActiveRevision('scope:beta'), null)
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.listAuditLog().length, 0)

    // Creating a draft with promotion/activation shortcuts is explicitly rejected.
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:billing',
        statement: 'Billing retries use exponential backoff.',
        evidenceRefs: ['source:doc-1'],
        promote: true,
      }),
      err => err.code === 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED',
    )
    assert.throws(
      () => store.createDraft({
        targetId: 'concept:billing',
        statement: 'Billing retries use exponential backoff.',
        evidenceRefs: ['source:doc-1'],
        autoActivate: true,
      }),
      err => err.code === 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED',
    )

    // Create inactive draft.
    const draft = store.createDraft({
      targetId: 'concept:billing',
      statement: 'Billing retries use exponential backoff up to 3 attempts.',
      changeKind: 'update_concept',
      changes: { maxRetries: 3, strategy: 'exponential' },
      evidenceRefs: ['source:doc-billing-01'],
      author: 'reviewer-1',
    })
    assert.equal(draft.status, 'draft')
    assert.equal(draft.active, false)
    assert.equal(draft.baseRevision, 0)
    assert.equal(draft.promotedRevision, null)

    // Inactive draft MUST NEVER appear in default active reads for any scope.
    assert.equal(store.readActiveRevision({ scopeId: 'scope:alpha' }), null)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:beta' }), null)
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.listRevisions().length, 0)

    // Promotion before validation MUST be rejected without incrementing revision.
    assert.throws(
      () => store.promoteDraft({ draftId: draft.draftId, promotedBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_NOT_VALIDATED',
    )
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.getDraft(draft.draftId).status, 'draft')
    assert.equal(store.readActiveRevision({ scopeId: 'scope:alpha' }), null)

    // A draft missing required provenance/evidence fails validation and still cannot be promoted.
    const incomplete = store.createDraft({
      targetId: 'concept:billing',
      statement: 'Unverified billing policy without source.',
      evidenceRefs: [],
      author: 'reviewer-1',
    })
    const failedValidation = store.validateDraft({ draftId: incomplete.draftId })
    assert.equal(failedValidation.ok, false)
    assert.equal(failedValidation.status, 'validation_failed')
    assert.equal(failedValidation.report.checks.provenance, 'fail')
    assert.equal(failedValidation.report.checks.semantic, 'unverified')
    assert.ok(failedValidation.report.issues.some(issue => issue.field === 'evidenceRefs'))

    assert.throws(
      () => store.promoteDraft({ draftId: incomplete.draftId, promotedBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_VALIDATION_FAILED',
    )
    assert.equal(store.getLatestRevision(), 0)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:alpha' }), null)
  } finally {
    store?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('acceptance 2: validate -> separate promote -> monotonic revision -> explicit scope A activation does not leak to scope B', async () => {
  const { dir, dbPath } = await createTempDbPath()
  let store
  try {
    store = openOntologyDraftLifecycleStore({ dbPath, now: makeClock() })

    const draft1 = store.createDraft({
      targetId: 'concept:checkout',
      statement: 'Checkout requires idempotency key v1.',
      changeKind: 'propose_concept',
      changes: { header: 'Idempotency-Key', version: 1 },
      evidenceRefs: ['source:spec-101'],
      author: 'editor-1',
    })

    // Validation passes structural/provenance/revision/permission; semantic remains unverified without analyzer.
    const val1 = store.validateDraft({ draftId: draft1.draftId })
    assert.equal(val1.ok, true)
    assert.equal(val1.status, 'validated')
    assert.equal(val1.report.checks.structure, 'pass')
    assert.equal(val1.report.checks.provenance, 'pass')
    assert.equal(val1.report.checks.revision, 'pass')
    assert.equal(val1.report.checks.permission, 'pass')
    assert.equal(val1.report.checks.semantic, 'unverified')
    assert.equal(val1.report.checks.impact, 'unverified')

    // Validated draft is STILL inactive and invisible to active reads.
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }), null)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }), null)

    // Promote MUST reject inline activation shortcuts.
    assert.throws(
      () => store.promoteDraft({ draftId: draft1.draftId, promotedBy: 'approver-1', activate: true }),
      err => err.code === 'ONTOLOGY_DRAFT_SEPARATE_ACTIVATION_REQUIRED',
    )
    assert.throws(
      () => store.promoteDraft({ draftId: draft1.draftId, promotedBy: 'approver-1', scopeId: 'scope:A' }),
      err => err.code === 'ONTOLOGY_DRAFT_SEPARATE_ACTIVATION_REQUIRED',
    )

    // Separate promote produces revision 1, still NOT active in any scope.
    const promoted1 = store.promoteDraft({
      draftId: draft1.draftId,
      promotedBy: 'approver-1',
      reason: 'Approved for rollout',
    })
    assert.equal(promoted1.revision, 1)
    assert.equal(promoted1.draft.status, 'promoted')
    assert.equal(promoted1.draft.promotedRevision, 1)
    assert.equal(store.getLatestRevision(), 1)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }), null)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }), null)

    // Double promotion of the same draft is rejected.
    assert.throws(
      () => store.promoteDraft({ draftId: draft1.draftId, promotedBy: 'approver-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_ALREADY_PROMOTED',
    )

    // Activate revision 1 on scope:A only.
    const actA1 = store.activateScope({
      scopeId: 'scope:A',
      revision: 1,
      activatedBy: 'operator-1',
      reason: 'Enable rev 1 on scope A',
    })
    assert.equal(actA1.changed, true)
    assert.equal(actA1.scopeId, 'scope:A')
    assert.equal(actA1.previousRevision, null)
    assert.equal(actA1.activeRevision, 1)

    // Scope A sees revision 1; Scope B sees null (no cross-scope leakage).
    const readA1 = store.readActiveRevision({ scopeId: 'scope:A' })
    assert.equal(readA1.revision, 1)
    assert.equal(readA1.scopeId, 'scope:A')
    assert.equal(readA1.targetId, 'concept:checkout')
    assert.equal(readA1.statement, 'Checkout requires idempotency key v1.')
    assert.deepEqual(readA1.changes, { header: 'Idempotency-Key', version: 1 })
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }), null)

    // Create, validate, and promote a second draft -> monotonic revision 2.
    const draft2 = store.createDraft({
      targetId: 'concept:checkout',
      statement: 'Checkout requires idempotency key v2 with 24h TTL.',
      changeKind: 'update_concept',
      changes: { header: 'Idempotency-Key', version: 2, ttlHours: 24 },
      evidenceRefs: ['source:spec-102'],
      author: 'editor-2',
    })
    assert.equal(draft2.baseRevision, 1)
    const val2 = store.validateDraft({ draftId: draft2.draftId })
    assert.equal(val2.ok, true)
    const promoted2 = store.promoteDraft({ draftId: draft2.draftId, promotedBy: 'approver-1' })
    assert.equal(promoted2.revision, 2)
    assert.equal(store.getLatestRevision(), 2)

    // Before activating rev 2, scope:A still sees rev 1 and scope:B still sees null.
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }).revision, 1)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }), null)

    // Activate rev 2 on scope:A -> scope:A updates to rev 2; scope:B remains untouched.
    const actA2 = store.activateScope({ scopeId: 'scope:A', revision: 2, activatedBy: 'operator-1' })
    assert.equal(actA2.changed, true)
    assert.equal(actA2.previousRevision, 1)
    assert.equal(actA2.activeRevision, 2)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }).revision, 2)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }), null)

    // Activate rev 1 on scope:B -> scopes stay independent.
    store.activateScope({ scopeId: 'scope:B', revision: 1, activatedBy: 'operator-2' })
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }).revision, 2)
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }).revision, 1)
  } finally {
    store?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('acceptance 3: rollback restores previous revision, preserves append-only audit log, and persists across close/reopen', async () => {
  const { dir, dbPath } = await createTempDbPath()
  let store
  let reopened
  let readOnlyStore
  try {
    const clock = makeClock()
    store = openOntologyDraftLifecycleStore({ dbPath, now: clock })

    // Promote rev 1 and rev 2, activate 1 then 2 on scope:A, activate 1 on scope:B.
    const d1 = store.createDraft({
      targetId: 'concept:quota',
      statement: 'Rate limit is 60 req/min.',
      changes: { rpm: 60 },
      evidenceRefs: ['source:ops-1'],
      author: 'editor-1',
    })
    assert.equal(store.validateDraft({ draftId: d1.draftId }).ok, true)
    const p1 = store.promoteDraft({ draftId: d1.draftId, promotedBy: 'owner-1' })
    assert.equal(p1.revision, 1)
    store.activateScope({ scopeId: 'scope:A', revision: 1, activatedBy: 'owner-1' })
    store.activateScope({ scopeId: 'scope:B', revision: 1, activatedBy: 'owner-1' })

    const d2 = store.createDraft({
      targetId: 'concept:quota',
      statement: 'Rate limit is 120 req/min.',
      changes: { rpm: 120 },
      evidenceRefs: ['source:ops-2'],
      author: 'editor-1',
    })
    assert.equal(store.validateDraft({ draftId: d2.draftId }).ok, true)
    const p2 = store.promoteDraft({ draftId: d2.draftId, promotedBy: 'owner-1' })
    assert.equal(p2.revision, 2)
    store.activateScope({ scopeId: 'scope:A', revision: 2, activatedBy: 'owner-1' })

    // Also keep an inactive pending draft and a validated-but-unpromoted draft before rollback & close.
    const pendingDraft = store.createDraft({
      targetId: 'concept:quota',
      statement: 'Rate limit proposal 240 req/min (not validated).',
      changes: { rpm: 240 },
      evidenceRefs: ['source:ops-3'],
      author: 'editor-2',
    })
    const validatedDraft = store.createDraft({
      targetId: 'concept:quota',
      statement: 'Rate limit proposal 180 req/min (validated, not promoted).',
      changes: { rpm: 180 },
      evidenceRefs: ['source:ops-4'],
      author: 'editor-2',
    })
    assert.equal(store.validateDraft({ draftId: validatedDraft.draftId }).ok, true)

    const auditCountBeforeRollback = store.listAuditLog().length
    assert.equal(store.readActiveRevision({ scopeId: 'scope:A' }).revision, 2)

    // Rollback scope:A immediately restores revision 1; scope:B is unaffected.
    const rb = store.rollbackScope({
      scopeId: 'scope:A',
      rolledBackBy: 'owner-1',
      reason: 'Latency regression observed under 120 rpm',
    })
    assert.equal(rb.scopeId, 'scope:A')
    assert.equal(rb.rolledBackFrom, 2)
    assert.equal(rb.activeRevision, 1)
    assert.equal(rb.previousRevision, null)
    assert.equal(rb.snapshot.statement, 'Rate limit is 60 req/min.')

    const activeAfterRollback = store.readActiveRevision({ scopeId: 'scope:A' })
    assert.equal(activeAfterRollback.revision, 1)
    assert.equal(activeAfterRollback.lastAction, 'rollback')
    assert.deepEqual(activeAfterRollback.changes, { rpm: 60 })
    assert.equal(store.readActiveRevision({ scopeId: 'scope:B' }).revision, 1)

    // Audit log grew strictly (append-only) and preserved all prior actions plus rollback.
    const auditAfterRollback = store.listAuditLog()
    assert.equal(auditAfterRollback.length, auditCountBeforeRollback + 1)
    const lastAudit = auditAfterRollback.at(-1)
    assert.equal(lastAudit.action, 'scope_rolled_back')
    assert.equal(lastAudit.scopeId, 'scope:A')
    assert.equal(lastAudit.fromRevision, 2)
    assert.equal(lastAudit.toRevision, 1)
    assert.equal(lastAudit.actor, 'owner-1')
    assert.equal(lastAudit.reason, 'Latency regression observed under 120 rpm')
    assert.ok(auditAfterRollback.some(entry => entry.action === 'scope_activated' && entry.scopeId === 'scope:A' && entry.toRevision === 2))

    // Rolling back again with no previous revision left is rejected.
    assert.throws(
      () => store.rollbackScope({ scopeId: 'scope:A', rolledBackBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_ROLLBACK_NO_PREVIOUS_REVISION',
    )

    // Close DB and verify closed handle rejects further calls.
    store.close()
    assert.throws(() => store.readActiveRevision({ scopeId: 'scope:A' }), err => err.code === 'ONTOLOGY_DRAFT_STORE_CLOSED')

    // Reopen in read-only mode: read/open does NOT grant edit permission.
    readOnlyStore = openOntologyDraftLifecycleStore({ dbPath, readOnly: true, now: clock })
    assert.equal(readOnlyStore.isReadOnly, true)
    assert.equal(readOnlyStore.readActiveRevision({ scopeId: 'scope:A' }).revision, 1)
    assert.equal(readOnlyStore.readActiveRevision({ scopeId: 'scope:B' }).revision, 1)
    assert.equal(readOnlyStore.listAuditLog().length, auditAfterRollback.length)
    assert.equal(readOnlyStore.getDraft(pendingDraft.draftId).status, 'draft')
    assert.equal(readOnlyStore.getDraft(validatedDraft.draftId).status, 'validated')
    assert.throws(
      () => readOnlyStore.createDraft({ targetId: 'concept:x', statement: 'No writes allowed', evidenceRefs: ['source:1'] }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.throws(
      () => readOnlyStore.activateScope({ scopeId: 'scope:A', revision: 2 }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    assert.throws(
      () => readOnlyStore.rollbackScope({ scopeId: 'scope:A' }),
      err => err.code === 'ONTOLOGY_DRAFT_READ_ONLY',
    )
    readOnlyStore.close()

    // Reopen in governed writable mode: active revision, audit log, drafts, and monotonic revision persist.
    reopened = openOntologyDraftLifecycleStore({ dbPath, now: clock })
    assert.equal(reopened.readActiveRevision({ scopeId: 'scope:A' }).revision, 1)
    assert.equal(reopened.readActiveRevision({ scopeId: 'scope:A' }).statement, 'Rate limit is 60 req/min.')
    assert.equal(reopened.readActiveRevision({ scopeId: 'scope:B' }).revision, 1)
    assert.equal(reopened.getLatestRevision(), 2)
    assert.deepEqual(
      reopened.listAuditLog().map(e => ({ seq: e.seq, action: e.action, from: e.fromRevision, to: e.toRevision, scope: e.scopeId })),
      auditAfterRollback.map(e => ({ seq: e.seq, action: e.action, from: e.fromRevision, to: e.toRevision, scope: e.scopeId })),
    )
    assert.equal(reopened.getDraft(pendingDraft.draftId).status, 'draft')
    assert.equal(reopened.getDraft(validatedDraft.draftId).status, 'validated')
    assert.equal(reopened.getDraft(d1.draftId).status, 'promoted')
    assert.equal(reopened.getDraft(d2.draftId).status, 'promoted')

    // Promoting the previously validated draft after reopen continues monotonically to revision 3 (never reuses 2).
    const p3 = reopened.promoteDraft({ draftId: validatedDraft.draftId, promotedBy: 'owner-1' })
    assert.equal(p3.revision, 3)
    assert.equal(reopened.getLatestRevision(), 3)
    // Scope A still stays at rev 1 until explicitly activated.
    assert.equal(reopened.readActiveRevision({ scopeId: 'scope:A' }).revision, 1)
  } finally {
    store?.close()
    readOnlyStore?.close()
    reopened?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('invariants: read-only view, stale draft conflict, edit invalidates validation, SQLite immutability triggers, and path guards', async () => {
  const { dir, dbPath } = await createTempDbPath()
  let store
  let rawDb
  try {
    // Must refuse production ontology.sqlite filename.
    assert.throws(
      () => openOntologyDraftLifecycleStore({ dbPath: path.join(dir, 'ontology.sqlite') }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_PATH',
    )
    assert.throws(
      () => openOntologyDraftLifecycleStore({ dbPath: 'relative/path.sqlite' }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_PATH',
    )

    store = openOntologyDraftLifecycleStore({ dbPath, now: makeClock() })

    // Verify private 0600 file permissions on Unix.
    if (process.platform !== 'win32') {
      const info = await stat(dbPath)
      assert.equal(info.mode & 0o077, 0)
    }

    // Read-only view exposes only read methods and no mutation surface.
    const view = store.openReadOnlyView()
    assert.equal(view.isReadOnly, true)
    assert.equal(typeof view.readActiveRevision, 'function')
    assert.equal(view.createDraft, undefined)
    assert.equal(view.promoteDraft, undefined)
    assert.equal(view.activateScope, undefined)
    assert.equal(view.rollbackScope, undefined)

    // Viewer role cannot create/promote/activate/rollback even on a writable handle.
    assert.throws(
      () => store.createDraft({ targetId: 'concept:a', statement: 'x', evidenceRefs: ['source:1'], actorRole: 'viewer' }),
      err => err.code === 'ONTOLOGY_DRAFT_EDIT_FORBIDDEN',
    )

    // Stale draft detection: two drafts at baseRevision 0; promoting first makes second stale.
    const first = store.createDraft({
      targetId: 'concept:policy',
      statement: 'Policy A',
      evidenceRefs: ['source:p1'],
      author: 'editor-1',
    })
    const second = store.createDraft({
      targetId: 'concept:policy',
      statement: 'Policy B',
      evidenceRefs: ['source:p2'],
      author: 'editor-2',
    })
    assert.equal(store.validateDraft({ draftId: first.draftId }).ok, true)
    assert.equal(store.validateDraft({ draftId: second.draftId }).ok, true)
    assert.equal(store.promoteDraft({ draftId: first.draftId, promotedBy: 'owner-1' }).revision, 1)

    // Second draft was validated at baseRevision 0, now stale at latestRevision 1.
    assert.throws(
      () => store.promoteDraft({ draftId: second.draftId, promotedBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_STALE_BASE_REVISION',
    )

    // Updating the stale draft to baseRevision 1 resets status to 'draft' and requires re-validation.
    const rebased = store.updateDraft({
      draftId: second.draftId,
      baseRevision: 1,
      statement: 'Policy B rebased on rev 1',
      author: 'editor-2',
    })
    assert.equal(rebased.status, 'draft')
    assert.equal(rebased.baseRevision, 1)
    assert.throws(
      () => store.promoteDraft({ draftId: second.draftId, promotedBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_NOT_VALIDATED',
    )

    // Custom validator hook can fail semantic check cleanly.
    const semanticFail = store.validateDraft({
      draftId: second.draftId,
      validator: () => ({
        semantic: 'fail',
        impact: 'pass',
        issues: [{ check: 'semantic', field: 'statement', message: 'Conflicts with existing policy constraint' }],
      }),
    })
    assert.equal(semanticFail.ok, false)
    assert.equal(semanticFail.status, 'validation_failed')
    assert.equal(semanticFail.report.checks.semantic, 'fail')
    assert.throws(
      () => store.promoteDraft({ draftId: second.draftId, promotedBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_DRAFT_VALIDATION_FAILED',
    )

    // Re-validate cleanly, promote to rev 2, and check cross-scope rollback target protection.
    assert.equal(store.validateDraft({ draftId: second.draftId }).ok, true)
    assert.equal(store.promoteDraft({ draftId: second.draftId, promotedBy: 'owner-1' }).revision, 2)
    store.activateScope({ scopeId: 'scope:A', revision: 1, activatedBy: 'owner-1' })
    store.activateScope({ scopeId: 'scope:B', revision: 2, activatedBy: 'owner-1' })

    // Scope B never had revision 1 active, so rollbackScope(scope:B, targetRevision: 1) must be rejected.
    assert.throws(
      () => store.rollbackScope({ scopeId: 'scope:B', targetRevision: 1, rolledBackBy: 'owner-1' }),
      err => err.code === 'ONTOLOGY_ROLLBACK_TARGET_NOT_IN_SCOPE_HISTORY',
    )

    // Close and verify SQLite-level triggers block tampering with revisions and audit log.
    store.close()
    rawDb = new DatabaseSync(dbPath)
    assert.throws(
      () => rawDb.prepare("UPDATE ontology_revisions SET statement = 'tampered' WHERE revision = 1").run(),
      /immutable/i,
    )
    assert.throws(
      () => rawDb.prepare('DELETE FROM ontology_audit_log WHERE seq = 1').run(),
      /append-only/i,
    )
    rawDb.close()
  } finally {
    store?.close()
    try { rawDb?.close() } catch { /* ignore */ }
    await rm(dir, { recursive: true, force: true })
  }
})

test('multi-step rollback, read-only byte invariance, and refusal to reset foreign SQLite databases', async () => {
  const { dir, dbPath } = await createTempDbPath()
  const foreignPath = path.join(dir, 'foreign.sqlite')
  let store
  let ro
  let foreignDb
  try {
    // Foreign SQLite file must never be overwritten or reset.
    foreignDb = new DatabaseSync(foreignPath)
    foreignDb.exec("CREATE TABLE keep_me (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO keep_me VALUES (1, 'intact');")
    foreignDb.close()
    await chmod(foreignPath, 0o600)
    assert.throws(
      () => openOntologyDraftLifecycleStore({ dbPath: foreignPath }),
      err => err.code === 'ONTOLOGY_DRAFT_CORRUPT_DB',
    )
    foreignDb = new DatabaseSync(foreignPath, { readOnly: true })
    assert.equal(foreignDb.prepare('SELECT label FROM keep_me WHERE id = 1').get().label, 'intact')
    foreignDb.close()

    store = openOntologyDraftLifecycleStore({ dbPath, now: makeClock() })
    for (let i = 1; i <= 3; i += 1) {
      const d = store.createDraft({
        targetId: 'concept:pipeline',
        statement: `Pipeline stage rule v${i}`,
        changes: { version: i },
        evidenceRefs: [`source:pipe-${i}`],
        author: 'editor-1',
      })
      assert.equal(store.validateDraft({ draftId: d.draftId }).ok, true)
      const p = store.promoteDraft({ draftId: d.draftId, promotedBy: 'owner-1' })
      assert.equal(p.revision, i)
      store.activateScope({ scopeId: 'scope:main', revision: i, activatedBy: 'owner-1' })
    }

    // Re-activating same revision is a no-op and does not pollute rollback stack.
    const noop = store.activateScope({ scopeId: 'scope:main', revision: 3, activatedBy: 'owner-1' })
    assert.equal(noop.changed, false)

    // Roll back 3 -> 2 -> 1 cleanly.
    const rb1 = store.rollbackScope({ scopeId: 'scope:main', rolledBackBy: 'owner-1', reason: 'step 1' })
    assert.equal(rb1.rolledBackFrom, 3)
    assert.equal(rb1.activeRevision, 2)
    const rb2 = store.rollbackScope({ scopeId: 'scope:main', rolledBackBy: 'owner-1', reason: 'step 2' })
    assert.equal(rb2.rolledBackFrom, 2)
    assert.equal(rb2.activeRevision, 1)

    // Activate 3 again, then explicit rollback straight to targetRevision 1.
    store.activateScope({ scopeId: 'scope:main', revision: 3, activatedBy: 'owner-1' })
    const rbDirect = store.rollbackScope({ scopeId: 'scope:main', targetRevision: 1, rolledBackBy: 'owner-1', reason: 'direct rollback' })
    assert.equal(rbDirect.rolledBackFrom, 3)
    assert.equal(rbDirect.activeRevision, 1)
    assert.equal(store.readActiveRevision('scope:main').revision, 1)
    store.close()

    // Read-only open + reads must leave database bytes completely unchanged.
    const bytesBefore = await readFile(dbPath)
    ro = openOntologyDraftLifecycleStore({ dbPath, readOnly: true })
    assert.equal(ro.readActiveRevision({ scopeId: 'scope:main' }).revision, 1)
    assert.equal(ro.listRevisions().length, 3)
    assert.equal(ro.listScopes().length, 1)
    assert.ok(ro.listAuditLog({ scopeId: 'scope:main' }).length >= 7)
    ro.close()
    const bytesAfter = await readFile(dbPath)
    assert.ok(bytesBefore.equals(bytesAfter), 'read-only open and queries must not mutate SQLite bytes')
  } finally {
    store?.close()
    ro?.close()
    try { foreignDb?.close() } catch { /* ignore */ }
    await rm(dir, { recursive: true, force: true })
  }
})
