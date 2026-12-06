import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'

const LEDGER_MODULE_URL = new URL(
  `./${['egdesk', 'memory', 'fragment', 'ledger.mjs'].join('-')}`,
  import.meta.url,
)
const {
  MEMORY_FRAGMENT_EDGE_RELATIONS,
  MEMORY_FRAGMENT_KINDS,
  MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION,
  openMemoryFragmentLedger,
} = await import(LEDGER_MODULE_URL)

async function makeTempDb(prefix = 'egdesk-mfl-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  await chmod(dir, 0o700)
  return {
    dir,
    dbPath: path.join(dir, 'memory-fragments.sqlite'),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  }
}

function validConsent(overrides = {}) {
  return {
    granted: true,
    grantedAt: '2026-12-06T12:00:00.000Z',
    scope: 'memory_fragment:write',
    grantedBy: 'owner-local',
    generation: 1,
    ...overrides,
  }
}

function validSourceRef(overrides = {}) {
  return {
    kind: 'file',
    id: 'file:docs/spec.md',
    revision: 'rev-1',
    range: 'L10-L24',
    hash: 'a'.repeat(64),
    ...overrides,
  }
}

test('O-33 (1) rejects writes with missing/invalid sourceRef or ungranted/incomplete consent and keeps DB unchanged', async () => {
  const env = await makeTempDb()
  const ledger = openMemoryFragmentLedger({
    dbPath: env.dbPath,
    now: () => Date.parse('2026-12-06T12:05:00.000Z'),
  })
  try {
    const scopeId = 'agent:alpha'

    // Missing or invalid sourceRef cases.
    const badSources = [
      undefined,
      null,
      '',
      '   ',
      'line1\nline2',
      {},
      { kind: 'file' },
      { kind: 'file', id: '   ' },
      { kind: 'file', id: 'file:a', unknownField: 'nope' },
      123,
      ['file:a'],
    ]
    for (let i = 0; i < badSources.length; i++) {
      assert.throws(
        () => ledger.writeFragment({
          scopeId,
          idempotencyKey: `bad-src-${i}`,
          content: 'Server rack target is zone B.',
          sourceRef: badSources[i],
          consent: validConsent(),
        }),
        err => err?.code === 'MEMORY_FRAGMENT_INVALID_SOURCE',
        `expected MEMORY_FRAGMENT_INVALID_SOURCE for case ${i}`,
      )
    }

    // Missing, ungranted, revoked, or incomplete consent cases.
    const badConsents = [
      undefined,
      null,
      {},
      { granted: false, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write' },
      { granted: 'true', grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write' },
      { granted: 1, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write' },
      { granted: true, scope: 'memory_fragment:write' },
      { granted: true, grantedAt: 'not-a-timestamp', scope: 'memory_fragment:write' },
      { granted: true, grantedAt: '2026-12-06', scope: 'memory_fragment:write' },
      { granted: true, grantedAt: '2026-12-06T12:00:00.000Z' },
      { granted: true, grantedAt: '2026-12-06T12:00:00.000Z', scope: '   ' },
      { granted: true, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write', revoked: true },
      { granted: true, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write', revokedAt: '2026-12-06T12:01:00.000Z' },
    ]
    for (let i = 0; i < badConsents.length; i++) {
      assert.throws(
        () => ledger.writeFragment({
          scopeId,
          idempotencyKey: `bad-consent-${i}`,
          content: 'Server rack target is zone B.',
          sourceRef: validSourceRef(),
          consent: badConsents[i],
        }),
        err => err?.code === 'MEMORY_FRAGMENT_CONSENT_REQUIRED',
        `expected MEMORY_FRAGMENT_CONSENT_REQUIRED for case ${i}`,
      )
    }

    // Explicit consent.scopeId mismatch is rejected.
    assert.throws(
      () => ledger.writeFragment({
        scopeId,
        idempotencyKey: 'bad-consent-scope-id',
        content: 'Server rack target is zone B.',
        sourceRef: validSourceRef(),
        consent: validConsent({ scopeId: 'agent:other' }),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_CONSENT_SCOPE_MISMATCH',
    )

    // DB must remain completely untouched (0 rows everywhere).
    assert.equal(ledger.countFragments({ scopeId }), 0)
    assert.equal(ledger.countReceipts({ scopeId }), 0)
    assert.equal(ledger.countEdges({ scopeId }), 0)
    assert.deepEqual(ledger.listActiveFragments({ scopeId }), [])

    // Valid write succeeds with structured sourceRef and explicit consent.
    const written = ledger.writeFragment({
      scopeId,
      idempotencyKey: 'ok-1',
      kind: 'fact',
      title: 'Rack assignment',
      content: 'Server rack target is zone B.',
      sourceRef: validSourceRef(),
      consent: validConsent({ scopeId }),
    })
    assert.equal(written.replayed, false)
    assert.equal(written.status, 'recorded')
    assert.equal(written.operation, 'write')
    assert.equal(ledger.countFragments({ scopeId }), 1)
    assert.equal(ledger.countReceipts({ scopeId }), 1)

    // String sourceRef is also supported.
    const writtenStringSrc = ledger.writeFragment({
      scopeId,
      idempotencyKey: 'ok-2',
      content: 'Observed 28 units at 10:00.',
      sourceRef: 'dm:room-1/msg:42',
      consent: validConsent(),
    })
    assert.equal(writtenStringSrc.fragment.sourceRef, 'dm:room-1/msg:42')
    assert.equal(ledger.countFragments({ scopeId }), 2)

    // Corrections also enforce valid sourceRef and explicit consent with 0 DB mutations on failure.
    assert.throws(
      () => ledger.correctFragment({
        scopeId,
        targetFragmentId: written.fragmentId,
        idempotencyKey: 'bad-corr-src',
        content: 'Corrected to zone C.',
        sourceRef: '',
        consent: validConsent(),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_INVALID_SOURCE',
    )
    assert.throws(
      () => ledger.correctFragment({
        scopeId,
        targetFragmentId: written.fragmentId,
        idempotencyKey: 'bad-corr-consent',
        content: 'Corrected to zone C.',
        sourceRef: validSourceRef({ revision: 'rev-2' }),
        consent: validConsent({ granted: false }),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_CONSENT_REQUIRED',
    )
    assert.equal(ledger.countFragments({ scopeId }), 2)
    assert.equal(ledger.countReceipts({ scopeId }), 2)
    assert.equal(ledger.countEdges({ scopeId }), 0)
  } finally {
    ledger.close()
    await env.cleanup()
  }
})

test('O-33 (2) enforces idempotent receipts per (scopeId, idempotencyKey) and rejects tampered key reuse', async () => {
  const env = await makeTempDb()
  let clock = Date.parse('2026-12-06T12:10:00.000Z')
  const ledger = openMemoryFragmentLedger({ dbPath: env.dbPath, now: () => clock })
  try {
    const first = ledger.writeFragment({
      scopeId: 'agent:alpha',
      idempotencyKey: 'idem-001',
      kind: 'decision',
      title: 'Deployment window',
      content: 'Deploy on Tuesday morning.',
      sourceRef: { id: 'dm:t1/msg:9', kind: 'utterance', revision: 's9' },
      consent: validConsent({ purpose: 'decision-record' }),
      metadata: { ticket: 'OPS-42', priority: 1 },
    })
    assert.equal(first.replayed, false)
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha' }), 1)
    assert.equal(ledger.countReceipts({ scopeId: 'agent:alpha' }), 1)

    // Exact retry at a later timestamp (with reordered object keys) returns the exact same receiptId/fragmentId.
    clock += 90_000
    const retry = ledger.writeFragment({
      scopeId: 'agent:alpha',
      idempotencyKey: 'idem-001',
      kind: 'decision',
      title: 'Deployment window',
      content: 'Deploy on Tuesday morning.',
      sourceRef: { revision: 's9', kind: 'utterance', id: 'dm:t1/msg:9' },
      consent: validConsent({ purpose: 'decision-record' }),
      metadata: { priority: 1, ticket: 'OPS-42' },
    })
    assert.equal(retry.replayed, true)
    assert.equal(retry.receiptId, first.receiptId)
    assert.equal(retry.fragmentId, first.fragmentId)
    assert.equal(retry.recordedAt, first.recordedAt)
    assert.deepEqual(retry.receipt, first.receipt)
    assert.deepEqual(retry.fragment, first.fragment)
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha' }), 1)
    assert.equal(ledger.countReceipts({ scopeId: 'agent:alpha' }), 1)

    // Tampered payload with the same (scopeId, idempotencyKey) must fail with conflict error.
    assert.throws(
      () => ledger.writeFragment({
        scopeId: 'agent:alpha',
        idempotencyKey: 'idem-001',
        kind: 'decision',
        title: 'Deployment window',
        content: 'Deploy on Friday night instead.',
        sourceRef: { id: 'dm:t1/msg:9', kind: 'utterance', revision: 's9' },
        consent: validConsent({ purpose: 'decision-record' }),
        metadata: { ticket: 'OPS-42', priority: 1 },
      }),
      err => err?.code === 'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
    )

    // Tampered sourceRef under the same idempotencyKey must also fail with conflict error.
    assert.throws(
      () => ledger.writeFragment({
        scopeId: 'agent:alpha',
        idempotencyKey: 'idem-001',
        kind: 'decision',
        title: 'Deployment window',
        content: 'Deploy on Tuesday morning.',
        sourceRef: { id: 'dm:t1/msg:99', kind: 'utterance', revision: 's99' },
        consent: validConsent({ purpose: 'decision-record' }),
        metadata: { ticket: 'OPS-42', priority: 1 },
      }),
      err => err?.code === 'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
    )

    // Reusing a write idempotencyKey for correctFragment must also fail with conflict error.
    assert.throws(
      () => ledger.correctFragment({
        scopeId: 'agent:alpha',
        targetFragmentId: first.fragmentId,
        idempotencyKey: 'idem-001',
        kind: 'decision',
        title: 'Deployment window',
        content: 'Deploy on Tuesday morning.',
        sourceRef: { id: 'dm:t1/msg:9', kind: 'utterance', revision: 's9' },
        consent: validConsent({ purpose: 'decision-record' }),
        metadata: { ticket: 'OPS-42', priority: 1 },
      }),
      err => err?.code === 'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
    )

    // DB still holds only the original 1 fragment and 1 receipt unchanged.
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha' }), 1)
    assert.equal(ledger.countReceipts({ scopeId: 'agent:alpha' }), 1)
    assert.equal(ledger.getFragment({ scopeId: 'agent:alpha', fragmentId: first.fragmentId }).content, 'Deploy on Tuesday morning.')

    // Same idempotencyKey in a different scopeId is isolated and creates an independent fragment/receipt.
    const otherScope = ledger.writeFragment({
      scopeId: 'agent:beta',
      idempotencyKey: 'idem-001',
      content: 'Beta scope completely different content.',
      sourceRef: 'board:ops/card:7',
      consent: validConsent({ scope: 'beta:write' }),
    })
    assert.equal(otherScope.replayed, false)
    assert.notEqual(otherScope.receiptId, first.receiptId)
    assert.notEqual(otherScope.fragmentId, first.fragmentId)
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha' }), 1)
    assert.equal(ledger.countFragments({ scopeId: 'agent:beta' }), 1)
  } finally {
    ledger.close()
    await env.cleanup()
  }
})

test('O-33 (3) builds immutable supersedes correction chains, separates active vs history, persists across reopen, and isolates scopes', async () => {
  const env = await makeTempDb()
  let clock = Date.parse('2026-12-06T13:00:00.000Z')
  assert.equal(MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION, 1)
  assert.deepEqual(MEMORY_FRAGMENT_EDGE_RELATIONS, ['supersedes'])
  assert.ok(MEMORY_FRAGMENT_KINDS.includes('claim'))

  let f1
  let f2
  let f3
  let g1
  let beta1
  let beta2

  const ledger = openMemoryFragmentLedger({ dbPath: env.dbPath, now: () => clock })
  try {
    // Scope alpha: F1 -> F2 -> F3 correction chain + independent active fragment G1.
    f1 = ledger.writeFragment({
      scopeId: 'agent:alpha',
      idempotencyKey: 'alpha-f1',
      kind: 'observation',
      title: 'Inventory count',
      content: '09:00 physical count: 30 units.',
      sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r1', range: 'R2C1' }),
      consent: validConsent({ grantedAt: '2026-12-06T12:55:00.000Z', scope: 'inventory:write' }),
    })

    clock += 60_000
    g1 = ledger.writeFragment({
      scopeId: 'agent:alpha',
      idempotencyKey: 'alpha-g1',
      kind: 'lesson',
      title: 'Keep invoice separate',
      content: 'Invoice issued does not imply physical receipt.',
      sourceRef: 'dm:ops/msg:101',
      consent: validConsent({ grantedAt: '2026-12-06T12:56:00.000Z', scope: 'lesson:write' }),
    })

    clock += 60_000
    f2 = ledger.correctFragment({
      scopeId: 'agent:alpha',
      targetFragmentId: f1.fragmentId,
      idempotencyKey: 'alpha-f2',
      kind: 'observation',
      title: 'Inventory count',
      content: '09:30 recounted: 29 units (1 damaged).',
      sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r2', range: 'R2C1' }),
      consent: validConsent({ grantedAt: '2026-12-06T13:01:30.000Z', scope: 'inventory:correct' }),
      reason: 'recount found 1 damaged unit',
    })
    assert.equal(f2.operation, 'correct')
    assert.equal(f2.replayed, false)
    assert.equal(f2.edge.relation, 'supersedes')
    assert.equal(f2.edge.fromFragmentId, f2.fragmentId)
    assert.equal(f2.edge.toFragmentId, f1.fragmentId)
    assert.equal(f2.edge.reason, 'recount found 1 damaged unit')

    // Idempotent replay of correctFragment returns the same receipt, fragment, and edge.
    clock += 10_000
    const f2Replay = ledger.correctFragment({
      scopeId: 'agent:alpha',
      targetFragmentId: f1.fragmentId,
      idempotencyKey: 'alpha-f2',
      kind: 'observation',
      title: 'Inventory count',
      content: '09:30 recounted: 29 units (1 damaged).',
      sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r2', range: 'R2C1' }),
      consent: validConsent({ grantedAt: '2026-12-06T13:01:30.000Z', scope: 'inventory:correct' }),
      reason: 'recount found 1 damaged unit',
    })
    assert.equal(f2Replay.replayed, true)
    assert.equal(f2Replay.receiptId, f2.receiptId)
    assert.equal(f2Replay.fragmentId, f2.fragmentId)
    assert.deepEqual(f2Replay.edge, f2.edge)

    // Attempting a new correction directly against already-superseded F1 is rejected (no fork).
    assert.throws(
      () => ledger.correctFragment({
        scopeId: 'agent:alpha',
        targetFragmentId: f1.fragmentId,
        idempotencyKey: 'alpha-f2-fork',
        content: 'Fork attempt on already superseded F1.',
        sourceRef: 'dm:ops/msg:105',
        consent: validConsent(),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_ALREADY_SUPERSEDED',
    )

    // Second correction F3 supersedes F2.
    clock += 60_000
    f3 = ledger.correctFragment({
      scopeId: 'agent:alpha',
      targetFragmentId: f2.fragmentId,
      idempotencyKey: 'alpha-f3',
      kind: 'observation',
      title: 'Inventory count',
      content: '10:00 confirmed: 28 units after 1 shipment.',
      sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r3', range: 'R2C1' }),
      consent: validConsent({ grantedAt: '2026-12-06T13:03:00.000Z', scope: 'inventory:correct' }),
      reason: '1 unit shipped after recount',
    })

    // Scope beta: separate fragments and correction chain in the same DB file.
    clock += 60_000
    beta1 = ledger.writeFragment({
      scopeId: 'agent:beta',
      idempotencyKey: 'beta-1',
      content: 'Beta original claim.',
      sourceRef: 'board:beta/msg:1',
      consent: validConsent({ scope: 'beta:write' }),
    })
    clock += 30_000
    beta2 = ledger.correctFragment({
      scopeId: 'agent:beta',
      targetFragmentId: beta1.fragmentId,
      idempotencyKey: 'beta-2',
      content: 'Beta corrected claim.',
      sourceRef: 'board:beta/msg:2',
      consent: validConsent({ scope: 'beta:correct' }),
      reason: 'beta update',
    })

    // Cross-scope correction is rejected as not found (no cross-scope leak or edge).
    assert.throws(
      () => ledger.correctFragment({
        scopeId: 'agent:alpha',
        targetFragmentId: beta2.fragmentId,
        idempotencyKey: 'cross-scope-corr',
        content: 'Attempt to supersede beta from alpha.',
        sourceRef: 'dm:ops/msg:200',
        consent: validConsent(),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_NOT_FOUND',
    )

    // Active fragments contain ONLY latest versions per scope.
    const alphaActive = ledger.listActiveFragments({ scopeId: 'agent:alpha' })
    assert.deepEqual(alphaActive.map(f => f.fragmentId), [g1.fragmentId, f3.fragmentId])
    assert.ok(alphaActive.every(f => f.isActive === true && f.supersededByFragmentId === null))
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha', activeOnly: true }), 2)
    assert.equal(ledger.countFragments({ scopeId: 'agent:alpha', activeOnly: false }), 4)

    // Original F1 and F2 are preserved verbatim without overwrite or deletion.
    const storedF1 = ledger.getFragment({ scopeId: 'agent:alpha', fragmentId: f1.fragmentId })
    const storedF2 = ledger.getFragment({ scopeId: 'agent:alpha', fragmentId: f2.fragmentId })
    const storedF3 = ledger.getFragment({ scopeId: 'agent:alpha', fragmentId: f3.fragmentId })
    assert.equal(storedF1.content, '09:00 physical count: 30 units.')
    assert.equal(storedF1.isActive, false)
    assert.equal(storedF1.supersededByFragmentId, f2.fragmentId)
    assert.equal(storedF2.content, '09:30 recounted: 29 units (1 damaged).')
    assert.equal(storedF2.isActive, false)
    assert.equal(storedF2.supersedesFragmentId, f1.fragmentId)
    assert.equal(storedF2.supersededByFragmentId, f3.fragmentId)
    assert.equal(storedF3.content, '10:00 confirmed: 28 units after 1 shipment.')
    assert.equal(storedF3.isActive, true)
    assert.equal(storedF3.supersedesFragmentId, f2.fragmentId)
    assert.equal(storedF3.supersededByFragmentId, null)

    // getCorrectionChain returns the full ordered chain whether queried from root, middle, or head.
    for (const queriedId of [f1.fragmentId, f2.fragmentId, f3.fragmentId]) {
      const chain = ledger.getCorrectionChain({ scopeId: 'agent:alpha', fragmentId: queriedId })
      assert.equal(chain.scopeId, 'agent:alpha')
      assert.equal(chain.queriedFragmentId, queriedId)
      assert.equal(chain.rootFragmentId, f1.fragmentId)
      assert.equal(chain.activeFragmentId, f3.fragmentId)
      assert.deepEqual(chain.fragments.map(f => f.fragmentId), [f1.fragmentId, f2.fragmentId, f3.fragmentId])
      assert.deepEqual(
        chain.edges.map(e => [e.relation, e.fromFragmentId, e.toFragmentId]),
        [
          ['supersedes', f2.fragmentId, f1.fragmentId],
          ['supersedes', f3.fragmentId, f2.fragmentId],
        ],
      )
    }
  } finally {
    ledger.close()
  }

  // Closed handle rejects further operations.
  assert.equal(ledger.isClosed(), true)
  assert.throws(
    () => ledger.listActiveFragments({ scopeId: 'agent:alpha' }),
    err => err?.code === 'MEMORY_FRAGMENT_LEDGER_CLOSED',
  )

  // Verify SQLite append-only immutability triggers directly on the persisted file.
  const rawDb = new DatabaseSync(env.dbPath)
  try {
    assert.throws(
      () => rawDb.prepare('UPDATE memory_fragments SET content = ? WHERE fragment_id = ?').run('tampered', f1.fragmentId),
      /immutable/,
    )
    assert.throws(
      () => rawDb.prepare('DELETE FROM memory_fragments WHERE fragment_id = ?').run(f1.fragmentId),
      /cannot be deleted/,
    )
  } finally {
    rawDb.close()
  }

  // Reopen DB and verify receipts, correction graph, consent metadata, and strict scope isolation persist.
  const reopened = openMemoryFragmentLedger({ dbPath: env.dbPath, now: () => clock + 300_000 })
  try {
    // Receipts persist and remain idempotent + conflict-checked after reopen.
    const savedReceipt = reopened.getReceipt({ scopeId: 'agent:alpha', receiptId: f1.receiptId })
    assert.deepEqual(savedReceipt, f1.receipt)
    assert.deepEqual(reopened.getReceipt({ scopeId: 'agent:alpha', idempotencyKey: 'alpha-f1' }), f1.receipt)

    // Uncorrected fragment returns a single-element correction chain with 0 edges, and kind filtering works.
    const singleChain = reopened.getCorrectionChain({ scopeId: 'agent:alpha', fragmentId: g1.fragmentId })
    assert.equal(singleChain.rootFragmentId, g1.fragmentId)
    assert.equal(singleChain.activeFragmentId, g1.fragmentId)
    assert.deepEqual(singleChain.fragments.map(f => f.fragmentId), [g1.fragmentId])
    assert.deepEqual(singleChain.edges, [])
    assert.deepEqual(reopened.listActiveFragments({ scopeId: 'agent:alpha', kind: 'observation' }).map(f => f.fragmentId), [f3.fragmentId])
    const replayAfterReopen = reopened.writeFragment({
      scopeId: 'agent:alpha',
      idempotencyKey: 'alpha-f1',
      kind: 'observation',
      title: 'Inventory count',
      content: '09:00 physical count: 30 units.',
      sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r1', range: 'R2C1' }),
      consent: validConsent({ grantedAt: '2026-12-06T12:55:00.000Z', scope: 'inventory:write' }),
    })
    assert.equal(replayAfterReopen.replayed, true)
    assert.equal(replayAfterReopen.receiptId, f1.receiptId)
    assert.equal(replayAfterReopen.fragmentId, f1.fragmentId)

    assert.throws(
      () => reopened.writeFragment({
        scopeId: 'agent:alpha',
        idempotencyKey: 'alpha-f1',
        kind: 'observation',
        title: 'Inventory count',
        content: 'Tampered after reopen.',
        sourceRef: validSourceRef({ id: 'sheet:inv-2026-12-06', revision: 'r1', range: 'R2C1' }),
        consent: validConsent({ grantedAt: '2026-12-06T12:55:00.000Z', scope: 'inventory:write' }),
      }),
      err => err?.code === 'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
    )

    // Correction chain, active fragments, and consent metadata persist intact.
    const chain = reopened.getCorrectionChain({ scopeId: 'agent:alpha', fragmentId: f1.fragmentId })
    assert.deepEqual(chain.fragments.map(f => f.fragmentId), [f1.fragmentId, f2.fragmentId, f3.fragmentId])
    assert.deepEqual(chain.fragments[0].consent, validConsent({ grantedAt: '2026-12-06T12:55:00.000Z', scope: 'inventory:write' }))
    assert.deepEqual(chain.fragments[2].consent, validConsent({ grantedAt: '2026-12-06T13:03:00.000Z', scope: 'inventory:correct' }))
    assert.deepEqual(reopened.listActiveFragments({ scopeId: 'agent:alpha' }).map(f => f.fragmentId), [g1.fragmentId, f3.fragmentId])
    assert.deepEqual(reopened.listActiveFragments({ scopeId: 'agent:beta' }).map(f => f.fragmentId), [beta2.fragmentId])

    // Strict scope isolation: zero cross-scope leakage on all read paths.
    assert.equal(reopened.getFragment({ scopeId: 'agent:alpha', fragmentId: beta1.fragmentId }), null)
    assert.equal(reopened.getFragment({ scopeId: 'agent:alpha', fragmentId: beta2.fragmentId }), null)
    assert.equal(reopened.getFragment({ scopeId: 'agent:beta', fragmentId: f1.fragmentId }), null)
    assert.equal(reopened.getReceipt({ scopeId: 'agent:alpha', receiptId: beta1.receiptId }), null)
    assert.equal(reopened.getReceipt({ scopeId: 'agent:beta', idempotencyKey: 'alpha-f1' }), null)
    assert.equal(reopened.getCorrectionChain({ scopeId: 'agent:alpha', fragmentId: beta1.fragmentId }), null)
    assert.equal(reopened.getCorrectionChain({ scopeId: 'agent:beta', fragmentId: f3.fragmentId }), null)
    assert.equal(reopened.listAllFragments({ scopeId: 'agent:alpha' }).some(f => f.scopeId !== 'agent:alpha'), false)
    assert.equal(reopened.listAllFragments({ scopeId: 'agent:beta' }).some(f => f.scopeId !== 'agent:beta'), false)
    assert.equal(reopened.countFragments({ scopeId: 'agent:gamma' }), 0)
    assert.deepEqual(reopened.listActiveFragments({ scopeId: 'agent:gamma' }), [])
  } finally {
    reopened.close()
    await env.cleanup()
  }
})

test('O-33 (4) rejects invalid dbPath and preserves unsupported existing SQLite databases without reset', async () => {
  assert.throws(
    () => openMemoryFragmentLedger({ dbPath: 'relative/path.sqlite' }),
    err => err?.code === 'MEMORY_FRAGMENT_INVALID_PATH',
  )

  const env = await makeTempDb()
  try {
    const foreignDb = new DatabaseSync(env.dbPath)
    foreignDb.exec('CREATE TABLE foreign_table (id INTEGER PRIMARY KEY); PRAGMA user_version = 99;')
    foreignDb.close()
    await chmod(env.dbPath, 0o600)

    assert.throws(
      () => openMemoryFragmentLedger({ dbPath: env.dbPath }),
      err => err?.code === 'MEMORY_FRAGMENT_UNSUPPORTED_VERSION',
    )

    // Foreign DB table remains untouched.
    const checkDb = new DatabaseSync(env.dbPath)
    try {
      const row = checkDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='foreign_table'").get()
      assert.equal(row?.name, 'foreign_table')
    } finally {
      checkDb.close()
    }
  } finally {
    await env.cleanup()
  }
})
