import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { guardBridgeRequest } from './codex-bridge-http.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createDeskToolsHttpHandler } from './egdesk-desk-tools-http.mjs'
import { createResourceUtilizationHttpHandler } from './resource-utilization.mjs'
import {
  EGDESK_MCP_MAX_RESPONSE_BYTES,
  EGDESK_UNIFIED_MCP_TOOL_NAME,
  createEgdeskMcpServer,
} from './egdesk-mcp-core.mjs'
import { startEgdeskStdioMcp } from './egdesk-mcp-stdio.mjs'

// 임시 이름: 고정 포트(39601) 대신 동적 포트를 쓴다(병렬 실행 충돌 방지, 라이브 39218 접근 금지).
// 실제로 듣는 가짜 브리지는 포트 0 으로 열어 받은 포트를 쓰고, 듣지 않는 시험의 "닫힌 포트"는 잠깐 열었다 닫아 얻는다.
async function reserveClosedLoopbackPort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}
const FAKE_BRIDGE_PORT = await reserveClosedLoopbackPort() // 듣는 서버 없음: fetchImpl 가짜 또는 연결 거부 시험용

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

async function startFakeBridge(requestedPort = 0) {
  // 핸들러가 실제 포트를 알아야 하므로, 먼저 위임 서버를 열어 포트를 받고 요청 처리는 아래에서 채운다.
  let delegate = (req, res) => { res.writeHead(503); res.end() }
  const server = createServer((req, res) => delegate(req, res))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(requestedPort, '127.0.0.1', resolve)
  })
  const port = server.address().port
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

  delegate = async (req, res) => {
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
  }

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

  const childEnv = { ...process.env, EGDESK_BRIDGE_PORT: String(port), EGDESK_AGENT: 'antigravity' }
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
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      stdout.on('data', handleChunk)
      inProc = startEgdeskStdioMcp({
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

test('P5 stdio round-trip (fake bridge, dynamic port): initialize -> 1 tool -> pre-guidance reject -> guidance -> desk/brief/card routing -> invalid args reject', async () => {
  const bridge = await startFakeBridge()
  const mcp = await openUnifiedStdioTransport(bridge.port)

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
    assert.match(init.result.instructions, /^사용자가 평소 쓰는 EG-Desk 앱의 책상/)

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
    const guideAuthCard = guideBody.context.visibleCards.find(c => c.cardId === 'card-auth-1')
    assert.equal(guideAuthCard?.opaque, true)
    assert.equal(guideAuthCard?.title, '')
    assert.equal(guideAuthCard?.host, undefined)
    assert.doesNotMatch(guide.result.content[0].text, /Google Login|accounts\.google\.com|NEVER_EXPOSE/)
    assert.ok(guideBody.context.selectedCards.some(c => c.cardId === 'card-memo-1'))
    assert.ok(guideBody.context.ongoingWork.activeRuns.some(r => r.id === 'thread-p5'))
    assert.equal(guideBody.context.ongoingWork.activeWorkers, 2)

    // Rules sourced from existing docs/SKILL.md
    assert.ok(guideBody.rules.sources.includes('docs/skills/egdesk-desk-briefing/SKILL.md'))
    assert.ok(guideBody.rules.sources.includes('docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md'))
    assert.ok(guideBody.rules.sections.some(s => s.title === '3-Question Self-Gate'))
    assert.ok(guideBody.rules.sections.some(s => s.title === '브리핑 원리 5계명'))

    // Available actions catalog (7 desk + 2 card + 8 brief = 17) with argsSchema
    assert.equal(guideBody.actions.length, 17)
    const actionNames = guideBody.actions.map(a => a.action)
    assert.ok(actionNames.includes('desk_inspect'))
    assert.ok(actionNames.includes('desk_annotate'))
    assert.ok(actionNames.includes('desk_audit_visual'))
    assert.ok(actionNames.includes('egdesk_present_brief'))
    assert.ok(actionNames.includes('egdesk_list_cards'))
    assert.ok(actionNames.includes('egdesk_read_card'))
    for (const entry of guideBody.actions) {
      if (!entry.legacy) assert.equal(entry.argsSchema.type, 'object')
      else assert.ok(!Object.hasOwn(entry, 'argsSchema') && Array.isArray(entry.required) && Array.isArray(entry.optional), entry.action)
    }
    // 걷어 내는 중인 옛 브리프는 이름만 싣고, 첫 답은 파일로 밀려나지 않을 만큼 짧으면서 줄 단위로 읽힌다.
    assert.equal(guideBody.actions.filter(a => a.legacy).length, 8)
    assert.match(guideBody.actionsNote, /legacy.*INVALID_ARGS/)
    assert.ok(guide.result.content[0].text.length < 22_000, `${guide.result.content[0].text.length}자`)
    assert.ok(guide.result.content[0].text.split('\n').length > 40)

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
          sessionToken: token,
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
      params: { name: 'egdesk', arguments: { action: 'does_not_exist', args: {}, sessionToken: token } },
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
      params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: {}, sessionToken: token } },
    })
    assert.equal(missingCardId.result.isError, true)
    const missingCardIdBody = JSON.parse(missingCardId.result.content[0].text)
    assert.equal(missingCardIdBody.error.code, 'INVALID_ARGS')
    assert.deepEqual(missingCardIdBody.error.argsSchema.required, ['cardId'])

    const badAnnotateKind = await mcp.rpc({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_annotate', args: { kind: 'bogus-kind' }, sessionToken: token } },
    })
    assert.equal(badAnnotateKind.result.isError, true)
    const badAnnotateBody = JSON.parse(badAnnotateKind.result.content[0].text)
    assert.equal(badAnnotateBody.error.code, 'INVALID_ARGS')
    assert.ok(badAnnotateBody.error.argsSchema.properties.kind.enum.includes('widget'))

    const badBriefLimit = await mcp.rpc({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'egdesk_brief_list', args: { limit: 'ten' }, sessionToken: token } },
    })
    assert.equal(badBriefLimit.result.isError, true)
    const badBriefLimitBody = JSON.parse(badBriefLimit.result.content[0].text)
    assert.equal(badBriefLimitBody.error.code, 'INVALID_ARGS')
    assert.equal(badBriefLimitBody.error.argsSchema.properties.limit.type, 'integer')

    const extraInspectProp = await mcp.rpc({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: { unexpected: true }, sessionToken: token } },
    })
    assert.equal(extraInspectProp.result.isError, true)
    const extraInspectBody = JSON.parse(extraInspectProp.result.content[0].text)
    assert.equal(extraInspectBody.error.code, 'INVALID_ARGS')
    assert.equal(extraInspectBody.error.argsSchema.additionalProperties, false)

    // 8a. Reject missing sessionToken on action call after guidance
    const missingToken = await mcp.rpc({
      jsonrpc: '2.0',
      id: 170,
      method: 'tools/call',
      params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: {} } },
    })
    assert.equal(missingToken.result.isError, true)
    const missingTokenBody = JSON.parse(missingToken.result.content[0].text)
    assert.equal(missingTokenBody.error.code, 'SESSION_TOKEN_REQUIRED')

    // 8b. Reject wrong sessionToken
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

test('Antigravity CLI receives the first desk response inline, including the token, scope and actions', async t => {
  const bridge = await startFakeBridge()
  t.after(() => bridge.close())
  const mcp = await openUnifiedStdioTransport(bridge.port)
  t.after(() => mcp.close())
  let id = 0
  const call = async args => (await mcp.rpc({ jsonrpc: '2.0', id: ++id, method: 'tools/call',
    params: { name: 'egdesk', arguments: args } })).result.content[0].text
  await mcp.rpc({ jsonrpc: '2.0', id: ++id, method: 'initialize',
    params: { protocolVersion: '2025-06-18', clientInfo: { name: 'antigravity-client', version: 'v1.0.0' } } })
  assert.equal(JSON.parse(await call({ action: 'desk_inspect', args: {} })).error.code, 'GUIDANCE_REQUIRED')
  const text = await call({})
  assert.ok(Buffer.byteLength(text) < 10 * 1024, 'the CLI saves longer results to a file')
  const guide = JSON.parse(text)
  assert.equal(guide.context.board.id, 'board-p5')
  assert.match(guide.sessionToken, /^egd-sess-/)
  assert.equal(guide.usage.example.sessionToken, guide.sessionToken)
  assert.ok(guide.rules.sections.length >= 5)
  assert.ok(guide.actions.some(action => action.action === 'desk_arrange'))
  assert.match(guide.actionsNote, /INVALID_ARGS/)
  assert.equal(JSON.parse(await call({ action: 'desk_inspect', args: {} })).error.code, 'SESSION_TOKEN_REQUIRED')
  const inspect = JSON.parse(await call({ action: 'desk_inspect', args: {}, sessionToken: guide.sessionToken }))
  assert.equal(inspect.live, true)
  assert.equal(inspect.cards[0].id, 'card-memo-1')
})

test('전용 책상의 판이 바뀌면 기존 토큰도 작업을 보내지 않고 다시 확인한 상태를 알린다', async () => {
  let stale = false
  const log = []
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    projectProbe: async () => {
      if (stale) throw Object.assign(new Error('private details'), { code: 'BRIDGE_BUILD_MISMATCH' })
      return 'compatible'
    },
    fetchImpl: async url => {
      log.push(new URL(url).pathname)
      return Response.json({ ok: true, live: true, capabilities: { ontologyMap: 1 }, cards: [] })
    },
  })
  const run = async args => JSON.parse((await server.callTool('egdesk', args)).content[0].text)
  const { sessionToken, context } = await run({})
  assert.equal(context.projectDesk, 'compatible')
  assert.equal(context.ontologyMapReady, true)
  const { instructions } = (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).result
  assert.match(instructions, /^T3 같은 바깥 AI가 직접 써 보는 전용 책상.*desk_look/, '평소 책상과 같은 안내문이면 어느 쪽인지 모른다')
  assert.ok(log.includes('/v1/desk/inspect'))
  log.length = 0
  stale = true
  const reply = await run({ action: 'desk_inspect', sessionToken })
  assert.equal(reply.error.code, 'PROJECT_DESK_UNAVAILABLE')
  assert.doesNotMatch(JSON.stringify(reply), /private details/)
  assert.equal((await run({})).context.projectDesk, 'stale')
  assert.deepEqual(log, [])
})

test('잘못 지정한 포트로 서버 목록은 확인해도 기본 책상을 열거나 읽거나 고치지 않는다', async t => {
  const requests = []
  const open = (env, options = {}) => {
    const { server, bridge } = startEgdeskStdioMcp({
      input: new PassThrough(), output: new PassThrough(), env, ...options,
      fetchImpl: async url => { requests.push(new URL(url).port); return Response.json({ ok: true, live: true, cards: [] }) },
    })
    t.after(() => { bridge.close(); server.dispose() })
    return server
  }
  for (const env of [
    { EGDESK_BRIDGE_PORT: '1' }, { EGDESK_BRIDGE_PORT: '65536' },
    { EGDESK_BRIDGE_PORT: 'private-text' }, { EGDESK_BRIEF_PORT: 'private-text', EGDESK_BRIDGE_PORT: '41980' },
    { EGDESK_BRIDGE_PORT: '0', EGDESK_PROJECT_DESK: 'test-profile' },
  ]) {
    const server = open(env)
    const rpc = method => server.handleMessage({ jsonrpc: '2.0', id: 1, method, params: {} })
    assert.ok((await rpc('initialize')).result)
    assert.deepEqual((await rpc('tools/list')).result.tools.map(x => x.name), ['egdesk'])
    const read = async args => JSON.parse((await server.callTool('egdesk', args)).content[0].text)
    const { context, sessionToken } = await read({})
    assert.equal(context.status, 'unreachable')
    assert.deepEqual(context.screenEvidence, { source: 'unavailable', image: false })
    assert.match(context.note, /1024.*65535/)
    assert.doesNotMatch(JSON.stringify(context), /private-text|39218/)
    for (const [action, args] of [['desk_inspect', {}], ['desk_arrange', { takeBack: ['all'] }]]) {
      const reply = await read({ sessionToken, action, args })
      assert.equal(reply.error.code, 'INVALID_BRIDGE_PORT')
    }
  }
  assert.deepEqual(requests, [])
  await open({ EGDESK_BRIDGE_URL: 'http://127.0.0.1:41981', EGDESK_BRIDGE_PORT: '1' }).callTool('egdesk', {})
  assert.deepEqual([...new Set(requests.splice(0))], ['41981'])
  await open({ EGDESK_BRIDGE_PORT: '41982' }).callTool('egdesk', {})
  assert.deepEqual([...new Set(requests.splice(0))], ['41982'])
  await open({}).callTool('egdesk', {})
  assert.deepEqual([...new Set(requests)], ['39218'])
})

test('설치판이 바뀌어도 하던 카드 작업은 한 번만 실행하고 다시 연결할 판을 알린다', async t => {
  const old = { status: 'unchanged', loaded: 'a'.repeat(40) }
  const changed = { status: 'changed', loaded: old.loaded, commit: 'b'.repeat(40), reconnectRequired: true, note: '다시 연결하세요.' }
  let current = old, writes = 0
  const { server, bridge } = startEgdeskStdioMcp({
    input: new PassThrough(), output: new PassThrough(), port: FAKE_BRIDGE_PORT, env: {},
    getServerCode: () => current,
    fetchImpl: async url => {
      if (new URL(url).pathname === '/v1/desk/annotate') {
        writes++
        current = changed
        return Response.json({ ok: true, createdId: 'once' })
      }
      return Response.json({ ok: true, live: true, cards: [] })
    },
  })
  t.after(() => { bridge.close(); server.dispose() })
  const run = async args => JSON.parse((await server.callTool('egdesk', args)).content[0].text)
  const { sessionToken, serverCode } = await run({})
  assert.deepEqual(serverCode, old)
  const placed = await run({ action: 'desk_annotate', args: { kind: 'memo', spec: { text: '한 번만' } }, sessionToken })
  assert.equal(placed.createdId, 'once', JSON.stringify(placed.error))
  assert.equal(writes, 1)
  assert.deepEqual(placed.serverCode, changed)
  const denied = await run({ action: 'desk_look', sessionToken })
  assert.equal(denied.error.code, 'PROJECT_DESK_ONLY')
  assert.deepEqual(denied.serverCode, changed)
  current = old
  assert.equal((await run({ action: 'desk_inspect', sessionToken })).serverCode, undefined)
})

test('서버만 있는 전용 책상은 저장본 읽기와 창이 필요한 변경을 구별한다', async () => {
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    projectProbe: async () => 'compatible',
    fetchImpl: async url => {
      const route = new URL(url).pathname
      if (route === '/health') return Response.json({ ok: true, process: { screens: 0 } })
      if (route === '/v1/desk/arrange') return Response.json({
        ok: false, code: 'DESK_SURFACE_OFFLINE', error: 'Closed', dryPlan: { placements: [] },
      }, { status: 503 })
      return Response.json({ ok: true, live: false, cards: [] })
    },
  })
  const run = async args => JSON.parse((await server.callTool('egdesk', args)).content[0].text)
  const { context, sessionToken } = await run({})
  assert.equal(context.screenOpen, false)
  assert.match(context.note, /desk_inspect로 마지막 저장 상태.*run-egdesk-project/)
  assert.equal((await run({ action: 'desk_inspect', sessionToken })).live, false)
  const result = await run({ action: 'desk_arrange', args: { openCards: [{ kind: 'memo', text: '회의록' }] }, sessionToken })
  assert.equal(result.code, 'DESK_SURFACE_OFFLINE')
  assert.equal(result.projectDesk, 'closed')
  assert.match(result.error, /약관.*사용자가 창에서 선택/)
  assert.deepEqual(result.dryPlan, { placements: [] })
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
  assert.deepEqual(guideBody.context.screenEvidence, { source: 'unavailable', image: false })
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

test('P5S-1: sessionToken is mandatory on single-tool action calls (missing or blank rejected before execution)', async () => {
  let executed = 0
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    customActions: [
      {
        action: 'egdesk_list_cards',
        group: 'card',
        description: 'list',
        argsSchema: { type: 'object', additionalProperties: false, properties: {} },
        async execute() {
          executed++
          return { content: [{ type: 'text', text: '{"ok":true}' }] }
        },
      },
    ],
    getGuidanceContext: async ({ origin }) => ({
      bridgeOrigin: origin,
      reachable: true,
      status: 'ok',
      note: 'ok',
      board: { id: 'b1', title: 'B1' },
      boardRead: true,
      visibleCards: [],
      visibleCardsCount: 0,
      visibleCardsRead: true,
      selectedCards: [],
      selectedCardsRead: true,
      ongoingWork: null,
      ongoingWorkRead: true,
    }),
  })

  const guide = await server.callTool('egdesk', {})
  const { sessionToken } = JSON.parse(guide.content[0].text)
  assert.ok(sessionToken)

  // Missing sessionToken must be rejected without calling executor
  const missing = await server.callTool('egdesk', { action: 'egdesk_list_cards', args: {} })
  assert.equal(missing.isError, true)
  assert.equal(JSON.parse(missing.content[0].text).error.code, 'SESSION_TOKEN_REQUIRED')
  assert.equal(executed, 0)

  // Blank sessionToken must be rejected without calling executor
  const blank = await server.callTool('egdesk', { action: 'egdesk_list_cards', args: {}, sessionToken: '   ' })
  assert.equal(blank.isError, true)
  assert.equal(JSON.parse(blank.content[0].text).error.code, 'SESSION_TOKEN_REQUIRED')
  assert.equal(executed, 0)

  // Valid sessionToken succeeds
  const ok = await server.callTool('egdesk', { action: 'egdesk_list_cards', args: {}, sessionToken })
  assert.equal(ok.isError, undefined)
  assert.equal(executed, 1)
})

test('P5S-2: guided flips only AFTER bridge query finishes (concurrent {} + action rejects action) and is isolated per session', async () => {
  let releaseBridge
  const bridgeGate = new Promise(resolve => { releaseBridge = resolve })
  let bridgeStartedCount = 0
  let inspectActionCalls = 0

  const fetchImpl = async (url) => {
    const pathname = new URL(url).pathname
    if (pathname === '/v1/desk/inspect') {
      bridgeStartedCount++
      await bridgeGate
      return new Response(JSON.stringify({ ok: true, live: true, board: { id: 'b1', title: 'B1' }, cards: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ ok: false, error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const server = createEgdeskMcpServer({ port: FAKE_BRIDGE_PORT, fetchImpl })
  const otherServer = createEgdeskMcpServer({ port: FAKE_BRIDGE_PORT, fetchImpl })

  // Start guidance {} without awaiting bridge completion yet
  const guidancePromise = server.callTool('egdesk', {}, { sessionId: 'sess-a' })
  // Wait a microtask so guidance fetch is definitely in-flight
  await new Promise(r => setImmediate(r))
  assert.ok(bridgeStartedCount >= 1, 'Guidance bridge query should be in-flight')
  assert.equal(server.isGuided('sess-a'), false, 'guided must stay false while bridge query is in-flight')
  assert.equal(server.currentSessionToken('sess-a'), null, 'sessionToken must not be issued before bridge query finishes')

  // Concurrent action call while guidance is still awaiting bridge MUST be rejected
  const concurrentAction = await server.callTool(
    'egdesk',
    { action: 'egdesk_brief_templates', args: {} },
    { sessionId: 'sess-a' },
  )
  assert.equal(concurrentAction.isError, true)
  assert.equal(JSON.parse(concurrentAction.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  // Release bridge so guidance completes
  releaseBridge()
  const guideA = await guidancePromise
  assert.equal(guideA.isError, undefined)
  const tokenA = JSON.parse(guideA.content[0].text).sessionToken
  assert.equal(server.isGuided('sess-a'), true)

  // Session isolation on SAME server instance: sess-b is NOT guided by sess-a
  assert.equal(server.isGuided('sess-b'), false)
  assert.equal(server.currentSessionToken('sess-b'), null)
  const sessBPre = await server.callTool(
    'egdesk',
    { action: 'egdesk_brief_templates', args: {}, sessionToken: tokenA },
    { sessionId: 'sess-b' },
  )
  assert.equal(sessBPre.isError, true)
  assert.equal(JSON.parse(sessBPre.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  // Separate server instance is ALSO NOT guided (no process-global state)
  assert.equal(otherServer.isGuided(), false)
  const otherPre = await otherServer.callTool('egdesk', {
    action: 'egdesk_brief_templates',
    args: {},
    sessionToken: tokenA,
  })
  assert.equal(otherPre.isError, true)
  assert.equal(JSON.parse(otherPre.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  // Guiding sess-b issues a distinct token; sess-a's token cannot be reused on sess-b
  const guideB = await server.callTool('egdesk', {}, { sessionId: 'sess-b' })
  const tokenB = JSON.parse(guideB.content[0].text).sessionToken
  assert.notEqual(tokenB, tokenA)
  const crossToken = await server.callTool(
    'egdesk',
    { action: 'egdesk_brief_templates', args: {}, sessionToken: tokenA },
    { sessionId: 'sess-b' },
  )
  assert.equal(crossToken.isError, true)
  assert.equal(JSON.parse(crossToken.content[0].text).error.code, 'INVALID_SESSION_TOKEN')

  // sess-b succeeds with its own token
  const okB = await server.callTool(
    'egdesk',
    { action: 'egdesk_brief_templates', args: {}, sessionToken: tokenB },
    { sessionId: 'sess-b' },
  )
  assert.equal(okB.isError, undefined)
  assert.equal(inspectActionCalls, 0)

  // Aborted guidance call does NOT mark a new session guided
  const abortCtrl = new AbortController()
  abortCtrl.abort()
  const abortedGuide = await server.callTool('egdesk', {}, { sessionId: 'sess-aborted', signal: abortCtrl.signal })
  assert.equal(abortedGuide.isError, true)
  assert.equal(server.isGuided('sess-aborted'), false)
})

test('P5S-3: guidance sanitizer redacts password=..., private keys, and PII (RRN, phone, card number) in titles', async () => {
  const secretTitle =
    '배포 메모 password=TopSecretPass99! api_key=my_secret_key_12345 900101-1234567 010-9876-5432 4111-2222-3333-4444 alice@example.com'
  const pemTitle = '인증서 -----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY----- 끝'

  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname
      if (pathname === '/v1/desk/inspect') {
        return new Response(JSON.stringify({
          ok: true,
          live: true,
          board: { id: 'b-sec', title: '보드 password=BoardPass123' },
          selectedCardIds: ['c-kv'],
          cards: [
            { id: 'c-kv', kind: 'memo', title: secretTitle, selected: true },
            { id: 'c-pem', kind: 'memo', title: pemTitle },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (pathname === '/v1/state') {
        return new Response(JSON.stringify({
          chat: {
            threads: [{ id: 'th-1', title: '작업 010-1111-2222 password=ThreadSecret!', status: 'running' }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    },
  })

  const guide = await server.callTool('egdesk', {})
  assert.equal(guide.isError, undefined)
  const rawText = guide.content[0].text
  assert.doesNotMatch(rawText, /TopSecretPass99/)
  assert.doesNotMatch(rawText, /my_secret_key_12345/)
  assert.doesNotMatch(rawText, /BoardPass123/)
  assert.doesNotMatch(rawText, /ThreadSecret/)
  assert.doesNotMatch(rawText, /MIIEpAIBAAKCAQEA1234567890/)
  assert.doesNotMatch(rawText, /BEGIN RSA PRIVATE KEY/)
  assert.doesNotMatch(rawText, /900101-1234567/)
  assert.doesNotMatch(rawText, /010-9876-5432/)
  assert.doesNotMatch(rawText, /010-1111-2222/)
  assert.doesNotMatch(rawText, /4111-2222-3333-4444/)
  assert.doesNotMatch(rawText, /alice@example\.com/)
  assert.match(rawText, /\[redacted\]/)
})

test('P5S-4: guidance applies read-only card masking policy (never exposes login/private card title or host, including card-auth-1 Google Login)', async () => {
  const server = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname
      if (pathname === '/v1/desk/inspect') {
        return new Response(JSON.stringify({
          ok: true,
          live: true,
          board: { id: 'board-p5', title: 'P5 Masking Board' },
          selectedCardIds: ['card-auth-1', 'card-priv-1', 'card-public-1'],
          cards: [
            // Even when inspect reports title/host for auth/private cards, masking must wipe them
            { id: 'card-auth-1', kind: 'browser', title: 'Google Login', host: 'accounts.google.com', selected: true },
            { id: 'card-priv-1', kind: 'browser', title: 'Private Tab Secret', host: 'example.org', selected: true },
            { id: 'card-local-1', kind: 'browser', title: 'Local Admin Console', host: '127.0.0.1:8080' },
            { id: 'card-public-1', kind: 'browser', title: 'Public Spec', host: 'example.org', selected: true },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (pathname === '/v1/desk/current') {
        return new Response(JSON.stringify({
          generation: 1,
          state: {
            activeBoardId: 'board-p5',
            cards: [
              {
                id: 'card-auth-1',
                type: 'browser',
                title: 'Google Login',
                runtimeState: { uri: 'https://accounts.google.com/signin', visibleText: ['NEVER_EXPOSE'] },
              },
              {
                id: 'card-priv-1',
                type: 'browser',
                title: 'Private Tab Secret',
                privateBrowsing: true,
                runtimeState: { uri: 'https://example.org/private' },
              },
              {
                id: 'card-priv-oa',
                type: 'browser',
                title: 'OriginAttr Private',
                originAttributes: { privateBrowsingId: 1 },
                runtimeState: { uri: 'https://example.org/oa' },
              },
              {
                id: 'card-excl-1',
                type: 'memo',
                title: 'User Excluded Memo',
                userExcluded: true,
              },
              {
                id: 'card-public-1',
                type: 'browser',
                title: 'Public Spec',
                runtimeState: { uri: 'https://example.org/spec' },
              },
            ],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    },
  })

  const guide = await server.callTool('egdesk', {})
  assert.equal(guide.isError, undefined)
  const rawText = guide.content[0].text
  const body = JSON.parse(rawText)

  // None of the sensitive titles or hosts may appear anywhere in the guidance response
  assert.doesNotMatch(rawText, /Google Login/)
  assert.doesNotMatch(rawText, /accounts\.google\.com/)
  assert.doesNotMatch(rawText, /Private Tab Secret/)
  assert.doesNotMatch(rawText, /OriginAttr Private/)
  assert.doesNotMatch(rawText, /Local Admin Console/)
  assert.doesNotMatch(rawText, /127\.0\.0\.1:8080/)
  assert.doesNotMatch(rawText, /User Excluded Memo/)
  assert.doesNotMatch(rawText, /NEVER_EXPOSE/)

  for (const maskedId of ['card-auth-1', 'card-priv-1', 'card-priv-oa', 'card-local-1', 'card-excl-1']) {
    const card = body.context.visibleCards.find(c => c.cardId === maskedId)
    assert.ok(card, `${maskedId} should still be listed as opaque`)
    assert.equal(card.opaque, true)
    assert.equal(card.title, '')
    assert.equal(Object.hasOwn(card, 'host'), false)
  }

  // Selected cards also mask opaque card titles
  const selAuth = body.context.selectedCards.find(c => c.cardId === 'card-auth-1')
  assert.equal(selAuth?.title, '')
  assert.equal(selAuth?.opaque, true)
  const selPriv = body.context.selectedCards.find(c => c.cardId === 'card-priv-1')
  assert.equal(selPriv?.title, '')
  assert.equal(selPriv?.opaque, true)

  // Ordinary public card remains visible with title & public host
  const pubCard = body.context.visibleCards.find(c => c.cardId === 'card-public-1')
  assert.equal(pubCard?.title, 'Public Spec')
  assert.equal(pubCard?.host, 'example.org')
  assert.equal(pubCard?.opaque, undefined)
})

test('P5S-5: bridge response body size cap cancels oversized streams and enforces 4 MiB default limit', async () => {
  assert.equal(EGDESK_MCP_MAX_RESPONSE_BYTES, 4 * 1024 * 1024)

  // 1) Custom small cap cancels streaming body early without reading all chunks
  let chunksPulled = 0
  let streamCancelled = false
  const serverSmall = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    maxResponseBytes: 1024,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname
      if (pathname === '/v1/desk/current') {
        const stream = new ReadableStream({
          pull(controller) {
            chunksPulled++
            if (chunksPulled > 20) {
              controller.close()
              return
            }
            controller.enqueue(new Uint8Array(512).fill(65))
          },
          cancel() {
            streamCancelled = true
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (pathname === '/v1/desk/inspect') {
        return new Response(JSON.stringify({ ok: true, board: { id: 'b1', title: 'OK' }, cards: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    },
  })

  const guide = await serverSmall.callTool('egdesk', {})
  assert.equal(guide.isError, undefined)
  assert.equal(streamCancelled, true, 'Oversized response stream must be cancelled')
  assert.ok(chunksPulled <= 4, `Expected early abort after >1024 bytes, pulled ${chunksPulled} chunks`)
  const guideBody = JSON.parse(guide.content[0].text)
  assert.equal(guideBody.context.reachable, true)
  assert.equal(guideBody.context.board.id, 'b1')

  // 2) Default 4 MiB cap rejects oversized >4 MiB payload on card snapshot refresh
  const oversizedPayload = `{"ok":true,"pad":"${'x'.repeat(EGDESK_MCP_MAX_RESPONSE_BYTES + 128)}"}`
  const serverDefault = createEgdeskMcpServer({
    port: FAKE_BRIDGE_PORT,
    fetchImpl: async () => new Response(oversizedPayload, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  })
  const guideDef = await serverDefault.callTool('egdesk', {})
  const tokenDef = JSON.parse(guideDef.content[0].text).sessionToken
  const listOversized = await serverDefault.callTool('egdesk', {
    action: 'egdesk_list_cards',
    args: {},
    sessionToken: tokenDef,
  })
  assert.equal(listOversized.isError, true)
  assert.equal(JSON.parse(listOversized.content[0].text).error.code, 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE')
})

test('P5S-6: bridge calls match existing local helper headers (no forged Origin/Sec-Fetch-Site) and pass guardBridgeRequest', async () => {
  const observedHeaders = []
  const guardResults = []

  let boundPort = 0
  const server = createServer((req, res) => {
    observedHeaders.push({
      pathname: new URL(req.url, `http://127.0.0.1:${boundPort}`).pathname,
      origin: req.headers.origin,
      secFetchSite: req.headers['sec-fetch-site'],
    })
    const allowed = guardBridgeRequest(req, boundPort)
    guardResults.push(allowed)
    if (!allowed) {
      sendJson(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED' })
      return
    }
    sendJson(res, 200, { ok: true, board: { id: 'b-hdr', title: 'Header Check' }, cards: [] })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  boundPort = server.address().port

  try {
    const mcpServer = createEgdeskMcpServer({ port: boundPort })
    const guide = await mcpServer.callTool('egdesk', {})
    assert.equal(guide.isError, undefined)
    assert.equal(observedHeaders.length, 7)
    for (const h of observedHeaders) {
      assert.equal(h.origin, undefined, `${h.pathname} must not forge Origin header`)
      assert.equal(h.secFetchSite, undefined, `${h.pathname} must not forge Sec-Fetch-Site header`)
    }
    assert.ok(guardResults.every(Boolean), 'guardBridgeRequest must accept all local helper requests')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
