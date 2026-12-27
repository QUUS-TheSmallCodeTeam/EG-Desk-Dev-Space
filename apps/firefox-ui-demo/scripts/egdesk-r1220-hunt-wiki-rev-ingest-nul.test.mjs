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

test('ingestWorkflowEvent sanitizes NUL bytes in summary while still blocking NUL-split technical secrets', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-rev-nul-') })
  t.after(() => rt.close())

  const r1 = rt.ingestWorkflowEvent({
    id: 'nul-mid',
    topic: 'file.changed',
    summary: 'bad\0summary',
    payload: { rootId: 'ws', relativePath: 'a.md' },
  })
  assert.equal(r1.skipped, false)
  assert.equal(r1.event.summary, 'badsummary')

  const r2 = rt.ingestWorkflowEvent({
    id: 'nul-only',
    topic: 'file.changed',
    summary: '   \0   ',
    payload: { rootId: 'ws', relativePath: 'b.md' },
  })
  assert.equal(r2.skipped, false)
  assert.equal(r2.event.summary, r2.event.title)

  // NUL-split secret must NEVER bypass Philosophy #10 secret boundary after NUL removal
  const r3 = rt.ingestWorkflowEvent({
    id: 'nul-secret',
    topic: 'file.changed',
    summary: '비밀\0번호: supersecret123',
    payload: { rootId: 'ws', relativePath: 'c.md' },
  })
  assert.equal(r3.skipped, true)
  assert.equal(r3.reason, 'SECRET_POLICY_VIOLATION')
  assert.equal(rt.getStore().countEvents(), 2)
})
