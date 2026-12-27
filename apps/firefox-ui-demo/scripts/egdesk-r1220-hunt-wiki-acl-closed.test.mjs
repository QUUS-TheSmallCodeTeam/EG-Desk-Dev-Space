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

test('revokeSourceAcl and grantSourceAcl fail closed after runtime.close() without reopening metadata lock DB', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-acl-closed-') })
  const metaLockPath = path.join(rt.rootDir, '.agent-wiki-meta.sqlite')
  const aclPath = path.join(rt.rootDir, 'acl-policy.json')
  rt.close()

  assert.throws(
    () => rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' }),
    err => err?.code === 'AGENT_WIKI_CLOSED' && err?.httpStatus === 503,
  )
  assert.throws(
    () => rt.grantSourceAcl({ sourcePattern: 'https://corp.example/secret/*' }),
    err => err?.code === 'AGENT_WIKI_CLOSED' && err?.httpStatus === 503,
  )
  assert.equal(fs.existsSync(metaLockPath), false)
  assert.equal(fs.existsSync(aclPath), false)
})

test('revokeSourceAcl and grantSourceAcl reject ASCII control-only sourcePattern values', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-acl-ctrl-') })
  t.after(() => rt.close())

  for (const bad of ['\x01', '\x00\x02\x1f', '  \x07  ']) {
    assert.throws(
      () => rt.revokeSourceAcl({ sourcePattern: bad }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
    assert.throws(
      () => rt.grantSourceAcl({ sourcePattern: bad }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
  }
})
