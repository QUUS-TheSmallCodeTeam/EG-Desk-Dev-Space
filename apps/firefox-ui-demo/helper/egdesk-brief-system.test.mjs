import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import {
  VISUAL_BRIEF_BLOCK_TYPES,
  VISUAL_BRIEF_TEMPLATES,
  getVisualBriefTemplate,
  markdownToVisualBrief,
  validateVisualBrief,
} from './egdesk-brief-schema.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import {
  BRIEF_MCP_TOOLS,
  EGDESK_BRIEF_TOOL_SPECS,
  createBriefMcpServer,
  isLoopbackOrigin,
} from './egdesk-brief-mcp-core.mjs'
import { startBriefStdioMcp } from './egdesk-brief-mcp-stdio.mjs'

function sampleFullBrief(overrides = {}) {
  return {
    title: 'Visual Brief v2 End-to-End',
    subtitle: 'All 8 visual design blocks + guided tour',
    summary: 'Executive summary explaining the system visually.',
    layout: 'flow-detail',
    accent: 'primary',
    displayMode: 'side-dock',
    source: { agent: 'antigravity', label: 'Antigravity Architect' },
    tags: ['architecture', 'brief-v2'],
    blocks: [
      {
        id: 'b-hero',
        type: 'hero',
        eyebrow: 'OVERVIEW',
        headline: 'Rich Composable Visual Briefs',
        lead: 'Zero innerHTML, loopback-only bridge, instant SSE.',
        tone: 'primary',
        badges: ['Safe DOM', 'Live SSE'],
      },
      {
        id: 'b-metrics',
        type: 'metrics',
        title: 'Key Numbers',
        items: [
          { label: 'Blocks', value: 8, unit: 'types', delta: '+8', trend: 'up', tone: 'success' },
          { label: 'Latency', value: '18', unit: 'ms', trend: 'down', tone: 'info' },
        ],
      },
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Pipeline',
        direction: 'horizontal',
        nodes: [
          { id: 'n1', label: 'Claude Code', kind: 'agent', tone: 'primary' },
          { id: 'n2', label: 'MCP Stdio', kind: 'process', tone: 'info' },
          { id: 'n3', label: 'EG-Desk', kind: 'end', tone: 'success', spotlightCardId: 'card-canvas-1' },
        ],
        edges: [
          { from: 'n1', to: 'n2', label: 'JSON-RPC' },
          { from: 'n2', to: 'n3', label: 'SSE', style: 'dashed', tone: 'success' },
        ],
      },
      {
        id: 'b-compare',
        type: 'compare',
        title: 'Before vs After',
        mode: 'before-after',
        left: { heading: 'Before', tone: 'warning', points: ['Wall of text'] },
        right: { heading: 'After', tone: 'success', points: ['Visual flow + KPIs + spotlight'] },
        verdict: 'Much faster comprehension.',
      },
      {
        id: 'b-code',
        type: 'code',
        title: 'Diff',
        filename: 'bridge.mjs',
        language: 'js',
        kind: 'diff',
        content: '@@ -1,2 +1,2 @@\n-old()\n+presentBrief()',
        highlightLines: [3],
      },
      {
        id: 'b-check',
        type: 'checklist',
        title: 'Tasks',
        items: [
          { id: 'c1', label: 'Schema validated', status: 'done', owner: 'brief-architect' },
          { id: 'c2', label: 'Wire bridge route', status: 'in-progress', owner: 'flag-promoter' },
        ],
      },
      {
        id: 'b-matrix',
        type: 'checklist',
        variant: 'matrix',
        title: 'Transport Choice',
        columns: ['Speed', 'Safety'],
        rows: [
          { label: 'Loopback HTTP+SSE', recommended: true, cells: [{ text: 'Instant', tone: 'success' }, { text: '127.0.0.1', tone: 'primary' }] },
          { label: 'Polling', cells: ['Slow', 'Local'] },
        ],
      },
      {
        id: 'b-callout',
        type: 'callout',
        tone: 'tip',
        title: 'Pro Tip',
        body: 'Pin briefs to the Side-Dock while browsing Focus Mode.',
        bullets: ['Preserves 1x readability', 'Jump-Back restores camera'],
      },
      {
        id: 'b-spot',
        type: 'spotlight',
        title: 'Related Desk Cards',
        targets: [
          { label: 'Bridge Server', cardType: 'file', titleMatch: 'codex-bridge-server', note: 'Route wiring' },
          { label: 'Live Preview', cardType: 'browser', urlMatch: '127.0.0.1' },
        ],
      },
    ],
    steps: [
      {
        id: 's1',
        title: 'Overview',
        caption: 'Start with hero & architecture flow.',
        blockIds: ['b-hero', 'b-flow'],
      },
      {
        id: 's2',
        title: 'Inspect Card',
        caption: 'Jump directly to the live File card.',
        blockIds: ['b-spot'],
        spotlight: [{ label: 'Bridge Server', cardType: 'file', titleMatch: 'codex-bridge-server' }],
      },
    ],
    ...overrides,
  }
}

async function startTestBriefServer({ dataDir = null, enabled = true } = {}) {
  const store = createVisualBriefStore({ dataDir })
  const events = []
  let port = 0
  const handler = createVisualBriefHttpHandler({
    store,
    enabled: () => enabled,
    port: undefined, // overridden dynamically below
    broadcast: ev => events.push(ev),
    clientCount: () => 2,
  })
  // Wrap handler with actual bound port after listen.
  let boundHandler = handler
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    const handled = await boundHandler(req, res, url)
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  boundHandler = createVisualBriefHttpHandler({
    store,
    enabled: () => enabled,
    port,
    broadcast: ev => events.push(ev),
    clientCount: () => 2,
  })
  return {
    server,
    store,
    events,
    port,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

test('schema validates all 8 block types, templates, and strips control chars', () => {
  assert.equal(VISUAL_BRIEF_BLOCK_TYPES.length, 8)
  assert.equal(VISUAL_BRIEF_TEMPLATES.length, 5)

  for (const tpl of VISUAL_BRIEF_TEMPLATES) {
    assert.ok(getVisualBriefTemplate(tpl.name))
    const res = validateVisualBrief(tpl.example)
    assert.equal(res.ok, true, `Template ${tpl.name} failed validation: ${res.errors?.join(', ')}`)
  }

  const full = validateVisualBrief(sampleFullBrief({ title: 'Hello\u0000\u0007  World\nLine2' }))
  assert.equal(full.ok, true)
  assert.equal(full.brief.title, 'Hello World Line2')
  assert.equal(full.brief.blocks.length, 9)
  assert.equal(full.brief.steps.length, 2)

  // Invalid payloads return actionable errors
  const bad = validateVisualBrief({ title: '', blocks: [{ type: 'bogus' }] })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some(e => e.includes('title')))
  assert.ok(bad.errors.some(e => e.includes('blocks[0].type')))
})

test('store enforces ring cap, preserves createdAt on update, persists atomically, and recovers corrupt file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-brief-store-'))
  try {
    let clock = 1000
    const store = createVisualBriefStore({ dataDir: dir, maxBriefs: 3, now: () => (clock += 100) })
    const r1 = store.present(sampleFullBrief({ id: 'b1', title: 'First' }))
    const r2 = store.present(sampleFullBrief({ id: 'b2', title: 'Second' }))
    const r3 = store.present(sampleFullBrief({ id: 'b3', title: 'Third' }))
    const r4 = store.present(sampleFullBrief({ id: 'b4', title: 'Fourth' }))
    assert.equal(r1.ok && r2.ok && r3.ok && r4.ok, true)
    assert.equal(store.stats().count, 3)
    assert.equal(store.get('b1'), null) // evicted by ring cap

    // Update b2 in place: preserves original createdAt, moves to newest
    const origCreated = r2.brief.createdAt
    const updated = store.present(sampleFullBrief({ id: 'b2', title: 'Second Updated' }))
    assert.equal(updated.brief.createdAt, origCreated)
    assert.ok(updated.brief.updatedAt > origCreated)
    assert.equal(store.latest().id, 'b2')

    // Reload from disk in a fresh store instance
    const reloaded = createVisualBriefStore({ dataDir: dir, maxBriefs: 3 })
    assert.equal(reloaded.stats().count, 3)
    assert.equal(reloaded.latest().title, 'Second Updated')
    assert.equal(reloaded.dismiss('b2'), true)
    assert.equal(reloaded.get('b2'), null)

    // Corrupt file recovers gracefully
    const badDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-brief-corrupt-'))
    mkdirSync(path.join(badDir, 'briefs'), { recursive: true })
    writeFileSync(path.join(badDir, 'briefs', 'visual-briefs.json'), '{not valid json')
    const safeStore = createVisualBriefStore({ dataDir: badDir })
    assert.equal(safeStore.stats().count, 0)
    rmSync(badDir, { recursive: true, force: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP handler serves present/latest/list/templates/get/DELETE/POST-dismiss and guards origins', async () => {
  const srv = await startTestBriefServer()
  try {
    // GET templates
    const tplRes = await fetch(`${srv.origin}/v1/brief/templates`)
    assert.equal(tplRes.status, 200)
    const tplJson = await tplRes.json()
    assert.equal(tplJson.ok, true)
    assert.equal(tplJson.templates.length, 5)

    // POST present
    const presRes = await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleFullBrief({ id: 'brief-http-1' })),
    })
    assert.equal(presRes.status, 201)
    const presJson = await presRes.json()
    assert.equal(presJson.ok, true)
    assert.equal(presJson.brief.id, 'brief-http-1')
    assert.equal(presJson.deliveredClients, 2)
    assert.equal(srv.events.length, 1)
    assert.equal(srv.events[0].type, 'brief.presented')

    // GET latest & list & by id
    const latestJson = await (await fetch(`${srv.origin}/v1/brief/latest?includeHistory=1`)).json()
    assert.equal(latestJson.brief.id, 'brief-http-1')
    assert.equal(latestJson.history.length, 1)

    const listJson = await (await fetch(`${srv.origin}/v1/brief/list?limit=5`)).json()
    assert.equal(listJson.briefs.length, 1)
    assert.equal(listJson.briefs[0].blockCount, 9)

    const oneJson = await (await fetch(`${srv.origin}/v1/brief/brief-http-1`)).json()
    assert.equal(oneJson.brief.title, 'Visual Brief v2 End-to-End')

    // Reject untrusted web Origin with 403
    const evilRes = await fetch(`${srv.origin}/v1/brief/latest`, {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(evilRes.status, 403)

    // Firefox overlay safe dismiss: POST /v1/brief/:id/dismiss
    const dismissPost = await fetch(`${srv.origin}/v1/brief/brief-http-1/dismiss`, { method: 'POST' })
    assert.equal(dismissPost.status, 200)
    assert.equal((await dismissPost.json()).deleted, true)
    assert.equal(srv.events[1].type, 'brief.dismissed')
    assert.equal(srv.events[1].id, 'brief-http-1')

    // Present second and dismiss via DELETE /v1/brief/:id (CLI/MCP)
    await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleFullBrief({ id: 'brief-http-2' })),
    })
    const delRes = await fetch(`${srv.origin}/v1/brief/brief-http-2`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.equal((await delRes.json()).deleted, true)

    // Invalid payload returns 400
    const badRes = await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Missing blocks' }),
    })
    assert.equal(badRes.status, 400)
    const badJson = await badRes.json()
    assert.equal(badJson.code, 'INVALID_BRIEF')
  } finally {
    await srv.close()
  }

  // Disabled flag returns 404
  const offSrv = await startTestBriefServer({ enabled: false })
  try {
    const res = await fetch(`${offSrv.origin}/v1/brief/latest`)
    assert.equal(res.status, 404)
    assert.equal((await res.json()).code, 'VISUAL_BRIEF_DISABLED')
  } finally {
    await offSrv.close()
  }
})

test('MCP stdio server handles initialize, tools/list, and all 5 tools end-to-end + enforces loopback', async () => {
  assert.equal(BRIEF_MCP_TOOLS.length, 5)
  assert.equal(EGDESK_BRIEF_TOOL_SPECS.length, 5)
  assert.equal(isLoopbackOrigin('http://127.0.0.1:39218/'), true)
  assert.equal(isLoopbackOrigin('https://example.com/'), false)
  assert.throws(() => createBriefMcpServer({ baseUrl: 'http://192.168.1.5:39218' }))

  const srv = await startTestBriefServer()
  const input = new PassThrough()
  const output = new PassThrough()
  const replies = []
  let buf = ''
  output.on('data', chunk => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (line) replies.push(JSON.parse(line))
    }
  })

  const { bridge } = startBriefStdioMcp({
    input,
    output,
    baseUrl: srv.origin,
    env: { EGDESK_BRIEF_AGENT: 'claude-code' },
  })

  async function sendRpc(msg) {
    const before = replies.length
    input.write(`${JSON.stringify(msg)}\n`)
    if (msg.id === undefined) return null
    for (let i = 0; i < 100; i++) {
      if (replies.length > before) return replies[replies.length - 1]
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error(`Timed out waiting for RPC reply to ${msg.method}`)
  }

  try {
    const init = await sendRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    assert.equal(init.result.serverInfo.name, 'egdesk-brief')

    const list = await sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(t => t.name), [
      'egdesk_present_brief',
      'egdesk_brief_templates',
      'egdesk_brief_list',
      'egdesk_brief_get',
      'egdesk_brief_dismiss',
    ])

    // Templates tool works locally
    const tplReply = await sendRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_brief_templates', arguments: { name: 'architecture-explainer' } } })
    assert.equal(tplReply.result.isError, undefined)
    const tplData = JSON.parse(tplReply.result.content[0].text)
    assert.equal(tplData.template.name, 'architecture-explainer')

    // Present tool sends live brief over HTTP and sets default agent from env
    const presentReply = await sendRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'egdesk_present_brief',
        arguments: {
          id: 'mcp-brief-1',
          title: 'MCP Live Brief',
          blocks: [{ type: 'hero', headline: 'Hello from Claude Code' }],
        },
      },
    })
    assert.equal(presentReply.result.isError, undefined)
    const presentData = JSON.parse(presentReply.result.content[0].text)
    assert.equal(presentData.briefId, 'mcp-brief-1')
    assert.equal(srv.store.get('mcp-brief-1').source.agent, 'claude-code')

    // List + Get + Dismiss
    const listReply = await sendRpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'egdesk_brief_list', arguments: { limit: 5 } } })
    assert.equal(JSON.parse(listReply.result.content[0].text).briefs.length, 1)

    const getReply = await sendRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'egdesk_brief_get', arguments: { id: 'mcp-brief-1' } } })
    assert.equal(JSON.parse(getReply.result.content[0].text).brief.title, 'MCP Live Brief')

    const dismissReply = await sendRpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'egdesk_brief_dismiss', arguments: { id: 'mcp-brief-1' } } })
    assert.equal(JSON.parse(dismissReply.result.content[0].text).deleted, true)

    // dryRun validates offline even if bridge is unreachable
    const offlineMcp = createBriefMcpServer({
      port: 39991,
      fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    })
    const dryRes = await offlineMcp.callTool('egdesk_present_brief', {
      title: 'Offline Valid',
      dryRun: true,
      blocks: [{ type: 'callout', tone: 'info', body: 'Works offline' }],
    })
    assert.equal(dryRes.isError, undefined)
    assert.equal(JSON.parse(dryRes.content[0].text).dryRun, true)

    const unreachableRes = await offlineMcp.callTool('egdesk_present_brief', {
      title: 'Unreachable Test',
      blocks: [{ type: 'callout', tone: 'info', body: 'Bridge down' }],
    })
    assert.equal(unreachableRes.isError, true)
    assert.equal(JSON.parse(unreachableRes.content[0].text).error.code, 'EGDESK_BRIDGE_UNREACHABLE')

    // Markdown shorthand via MCP egdesk_present_brief
    const mdMcp = await offlineMcp.callTool('egdesk_present_brief', {
      dryRun: true,
      markdown: [
        '# Deploy Architecture',
        'Visual summary of the rollout.',
        '',
        '## Pipeline',
        'Agent -> MCP -> EG-Desk',
        '',
        '> [!TIP] Pin It',
        '> Keep this brief pinned to Side-Dock.',
        '',
        '## Matrix',
        '| Option | Speed | Safety |',
        '| --- | --- | --- |',
        '| SSE | Instant | Loopback |',
        '',
        '## Tasks',
        '- [x] Validate schema',
        '- [ ] Run QA',
        '',
        '```diff handler.mjs',
        '-old()',
        '+new()',
        '```',
      ].join('\n'),
    })
    assert.equal(mdMcp.isError, undefined)
    const mdParsed = JSON.parse(mdMcp.content[0].text)
    assert.equal(mdParsed.dryRun, true)
    assert.equal(mdParsed.brief.title, 'Deploy Architecture')
    const types = mdParsed.brief.blocks.map(b => b.type)
    assert.ok(types.includes('hero'))
    assert.ok(types.includes('flow'))
    assert.ok(types.includes('callout'))
    assert.ok(types.includes('checklist'))
    assert.ok(types.includes('code'))
    assert.equal(mdParsed.brief.blocks.find(b => b.type === 'code').kind, 'diff')
    assert.equal(markdownToVisualBrief('').ok, false)
  } finally {
    bridge.close()
    await srv.close()
  }
})
