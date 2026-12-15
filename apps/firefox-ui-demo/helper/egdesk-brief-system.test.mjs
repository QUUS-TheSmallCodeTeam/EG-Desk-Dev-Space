import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  VISUAL_BRIEF_BLOCK_TYPES,
  VISUAL_BRIEF_PREZI_LEVELS,
  VISUAL_BRIEF_TEMPLATES,
  briefToMarkdown,
  buildAgentConnectGuideBrief,
  formatBriefPreziBreadcrumb,
  getVisualBriefTemplate,
  markdownToVisualBrief,
  parseMarkdownToBrief,
  sanitizeCanvasContext,
  summarizeBriefDecisions,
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
import { briefToStandaloneHtml } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs'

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

async function startTestBriefServer({ dataDir = null, enabled = true, getCanvasContext = null } = {}) {
  const store = createVisualBriefStore({ dataDir })
  const events = []
  let port = 0
  const handler = createVisualBriefHttpHandler({
    store,
    enabled: () => enabled,
    port: undefined, // overridden dynamically below
    broadcast: ev => events.push(ev),
    clientCount: () => 2,
    getCanvasContext,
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
    getCanvasContext,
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

test('schema validates all 16 block types, templates, briefToMarkdown, sanitizeCanvasContext, and strips control chars', () => {
  assert.equal(VISUAL_BRIEF_BLOCK_TYPES.length, 16)
  assert.equal(VISUAL_BRIEF_TEMPLATES.length, 9)
  assert.ok(getVisualBriefTemplate('studio-architecture-tour'))
  assert.ok(getVisualBriefTemplate('decision-tradeoff-studio'))
  assert.ok(getVisualBriefTemplate('prezi-spatial-walkthrough'))
  assert.equal(summarizeBriefDecisions(getVisualBriefTemplate('decision-tradeoff-studio').example).totalCount, 3)
  assert.equal(summarizeBriefDecisions(getVisualBriefTemplate('prezi-spatial-walkthrough').example).totalCount, 3)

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

  // v2.5 bar-chart, timeline, flow swimlanes + cardRef, briefToMarkdown, sanitizeCanvasContext
  const v25 = validateVisualBrief({
    title: 'Phase 3 Brief',
    blocks: [
      {
        id: 'bc1',
        type: 'bar-chart',
        title: 'Latency',
        unit: 'ms',
        items: [
          { label: 'SSE Push', value: 18, tone: 'success' },
          { label: 'Polling', value: 2000, tone: 'warning' },
        ],
      },
      {
        id: 'tl1',
        type: 'timeline',
        title: 'Rollout',
        items: [
          { time: '15:30', title: 'Wave 1 Merged', status: 'done' },
          { time: '16:10', title: 'Live QA', status: 'active', cardRef: { cardType: 'ontology', titleMatch: '기억 지도' } },
        ],
      },
      {
        id: 'fl1',
        type: 'flow',
        nodes: [
          { id: 'n1', label: 'Agent', group: 'External', cardRef: { cardType: 'chat', titleMatch: 'Room' } },
          { id: 'n2', label: 'Bridge', group: 'Local' },
        ],
        edges: [{ from: 'n1', to: 'n2', label: 'HTTP' }],
      },
      {
        id: 'tb1',
        type: 'tabs',
        title: 'Role Views',
        tabs: [
          { id: 't-be', label: 'Backend', badge: 'Node', summary: 'Bridge route', items: ['Loopback only'], code: { lang: 'js', code: 'return 200' } },
          { id: 't-fe', label: 'Frontend', summary: 'Firefox overlay', cardRef: { cardType: 'browser', titleMatch: 'Docs' } },
        ],
      },
      {
        id: 'ly1',
        type: 'layers',
        title: 'Stack Architecture',
        subtitle: 'Top to bottom',
        layers: [
          { name: 'External Agents', tone: 'primary', items: [{ label: 'Antigravity', detail: 'MCP' }, { label: 'Claude Code', cardRef: { cardType: 'chat', titleMatch: 'Room' } }] },
          { name: 'EG-Desk Surface', tone: 'success', items: [{ label: 'Side-Dock' }, { label: 'Canvas' }] },
        ],
      },
      {
        id: 'seq1',
        type: 'sequence',
        title: 'MCP Handshake',
        subtitle: 'Request/Reply flow',
        actors: [
          { id: 'agy', label: 'Antigravity', kind: 'agent', tone: 'primary' },
          { id: 'brg', label: 'Bridge', kind: 'service', tone: 'info' },
          { id: 'desk', label: 'EG-Desk', kind: 'ui', tone: 'success', cardRef: { cardType: 'ontology', titleMatch: '기억 지도' } },
        ],
        messages: [
          { from: 'agy', to: 'brg', label: 'POST /v1/brief/present', style: 'solid', tone: 'primary' },
          { from: 'brg', to: 'desk', label: 'SSE brief.presented', style: 'dashed', tone: 'success' },
          { from: 'desk', to: 'desk', label: 'Render 14 blocks', style: 'solid', tone: 'info' },
        ],
      },
      {
        id: 'act1',
        type: 'actions',
        title: 'Next Actions',
        caption: 'Jump straight into files or chat',
        items: [
          { label: 'Open Bridge Server', type: 'open-file', path: 'apps/firefox-ui-demo/helper/codex-bridge-server.mjs', line: 42 },
          { label: 'Open Spec', type: 'open-url', url: 'https://example.org/spec' },
          { label: 'Jump to Ontology', type: 'spotlight-card', cardType: 'ontology', titleMatch: '기억 지도' },
          { label: 'Ask Follow-up', type: 'ask-chat', prompt: 'Explain the SSE reconnect flow' },
          {
            label: 'Browser + File 분할 보기',
            type: 'focus-split',
            primary: { label: 'Live Browser', cardType: 'browser' },
            secondary: { label: 'Bridge File', cardType: 'file', titleMatch: 'bridge' },
          },
        ],
      },
      {
        id: 'qd1',
        type: 'quadrant',
        title: 'Priority Matrix',
        subtitle: 'Impact vs Effort',
        xAxis: { low: 'Low Effort', high: 'High Effort' },
        yAxis: { low: 'Low Impact', high: 'High Impact' },
        quadrants: ['Quick Wins', 'Major Projects', 'Fill-Ins', 'Reconsider'],
        points: [
          { id: 'p1', label: 'Visual Brief v5', x: 25, y: 90, tone: 'success', detail: 'High ROI', cardRef: { cardType: 'file', titleMatch: 'EGDeskBrief' } },
          { id: 'p2', label: 'Clamped Point', x: 140, y: -10, tone: 'warning' },
        ],
      },
    ],
    steps: [
      {
        id: 'st-callout',
        title: 'Priority Check',
        caption: 'Review top-left quick wins',
        callout: '여기서 바로 Quick Win 카드를 확인하세요',
        blockIds: ['qd1'],
        spotlight: [{ label: 'Brief File', cardType: 'file', titleMatch: 'EGDeskBrief' }],
      },
    ],
  })
  assert.equal(v25.ok, true)
  assert.equal(v25.brief.blocks[2].nodes[0].group, 'External')
  assert.equal(v25.brief.blocks[2].nodes[0].cardRef.cardType, 'chat')
  assert.equal(v25.brief.blocks[3].tabs.length, 2)
  assert.equal(v25.brief.blocks[4].layers.length, 2)
  assert.equal(v25.brief.blocks[5].actors.length, 3)
  assert.equal(v25.brief.blocks[5].messages.length, 3)
  assert.equal(v25.brief.blocks[6].items.length, 5)
  assert.equal(v25.brief.blocks[6].items[4].type, 'focus-split')
  assert.equal(v25.brief.blocks[7].type, 'quadrant')
  assert.equal(v25.brief.blocks[7].points[0].cardRef.cardType, 'file')
  assert.equal(v25.brief.blocks[7].points[1].x, 100)
  assert.equal(v25.brief.blocks[7].points[1].y, 0)
  assert.equal(v25.brief.steps[0].callout, '여기서 바로 Quick Win 카드를 확인하세요')

  // Reject unsafe javascript: URL, incomplete focus-split, and invalid quadrant points
  const unsafeAct = validateVisualBrief({
    title: 'Bad Action',
    blocks: [{ type: 'actions', items: [{ label: 'Bad', type: 'open-url', url: 'javascript:alert(1)' }] }],
  })
  assert.equal(unsafeAct.ok, false)
  const badSplit = validateVisualBrief({
    title: 'Bad Split',
    blocks: [{ type: 'actions', items: [{ label: 'Split', type: 'focus-split', primary: { cardType: 'browser' } }] }],
  })
  assert.equal(badSplit.ok, false)
  const badQuad = validateVisualBrief({
    title: 'Bad Quadrant',
    blocks: [{ type: 'quadrant', points: [{ label: 'Missing coords', x: 'nope', y: 50 }] }],
  })
  assert.equal(badQuad.ok, false)

  const md = briefToMarkdown(v25.brief)
  assert.ok(md.includes('# Phase 3 Brief'))
  assert.ok(md.includes('SSE Push'))
  assert.ok(md.includes('Wave 1 Merged'))
  assert.ok(md.includes('[External] Agent -> [Local] Bridge'))
  assert.ok(md.includes('### Backend (Node)'))
  assert.ok(md.includes('**External Agents**'))
  assert.ok(md.includes('```sequence'))
  assert.ok(md.includes('Antigravity ->> Bridge: POST /v1/brief/present'))
  assert.ok(md.includes('Open Bridge Server'))
  assert.ok(md.includes('Live Browser + Bridge File'))
  assert.ok(md.includes('Priority Matrix'))
  assert.ok(md.includes('Visual Brief v5'))

  // Built-in starter / external-agent connect guide brief validates cleanly and honors custom port
  const guideDefault = buildAgentConnectGuideBrief()
  assert.equal(validateVisualBrief(guideDefault).ok, true)
  assert.equal(guideDefault.id, 'brief-agent-connect-guide')
  assert.equal(guideDefault.displayMode, 'side-dock')
  assert.ok(guideDefault.blocks.some(b => b.type === 'flow'))
  assert.ok(guideDefault.blocks.some(b => b.type === 'tabs' && b.tabs.length === 3))
  const guideCustom = buildAgentConnectGuideBrief({ port: 39228 })
  assert.ok(JSON.stringify(guideCustom).includes('39228'))

  const ctx = sanitizeCanvasContext({
    board: { id: 'b-main', title: 'Sprint Board', secretField: 'DROP' },
    cards: [
      { cardId: 'c1', kind: 'browser', title: 'Docs', url: ['https://', 'user:pass', '@', 'docs.example.com/private/path?token=xyz'].join(''), fileContent: 'SECRET' },
      { cardId: 'c2', kind: 'browser', title: 'Auth', url: 'https://accounts.google.com/signin' },
      { cardId: 'c3', kind: 'ontology', title: '기억 지도', pinned: true },
    ],
    capturedAt: 1700000000000,
  })
  assert.equal(ctx.available, true)
  assert.equal(ctx.board.title, 'Sprint Board')
  assert.equal(ctx.board.secretField, undefined)
  assert.equal(ctx.cards[0].host, 'docs.example.com')
  assert.equal(ctx.cards[0].fileContent, undefined)
  assert.equal(ctx.cards[1].host, undefined) // auth-opaque host stripped
  assert.equal(ctx.cards[2].pinned, true)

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

    // Persist checklist item update across disk reload
    const chkUpd = reloaded.updateChecklistItem('b2', { blockId: 'b-check', itemIndex: 1, status: 'done' })
    assert.equal(chkUpd.ok, true)

    // In-place updateBrief appends blocks, preserves createdAt, bumps updatedAt > createdAt, persists
    const liveUpd = reloaded.updateBrief('b2', {
      title: 'Second Live Refined',
      appendBlocks: [{ id: 'appended-1', type: 'callout', tone: 'tip', body: 'Progressive update' }],
    })
    assert.equal(liveUpd.ok, true)
    assert.equal(liveUpd.brief.createdAt, origCreated)
    assert.ok(liveUpd.brief.updatedAt > origCreated)
    assert.ok(liveUpd.brief.blocks.some(b => b.id === 'appended-1'))

    const reloaded2 = createVisualBriefStore({ dataDir: dir, maxBriefs: 3 })
    assert.equal(reloaded2.get('b2').blocks.find(b => b.id === 'b-check').items[1].status, 'done')
    assert.equal(reloaded2.get('b2').title, 'Second Live Refined')
    assert.equal(reloaded2.updateBrief('no-such-id', { title: 'x' }).code, 'BRIEF_NOT_FOUND')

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
    assert.equal(tplJson.templates.length, 9)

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

    // POST /v1/brief/:id/checklist persists status + broadcasts SSE brief.checklist.updated
    const chkRes = await fetch(`${srv.origin}/v1/brief/brief-http-1/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'b-check', itemIndex: 1, status: 'done' }),
    })
    assert.equal(chkRes.status, 200)
    const chkJson = await chkRes.json()
    assert.equal(chkJson.ok, true)
    assert.equal(chkJson.brief.blocks.find(b => b.id === 'b-check').items[1].status, 'done')
    assert.equal(srv.events[srv.events.length - 1].type, 'brief.checklist.updated')

    // Invalid checklist update returns 400
    const badChk = await fetch(`${srv.origin}/v1/brief/brief-http-1/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'b-check', itemIndex: 1, status: 'bogus' }),
    })
    assert.equal(badChk.status, 400)

    // POST /v1/brief/:id/update updates in-place + broadcasts SSE brief.updated
    const updRes = await fetch(`${srv.origin}/v1/brief/brief-http-1/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Visual Brief v2 Live Updated',
        appendBlocks: [{ id: 'upd-callout', type: 'callout', tone: 'success', body: 'Appended live' }],
      }),
    })
    assert.equal(updRes.status, 200)
    const updJson = await updRes.json()
    assert.equal(updJson.brief.title, 'Visual Brief v2 Live Updated')
    assert.ok(updJson.brief.updatedAt > updJson.brief.createdAt)
    assert.ok(updJson.brief.blocks.some(b => b.id === 'upd-callout'))
    assert.equal(srv.events[srv.events.length - 1].type, 'brief.updated')

    // Unknown brief id update returns 404
    const missingUpd = await fetch(`${srv.origin}/v1/brief/missing-id/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Nope' }),
    })
    assert.equal(missingUpd.status, 404)

    // Reject untrusted web Origin with 403
    const evilRes = await fetch(`${srv.origin}/v1/brief/latest`, {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(evilRes.status, 403)

    // Firefox overlay safe dismiss: POST /v1/brief/:id/dismiss
    const dismissPost = await fetch(`${srv.origin}/v1/brief/brief-http-1/dismiss`, { method: 'POST' })
    assert.equal(dismissPost.status, 200)
    assert.equal((await dismissPost.json()).deleted, true)
    assert.equal(srv.events[srv.events.length - 1].type, 'brief.dismissed')
    assert.equal(srv.events[srv.events.length - 1].id, 'brief-http-1')

    // Present second and dismiss via DELETE /v1/brief/:id (CLI/MCP)
    await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleFullBrief({ id: 'brief-http-2' })),
    })
    const delRes = await fetch(`${srv.origin}/v1/brief/brief-http-2`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.equal((await delRes.json()).deleted, true)

    // GET /v1/brief/context returns available:false gracefully when getCanvasContext is not wired
    const ctxEmpty = await (await fetch(`${srv.origin}/v1/brief/context`)).json()
    assert.equal(ctxEmpty.ok, true)
    assert.equal(ctxEmpty.available, false)
    assert.deepEqual(ctxEmpty.cards, [])

    // POST /v1/brief/present accepts raw { markdown } shorthand directly (curl / HTTP callers)
    const mdHttpRes = await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'brief-http-md',
        source: { agent: 'antigravity' },
        markdown: '# Direct HTTP Markdown\n\nIntro.\n\n## Scores\n- Coverage: 95%\n- Pass: 100%\n\n> [!TIP] Works over plain curl too!\n',
      }),
    })
    assert.equal(mdHttpRes.status, 201)
    const mdHttpJson = await mdHttpRes.json()
    assert.equal(mdHttpJson.brief.id, 'brief-http-md')
    assert.ok(mdHttpJson.brief.blocks.some(b => b.type === 'bar-chart'))
    assert.ok(mdHttpJson.brief.blocks.some(b => b.type === 'callout' && b.tone === 'tip'))
    await fetch(`${srv.origin}/v1/brief/brief-http-md`, { method: 'DELETE' })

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

test('MCP stdio server handles initialize, tools/list, and all 8 tools end-to-end + enforces loopback', async () => {
  assert.equal(BRIEF_MCP_TOOLS.length, 8)
  assert.equal(EGDESK_BRIEF_TOOL_SPECS.length, 8)
  assert.equal(isLoopbackOrigin('http://127.0.0.1:39218/'), true)
  assert.equal(isLoopbackOrigin('https://example.com/'), false)
  assert.throws(() => createBriefMcpServer({ baseUrl: 'http://192.168.1.5:39218' }))

  const srv = await startTestBriefServer({
    getCanvasContext: async () => ({
      board: { id: 'desk-1', title: 'Visual Workspace' },
      cards: [
        { cardId: 'onto-1', kind: 'ontology', title: '기억 지도', pinned: true },
        { cardId: 'web-1', kind: 'browser', title: 'Spec', url: 'https://developer.mozilla.org/en-US/docs?secret=1' },
      ],
      capturedAt: 1700000000100,
    }),
  })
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
      'egdesk_canvas_context',
      'egdesk_update_brief',
      'egdesk_resource_utilization',
    ])

    // Live canvas context tool returns sanitized open board & cards (no query string)
    const ctxReply = await sendRpc({ jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'egdesk_canvas_context', arguments: {} } })
    assert.equal(ctxReply.result.isError, undefined)
    const ctxData = JSON.parse(ctxReply.result.content[0].text)
    assert.equal(ctxData.available, true)
    assert.equal(ctxData.board.title, 'Visual Workspace')
    assert.equal(ctxData.cards.length, 2)
    assert.equal(ctxData.cards[1].host, 'developer.mozilla.org')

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

    // Update live brief in-place via egdesk_update_brief
    const updReply = await sendRpc({
      jsonrpc: '2.0',
      id: 65,
      method: 'tools/call',
      params: {
        name: 'egdesk_update_brief',
        arguments: {
          id: 'mcp-brief-1',
          title: 'MCP Live Brief v2',
          appendBlocks: [{ type: 'callout', tone: 'tip', body: 'Updated in-place via MCP' }],
        },
      },
    })
    assert.equal(updReply.result.isError, undefined)
    const updData = JSON.parse(updReply.result.content[0].text)
    assert.equal(updData.title, 'MCP Live Brief v2')
    assert.equal(updData.blockCount, 2)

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

test('markdownToVisualBrief auto-designs KPI metrics, Before/After compare, percentage bar-chart, timeline, and guided steps', () => {
  const md = [
    '# Sprint Performance Upgrade',
    'Auto-designed visual summary straight from Markdown.',
    '',
    '## 핵심 지표',
    '- **통과율**: 986/986 (100%)',
    '- **속도**: 10.0ms -> 4.15ms (2.4x)',
    '',
    '## 영역별 커버리지',
    '- UI: 85%',
    '- Backend: 95%',
    '- Tests: 100%',
    '',
    '### 수정 전',
    '- 수동 폴링으로 지연 발생',
    '- 텍스트 로그만 표시',
    '',
    '### 수정 후',
    '- SSE 실시간 푸시',
    '- 10종 시각 블록 + 스포트라이트',
    '',
    '## 진행 타임라인',
    '1. **1단계**: 스키마 및 렌더러 구현',
    '2. **2단계**: 브리지 SSE 연동 (진행 중)',
    '3. **3단계**: 라이브 Firefox QA (예정)',
    '',
    '## 시퀀스 흐름',
    '```sequence',
    'Agent ->> Bridge: POST /v1/brief/present',
    'Bridge -->> Firefox: SSE brief.presented',
    '```',
    '',
    '> [!TIP] 단일 줄 GFM 알림도 바로 Callout으로 변환됩니다.',
  ].join('\n')

  const res = markdownToVisualBrief(md, { source: { agent: 'claude-code' } })
  assert.equal(res.ok, true, res.errors?.join('; '))
  const byType = new Map()
  for (const b of res.brief.blocks) {
    if (!byType.has(b.type)) byType.set(b.type, b)
  }
  assert.ok(byType.has('sequence'), 'expected auto-designed sequence block from ```sequence')
  assert.equal(byType.get('sequence').actors.length, 3)
  assert.equal(byType.get('sequence').messages[1].style, 'dashed')
  assert.ok(byType.has('callout'), 'expected single-line > [!TIP] callout block')
  assert.equal(byType.get('callout').tone, 'tip')
  assert.equal(byType.get('callout').body, '단일 줄 GFM 알림도 바로 Callout으로 변환됩니다.')
  assert.ok(byType.has('hero'))
  assert.ok(byType.has('metrics'), 'expected auto-designed metrics block')
  assert.equal(byType.get('metrics').items[1].value, '4.15')
  assert.equal(byType.get('metrics').items[1].trend, 'down')
  assert.ok(byType.has('bar-chart'), 'expected auto-designed bar-chart block')
  assert.equal(byType.get('bar-chart').items.length, 3)
  assert.equal(byType.get('bar-chart').unit, '%')
  assert.ok(byType.has('compare'), 'expected Before/After compare block')
  assert.equal(byType.get('compare').mode, 'before-after')
  assert.equal(byType.get('compare').left.heading, '수정 전')
  assert.equal(byType.get('compare').right.heading, '수정 후')
  assert.ok(byType.has('timeline'), 'expected timeline block')
  assert.equal(byType.get('timeline').items.length, 3)
  assert.equal(byType.get('timeline').items[1].status, 'active')
  assert.equal(byType.get('timeline').items[2].status, 'upcoming')
  assert.ok(Array.isArray(res.brief.steps) && res.brief.steps.length >= 3, 'expected auto-generated guided steps')
})

test('Phase 14 Smart Markdown Auto-Designer upgrades 2/3-col tables, KPI tables, quadrant fences, unlabeled diffs, bullet timelines, and XSS text safely', () => {
  const md = [
    '# Phase 14 Smart Markdown',
    'Turns real agent explanations into composable Studio Craft blocks.',
    '',
    '---',
    '',
    '#### 비용 및 안정성',
    '| 지표 | 수치 |',
    '| --- | --- |',
    '| API 비용 | $0 (0 KRW) |',
    '| 테스트 통과 | 986/986 |',
    '',
    '## 구조 비교',
    '| 항목 | 수정 전 | 수정 후 |',
    '| --- | --- | --- |',
    '| 헤더 | 7개 버튼 | 핵심 2개 + 오버플로 |',
    '| 사분면 | 라벨 겹침 | 2D 자동 회피 |',
    '',
    '## 장점 비교',
    '| 장점 | 단점 |',
    '| --- | --- |',
    '| 즉시 SSE 푸시 | 로컬 브리지 필요 |',
    '| 제로 innerHTML | - |',
    '',
    '## 옵션 매트릭스',
    '방식 | 속도 | 상태',
    ':--- | :---: | ---:',
    'Loopback SSE ★ | Instant | PASS',
    'Polling | Slow | FAIL',
    '',
    '## 우선순위 매트릭스',
    '```quadrant',
    'x: Low Effort -> High Effort',
    'y: Low Impact -> High Impact',
    'quadrants: Quick Wins | Strategic | Fill-Ins | Defer',
    '- Smart Markdown (22, 92) | Tables & diffs',
    '- Focus Capsule (48, 86) | Unified bar',
    '```',
    '',
    '## 패치 내역',
    '~~~ filename=EGDeskBriefSchema.sys.mjs',
    '@@ -10,2 +10,2 @@',
    '-if (headers.length >= 3)',
    '+if (headers.length >= 2)',
    '~~~',
    '',
    '## 단계별 일정',
    '- **Phase 12**: 사분면 겹침 해결',
    '- **Phase 13**: 캔버스 투어 연동 (진행 중)',
    '- **Phase 14**: 스마트 마크다운 강화 (예정)',
    '',
    '> [!WARNING] <script>alert(1)</script> raw HTML stays inert text.',
  ].join('\n')

  const res = markdownToVisualBrief(md, { source: { agent: 'antigravity' } })
  assert.equal(res.ok, true, res.errors?.join('; '))

  const metricsBlock = res.brief.blocks.find(b => b.type === 'metrics')
  assert.ok(metricsBlock, 'expected 2-col KPI table to become metrics block')
  assert.equal(metricsBlock.items[0].value, '$0')
  assert.equal(metricsBlock.items[1].value, '986/986')

  const compares = res.brief.blocks.filter(b => b.type === 'compare')
  assert.equal(compares.length, 2, 'expected both 3-col Before/After and 2-col Pros/Cons tables to become compare blocks')
  assert.equal(compares[0].mode, 'before-after')
  assert.ok(compares[0].right.points[0].includes('핵심 2개 + 오버플로'))
  assert.equal(compares[1].mode, 'pros-cons')

  const matrix = res.brief.blocks.find(b => b.type === 'checklist' && b.variant === 'matrix')
  assert.ok(matrix, 'expected outer-pipe-free table to become matrix block')
  assert.equal(matrix.rows[0].recommended, true)
  assert.equal(matrix.rows[0].label, 'Loopback SSE')
  assert.equal(matrix.rows[0].cells[1].tone, 'success')
  assert.equal(matrix.rows[1].cells[0].tone, 'warning')
  assert.equal(matrix.rows[1].cells[1].tone, 'danger')

  const quad = res.brief.blocks.find(b => b.type === 'quadrant')
  assert.ok(quad, 'expected ```quadrant fence to become quadrant block')
  assert.equal(quad.xAxis.low, 'Low Effort')
  assert.equal(quad.quadrants[0], 'Quick Wins')
  assert.equal(quad.points.length, 2)
  assert.equal(quad.points[0].x, 22)

  const diff = res.brief.blocks.find(b => b.type === 'code')
  assert.ok(diff, 'expected ~~~ fence to become diff code block')
  assert.equal(diff.kind, 'diff')
  assert.equal(diff.filename, 'EGDeskBriefSchema.sys.mjs')

  const tl = res.brief.blocks.find(b => b.type === 'timeline')
  assert.ok(tl, 'expected Phase-prefixed bullets to become timeline block')
  assert.equal(tl.items.length, 3)
  assert.equal(tl.items[0].time, 'Phase 12')
  assert.equal(tl.items[1].status, 'active')
  assert.equal(tl.items[2].status, 'upcoming')

  // Horizontal rule --- did not create a junk callout; warning callout preserves inert text
  assert.equal(res.brief.blocks.some(b => b.body === '---'), false)
  const warn = res.brief.blocks.find(b => b.type === 'callout' && b.tone === 'warning')
  assert.ok(warn && warn.body.includes('<script>alert(1)</script>'))
})

test('Phase 16: 2-way checklist decisionSummary across schema, HTTP routes, and MCP egdesk_brief_get', async () => {
  assert.equal(summarizeBriefDecisions({ title: 'No Checklist', blocks: [{ type: 'hero', headline: 'Hi' }] }), null)
  assert.equal(
    summarizeBriefDecisions({
      title: 'Matrix Only',
      blocks: [{ type: 'checklist', variant: 'matrix', columns: ['A'], rows: [{ label: 'Opt', cells: [{ text: '1' }] }] }],
    }),
    null
  )

  const srv = await startTestBriefServer()
  try {
    const presentRes = await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'brief-2way-decisions',
        title: 'Release Checklist',
        blocks: [
          {
            id: 'chk-rel',
            type: 'checklist',
            title: 'Approval Gates',
            items: [
              { id: 'i1', label: 'Run unit tests', status: 'done' },
              { id: 'i2', label: 'Approve rollout', status: 'todo' },
            ],
          },
        ],
      }),
    })
    assert.equal(presentRes.status, 201)

    // Initial GET /v1/brief/:id exposes 1/2 checked
    const get1 = await (await fetch(`${srv.origin}/v1/brief/brief-2way-decisions`)).json()
    assert.equal(get1.decisionSummary.checkedCount, 1)
    assert.equal(get1.decisionSummary.totalCount, 2)
    assert.deepEqual(get1.decisionSummary.checkedLabels, ['Run unit tests'])
    assert.deepEqual(get1.decisionSummary.uncheckedLabels, ['Approve rollout'])

    // User toggles item 1 -> done via POST /v1/brief/:id/checklist
    const toggleRes = await (await fetch(`${srv.origin}/v1/brief/brief-2way-decisions/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-rel', itemIndex: 1, status: 'done' }),
    })).json()
    assert.equal(toggleRes.ok, true)
    assert.equal(toggleRes.decisionSummary.checkedCount, 2)
    assert.deepEqual(toggleRes.decisionSummary.uncheckedLabels, [])

    // External agent reads back live decisions via MCP egdesk_brief_get (latest & by id)
    const mcp = createBriefMcpServer({ port: srv.port })
    const mcpRes = await mcp.callTool('egdesk_brief_get', { id: 'brief-2way-decisions' })
    assert.equal(mcpRes.isError, undefined)
    const mcpData = JSON.parse(mcpRes.content[0].text)
    assert.equal(mcpData.decisionSummary.checkedCount, 2)
    assert.equal(mcpData.decisionSummary.totalCount, 2)
    assert.deepEqual(mcpData.decisionSummary.checkedLabels, ['Run unit tests', 'Approve rollout'])
    assert.deepEqual(mcpData.decisionSummary.uncheckedLabels, [])

    // GET /v1/brief/latest also includes decisionSummary
    const latestRes = await (await fetch(`${srv.origin}/v1/brief/latest`)).json()
    assert.equal(latestRes.decisionSummary.checkedCount, 2)
  } finally {
    await srv.close()
  }
})

test('Phase 17 Smart Markdown v5.3 compiles all 5 GFM alerts with nested bullets and task lists into 2-way interactive checklists', () => {
  const md = [
    '# Phase 17 Trade-Off Review',
    'Auto-parsed alerts and interactive checklists.',
    '',
    '> [!NOTE] Context',
    '> Loopback bridge runs on port 39218.',
    '',
    '> [!TIP] Pin this brief for 1x readability.',
    '',
    '> [!IMPORTANT] Guardrails',
    '> - Keep zero innerHTML',
    '> - Restore HC AA borders',
    '',
    '> [!WARNING] Watch token budget on narrow docks.',
    '',
    '> [!CAUTION] Never push to remote automatically.',
    '',
    '## Sign-Off Tasks',
    '- [x] **Approve SSE Push** - Low complexity and <20ms',
    '1. [ ] **Run Live Firefox QA**: Verify Light, Dark, HC Dark',
    '- [~] **Document Skill** - Sync to AGY and Claude Code',
  ].join('\n')

  const parsed = parseMarkdownToBrief(md)
  assert.equal(parsed.ok, true, parsed.errors?.join('; '))
  const callouts = parsed.brief.blocks.filter(b => b.type === 'callout')
  assert.equal(callouts.length, 5)
  assert.deepEqual(callouts.map(c => c.tone), ['info', 'tip', 'info', 'warning', 'danger'])
  assert.deepEqual(callouts[2].bullets, ['Keep zero innerHTML', 'Restore HC AA borders'])

  const chk = parsed.brief.blocks.find(b => b.type === 'checklist' && b.variant !== 'matrix')
  assert.ok(chk, 'expected interactive checklist block')
  assert.equal(chk.items.length, 3)
  assert.equal(chk.items[0].label, 'Approve SSE Push')
  assert.equal(chk.items[0].detail, 'Low complexity and <20ms')
  assert.equal(chk.items[0].status, 'done')
  assert.equal(chk.items[1].label, 'Run Live Firefox QA')
  assert.equal(chk.items[1].detail, 'Verify Light, Dark, HC Dark')
  assert.equal(chk.items[1].status, 'todo')
  assert.equal(chk.items[2].status, 'in-progress')

  const summary = summarizeBriefDecisions(parsed.brief)
  assert.equal(summary.checkedCount, 1)
  assert.equal(summary.totalCount, 3)
  assert.deepEqual(summary.checkedLabels, ['Approve SSE Push'])

  // Standalone HTML export of Smart Markdown brief stays 100% XSS-safe with zero <script> and Print/PDF @page CSS
  const standalone = briefToStandaloneHtml(parsed.brief)
  assert.ok(standalone.includes('<!DOCTYPE html>'))
  assert.ok(standalone.includes('@page{size:A4;margin:16mm 14mm;}'))
  assert.equal(/<script\b/i.test(standalone), false)
  assert.ok(standalone.includes('Approve SSE Push'))
  assert.ok(standalone.includes('1 / 3 완료'))

  // Phase 20 schema: sequence message cardRef & bar-chart item cardRef validate cleanly
  const p20Schema = validateVisualBrief({
    title: 'Interactive SVG Schema',
    blocks: [
      {
        type: 'sequence',
        actors: [{ id: 'a1', label: 'A' }, { id: 'a2', label: 'B' }],
        messages: [{ from: 'a1', to: 'a2', label: 'Step', cardRef: { cardType: 'file', titleMatch: 'bridge' } }],
      },
      {
        type: 'bar-chart',
        items: [{ label: 'Latency', value: 12, cardRef: { cardType: 'browser' } }],
      },
    ],
  })
  assert.equal(p20Schema.ok, true)
  assert.equal(p20Schema.brief.blocks[0].messages[0].cardRef.cardType, 'file')
  assert.equal(p20Schema.brief.blocks[1].items[0].cardRef.cardType, 'browser')
})

test('real subprocess egdesk-brief-mcp-stdio.mjs executes full context -> present (blocks + markdown) -> list -> dismiss lifecycle', async t => {
  const srv = await startTestBriefServer({
    getCanvasContext: () => ({
      board: { id: 'live-board', title: 'Engineering Desk' },
      cards: [
        { cardId: 'onto-42', kind: 'ontology', title: '기억 지도', pinned: true },
        { cardId: 'file-7', kind: 'file', title: 'codex-bridge-server.mjs' },
      ],
      capturedAt: 1700000000200,
    }),
  })
  const mcpScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'egdesk-brief-mcp-stdio.mjs')
  let child = null

  try {
    const childEnv = { ...process.env, EGDESK_BRIDGE_PORT: String(srv.port), EGDESK_BRIEF_AGENT: 'antigravity' }
    delete childEnv.EGDESK_BRIEF_PORT
    try {
      child = spawn(process.execPath, [mcpScript], {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      if (error?.code === 'EGUARD' || /EGUARD/i.test(String(error?.message || ''))) {
        t.skip('subprocess spawn disabled under EGUARD')
        return
      }
      throw error
    }

    const replies = []
    let outBuf = ''
    child.stdout.on('data', chunk => {
      outBuf += chunk.toString('utf8')
      let idx
      while ((idx = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, idx).trim()
        outBuf = outBuf.slice(idx + 1)
        if (line) replies.push(JSON.parse(line))
      }
    })

    async function rpc(msg) {
      const before = replies.length
      child.stdin.write(`${JSON.stringify(msg)}\n`)
      for (let i = 0; i < 200; i++) {
        if (replies.length > before) return replies[replies.length - 1]
        await new Promise(r => setTimeout(r, 15))
      }
      throw new Error(`Subprocess MCP timed out waiting for ${msg.method}`)
    }

    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    assert.equal(init.result.serverInfo.name, 'egdesk-brief')

    const ctxRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_canvas_context', arguments: {} } })
    const ctx = JSON.parse(ctxRes.result.content[0].text)
    assert.equal(ctx.board.title, 'Engineering Desk')
    assert.equal(ctx.cards.length, 2)

    const p1 = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'egdesk_present_brief',
        arguments: {
          id: 'subproc-blocks',
          title: 'Subprocess Blocks Brief',
          blocks: [
            { type: 'bar-chart', title: 'Scores', unit: '%', items: [{ label: 'Pass', value: 100 }] },
            { type: 'timeline', items: [{ time: '16:20', title: 'Verified', status: 'done' }] },
          ],
        },
      },
    })
    assert.equal(p1.result.isError, undefined)
    assert.equal(JSON.parse(p1.result.content[0].text).briefId, 'subproc-blocks')

    const p2 = await rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'egdesk_present_brief',
        arguments: {
          id: 'subproc-md',
          markdown: '# Auto Designed\n\nLead text.\n\n## Ratios\n- A: 70%\n- B: 90%\n\n### Before\n- Slow\n\n### After\n- Fast\n',
        },
      },
    })
    assert.equal(p2.result.isError, undefined)
    const storedMd = srv.store.get('subproc-md')
    assert.ok(storedMd.blocks.some(b => b.type === 'bar-chart'))
    assert.ok(storedMd.blocks.some(b => b.type === 'compare'))
    assert.equal(storedMd.source.agent, 'antigravity')

    const listRes = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'egdesk_brief_list', arguments: {} } })
    assert.equal(JSON.parse(listRes.result.content[0].text).briefs.length, 2)

    const d1 = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'egdesk_brief_dismiss', arguments: { id: 'subproc-blocks' } } })
    const d2 = await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'egdesk_brief_dismiss', arguments: { id: 'subproc-md' } } })
    assert.equal(JSON.parse(d1.result.content[0].text).deleted, true)
    assert.equal(JSON.parse(d2.result.content[0].text).deleted, true)
    assert.equal(srv.store.stats().count, 0)
  } finally {
    if (child) {
      child.kill('SIGTERM')
      await new Promise(resolve => child.once('exit', resolve))
    }
    await srv.close()
  }
})

test('Round 3 Prezi Spatial Schema: level/parentRef/zoomHint validation, 9th template prezi-spatial-walkthrough, and Markdown export', () => {
  assert.deepEqual(VISUAL_BRIEF_PREZI_LEVELS, ['desk', 'board', 'entity', 'card', 'detail'])

  const checked = validateVisualBrief({
    title: 'Prezi Spatial Brief',
    blocks: [
      {
        id: 'f1',
        type: 'flow',
        title: 'Hierarchy',
        nodes: [
          { id: 'n1', label: '전체 책상', level: 'desk', zoomHint: 0.28 },
          { id: 'n2', label: '서버 그룹', level: 'entity-frame', parentRef: '전체\u0000 보기', zoomHint: '0.72' },
          { id: 'n3', label: 'Supabase', level: 'card', parentRef: '서버 그룹', zoomHint: 99 },
          { id: 'n4', label: 'Bad Hints Ignored', level: 'bogus-level', zoomHint: -5 },
        ],
      },
      {
        id: 's1',
        type: 'spotlight',
        title: 'Spatial Stops',
        targets: [
          { label: '전체 보기', level: 'desk', zoomHint: 0.1 },
          { label: 'Supabase', cardType: 'browser', titleMatch: 'Supabase', level: 'card', parentRef: '서버 그룹', zoomHint: 1.0, note: '라이브 DB' },
        ],
      },
    ],
    steps: [
      {
        id: 'st1',
        title: 'Supabase',
        caption: 'Zoom into Supabase card',
        level: 'card',
        parentRef: '서버 그룹',
        zoomHint: 1.0,
        blockIds: ['f1', 's1'],
        spotlight: [{ label: 'Supabase', cardType: 'browser', level: 'card', parentRef: '서버 그룹', zoomHint: 1.0 }],
      },
    ],
  })

  assert.equal(checked.ok, true, checked.errors?.join('; '))
  const flowNodes = checked.brief.blocks[0].nodes
  assert.equal(flowNodes[0].level, 'desk')
  assert.equal(flowNodes[0].zoomHint, 0.28)
  assert.equal(flowNodes[1].level, 'entity')
  assert.equal(flowNodes[1].parentRef, '전체 보기')
  assert.equal(flowNodes[1].zoomHint, 0.72)
  assert.equal(flowNodes[2].zoomHint, 2.5)
  assert.equal(flowNodes[3].level, undefined)
  assert.equal(flowNodes[3].zoomHint, undefined)

  const spotTargets = checked.brief.blocks[1].targets
  assert.equal(spotTargets[0].level, 'desk')
  assert.equal(spotTargets[0].zoomHint, 0.15)
  assert.equal(spotTargets[1].parentRef, '서버 그룹')

  assert.equal(formatBriefPreziBreadcrumb({ level: 'desk', title: '전체 책상' }), '전체 보기')
  assert.equal(formatBriefPreziBreadcrumb({ level: 'entity', parentRef: '전체 보기', title: '서버 그룹' }), '전체 보기 › 서버 그룹')
  assert.equal(formatBriefPreziBreadcrumb({ level: 'card', parentRef: '서버 그룹', title: 'Supabase' }), '전체 보기 › 서버 그룹 › Supabase')
  assert.equal(formatBriefPreziBreadcrumb({ title: 'No Level' }), '')

  const md = briefToMarkdown(checked.brief)
  assert.equal(md.includes('[object Object]'), false)
  assert.ok(md.includes('전체 보기 › 서버 그룹 › Supabase'))
  assert.ok(md.includes('(desk)'))

  // 9th showcase template validates cleanly with 4 spatial steps + 2-way checklist
  const preziTpl = getVisualBriefTemplate('prezi-spatial-walkthrough')
  assert.ok(preziTpl)
  const preziValidated = validateVisualBrief(preziTpl.example)
  assert.equal(preziValidated.ok, true, preziValidated.errors?.join('; '))
  assert.deepEqual(preziValidated.brief.steps.map(s => s.level), ['desk', 'entity', 'card', 'detail'])
  const decisions = summarizeBriefDecisions(preziValidated.brief)
  assert.equal(decisions.checkedCount, 1)
  assert.equal(decisions.totalCount, 3)
  const tplMd = briefToMarkdown(preziValidated.brief)
  assert.equal(tplMd.includes('[object Object]'), false)
  assert.ok(tplMd.includes('전체 보기 › 서버 그룹 › Supabase'))
})
