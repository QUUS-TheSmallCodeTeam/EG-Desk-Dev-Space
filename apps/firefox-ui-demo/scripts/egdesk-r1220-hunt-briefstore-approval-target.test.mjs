import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-hunt-bs-apr-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('setApprovalReceiptStatus rejects mismatched blockId and requestId instead of settling wrong receipt', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  const seeded = store.present({
    id: 'brief-apr-target',
    title: 'Approval Target Check',
    blocks: [
      {
        id: 'apr-1',
        type: 'approval-receipt',
        requestId: 'req-1',
        headline: 'First action',
        targetLabel: 'First target',
        previewLines: ['line 1'],
      },
      {
        id: 'apr-2',
        type: 'approval-receipt',
        requestId: 'req-2',
        headline: 'Second action',
        targetLabel: 'Second target',
        previewLines: ['line 2'],
      },
    ],
  })
  assert.equal(seeded.ok, true)

  const mismatch = store.setApprovalReceiptStatus('brief-apr-target', {
    blockId: 'apr-1',
    requestId: 'req-2',
    decision: 'approved',
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'APPROVAL_BLOCK_NOT_FOUND')

  const missingBlock = store.setApprovalReceiptStatus('brief-apr-target', {
    blockId: 'apr-missing',
    requestId: 'req-2',
    decision: 'approved',
  })
  assert.equal(missingBlock.ok, false)
  assert.equal(missingBlock.code, 'APPROVAL_BLOCK_NOT_FOUND')

  const current = store.get('brief-apr-target')
  assert.equal(current.blocks[0].status, 'pending')
  assert.equal(current.blocks[1].status, 'pending')

  // Matching pair succeeds
  const matched = store.setApprovalReceiptStatus('brief-apr-target', {
    blockId: 'apr-2',
    requestId: 'req-2',
    decision: 'approved',
  })
  assert.equal(matched.ok, true)
  assert.equal(matched.blockId, 'apr-2')
  assert.equal(matched.requestId, 'req-2')
  assert.equal(store.get('brief-apr-target').blocks[0].status, 'pending')
  assert.equal(store.get('brief-apr-target').blocks[1].status, 'approved')

  // Single identifier still works as before
  const byBlockOnly = store.setApprovalReceiptStatus('brief-apr-target', {
    blockId: 'apr-1',
    decision: 'cancelled',
  })
  assert.equal(byBlockOnly.ok, true)
  assert.equal(byBlockOnly.blockId, 'apr-1')
  assert.equal(byBlockOnly.status, 'cancelled')
})
