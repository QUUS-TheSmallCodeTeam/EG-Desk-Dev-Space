import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

import { VISUAL_BRIEF_LIMITS } from '../helper/egdesk-brief-schema.mjs'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs'

// Invariants of the brief store and its MCP front:
// 1. A request that is rejected leaves the stored brief, its sequence number and its file untouched.
// 2. A file written by a newer version is never overwritten, whatever other keys it carries or how its version is spelled.
// 3. Identifiers and timestamps the store derives itself stay inside the limits the schema enforces.
// 4. The MCP front forwards nothing it cannot serialize, nothing without a usable id, and reports an aborted or
//    malformed response as such instead of as a success.

const ORIGIN = 'http://127.0.0.1:39299'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-fx-briefstore-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const callout = (i) => ({ id: `c${i}`, type: 'callout', body: `body ${i}` })
const receipt = (i) => ({
  type: 'approval-receipt',
  id: `a${i}`,
  requestId: `r${i}`,
  headline: 'head',
  targetLabel: 'label',
  previewLines: ['hi'],
})
const seed = (id = 'b') => ({
  id,
  title: 'hello',
  blocks: [callout(1), receipt(1), receipt(2), { type: 'checklist', id: 'ch', items: [{ id: 'it', label: 'x', status: 'todo' }] }],
})
const CHECK = { blockId: 'ch', itemIndex: 0, status: 'done' }

function makeStore(t, id = 'b', extra = {}) {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  assert.equal(store.present({ ...seed(id), ...extra }).ok, true)
  return store
}

const response = (text, status = 200) => ({ ok: status === 200, status, text: async () => text })
const decode = (res) => JSON.parse(res.content[0].text)

async function callMcp(tool, args, fetchImpl, options = {}, timeoutMs = 500) {
  const mcp = createBriefMcpServer({ baseUrl: ORIGIN, fetchImpl, timeoutMs })
  return decode(await mcp.callTool(`egdesk_${tool}`, args, options))
}

test('fx-briefstore: an approval target with a malformed secondary identifier is rejected without a change', (t) => {
  const cases = [
    { blockId: ' ', requestId: 'r1' },
    { blockId: 5, requestId: 'r1' },
    { blockId: 'a1', requestId: false },
    { blockId: 'a1', requestId: ' ' },
  ]
  for (const target of cases) {
    const store = makeStore(t)
    const before = store.stats().seq
    const res = store.setApprovalReceiptStatus('b', { ...target, decision: 'approve' })
    assert.equal(res.ok, false, JSON.stringify(target))
    assert.equal(res.code, 'INVALID_APPROVAL_TARGET', JSON.stringify(target))
    assert.equal(store.stats().seq, before, JSON.stringify(target))
  }
})

test('fx-briefstore: a file with a newer version and a reserved key is kept as it is, not quarantined and rewritten', (t) => {
  for (const key of ['constructor', 'prototype', '__proto__']) {
    const store = makeStore(t)
    const raw = JSON.stringify({ version: 99, [key]: 1, briefs: [] })
    fs.writeFileSync(store.filePath, raw)
    const res = store.present(seed())
    assert.equal(res.code, 'UNSUPPORTED_VERSION', key)
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), raw, key)
  }
})

test('fx-briefstore: a newer version is recognised in every spelling a number can take', (t) => {
  for (const version of [2.5, 3.1, '99', 2 ** 53]) {
    const store = makeStore(t)
    const raw = JSON.stringify({ version, briefs: [] })
    fs.writeFileSync(store.filePath, raw)
    assert.equal(store.present(seed()).code, 'UNSUPPORTED_VERSION', String(version))
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), raw, String(version))
  }
})

test('fx-briefstore: an automatically derived user card id that would exceed the node id limit is refused', (t) => {
  for (const length of [82, 90, 96]) {
    const id = 'b'.repeat(length)
    const store = makeStore(t, id)
    const before = store.stats().seq
    const res = store.appendBriefUserCard(id, {})
    assert.equal(res.ok, false, String(length))
    assert.equal(res.code, 'INVALID_NOTE_TARGET', String(length))
    assert.equal(store.stats().seq, before, String(length))
  }
})

test('fx-briefstore: the derived user card id is checked again when the counter grows', (t) => {
  const id = 'b'.repeat(81)
  const store = makeStore(t, id)
  for (let i = 1; i <= 9; i += 1) assert.equal(store.appendBriefUserCard(id, {}).ok, true, `note ${i}`)
  const res = store.appendBriefUserCard(id, {})
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INVALID_NOTE_TARGET')
  assert.equal(store.stats().seq, 10)
})

test('fx-briefstore: markdown plus appended blocks beyond the block limit is refused without a change', (t) => {
  const store = makeStore(t)
  const extra = Array.from({ length: VISUAL_BRIEF_LIMITS.maxBlocks }, (_, i) => callout(100 + i))
  const res = store.updateBrief('b', { markdown: '# t\n\nBody', appendBlocks: extra })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'MAX_BLOCKS_REACHED')
  assert.equal(store.stats().seq, 1)
})

test('fx-briefstore: an updatedAt that cannot advance is refused instead of moving the clock backwards', (t) => {
  const store = makeStore(t, 'b', { updatedAt: Number.MAX_SAFE_INTEGER })
  const res = store.updateChecklistItem('b', CHECK)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INVALID_BRIEF')
  assert.equal(store.stats().seq, 1)
  assert.equal(store.get('b').blocks[3].items[0].status, 'todo')
})

test('fx-briefstore MCP: a null id is not turned into a request for the latest brief', async () => {
  let hits = 0
  const res = await callMcp('brief_get', { id: null }, async () => {
    hits += 1
    return response('{}')
  })
  assert.equal(res.error?.code, 'INVALID_BRIEF_ID')
  assert.equal(hits, 0)
})

test('fx-briefstore MCP: a control argument that cannot be serialized is refused before anything is sent', async () => {
  for (const key of ['markdown', 'dryRun', 'replaceActive']) {
    let hits = 0
    const res = await callMcp('present_brief', { ...seed(), [key]: 1n }, async () => {
      hits += 1
      return response('{}')
    })
    assert.equal(res.error?.code, 'INVALID_PARAMS', key)
    assert.equal(hits, 0, key)
  }
})

test('fx-briefstore MCP: a request cancelled while the body is being read is reported as aborted', async () => {
  const controller = new AbortController()
  const res = await callMcp(
    'brief_list',
    {},
    async () => ({
      status: 200,
      ok: true,
      text: async () => {
        controller.abort()
        return '{}'
      },
    }),
    { signal: controller.signal },
  )
  assert.equal(res.error?.code, 'REQUEST_ABORTED')
})

test('fx-briefstore MCP: a body that arrives after the time limit is reported as a timeout', async () => {
  const res = await callMcp(
    'brief_list',
    {},
    async () => ({
      status: 200,
      ok: true,
      text: async () => {
        await wait(35)
        return '{}'
      },
    }),
    {},
    10,
  )
  assert.equal(res.error?.code, 'EGDESK_BRIDGE_TIMEOUT')
})

test('fx-briefstore MCP: a response that is not valid UTF-8 is not accepted as a success', async () => {
  const res = await callMcp(
    'brief_list',
    {},
    async () => new Response(Buffer.concat([Buffer.from('{"x":"'), Buffer.from([255]), Buffer.from('"}')])),
  )
  assert.equal(res.error?.code, 'EGDESK_BRIDGE_INVALID_ENCODING')
})

test('fx-briefstore: ordinary store operations and MCP calls still succeed and keep their contract', async (t) => {
  let ts = 10000
  const dir = makeTempDir(t)
  const store = createVisualBriefStore({ dataDir: dir, now: () => ts })
  const step = (res) => {
    assert.notEqual(res?.ok, false, JSON.stringify(res))
    ts += 100
    return res
  }
  step(store.present(seed()))
  step(store.present(seed()))
  step(store.updateChecklistItem('b', CHECK))
  step(store.setApprovalReceiptStatus('b', { blockId: 'a1', requestId: 'r1', decision: 'approve' }))
  step(store.setApprovalReceiptStatus('b', { requestId: 'r2', decision: 'cancel' }))
  step(store.appendBriefUserCard('b', { blockId: 'user-note-1', body: 'hi' }))
  step(store.upsertBriefUserNote('b', { nodeId: 'sb-b-user-note-1', text: 'new' }))
  step(store.removeBriefUserCard('b', 'user-note-1'))
  step(store.updateBrief('b', { title: 'u', appendBlocks: [callout(2)] }))
  step(store.updateBrief('b', { markdown: '# title\n\nHello!' }))
  assert.ok(createVisualBriefStore({ dataDir: dir }).get('b'))
  step(store.dismiss('b'))
  step(store.present(seed('x')))
  step(store.clear())

  const mcp = createBriefMcpServer({
    baseUrl: ORIGIN,
    fetchImpl: async (url, opts) => response(JSON.stringify({ ok: false, bridgeOrigin: 'wrong', brief: seed(), url, method: opts.method })),
  })
  const calls = [
    ['brief_list', {}],
    ['brief_get', {}],
    ['brief_get', { id: ' b ' }],
    ['brief_dismiss', { id: 'b' }],
    ['update_brief', { id: 'b', title: 'new' }],
    ['canvas_context', {}],
  ]
  for (const [tool, params] of calls) {
    const out = decode(await mcp.callTool(`egdesk_${tool}`, params))
    assert.equal(out.ok, true, tool)
    assert.equal(out.bridgeOrigin, ORIGIN, tool)
  }
})
