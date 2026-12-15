import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  VISUAL_BRIEF_BLOCK_TYPES,
  briefToMarkdown,
  markdownToVisualBrief,
  validateVisualBrief,
} from '../helper/egdesk-brief-schema.mjs'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs'
import { createResourceUtilizationHttpHandler } from '../helper/resource-utilization.mjs'
import { startBriefStdioMcp } from '../helper/egdesk-brief-mcp-stdio.mjs'

async function startEphemeralBriefBridge() {
  const store = createVisualBriefStore()
  const events = []
  let port = 0
  let handler = () => false
  let resourceHandler = () => false
  const nowMs = Date.UTC(2026, 11, 10, 6, 0, 0)
  const hourMs = 60 * 60 * 1000
  const dayMs = 24 * hourMs

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    if (await resourceHandler(req, res, url)) return
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'Not found' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  handler = createVisualBriefHttpHandler({
    store,
    port,
    broadcast: ev => events.push(ev),
    clientCount: () => 1,
    getCanvasContext: () => ({
      board: { id: 'board-e2e', title: 'Studio Craft Desk', secret: 'DROP_ME' },
      cards: [
        { cardId: 'card-br-1', kind: 'browser', title: 'The Internet', url: 'https://example.org/app?token=hidden', pinned: false },
        { cardId: 'card-onto-1', kind: 'ontology', title: '기억 지도', pinned: true },
        { cardId: 'card-file-1', kind: 'file', title: 'EGDeskBriefRenderer.sys.mjs', fileContent: 'NEVER_EXPOSE' },
      ],
      capturedAt: 1700000000500,
    }),
  })
  resourceHandler = createResourceUtilizationHttpHandler({
    port,
    now: () => nowMs,
    telemetryOverride: {
      cpuPct: 14,
      memUsedRatio: 0.44,
      diskFreeGb: 82,
      batteryPct: 100,
      onAcPower: true,
      userForegroundActive: false,
      activeWorkers: 1,
      memBasis: 'macos-vm-stat-active',
    },
    quotasOverride: [
      {
        engineId: 'claude-weekly',
        label: 'Claude 주간 한도',
        usedRatio: 0.2,
        windowStartMs: nowMs - 6 * dayMs,
        resetsAtMs: nowMs + 14 * hourMs,
        perishable: true,
        isPaidCredit: false,
      },
    ],
    backlogOverride: {
      activeGoals: 2,
      openQuestions: 2,
      unresolvedConflicts: 1,
      nearDuplicateTopics: 1,
      pendingDreamTurns: 2,
      activeProjects: 1,
    },
    policyOverride: { autonomy: 'suggest', maxWorkers: 4 },
  })
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    store,
    events,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

async function openMcpTransport(port) {
  const mcpScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../helper/egdesk-brief-mcp-stdio.mjs')
  const replies = []
  let outBuf = ''

  const handleChunk = chunk => {
    outBuf += chunk.toString('utf8')
    let idx
    while ((idx = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, idx).trim()
      outBuf = outBuf.slice(idx + 1)
      if (line) replies.push(JSON.parse(line))
    }
  }

  let child = null
  let inProc = null
  let inputStream = null

  const childEnv = { ...process.env, EGDESK_BRIDGE_PORT: String(port), EGDESK_BRIEF_AGENT: 'claude-code' }
  delete childEnv.EGDESK_BRIEF_PORT

  try {
    child = spawn(process.execPath, [mcpScript], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdout.on('data', handleChunk)
    inputStream = child.stdin
  } catch (error) {
    if (error?.code === 'EGUARD' || /EGUARD/i.test(String(error?.message || ''))) {
      // EGUARD disables child_process.spawn: run the exact same stdio NDJSON framing in-process.
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      stdout.on('data', handleChunk)
      inProc = startBriefStdioMcp({
        input: stdin,
        output: stdout,
        port,
        env: childEnv,
      })
      inputStream = stdin
    } else {
      throw error
    }
  }

  async function rpc(msg) {
    const before = replies.length
    inputStream.write(`${JSON.stringify(msg)}\n`)
    for (let i = 0; i < 200; i++) {
      if (replies.length > before) return replies[replies.length - 1]
      await new Promise(r => setTimeout(r, 15))
    }
    throw new Error(`MCP stdio timed out waiting for ${msg.method}`)
  }

  return {
    rpc,
    mode: child ? 'subprocess' : 'in-process-eguard',
    close() {
      try { inProc?.bridge?.close?.() } catch {}
      try { if (inProc) inputStream?.end?.() } catch {}
      try { child?.kill?.() } catch {}
    },
  }
}

test('Phase 18/R5 E2E: all 8 MCP stdio tools exercise 2-way decisionSummary loop and live egdesk_resource_utilization against ephemeral loopback bridge', async () => {
  const srv = await startEphemeralBriefBridge()
  const mcp = await openMcpTransport(srv.port)

  try {
    // 1. Handshake & tools/list (exact 8 tools)
    const init = await mcp.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    assert.equal(init.result.serverInfo.name, 'egdesk-brief')
    assert.equal(init.result.serverInfo.version, '5.3.0')

    const toolsRes = await mcp.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(toolsRes.result.tools.length, 8)
    const resourceTool = toolsRes.result.tools.find(t => t.name === 'egdesk_resource_utilization')
    assert.ok(resourceTool)
    assert.equal(resourceTool.annotations?.readOnlyHint, true)
    assert.equal(resourceTool.annotations?.destructiveHint, false)

    // 2. egdesk_brief_templates (9 templates incl. decision-tradeoff-studio & prezi-spatial-walkthrough)
    const tplsRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'egdesk_brief_templates', arguments: {} },
    })
    assert.equal(tplsRes.result.isError, undefined)
    const tplsData = JSON.parse(tplsRes.result.content[0].text)
    assert.equal(tplsData.templates.length, 9)
    assert.ok(tplsData.templates.some(t => t.name === 'decision-tradeoff-studio'))
    assert.ok(tplsData.templates.some(t => t.name === 'studio-architecture-tour'))
    assert.ok(tplsData.templates.some(t => t.name === 'spatial-flow-walkthrough'))

    const dtRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'egdesk_brief_templates', arguments: { name: 'decision-tradeoff-studio' } },
    })
    const dtTemplate = JSON.parse(dtRes.result.content[0].text).template.example

    // 3. egdesk_canvas_context (sanitized board + cards, zero secret/fileContent leaks)
    const ctxRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'egdesk_canvas_context', arguments: {} },
    })
    const ctxData = JSON.parse(ctxRes.result.content[0].text)
    assert.equal(ctxData.board.title, 'Studio Craft Desk')
    assert.equal(ctxData.board.secret, undefined)
    assert.equal(ctxData.cards.length, 3)
    assert.equal(ctxData.cards[0].host, 'example.org')
    assert.equal(ctxData.cards[2].fileContent, undefined)

    // 4. egdesk_present_brief (present decision-tradeoff-studio with 1/3 items initially done)
    const presentRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'egdesk_present_brief',
        arguments: {
          ...dtTemplate,
          id: 'e2e-decision-brief',
        },
      },
    })
    assert.equal(presentRes.result.isError, undefined)
    const presentData = JSON.parse(presentRes.result.content[0].text)
    assert.equal(presentData.briefId, 'e2e-decision-brief')
    assert.equal(presentData.deliveredClients, 1)

    // 5. User checks item 0 via live HTTP checklist endpoint -> 2/3 checked
    const chkHttp = await fetch(`${srv.origin}/v1/brief/e2e-decision-brief/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'dt-check', itemIndex: 0, status: 'done' }),
    })
    assert.equal(chkHttp.status, 200)
    const chkJson = await chkHttp.json()
    assert.equal(chkJson.decisionSummary.checkedCount, 2)
    assert.equal(chkJson.decisionSummary.totalCount, 3)

    // 6. egdesk_brief_get reads back live 2-way decisionSummary === 2/3
    const getRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'egdesk_brief_get', arguments: { id: 'e2e-decision-brief' } },
    })
    assert.equal(getRes.result.isError, undefined)
    const getData = JSON.parse(getRes.result.content[0].text)
    assert.equal(getData.decisionSummary.checkedCount, 2)
    assert.equal(getData.decisionSummary.totalCount, 3)
    assert.ok(getData.decisionSummary.checkedLabels.includes('Approve Option A (Incremental SSE Push)'))
    assert.deepEqual(getData.decisionSummary.uncheckedLabels, ['Proceed to implementation right away'])

    // 7. egdesk_update_brief appends a live callout in-place
    const updRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'egdesk_update_brief',
        arguments: {
          id: 'e2e-decision-brief',
          appendBlocks: [{ type: 'callout', tone: 'success', title: 'Decision Recorded', body: 'Proceeding with Option A.' }],
        },
      },
    })
    assert.equal(updRes.result.isError, undefined)
    const updData = JSON.parse(updRes.result.content[0].text)
    assert.equal(updData.blockCount, dtTemplate.blocks.length + 1)

    // 8. egdesk_brief_list sees our brief
    const listRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'egdesk_brief_list', arguments: { limit: 5 } },
    })
    const listData = JSON.parse(listRes.result.content[0].text)
    assert.equal(listData.briefs.length, 1)
    assert.equal(listData.briefs[0].id, 'e2e-decision-brief')

    // 9. egdesk_brief_dismiss cleans up and broadcasts SSE brief.dismissed
    const disRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'egdesk_brief_dismiss', arguments: { id: 'e2e-decision-brief' } },
    })
    const disData = JSON.parse(disRes.result.content[0].text)
    assert.equal(disData.deleted, true)
    assert.ok(srv.events.some(e => e.type === 'brief.presented'))
    assert.ok(srv.events.some(e => e.type === 'brief.checklist.updated'))
    assert.ok(srv.events.some(e => e.type === 'brief.updated'))
    assert.ok(srv.events.some(e => e.type === 'brief.dismissed'))

    // 10. egdesk_resource_utilization returns sanitized continuous posture (with optional briefSummary)
    const resUtil = await mcp.rpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'egdesk_resource_utilization', arguments: {} },
    })
    assert.equal(resUtil.result.isError, undefined)
    const ruData = JSON.parse(resUtil.result.content[0].text)
    assert.equal(ruData.ok, true)
    assert.equal(typeof ruData.physicalLoad, 'number')
    assert.ok(ruData.physicalLoad >= 0 && ruData.physicalLoad < 0.25)
    assert.ok(ruData.expiryPressure >= 0.8)
    assert.equal(typeof ruData.depletionRisk, 'number')
    assert.ok(Number.isInteger(ruData.suggestedConcurrency) && ruData.suggestedConcurrency >= 2)
    assert.equal(ruData.shouldConserve, false)
    assert.equal(ruData.shouldHarvestExpiring, true)
    assert.equal(ruData.memBasis, 'macos-vm-stat-active')
    assert.equal(typeof ruData.koreanInsight, 'string')
    assert.ok(ruData.koreanInsight.length >= 10)
    assert.equal(ruData.koreanInsight.includes('\u2014'), false)
    assert.deepEqual(ruData.backlog, {
      activeGoals: 2,
      openQuestions: 2,
      unresolvedConflicts: 1,
      nearDuplicateTopics: 1,
      pendingDreamTurns: 2,
      activeProjects: 1,
    })
    assert.equal(ruData.quotas.length, 1)
    assert.equal(ruData.quotas[0].engineId, 'claude-weekly')
    assert.equal(ruData.briefSummary, undefined)

    const resUtilBrief = await mcp.rpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'egdesk_resource_utilization', arguments: { includeBriefSummary: true } },
    })
    assert.equal(resUtilBrief.result.isError, undefined)
    const ruBriefData = JSON.parse(resUtilBrief.result.content[0].text)
    assert.ok(ruBriefData.briefSummary)
    assert.equal(ruBriefData.briefSummary.displayMode, 'spatial-canvas')
    assert.ok(ruBriefData.briefSummary.blockCount >= 4)
    assert.ok(ruBriefData.briefSummary.suggestedActionCount >= 1)

    const badArg = await mcp.rpc({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'egdesk_resource_utilization', arguments: { includeBriefSummary: 'yes' } },
    })
    assert.equal(badArg.result.isError, true)
  } finally {
    mcp.close()
    await srv.close()
  }
})

test('Phase R5 EGUARD in-process fallback: egdesk_resource_utilization works cleanly over PassThrough stdio without child_process.spawn', async () => {
  const srv = await startEphemeralBriefBridge()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const replies = []
  let buf = ''
  stdout.on('data', chunk => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (line) replies.push(JSON.parse(line))
    }
  })

  const { bridge } = startBriefStdioMcp({
    input: stdin,
    output: stdout,
    port: srv.port,
    env: { EGDESK_BRIEF_AGENT: 'antigravity' },
  })

  async function rpc(msg) {
    const before = replies.length
    stdin.write(`${JSON.stringify(msg)}\n`)
    for (let i = 0; i < 100; i++) {
      if (replies.length > before) return replies[replies.length - 1]
      await new Promise(r => setTimeout(r, 15))
    }
    throw new Error(`In-process MCP timed out waiting for ${msg.method}`)
  }

  try {
    const res = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'egdesk_resource_utilization', arguments: { includeBriefSummary: true } },
    })
    assert.equal(res.result.isError, undefined)
    const data = JSON.parse(res.result.content[0].text)
    assert.equal(data.ok, true)
    assert.equal(data.shouldHarvestExpiring, true)
    assert.equal(data.shouldConserve, false)
    assert.ok(data.briefSummary && data.briefSummary.title.includes('자원'))
  } finally {
    bridge.close()
    stdin.end()
    await srv.close()
  }
})

test('Phase 18: briefToMarkdown faithfully exports all 15 block types with zero [object Object], escaped pipes, and live checklist states', () => {
  const checked = validateVisualBrief({
    title: 'All 15 Blocks Export Audit',
    subtitle: 'Complete Studio Craft coverage',
    summary: 'Validates every single block serializer cleanly.',
    tags: ['v5', 'markdown-export'],
    blocks: [
      { id: 'b1', type: 'hero', eyebrow: 'ALL 15', headline: 'Headline', lead: 'Lead copy', badges: ['Safe', 'Clean'] },
      { id: 'b2', type: 'metrics', title: 'KPIs', items: [{ label: 'Speed | P95', value: 18, unit: 'ms', delta: '-60%' }] },
      { id: 'b3', type: 'flow', title: 'Flow', nodes: [{ id: 'a', label: 'Agent', group: 'Ext' }, { id: 'b', label: 'Desk', group: 'Local' }], edges: [{ from: 'a', to: 'b', label: 'SSE' }] },
      { id: 'b4', type: 'compare', title: 'Compare', left: { heading: 'Old', points: ['Slow'], code: { language: 'js', content: 'old()' } }, right: { heading: 'New', points: ['Fast'] }, verdict: 'Use New' },
      { id: 'b5', type: 'code', title: 'Fence Test', filename: 'doc.md', language: 'md', content: '```js\nconsole.log(1)\n```' },
      { id: 'b6', type: 'checklist', title: 'Live Tasks', items: [{ label: 'Done Item', status: 'done' }, { label: 'WIP Item', status: 'in-progress' }, { label: 'Warn Item', status: 'warn' }, { label: 'Todo Item', status: 'todo' }] },
      { id: 'b7', type: 'checklist', variant: 'matrix', title: 'Matrix', columns: ['Speed', 'Notes'], rows: [{ label: 'SSE', recommended: true, cells: [{ text: 'Fast | Live', tone: 'success' }, { text: '127.0.0.1' }] }] },
      { id: 'b8', type: 'callout', tone: 'warning', title: 'Watch Out', body: 'Check limits.', bullets: ['Keep concise'] },
      { id: 'b9', type: 'spotlight', title: 'Desk Cards', targets: [{ label: 'Ontology', cardType: 'ontology', note: 'Live graph' }] },
      { id: 'b10', type: 'bar-chart', title: 'Coverage', unit: '%', items: [{ label: 'Tests', value: 100 }] },
      { id: 'b11', type: 'timeline', title: 'History', items: [{ time: '19:00', title: 'Launched', status: 'done', detail: 'Clean rollout' }] },
      { id: 'b12', type: 'tabs', title: 'Views', tabs: [{ id: 't1', label: 'Summary', summary: 'Overview', items: ['Point 1'], code: { language: 'js', content: 'ok()' } }] },
      { id: 'b13', type: 'layers', title: 'Layers', layers: [{ name: 'UI', badge: 'Firefox', items: [{ label: 'Side-Dock', detail: '420px' }] }] },
      { id: 'b14', type: 'sequence', title: 'Seq', actors: [{ id: 'a1', label: 'Agent' }, { id: 'a2', label: 'Bridge' }], messages: [{ from: 'a1', to: 'a2', label: 'POST', style: 'solid' }] },
      { id: 'b15', type: 'actions', title: 'Actions', items: [{ label: 'Split', type: 'focus-split', primary: { label: 'Browser', cardType: 'browser' }, secondary: { label: 'File', cardType: 'file' } }] },
      { id: 'b16', type: 'quadrant', title: '2x2 Matrix', xAxis: { low: 'Low Effort', high: 'High Effort' }, yAxis: { low: 'Low Impact', high: 'High Impact' }, quadrants: ['Quick Wins', 'Strategic', 'Fill', 'Defer'], points: [{ label: 'Brief v5', x: 20, y: 90, detail: 'High ROI' }] },
      { id: 'b17', type: 'approval-receipt', actionType: 'send-email', headline: '거래처 견적서 이메일 발송', targetLabel: '영업팀 담당자', previewLines: ['제목: 4분기 단가 견적서 전달', '첨부: Q4-quote.pdf (240 KB)'], consequence: '발송 후에는 회수할 수 없습니다.' },
    ],
    steps: [{ id: 's1', title: 'Step 1', caption: 'Inspect all blocks', callout: '여기를 확인하세요', blockIds: ['b1'] }],
  })
  assert.equal(checked.ok, true, checked.errors?.join('; '))

  // Verify every single registered block type is covered
  const exportedTypes = new Set(checked.brief.blocks.map(b => b.type))
  for (const t of VISUAL_BRIEF_BLOCK_TYPES) {
    assert.ok(exportedTypes.has(t), `Missing block type in 15-block export audit: ${t}`)
  }

  const md = briefToMarkdown(checked.brief)
  assert.equal(md.includes('[object Object]'), false)
  assert.ok(md.includes('| Speed \\| P95 | 18 ms | -60% |'))
  assert.ok(md.includes('| Fast \\| Live | 127.0.0.1 |'))
  assert.ok(md.includes('````md doc.md'))
  assert.ok(md.includes('- [x] Done Item'))
  assert.ok(md.includes('- [~] WIP Item'))
  assert.ok(md.includes('- [!] Warn Item'))
  assert.ok(md.includes('- [ ] Todo Item'))
  assert.ok(md.includes('```quadrant'))
  assert.ok(md.includes('quadrants: Quick Wins | Strategic | Fill | Defer'))
  assert.ok(md.includes('- Brief v5 (20, 90) | High ROI'))
  assert.ok(md.includes('(여기를 확인하세요)'))

  // Round-trip: exported Markdown parses cleanly back into a valid Visual Brief including quadrant + checklist!
  const roundTrip = markdownToVisualBrief(md)
  assert.equal(roundTrip.ok, true, roundTrip.errors?.join('; '))
  assert.ok(roundTrip.brief.blocks.some(b => b.type === 'quadrant'))
  assert.ok(roundTrip.brief.blocks.some(b => b.type === 'checklist' && b.variant !== 'matrix'))
})
