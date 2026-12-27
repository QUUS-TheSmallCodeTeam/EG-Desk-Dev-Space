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

test('correctPage rejects null or non-string title/body instead of overwriting with literal "null"', async t => {
  const rt = createAgentWikiRuntime({ dataDir: makeDir(t, 'egdesk-r1220-correct-null-') })
  t.after(() => rt.close())
  rt.putPage({ id: 'page/1', title: 'Original Title', summary: 'Original Summary', body: 'Original Body' })

  assert.throws(
    () => rt.correctPage({ pageId: 'page/1', title: null, body: 'Fixed Body', reason: 'fix' }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.throws(
    () => rt.correctPage({ pageId: 'page/1', title: 'Fixed Title', body: null, reason: 'fix' }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )
  assert.throws(
    () => rt.correctPage({ pageId: 'page/1', title: { bad: true }, body: 'Fixed Body', reason: 'fix' }),
    err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
  )

  // HTTP route must return 400 and leave the original page untouched
  const sent = []
  const handler = createAgentWikiHttpHandler({
    runtime: rt,
    send: (_res, status, payload) => sent.push({ status, payload }),
    readBody: async () => ({ pageId: 'page/1', title: null, body: null, reason: 'fix' }),
  })
  await handler({ method: 'POST' }, {}, new URL('http://127.0.0.1:39218/v1/agent-wiki/correct'))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].status, 400)
  assert.equal(sent[0].payload.code, 'AGENT_WIKI_INVALID_INPUT')

  const stillOriginal = rt.getStore().getPage('page/1')
  assert.equal(stillOriginal.title, 'Original Title')
  assert.equal(stillOriginal.body, 'Original Body')
  assert.equal(stillOriginal.status, 'unknown')
  assert.equal(stillOriginal.supersededBy, null)

  // Omitting title/body continues to inherit previous values, and summary: null continues to clear summary
  const ok = rt.correctPage({ pageId: 'page/1', summary: null, reason: 'clear summary only' })
  assert.equal(ok.page.title, 'Original Title')
  assert.equal(ok.page.body, 'Original Body')
  assert.equal(ok.page.summary, null)
})
