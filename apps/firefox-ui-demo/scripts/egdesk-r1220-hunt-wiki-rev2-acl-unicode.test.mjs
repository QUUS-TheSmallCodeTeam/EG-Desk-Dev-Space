import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentWikiHttpHandler, createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs'

function makeDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const INVISIBLE_16 = [
  '\u00AD', '\u034F', '\u061C', '\u180E', '\u200E', '\u200F', '\u202A', '\u202E',
  '\u2060', '\u2061', '\u2066', '\u2069', '\u3164', '\uFFA0', '\u2800', '\uFE0F',
]

test('revokeSourceAcl and grantSourceAcl reject all Unicode control/format/ignorable-only patterns while allowing Korean and emoji patterns', async t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-rev2-acl-') })
  t.after(() => rt.close())

  for (const ch of [...INVISIBLE_16, '\u200E\u2060\u3164\uFE0F', '  \u00AD\u2800  ']) {
    assert.throws(
      () => rt.revokeSourceAcl({ sourcePattern: ch }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
    assert.throws(
      () => rt.grantSourceAcl({ sourcePattern: ch }),
      err => err?.code === 'ACL_INVALID_INPUT' && err?.httpStatus === 400,
    )
  }

  // HTTP /v1/agent-wiki/acl/revoke must return 400 for invisible-only patterns
  const sent = []
  const handler = createAgentWikiHttpHandler({
    runtime: rt,
    send: (_res, status, payload) => sent.push({ status, payload }),
    readBody: async () => ({ sourcePattern: '\u2060' }),
  })
  await handler({ method: 'POST' }, {}, new URL('http://127.0.0.1:39218/v1/agent-wiki/acl/revoke'))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].status, 400)
  assert.equal(sent[0].payload.code, 'ACL_INVALID_INPUT')

  // Legitimate Korean, emoji (including variation selector U+FE0F & skin tone), and URLs with visible characters stay allowed
  for (const valid of [
    'https://corp.example/한글/*',
    '보고서/2026-회의록',
    'https://corp.example/😀/*',
    'https://corp.example/❤️/*',
    'https://corp.example/👍🏽/*',
    'https://corp\u200b.example/secret/*',
  ]) {
    const rev = rt.revokeSourceAcl({ sourcePattern: valid })
    assert.equal(rev.ok, true)
    const gr = rt.grantSourceAcl({ sourcePattern: valid })
    assert.equal(gr.ok, true)
    assert.equal(gr.restoredCount, 1)
  }
})
