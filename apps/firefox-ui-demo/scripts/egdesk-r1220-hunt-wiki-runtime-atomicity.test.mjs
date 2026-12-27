import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs'

function makeDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function injectRenameFailure(t, targetFile, code = 'ENOSPC') {
  const original = fs.renameSync
  let injected = false
  const mock = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (!injected && dest === targetFile) {
      injected = true
      throw Object.assign(new Error('Synthetic publication failure'), { code })
    }
    return original(src, dest)
  })
  return {
    wasInjected: () => injected,
    restore: () => mock.mock.restore(),
  }
}

test('shareToOrg rolls back SQLite share when state-epoch.json publication fails', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-share-') })
  t.after(() => rt.close())
  rt.putPage({ id: 'page/1', title: 'Shared Note', body: 'Body text' })
  const beforeEpoch = rt.getStateEpoch().stateEpoch

  const hook = injectRenameFailure(t, path.join(rt.rootDir, 'state-epoch.json'))
  try {
    assert.throws(
      () => rt.shareToOrg({ orgId: 'org-default', itemType: 'page', id: 'page/1', approvedBy: 'owner' }),
      { code: 'ENOSPC' },
    )
  } finally {
    hook.restore()
  }
  assert.equal(hook.wasInjected(), true)
  assert.equal(rt.getStore().listOrgSharedIndex({ orgId: 'org-default' }).count, 0)
  assert.equal(rt.getStateEpoch().stateEpoch, beforeEpoch)
})

test('revokeOrgShare rolls back SQLite deletion when state-epoch.json publication fails', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-revoke-org-') })
  t.after(() => rt.close())
  rt.putPage({ id: 'page/1', title: 'Shared Note', body: 'Body text' })
  rt.shareToOrg({ orgId: 'org-default', itemType: 'page', id: 'page/1', approvedBy: 'owner' })
  const beforeEpoch = rt.getStateEpoch().stateEpoch

  const hook = injectRenameFailure(t, path.join(rt.rootDir, 'state-epoch.json'))
  try {
    assert.throws(
      () => rt.revokeOrgShare({ orgId: 'org-default', itemType: 'page', id: 'page/1' }),
      { code: 'ENOSPC' },
    )
  } finally {
    hook.restore()
  }
  assert.equal(hook.wasInjected(), true)
  assert.equal(rt.getStore().listOrgSharedIndex({ orgId: 'org-default' }).count, 1)
  assert.equal(rt.getStateEpoch().stateEpoch, beforeEpoch)
})

test('ingestWorkflowEvent rolls back SQLite event when state-epoch.json publication fails so retry succeeds cleanly', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-ingest-') })
  t.after(() => rt.close())
  const beforeEpoch = rt.getStateEpoch().stateEpoch
  const ev = { id: 'ev-1', topic: 'file.changed', summary: 'Edited file', payload: { rootId: 'r1', relativePath: 'a.md' } }

  const hook = injectRenameFailure(t, path.join(rt.rootDir, 'state-epoch.json'))
  try {
    assert.throws(() => rt.ingestWorkflowEvent(ev), { code: 'ENOSPC' })
  } finally {
    hook.restore()
  }
  assert.equal(hook.wasInjected(), true)
  assert.equal(rt.getStore().countEvents(), 0)
  assert.equal(rt.getStateEpoch().stateEpoch, beforeEpoch)

  const retried = rt.ingestWorkflowEvent(ev)
  assert.equal(retried.skipped, false)
  assert.equal(retried.stateEpoch, beforeEpoch + 1)
  assert.equal(rt.getStore().countEvents(), 1)
  const inspected = rt.inspectEntry({ itemType: 'event', id: retried.event.eventId })
  assert.equal(inspected.entryEpoch, retried.stateEpoch)
  assert.equal(inspected.freshness, 'live-current')
})

test('revokeSourceAcl and grantSourceAcl roll back acl-policy.json when state-epoch.json publication fails', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-acl-atomic-') })
  t.after(() => rt.close())
  const aclPath = path.join(rt.rootDir, 'acl-policy.json')
  const epochPath = path.join(rt.rootDir, 'state-epoch.json')
  const beforeEpoch = rt.getStateEpoch().stateEpoch

  const hook1 = injectRenameFailure(t, epochPath)
  try {
    assert.throws(
      () => rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' }),
      { code: 'ENOSPC' },
    )
  } finally {
    hook1.restore()
  }
  assert.equal(hook1.wasInjected(), true)
  assert.equal(fs.existsSync(aclPath), false)
  assert.equal(rt.checkSourceAcl('https://corp.example/secret/a.pdf').allowed, true)
  assert.equal(rt.getStateEpoch().stateEpoch, beforeEpoch)

  rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' })
  assert.equal(rt.checkSourceAcl('https://corp.example/secret/a.pdf').allowed, false)
  const afterRevokeEpoch = rt.getStateEpoch().stateEpoch
  const aclBeforeGrant = fs.readFileSync(aclPath, 'utf8')

  const hook2 = injectRenameFailure(t, epochPath)
  try {
    assert.throws(
      () => rt.grantSourceAcl({ sourcePattern: 'https://corp.example/secret/*' }),
      { code: 'ENOSPC' },
    )
  } finally {
    hook2.restore()
  }
  assert.equal(hook2.wasInjected(), true)
  assert.equal(fs.readFileSync(aclPath, 'utf8'), aclBeforeGrant)
  assert.equal(rt.checkSourceAcl('https://corp.example/secret/a.pdf').allowed, false)
  assert.equal(rt.getStateEpoch().stateEpoch, afterRevokeEpoch)
})
