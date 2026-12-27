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

test('revokeSourceAcl and grantSourceAcl reject DEL, C1 controls, zero-width-only patterns, and oversized grant patterns', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-rev-acl-') })
  t.after(() => rt.close())

  for (const bad of ['\x7f', '\u0080', '\u009f', '\u200b', '\u200c', '\u200d', ' \x7f\u200b\ufeff ']) {
    assert.throws(
      () => rt.revokeSourceAcl({ sourcePattern: bad }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
    assert.throws(
      () => rt.grantSourceAcl({ sourcePattern: bad }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
  }

  const oversized = 'https://example.com/' + 'a'.repeat(500)
  assert.throws(
    () => rt.revokeSourceAcl({ sourcePattern: oversized }),
    err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
  )
  assert.throws(
    () => rt.grantSourceAcl({ sourcePattern: oversized }),
    err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
  )

  // Valid pattern containing a zero-width character alongside visible characters still works
  const ok = rt.revokeSourceAcl({ sourcePattern: 'https://corp\u200b.example/secret/*' })
  assert.equal(ok.ok, true)
  const granted = rt.grantSourceAcl({ sourcePattern: 'https://corp\u200b.example/secret/*' })
  assert.equal(granted.ok, true)
  assert.equal(granted.restoredCount, 1)
})
