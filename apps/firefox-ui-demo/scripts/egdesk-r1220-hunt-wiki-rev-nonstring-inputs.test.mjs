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

test('putPage and correctPage reject non-string objects instead of persisting "[object Object]"', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-rev-nonstring-') })
  t.after(() => rt.close())

  assert.throws(
    () => rt.putPage({ id: 'page/bad-title', title: { foo: 1 }, body: 'Valid body' }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.throws(
    () => rt.putPage({ id: 'page/bad-body', title: 'Valid title', body: { bar: 2 } }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.equal(rt.getStore().countPages(), 0)

  rt.putPage({ id: 'page/ok', title: 'Original', body: 'Original body' })
  assert.throws(
    () => rt.correctPage({ pageId: 'page/ok', title: 'Updated', body: 'Updated body', reason: { bad: true } }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.throws(
    () => rt.correctPage({ pageId: 'page/ok', title: 'Updated', body: 'Updated body', reason: 'valid', correctedBy: { bad: true } }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.equal(rt.getStore().getPage('page/ok').supersededBy, null)

  // Omitting reason/correctedBy preserves existing defaults
  const ok = rt.correctPage({ pageId: 'page/ok', body: 'Updated body' })
  assert.equal(ok.page.correctionReason, '사용자 정정')
  assert.equal(ok.page.correctedBy, 'user')
})
