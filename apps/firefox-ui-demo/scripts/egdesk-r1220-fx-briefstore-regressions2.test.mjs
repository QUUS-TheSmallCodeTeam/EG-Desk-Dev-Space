import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

import { VISUAL_BRIEF_LIMITS } from '../helper/egdesk-brief-schema.mjs'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs'

// Reject before changing the file or sequence. A legacy card can still be removed,
// but its derived node id must be usable. No lossy MCP input or cancelled request
// may reach the bridge, and a broken summary response cannot count as success.
const callout = i => ({ type: 'callout', id: `c${i}`, body: `body ${i}` })
const blocks = n => Array.from({ length: n }, (_, i) => callout(i))
const seed = (id = 'b') => ({
  id, title: 'hello', blocks: [
    callout(1),
    { type: 'checklist', id: 'ch', items: [{ id: 'it', label: 'x', status: 'todo' }] },
    { type: 'approval-receipt', id: 'a', requestId: 'r', headline: 'head', targetLabel: 'label', previewLines: ['hi'] },
  ],
})

function fixture(t, brief = seed()) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-fx-briefstore-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const reload = () => createVisualBriefStore({ dataDir, now: () => 10000 })
  const store = reload()
  assert.equal(store.present(brief).ok, true)
  return { store, reload }
}

const snapshot = store => [store.stats(), store.list({ full: true }), fs.readFileSync(store.filePath)]

// Keep the spelling intact: a JS numeric literal would already have lost the precision under test.
for (const version of [
  '2.0000000000000001', '20000000000000001e-16', '0.20000000000000000001E+1',
  '"2.0000000000000001"', '"+2.00000000000000000001"', '".20000000000000000001e1"',
  '"3.0.0"', '"v3"', '"2.1.0"', 'null', '" "', '"-Infinity"',
]) {
  test(`fx-briefstore: protect version ${version} before quarantine and mutation`, t => {
    for (const key of [null, 'constructor', 'prototype', '__proto__']) {
      const { store, reload } = fixture(t)
      const raw = `\uFEFF{"ver\\u0073ion":${version},${key ? `"${key}":1,` : ''}"nested":{"version":2},"briefs":[]}`
      fs.writeFileSync(store.filePath, raw)
      const target = key ? store : reload()
      const before = snapshot(target)
      assert.equal(target.present(seed()).code, 'UNSUPPORTED_VERSION')
      assert.equal(target.updateBrief('b', { title: 'new' }).code, 'UNSUPPORTED_VERSION')
      assert.equal(target.dismiss('b'), false)
      assert.equal(target.clear(), 0)
      assert.deepEqual(snapshot(target), before)
      assert.equal(fs.readFileSync(store.filePath, 'utf8'), raw)
      assert.deepEqual(fs.readdirSync(path.dirname(store.filePath)), [path.basename(store.filePath)])
    }
  })
}

for (const length of [82, 83, 85, 89, 92, 96]) {
  test(`fx-briefstore: remove legacy card without leaking oversized node id at length ${length}`, t => {
    const id = 'b'.repeat(length)
    const card = { ...callout(2), id: 'user-note-1' }
    const { store, reload } = fixture(t, { ...seed(id), blocks: [callout(1), card] })
    const result = store.removeBriefUserCard(id, { blockId: card.id })
    assert.equal(result.ok, true)
    assert.equal(result.removedBlockId, card.id)
    assert.equal(result.removedNodeId, null)
    assert.equal(result.seq, 2)
    assert.deepEqual(reload().get(id).blocks.map(b => b.id), ['c1'])
  })
}

for (const count of [25, 26, 29, 60]) {
  test(`fx-briefstore: reject replacement of ${count} blocks without truncation`, t => {
    const { store, reload } = fixture(t)
    const before = snapshot(store)
    for (const extra of [{}, { appendBlocks: [] }, { markdown: '# title\n\nbody' }]) {
      const result = store.updateBrief('b', { blocks: blocks(count), ...extra })
      assert.equal(result.code, 'MAX_BLOCKS_REACHED')
      assert.deepEqual(snapshot(store), before)
      assert.deepEqual(snapshot(reload()), before)
    }
  })
}

test('fx-briefstore: supported versions, boundary ids and normal edits survive reload', t => {
  for (const version of [null, '1', '1.9999999999999999999', '2', '2.0', '20e-1', '0.2e1', '"02.00"', '" 2 "', '"+2e+0"', '"0x2"']) {
    const { store, reload } = fixture(t)
    const raw = `{${version ? `"version":${version},` : ''}"nested":{"version":5.5},"briefs":[]}`
    fs.writeFileSync(store.filePath, raw)
    assert.equal(reload().present(seed()).ok, true, String(version))
  }
  const id = 'b'.repeat(81)
  const { store, reload } = fixture(t, seed(id))
  let seq = 1
  function save(result) {
    assert.equal(result.ok, true)
    assert.equal(result.seq, ++seq)
    assert.deepEqual(reload().get(id), result.brief)
    return result
  }
  save(store.present({ ...seed(id), title: 'new' }))
  const checked = save(store.updateChecklistItem(id, { blockId: 'ch', itemIndex: 0, status: 'done' }))
  assert.equal(checked.brief.blocks[1].items[0].status, 'done')
  assert.equal(save(store.setApprovalReceiptStatus(id, { blockId: 'a', requestId: 'r', decision: 'approve' })).status, 'approved')
  const card = save(store.appendBriefUserCard(id, {}))
  assert.equal(card.nodeId.length, 96)
  for (const text of ['note', 'edited']) {
    const note = save(store.upsertBriefUserNote(id, { nodeId: card.nodeId, text }))
    assert.equal(note.userNotes[0].text, text)
  }
  const removed = save(store.removeBriefUserCard(id, card.block.id))
  assert.equal(removed.removedNodeId, card.nodeId)
  assert.equal(removed.userNotesCount, 0)
  const max = VISUAL_BRIEF_LIMITS.maxBlocks
  assert.equal(save(store.updateBrief(id, { blocks: blocks(max) })).brief.blocks.length, max)
  assert.equal(save(store.updateBrief(id, { blocks: blocks(1), appendBlocks: [callout(2)] })).brief.blocks.length, 2)
  const md = save(store.updateBrief(id, { markdown: '# title\n\nHello!' }))
  assert.match(JSON.stringify(md.brief.blocks), /Hello!/)
  assert.equal(store.present(seed('x')).ok, true)
  assert.equal(store.dismiss('x'), true)
  assert.equal(reload().get('x'), null)
  assert.equal(store.clear(), 1)
  assert.equal(reload().stats().count, 0)
  assert.equal(reload().stats().seq, seq + 3)
})

const origin = 'http://127.0.0.1:39299'
const response = (text = '{}') => ({ ok: true, status: 200, text: async () => text })
async function invoke(name, args, { controller = new AbortController(), timeoutMs = 1000, reply } = {}) {
  const sent = []
  const server = createBriefMcpServer({
    baseUrl: origin, timeoutMs,
    fetchImpl: async (url, options) => {
      sent.push([options.method, url, options.body && JSON.parse(options.body)])
      return reply ? reply(sent.length, controller) : response(JSON.stringify({ ok: false, brief: seed() }))
    },
  })
  const result = await server.callTool(`egdesk_${name}`, args, { signal: controller.signal })
  const out = JSON.parse(result.content[0].text)
  assert.equal(result.isError === true, out.ok === false)
  return { out, sent }
}

async function rejected(tool, args, code, options) {
  const { out, sent } = await invoke(tool, args, options)
  assert.deepEqual([out.ok, out.error?.code, sent.length], [false, code, 0], tool)
}

for (const value of [() => {}, Symbol('x'), undefined, NaN, Infinity, -Infinity]) {
  test(`fx-briefstore MCP: reject lossy values (${String(value)}) before dispatch`, async () => {
    for (const key of ['dryRun', 'replaceActive', 'markdown']) {
      await rejected('present_brief', { ...seed(), [key]: value }, 'INVALID_PARAMS')
    }
    for (const key of ['title', 'summary', 'blocks', 'appendBlocks', 'brief']) {
      await rejected('update_brief', { id: 'b', [key]: value }, 'INVALID_PARAMS')
    }
    await rejected('update_brief', { id: 'b', brief: { blocks: [{ ...callout(2), body: value }] } }, 'INVALID_PARAMS')
  })
}

for (const [label, args] of [
  ['symbol key', { [Symbol('x')]: 1n }],
  ['toJSON', { id: 2n, toJSON: () => ({}) }],
  ['map', { limit: new Map([[1, 1n]]) }],
  ['extra array field', { blocks: Object.assign([], { extra: () => {} }) }],
  ['hidden id', Object.defineProperty({}, 'id', { value: 123 })],
  ['boxed id', { id: new String('b') }],
  ['sparse array', { blocks: Array(2) }],
]) {
  test(`fx-briefstore MCP: do not discard non-JSON data (${label})`, async () => {
    await rejected('brief_get', args, 'INVALID_PARAMS')
  })
}

for (const tool of ['brief_list', 'brief_get', 'canvas_context', 'brief_dismiss', 'brief_templates']) {
  test(`fx-briefstore MCP: reject ignored BigInt in ${tool}`, async () => {
    await rejected(tool, { id: 'b', limit: 2n }, 'INVALID_PARAMS')
  })
}

for (const id of [null, 23, false, '', ' ', 'x/y', 'z'.repeat(97)]) {
  test(`fx-briefstore MCP: do not replace invalid explicit id ${JSON.stringify(id)} with an automatic id`, async () => {
    for (const brief of [seed(), { markdown: '# title\n\nbody' }]) {
      for (const dryRun of [false, true]) {
        await rejected('present_brief', { ...brief, id, dryRun }, 'INVALID_BRIEF_ID')
      }
    }
  })
}

const calls = [
  ['brief_templates', {}, []],
  ['present_brief', { ...seed(), dryRun: true }, []],
  ['present_brief', { ...seed(), replaceActive: false }, [['POST', '/v1/brief/present']]],
  ['brief_get', {}, [['GET', '/v1/brief/latest']]],
  ['brief_get', { id: ' b ' }, [['GET', '/v1/brief/b']]],
  ['brief_list', { limit: 5 }, [['GET', '/v1/brief/list?limit=5']]],
  ['brief_dismiss', { id: 'b' }, [['DELETE', '/v1/brief/b']]],
  ['update_brief', { id: 'b', title: 'new' }, [['POST', '/v1/brief/b/update']]],
  ['canvas_context', {}, [['GET', '/v1/brief/context']]],
  ['resource_utilization', { includeBriefSummary: true }, [['GET', '/v1/resource-utilization'], ['GET', '/v1/resource-utilization/brief']]],
]

for (const [name, args, requests] of calls) {
  test(`fx-briefstore MCP: pre-abort ${name} ${requests[0]?.[1] ?? 'offline'} without sending`, async () => {
    const controller = new AbortController()
    controller.abort()
    await rejected(name, args, 'REQUEST_ABORTED', { controller })
  })
}

for (const [label, code, second] of [
  ['abort', 'REQUEST_ABORTED', controller => ({ ...response(), text: async () => { controller.abort(); return '{}' } })],
  ['timeout', 'EGDESK_BRIDGE_TIMEOUT', () => ({ ...response(), text: async () => { await wait(50); return '{}' } })],
  ['UTF-8', 'EGDESK_BRIDGE_INVALID_ENCODING', () => new Response(Uint8Array.of(0xff))],
  ['array', 'EGDESK_BRIDGE_INVALID_JSON', () => response('[]')],
  ['HTML', 'EGDESK_BRIDGE_INVALID_JSON', () => response('<html>')],
  ['connection', 'EGDESK_BRIDGE_UNREACHABLE', () => { throw new Error() }],
  ['HTTP', 'HTTP_503', () => ({ ...response(), ok: false, status: 503 })],
  ['size', 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE', () => response(' '.repeat(4 * 1024 * 1024 + 1))],
]) {
  test(`fx-briefstore MCP: propagate summary failure (${label})`, async () => {
    const { out, sent } = await invoke('resource_utilization', { includeBriefSummary: true }, {
      timeoutMs: label === 'timeout' ? 15 : 1000,
      reply: (n, controller) => n === 1 ? response() : second(controller),
    })
    assert.deepEqual(sent.map(([, url]) => url), [`${origin}/v1/resource-utilization`, `${origin}/v1/resource-utilization/brief`])
    assert.deepEqual([out.ok, out.error?.code], [false, code])
  })
}

test('fx-briefstore MCP: normal tools keep methods, paths, request bodies and results', async () => {
  for (const [name, args, requests] of calls) {
    const { out, sent } = await invoke(name, args)
    assert.equal(out.ok, true, name)
    assert.deepEqual(sent.map(([method, url]) => [method, url]), requests.map(([method, path]) => [method, origin + path]))
    if (name === 'brief_templates') assert.ok(out.templates.length)
    if (name === 'present_brief') {
      if (args.dryRun) assert.equal(out.brief.id, 'b')
      else {
        assert.equal(sent[0][2].brief.id, 'b')
        assert.equal(sent[0][2].replaceActive, false)
        assert.equal(out.briefId, 'b')
      }
    }
    if (name === 'update_brief') assert.deepEqual(sent[0][2], { title: 'new' })
    if (name === 'resource_utilization') assert.equal(out.briefSummary.blockCount, 3)
  }
  const { out, sent } = await invoke('present_brief', { markdown: '# title\n\nbody', dryRun: true })
  assert.ok(out.brief.id)
  assert.equal(sent.length, 0)
})
