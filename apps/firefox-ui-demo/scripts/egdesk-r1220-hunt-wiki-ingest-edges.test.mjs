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

test('ingestWorkflowEvent preserves valid events with empty/null-field payload, whitespace summary, and surrogate boundaries', t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-ingest-edge-') })
  t.after(() => rt.close())

  // 1) terminal.exit with exitCode: null (killed process)
  const r1 = rt.ingestWorkflowEvent({
    id: 'term-killed',
    topic: 'terminal.exit',
    summary: 'Terminal killed by signal',
    payload: { exitCode: null },
  })
  assert.equal(r1.skipped, false)
  assert.equal(r1.event.kind, 'command')
  assert.equal(r1.event.sourceRef, 'terminal://session')

  // 2) browser.loaded without payload
  const r2 = rt.ingestWorkflowEvent({
    id: 'browser-bare',
    topic: 'browser.loaded',
    summary: 'Page loaded',
  })
  assert.equal(r2.skipped, false)
  assert.equal(r2.event.kind, 'page')
  assert.equal(r2.event.sourceRef, '/')

  // 3) user.action with empty payload object
  const r3 = rt.ingestWorkflowEvent({
    id: 'action-empty',
    topic: 'user.action',
    summary: 'User clicked continue',
    payload: {},
  })
  assert.equal(r3.skipped, false)
  assert.equal(r3.event.kind, 'task')

  // 4) whitespace-only summary falls back to generated title
  const r4 = rt.ingestWorkflowEvent({
    id: 'ws-summary',
    topic: 'file.changed',
    summary: '   \t  ',
    payload: { rootId: 'ws', relativePath: 'notes.md' },
  })
  assert.equal(r4.skipped, false)
  assert.equal(r4.event.summary, r4.event.title)

  // 5) surrogate pair straddling summary 240-char slice must not corrupt into U+FFFD
  const r5 = rt.ingestWorkflowEvent({
    id: 'emoji-boundary',
    topic: 'file.changed',
    summary: 'a'.repeat(239) + '😀tail',
    payload: { rootId: 'ws', relativePath: 'emoji.md' },
  })
  assert.equal(r5.skipped, false)
  assert.equal(r5.event.summary.includes('\uFFFD'), false)
  assert.equal(r5.event.summary, 'a'.repeat(239))

  assert.equal(rt.getStore().countEvents(), 5)
})
