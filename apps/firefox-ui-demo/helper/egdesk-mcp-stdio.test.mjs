import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createDeskToolsHttpHandler } from './egdesk-desk-tools-http.mjs'
import { createResourceUtilizationHttpHandler } from './resource-utilization.mjs'
import {
  EGDESK_UNIFIED_MCP_TOOL_NAME,
  createEgdeskMcpServer,
} from './egdesk-mcp-core.mjs'
import { startEgdeskStdioMcp } from './egdesk-mcp-stdio.mjs'

const FAKE_BRIDGE_PORT = 39451 // 지정 가짜 브리지 포트 (라이브 39218 접근 금지)

async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function startFakeBridge(port = FAKE_BRIDGE_PORT) {
  const briefStore = createVisualBriefStore()
  const requestLog = []
  let respondUrl = ''

  const deskToolsHandler = createDeskToolsHttpHandler({
    enabled: () => true,
    port,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => 1,
    rpcTimeoutMs: 1000,
    broadcast(event) {
      if (event.type !== 'desk.command') return
      setImmediate(() => {
        void fetch(`${respondUrl}/v1/desk/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: event.requestId,
            ok: true,
            result:
              event.op === 'inspect'
                ? {
                    board: { id: 'board-p5', title: 'P5 단일 MCP 보드' },
                    selectedCardIds: ['card-memo-1'],
                    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
                    cards: [
                      { id: 'card-memo-1', kind: 'memo', title: '회의 메모', selected: true },
                      { id: 'card-br-1', kind: 'browser', title: 'EG-Desk Spec' },
                    ],
                    frames: [],
                    connectors: [],
                    storyline: { id: 'story-p5', playing: false },
                  }
                : {
                    op: event.op,
                    undoGroupId: event.payload?.undoGroupId || 'ugrp-test',
                    createdId: 'wgt-p5-1',
                  },
          }),
        })
      })
    },
  })

  const briefHandler = createVisualBriefHttpHandler({
    store: briefStore,
    port,
    clientCount: () => 1,
    getCanvasContext: () => ({
      board: { id: 'board-p5', title: 'P5 단일 MCP 보드' },
      cards: [
        { cardId: 'card-memo-1', kind: 'memo', title: '회의 메모', pinned: false },
        { cardId: 'card-br-1', kind: 'browser', title: 'EG-Desk Spec', url: 'https://example.org/spec?token=secret', pinned: true },
      ],
      capturedAt: 1700000000500,
    }),
  })

  const nowMs = Date.UTC(2026, 11, 15, 2, 0, 0)
  const resourceHandler = createResourceUtilizationHttpHandler({
    port,
    now: () => nowMs,
    telemetryOverride: {
      cpuPct: 18,
      memUsedRatio: 0.42,
      diskFreeGb: 90,
      batteryPct: 100,
      onAcPower: true,
      userForegroundActive: true,
      activeWorkers: 2,
      memBasis: 'macos-vm-stat-active',
    },
    quotasOverride: [],
    backlogOverride: {
      activeGoals: 1,
      openQuestions: 2,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 0,
      pendingDreamTurns: 1,
      activeProjects: 1,
    },
  })

  const deskCurrentPayload = {
    generation: 3,
    state: {
      activeBoardId: 'board-p5',
      agenda: { id: 'board-p5', title: 'P5 단일 MCP 보드' },
      desk: { activeCardId: 'card-memo-1', selectedCardIds: ['card-memo-1'] },
      cards: [
        {
          id: 'card-memo-1',
          type: 'memo',
          boardId: 'board-p5',
          title: '회의 메모',
          text: '단일 도구 egdesk MCP 검증 메모입니다.',
        },
        {
          id: 'card-br-1',
          type: 'browser',
          boardId: 'board-p5',
          title: 'EG-Desk Spec',
          runtimeState: {
            uri: 'https://example.org/spec',
            visibleText: ['EG-Desk Single Tool Harness', 'Line 2'],
          },
        },
        {
          id: 'card-auth-1',
          type: 'browser',
          boardId: 'board-p5',
          title: 'Google Login',
          runtimeState: {
            uri: 'https://accounts.google.com/signin',
            visibleText: ['NEVER_EXPOSE'],
          },
        },
      ],
    },
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    requestLog.push(`${req.method} ${url.pathname}`)

    if (req.method === 'GET' && url.pathname === '/v1/desk/current') {
      sendJson(res, 200, deskCurrentPayload)
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/screen/snapshot') {
      sendJson(res, 200, {
        snapshot: {
          activeBoard: 'P5 단일 MCP 보드',
          windows: [
            { id: 'card-memo-1', kind: 'memo', title: '회의 메모', board: 'P5 단일 MCP 보드', selected: true, focused: true },
            { id: 'card-br-1', kind: 'browser', title: 'EG-Desk Spec', board: 'P5 단일 MCP 보드', selected: false, focused: false },
          ],
        },
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/state') {
      sendJson(res, 200, {
        chat: {
          threads: [
            { id: 'thread-p5', title: 'MCP 단일 도구 통합 작업', status: 'running', activeTurnId: 'turn-1' },
            { id: 'thread-idle', title: '완료된 대화', status: 'idle' },
          ],
        },
      })
      return
    }
    if (await deskToolsHandler(req, res, url)) return
    if (await briefHandler(req, res, url)) return
    if (await resourceHandler(req, res, url)) return

    sendJson(res, 404, { ok: false, error: 'Not found' })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  respondUrl = `http://127.0.0.1:${port}`

  return {
    port,
    origin: respondUrl,
    requestLog,
    async close() {
      deskToolsHandler.dispose()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

async function openUnifiedStdioTransport(port) {
  const mcpScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'egdesk-mcp-stdio.mjs')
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

  try {
    child = spawn(process.execPath, [mcpScript], {
      env: { ...process.env, EGDESK_BRIDGE_PORT: String(port), EGDESK_AGENT: 'antigravity' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdout.on('data', handleChunk)
    inputStream = child.stdin
  } catch (error) {
    if (error?.code === 'EGUARD' || /EGUARD/i.test(String(error?.message || ''))) {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      stdout.on('data', handleChunk)
      inProc = startEgdeskStdioMcp({
        input: stdin,
        output: stdout,
        port,
        env: { ...process.env, EGDESK_AGENT: 'antigravity' },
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
    throw new Error(`Unified MCP stdio timed out waiting for ${msg.method}`)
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

test('P5 stdio round-trip (fake bridge :39451): initialize -> 1 tool -> pre-guidance reject -> guidance -> desk/brief/card routing -> invalid args reject', async () => {
  const bridge = await startFakeBridge(FAKE_BRIDGE_PORT)
  const mcp = await openUnifiedStdioTransport(FAKE_BRIDGE_PORT)

  try {
    // 1. initialize includes instructions directing action-less first call
    const init = await mcp.rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    })
    assert.equal(init.result.serverInfo.name, 'egdesk')
    assert.equal(typeof init.result.instructions, 'string')
    assert.match(init.result.instructions, /action\s*없이/)

    // 2. tools/list returns exact 1 tool named "egdesk" with { action?, args? }
    const list = await mcp.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(list.result.tools.length, 1)
    assert.equal(list.result.tools[0].name, EGDESK_UNIFIED_MCP_TOOL_NAME)
    assert.equal(list.result.tools[0].inputSchema.type, 'object')
    assert.ok(list.result.tools[0].inputSchema.properties.action)
    assert.ok(list.result.tools[0].inputSchema.properties.args)

    // 3. Action BEFORE initial guidance is strictly rejected without hitting the bridge
    const preGuide = await mcp.rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: {} } },
    })
    assert.equal(preGuide.result.isError, true)
    const preGuideBody = JSON.parse(preGuide.result.content[0].text)
    assert.equal(preGuideBody.ok, false)
    assert.equal(preGuideBody.error.code, 'GUIDANCE_REQUIRED')
    assert.match(preGuideBody.error.message, /먼저\s*action\s*없이/)
    assert.equal(bridge.requestLog.length, 0, 'Bridge must not be called when action is rejected pre-guidance')

    // 4. First action-less call returns live context summary, existing-doc rules, 16 action schemas, and sessionToken
    const guide = await mcp.rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: {} },
    })
    assert.equal(guide.result.isError, undefined)
    const guideBody = JSON.parse(guide.result.content[0].text)
    assert.equal(guideBody.ok, true)
    assert.equal(guideBody.mode, 'guidance')
    assert.equal(typeof guideBody.sessionToken, 'string')
    assert.ok(guideBody.sessionToken.startsWith('egd-sess-'))

    // Context summary: board, visible cards, selected cards, ongoing work
    assert.equal(guideBody.context.reachable, true)
    assert.equal(guideBody.context.status, 'ok')
    assert.equal(guideBody.context.board.id, 'board-p5')
    assert.equal(guideBody.context.board.title, 'P5 단일 MCP 보드')
    assert.ok(guideBody.context.visibleCards.some(c => c.cardId === 'card-memo-1'))
    assert.ok(guideBody.context.visibleCards.some(c => c.cardId === 'card-br-1'))
    assert.ok(guideBody.context.selectedCards.some(c => c.cardId === 'card-memo-1'))
    assert.ok(guideBody.context.ongoingWork.activeRuns.some(r => r.id === 'thread-p5'))
    assert.equal(guideBody.context.ongoingWork.activeWorkers, 2)

    // Rules sourced from existing docs/SKILL.md
    assert.ok(guideBody.rules.sources.includes('docs/skills/egdesk-desk-briefing/SKILL.md'))
    assert.ok(guideBody.rules.sources.includes('docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md'))
    assert.ok(guideBody.rules.sections.some(s => s.title === '3-Question Self-Gate'))
    assert.ok(guideBody.rules.sections.some(s => s.title === '브리핑 원리 5계명'))

    // Available actions catalog (6 desk + 2 card + 8 brief = 16) with argsSchema
    assert.equal(guideBody.actions.length, 16)
    const actionNames = guideBody.actions.map(a => a.action)
    assert.ok(actionNames.includes('desk_inspect'))
    assert.ok(actionNames.includes('desk_annotate'))
    assert.ok(actionNames.includes('egdesk_present_brief'))
    assert.ok(actionNames.includes('egdesk_list_cards'))
    assert.ok(actionNames.includes('egdesk_read_card'))
    for (const entry of guideBody.actions) {
      assert.equal(entry.argsSchema.type, 'object')
    }

    const token = guideBody.sessionToken

    // 5a. Route DESK actions (desk_inspect + desk_annotate) via existing desk handler
    const deskInspectRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: {}, sessionToken: token } },
    })
    assert.equal(deskInspectRes.result.isError, undefined)
    const deskInspectBody = JSON.parse(deskInspectRes.result.content[0].text)
    assert.equal(deskInspectBody.ok, true)
    assert.equal(deskInspectBody.live, true)
    assert.equal(deskInspectBody.cards[0].id, 'card-memo-1')

    const deskAnnotateRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'egdesk',
        arguments: {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            undoGroupId: 'ugrp-p5',
            spec: {
              widgetType: 'compare',
              title: '도구 노출 비교',
              left: { heading: '분산 MCP', points: ['도구 16개 노출'] },
              right: { heading: '단일 egdesk', points: ['도구 1개 + 훅 지침'] },
            },
          },
        },
      },
    })
    assert.equal(deskAnnotateRes.result.isError, undefined)
    const deskAnnotateBody = JSON.parse(deskAnnotateRes.result.content[0].text)
    assert.equal(deskAnnotateBody.ok, true)
    assert.equal(deskAnnotateBody.createdId, 'wgt-p5-1')

    // 5b. Route BRIEF actions (egdesk_canvas_context + egdesk_brief_templates + egdesk_present_brief) via existing brief handler
    const briefCtxRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_canvas_context', args: {}, sessionToken: token } },
    })
    assert.equal(briefCtxRes.result.isError, undefined)
    const briefCtxBody = JSON.parse(briefCtxRes.result.content[0].text)
    assert.equal(briefCtxBody.board.title, 'P5 단일 MCP 보드')
    assert.equal(briefCtxBody.cards[1].host, 'example.org')

    const briefPresentRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'egdesk',
        arguments: {
          action: 'egdesk_present_brief',
          args: {
            id: 'p5-brief-1',
            title: 'P5 라우팅 확인',
            blocks: [{ type: 'callout', tone: 'info', title: '확인', body: '기존 brief 핸들러 위임 확인' }],
          },
          sessionToken: token,
        },
      },
    })
    assert.equal(briefPresentRes.result.isError, undefined)
    const briefPresentBody = JSON.parse(briefPresentRes.result.content[0].text)
    assert.equal(briefPresentBody.briefId, 'p5-brief-1')

    // 5c. Route CARD actions (egdesk_list_cards + egdesk_read_card) via existing read-only card handler
    const listCardsRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: token } },
    })
    assert.equal(listCardsRes.result.isError, undefined)
    const listCardsBody = JSON.parse(listCardsRes.result.content[0].text)
    assert.equal(listCardsBody.status, 'ok')
    assert.equal(listCardsBody.readOnly, true)
    assert.ok(listCardsBody.cards.some(c => c.cardId === 'card-memo-1'))
    const opaqueCard = listCardsBody.cards.find(c => c.cardId === 'card-auth-1')
    assert.equal(opaqueCard.opaque, true)
    assert.equal(opaqueCard.url, null)

    const readCardRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: { cardId: 'card-memo-1' }, sessionToken: token } },
    })
    assert.equal(readCardRes.result.isError, undefined)
    const readCardBody = JSON.parse(readCardRes.result.content[0].text)
    assert.equal(readCardBody.status, 'read')
    assert.equal(readCardBody.readOnly, true)
    assert.deepEqual(readCardBody.visibleText, ['단일 도구 egdesk MCP 검증 메모입니다.'])

    const readOpaqueRes = await mcp.rpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: { cardId: 'card-auth-1' }, sessionToken: token } },
    })
    const readOpaqueBody = JSON.parse(readOpaqueRes.result.content[0].text)
    assert.equal(readOpaqueBody.status, 'refused')
    assert.equal(readOpaqueBody.code, 'BROWSER_CARD_OPAQUE')

    // 6. Reject unknown action with availableActions & schema
    const unknownAction = await mcp.rpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'does_not_exist', args: {} } },
    })
    assert.equal(unknownAction.result.isError, true)
    const unknownBody = JSON.parse(unknownAction.result.content[0].text)
    assert.equal(unknownBody.error.code, 'UNKNOWN_ACTION')
    assert.ok(Array.isArray(unknownBody.error.availableActions))
    assert.ok(unknownBody.error.expectedSchema)

    // 7. Reject invalid args with argsSchema (missing required field, bad enum, extra property, wrong type)
    const missingCardId = await mcp.rpc({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: {} } },
    })
    assert.equal(missingCardId.result.isError, true)
    const missingCardIdBody = JSON.parse(missingCardId.result.content[0].text)
    assert.equal(missingCardIdBody.error.code, 'INVALID_ARGS')
    assert.deepEqual(missingCardIdBody.error.argsSchema.required, ['cardId'])

    const badAnnotateKind = await mcp.rpc({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_annotate', args: { kind: 'bogus-kind' } } },
    })
    assert.equal(badAnnotateKind.result.isError, true)
    const badAnnotateBody = JSON.parse(badAnnotateKind.result.content[0].text)
    assert.equal(badAnnotateBody.error.code, 'INVALID_ARGS')
    assert.ok(badAnnotateBody.error.argsSchema.properties.kind.enum.includes('widget'))

    const badBriefLimit = await mcp.rpc({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_brief_list', args: { limit: 'ten' } } },
    })
    assert.equal(badBriefLimit.result.isError, true)
    const badBriefLimitBody = JSON.parse(badBriefLimit.result.content[0].text)
    assert.equal(badBriefLimitBody.error.code, 'INVALID_ARGS')
    assert.equal(badBriefLimitBody.error.argsSchema.properties.limit.type, 'integer')

    const extraInspectProp = await mcp.rpc({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: { unexpected: true } } },
    })
    assert.equal(extraInspectProp.result.isError, true)
    const extraInspectBody = JSON.parse(extraInspectProp.result.content[0].text)
    assert.equal(extraInspectBody.error.code, 'INVALID_ARGS')
    assert.equal(extraInspectBody.error.argsSchema.additionalProperties, false)

    // 8. Reject wrong sessionToken
    const badToken = await mcp.rpc({
      jsonrpc: '2.0',
      id: 17,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: {}, sessionToken: 'egd-sess-wrong' } },
    })
    assert.equal(badToken.result.isError, true)
    const badTokenBody = JSON.parse(badToken.result.content[0].text)
    assert.equal(badTokenBody.error.code, 'INVALID_SESSION_TOKEN')

    // 9. Reject calling a sub-tool directly instead of "egdesk"
    const directTool = await mcp.rpc({
      jsonrpc: '2.0',
      id: 18,
      method: 'tools/call',
      params: { name: 'desk_inspect', arguments: {} },
    })
    assert.equal(directTool.result.isError, true)
    const directToolBody = JSON.parse(directTool.result.content[0].text)
    assert.equal(directToolBody.error.code, 'UNKNOWN_TOOL')
    assert.equal(directToolBody.error.expectedTool, 'egdesk')
  } finally {
    mcp.close()
    await bridge.close()
  }
})

test('P5 guidance explicitly reports unreachable bridge instead of fabricating context, and enforces order without initialize', async () => {
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
  })

  // Order enforcement works even when caller never sent `initialize` (does not depend on instructions)
  const blocked = await server.callTool('egdesk', { action: 'egdesk_brief_templates', args: {} })
  assert.equal(blocked.isError, true)
  const blockedBody = JSON.parse(blocked.content[0].text)
  assert.equal(blockedBody.error.code, 'GUIDANCE_REQUIRED')

  // Guidance call succeeds offline and explicitly reports unreadable board/cards/selected/ongoingWork
  const guide = await server.callTool('egdesk', {})
  assert.equal(guide.isError, undefined)
  const guideBody = JSON.parse(guide.content[0].text)
  assert.equal(guideBody.ok, true)
  assert.equal(guideBody.context.reachable, false)
  assert.equal(guideBody.context.status, 'unreachable')
  assert.equal(guideBody.context.board, null)
  assert.equal(guideBody.context.boardRead, false)
  assert.equal(guideBody.context.visibleCardsRead, false)
  assert.equal(guideBody.context.selectedCardsRead, false)
  assert.equal(guideBody.context.ongoingWorkRead, false)
  assert.equal(guideBody.context.unavailable.length, 4)
  assert.match(guideBody.context.note, /연결할 수 없어/)
  assert.ok(guideBody.sessionToken)

  // Offline-capable brief action (`egdesk_brief_templates`) works right after guidance
  const tpls = await server.callTool('egdesk', {
    action: 'egdesk_brief_templates',
    args: {},
    sessionToken: guideBody.sessionToken,
  })
  assert.equal(tpls.isError, undefined)
  const tplsBody = JSON.parse(tpls.content[0].text)
  assert.equal(tplsBody.ok, true)
  assert.ok(Array.isArray(tplsBody.templates) && tplsBody.templates.length >= 8)

  // Card action when bridge is unreachable fails cleanly instead of returning empty cards
  const cardsOffline = await server.callTool('egdesk', {
    action: 'egdesk_list_cards',
    args: {},
    sessionToken: guideBody.sessionToken,
  })
  assert.equal(cardsOffline.isError, true)
  assert.equal(JSON.parse(cardsOffline.content[0].text).error.code, 'EGDESK_BRIDGE_UNREACHABLE')

  // Invalid top-level input (array args / unknown key) rejected with expectedSchema
  const badTop = await server.callTool('egdesk', { action: 'desk_inspect', args: [], extra: 1 })
  assert.equal(badTop.isError, true)
  const badTopBody = JSON.parse(badTop.content[0].text)
  assert.equal(badTopBody.error.code, 'INVALID_INPUT')
  assert.ok(badTopBody.error.expectedSchema)
})

test('P5 guidance reports partial availability when only some bridge routes respond, and enriches domain errors with argsSchema', async () => {
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname
      if (pathname === '/v1/desk/inspect') {
        return new Response(
          JSON.stringify({ ok: true, live: true, cards: [{ id: 'c1', kind: 'file', title: 'notes.md' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (pathname === '/v1/desk/connect') {
        return new Response(
          JSON.stringify({ ok: false, reason: 'decorative-arrow-blocked', error: '커넥터 라벨이 필요합니다.' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: false, error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    },
  })

  const guide = await server.callTool('egdesk', {})
  const guideBody = JSON.parse(guide.content[0].text)
  assert.equal(guideBody.context.reachable, true)
  assert.equal(guideBody.context.status, 'partial')
  assert.equal(guideBody.context.visibleCardsRead, true)
  assert.equal(guideBody.context.selectedCardsRead, false)
  assert.ok(guideBody.context.unavailable.some(u => u.field === 'selectedCards'))

  // Domain rejection from delegated desk handler still carries argsSchema
  const domainErr = await server.callTool('egdesk', {
    action: 'desk_connect',
    args: { from: 'c1', to: 'c2', label: '' },
    sessionToken: guideBody.sessionToken,
  })
  assert.equal(domainErr.isError, true)
  const domainErrBody = JSON.parse(domainErr.content[0].text)
  assert.equal(domainErrBody.reason, 'decorative-arrow-blocked')
  assert.equal(domainErrBody.action, 'desk_connect')
  assert.ok(domainErrBody.argsSchema?.properties?.label)
})
