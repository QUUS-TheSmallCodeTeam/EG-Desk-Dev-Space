import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import {
  createDeskToolsHttpHandler,
  validateDeskArrangePayload,
  validateDeskConnectPayload,
  validateDeskAnnotatePayload,
} from './egdesk-desk-tools-http.mjs'
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from './egdesk-desk-mcp-core.mjs'

async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(data)
}

test('Desk HTTP validators enforce Anti-Text-Dump and No-Decorative-Arrow contracts', () => {
  // No decorative unlabeled arrow
  const noLabel = validateDeskConnectPayload({ from: 'card-a', to: 'card-b', label: '' })
  assert.equal(noLabel.ok, false)
  assert.equal(noLabel.reason, 'decorative-arrow-blocked')

  // Rejects self-loop
  assert.equal(validateDeskConnectPayload({ from: 'card-a', to: 'card-a', label: '순환' }).ok, false)

  // Accepts concise semantic connector
  const okConn = validateDeskConnectPayload({ from: 'card-a', to: 'card-b', label: '정산 근거', state: 'active' })
  assert.equal(okConn.ok, true)
  assert.equal(okConn.payload.label, '정산 근거')

  // Rejects legacy hero text dump
  const hero = validateDeskAnnotatePayload({ kind: 'widget', spec: { widgetType: 'hero', title: '보고' } })
  assert.equal(hero.ok, false)
  assert.equal(hero.reason, 'invalid-widget-type')

  // Rejects long prose paragraph on memo or widget
  const wall = validateDeskAnnotatePayload({ kind: 'memo', text: '긴 보고서 문단입니다. '.repeat(35) })
  assert.equal(wall.ok, false)
  assert.equal(wall.reason, 'anti-text-dump')

  // Accepts valid compare widget
  const okWgt = validateDeskAnnotatePayload({
    kind: 'widget',
    spec: {
      widgetType: 'compare',
      title: '옵션 비교',
      left: { heading: '안 A', points: ['빠름'] },
      right: { heading: '안 B', points: ['안전'] },
    },
  })
  assert.equal(okWgt.ok, true)
  assert.equal(okWgt.payload.spec.widgetType, 'compare')
})

test('Desk HTTP handler + MCP server: full live RPC round-trip across all 7 desk_* tools and offline/timeout safety', async () => {
  let online = true
  const broadcasted = []
  let respondUrl = ''

  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => (online ? 1 : 0),
    getOfflineContext: () => ({ cards: [{ id: 'offline-c1', kind: 'browser' }] }),
    rpcTimeoutMs: 250,
    broadcast(event) {
      broadcasted.push(event)
      if (event.op === 'inspect' || event.op === 'arrange' || event.op === 'connect' || event.op === 'annotate' || event.op === 'choreograph' || event.op === 'audit_visual') {
        if (event.payload?.undoGroupId === 'force-timeout') return
        setImmediate(() => {
          void fetch(`${respondUrl}/v1/desk/respond`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requestId: event.requestId,
              ok: true,
              result: event.op === 'inspect'
                ? { camera: { pan: { x: 0, y: 0 }, zoom: 1 }, cards: [{ id: 'card-1', kind: 'file', title: '정산.xlsx' }], frames: [], connectors: [] }
                : event.op === 'choreograph'
                  ? { storyline: event.payload, cameraMoved: false, entryChipLabel: `[${event.payload.title} · 흐름 따라가기 ▶]` }
                  : event.op === 'audit_visual'
                    ? { auditedCardIds: [event.payload?.cardId || 'card-1'], geometryAudit: { ok: true, defectCount: 0, defects: [], elements: [{ id: 'E1', role: 'heading', text: '정산 요약' }] } }
                    : { undoGroupId: event.payload.undoGroupId, op: event.op, createdId: 'wgt-99' },
            }),
          })
        })
      }
    },
  })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/v1/resource-utilization') {
      sendJson(res, 200, { ok: true, posture: 'steady', paidCreditHarvest: false })
      return
    }
    if (await handler(req, res, url)) return
    sendJson(res, 404, { ok: false, error: 'Not found' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  respondUrl = `http://127.0.0.1:${port}`

  try {
    const mcp = createDeskMcpServer({ baseUrl: respondUrl })

    // 1) MCP initialize & tools/list expose exact 7 desk_* tools
    const init = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    assert.equal(init.result.serverInfo.name, 'egdesk-desk')

    const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    assert.equal(list.result.tools.length, 7)
    assert.deepEqual(
      list.result.tools.map(t => t.name),
      ['desk_inspect', 'desk_arrange', 'desk_connect', 'desk_annotate', 'desk_choreograph', 'desk_resource_posture', 'desk_audit_visual']
    )
    assert.equal(DESK_MCP_TOOLS.length, 7)
    // Nothing holds paid credit back, so an Agent is not told that something does.
    assert.doesNotMatch(JSON.stringify(list.result.tools), /보호/)

    // 2) desk_inspect live RPC
    const inspectRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'desk_inspect', arguments: {} } })
    const inspectBody = JSON.parse(inspectRes.result.content[0].text)
    assert.equal(inspectBody.live, true)
    assert.equal(inspectBody.cards[0].id, 'card-1')

    // 3) desk_arrange -> undoGroupId echoed
    const arrangeRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'desk_arrange', arguments: { undoGroupId: 'ugrp-42', placements: [{ cardId: 'card-1', x: 200, y: 120 }] } },
    })
    assert.equal(arrangeRes.result.isError, undefined)
    assert.equal(JSON.parse(arrangeRes.result.content[0].text).undoGroupId, 'ugrp-42')

    // 4) desk_connect blocks decorative arrow & accepts labeled connector
    const badConn = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'desk_connect', arguments: { from: 'card-1', to: 'card-2', label: '' } },
    })
    assert.equal(badConn.result.isError, true)
    assert.equal(JSON.parse(badConn.result.content[0].text).reason, 'decorative-arrow-blocked')

    const okConn = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'desk_connect', arguments: { from: 'card-1', to: 'card-2', label: '검토 근거', state: 'active', undoGroupId: 'ugrp-42' } },
    })
    assert.equal(okConn.result.isError, undefined)

    // 5) desk_annotate blocks prose dump & accepts compare widget
    const okAnnot = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'desk_annotate',
        arguments: {
          kind: 'widget',
          undoGroupId: 'ugrp-42',
          spec: { widgetType: 'approval', headline: '정산서 발송', targetLabel: '정산팀', previewLines: ['12월 정산'] },
        },
      },
    })
    assert.equal(okAnnot.result.isError, undefined)
    assert.equal(JSON.parse(okAnnot.result.content[0].text).createdId, 'wgt-99')

    // 6) desk_choreograph strictly returns cameraMoved: false
    const choreo = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'desk_choreograph',
        arguments: { title: '정산 흐름', steps: [{ targetId: 'card-1', zoom: 'micro', caption: '원본 확인' }] },
      },
    })
    const choreoBody = JSON.parse(choreo.result.content[0].text)
    assert.equal(choreoBody.cameraMoved, false)
    assert.match(choreoBody.entryChipLabel, /흐름 따라가기/)

    // 7) desk_resource_posture hits /v1/resource-utilization cleanly
    const posture = await mcp.handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'desk_resource_posture', arguments: {} } })
    assert.equal(JSON.parse(posture.result.content[0].text).paidCreditHarvest, false)

    // 7b) desk_audit_visual hits /v1/desk/visual-audit cleanly (Layer A only mode)
    const auditRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 90,
      method: 'tools/call',
      params: { name: 'desk_audit_visual', arguments: { cardId: 'card-1', runDecisionAudit: false } },
    })
    assert.equal(auditRes.result.isError, undefined)
    const auditBody = JSON.parse(auditRes.result.content[0].text)
    assert.equal(auditBody.ok, true)
    assert.deepEqual(auditBody.auditedCardIds, ['card-1'])
    assert.equal(auditBody.audit.status, 'layer_a_only')
    assert.equal(auditBody.audit.pass, true)

    // 8) RPC timeout returns clean 504
    const timeoutRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'desk_arrange', arguments: { undoGroupId: 'force-timeout', placements: [{ cardId: 'card-1', x: 10, y: 10 }] } },
    })
    assert.equal(timeoutRes.result.isError, true)
    assert.equal(JSON.parse(timeoutRes.result.content[0].text).code, 'DESK_RPC_TIMEOUT')

    // 9) Offline mode: inspect falls back gracefully; mutations return 503 DESK_SURFACE_OFFLINE
    online = false
    const offlineInspect = await mcp.handleMessage({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'desk_inspect', arguments: {} } })
    assert.equal(JSON.parse(offlineInspect.result.content[0].text).live, false)

    const offlineArrange = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'desk_arrange', arguments: { placements: [{ cardId: 'card-1', x: 10, y: 10 }] } },
    })
    assert.equal(offlineArrange.result.isError, true)
    assert.equal(JSON.parse(offlineArrange.result.content[0].text).code, 'DESK_SURFACE_OFFLINE')
    assert.equal(handler.pendingCount(), 0)
  } finally {
    handler.dispose()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('Desk HTTP security boundaries: route allowlist, internal guard, transport binding, offline PII/path redaction, disconnect fail-fast, and Anti-Text-Dump on openCards', async () => {
  // P1-5: Anti-Text-Dump enforced on arrange.openCards[].text and geometry clamped
  const longMemo = '긴 문단 텍스트입니다. '.repeat(35)
  const badOpen = validateDeskArrangePayload({ openCards: [{ kind: 'memo', text: longMemo }] })
  assert.equal(badOpen.ok, false)
  assert.equal(badOpen.reason, 'anti-text-dump')

  const clamped = validateDeskAnnotatePayload({
    kind: 'widget',
    spec: { widgetType: 'chart', items: [{ label: 'A', value: 10 }] },
    geometry: { x: 999999, y: -999999, width: 'not-a-number', height: 5 },
  })
  assert.equal(clamped.ok, true)
  assert.equal(clamped.payload.geometry.x, 20000)
  assert.equal(clamped.payload.geometry.y, -20000)
  assert.equal(clamped.payload.geometry.height, 100)
  assert.equal('width' in clamped.payload.geometry, false)

  // P2-3: null / '' / false / [] must NOT coerce to 0 in geometry validation
  const nullHighlight = validateDeskAnnotatePayload({ kind: 'highlight', geometry: { x: null, y: '' } })
  assert.equal(nullHighlight.ok, false)
  const boolPlace = validateDeskArrangePayload({ placements: [{ cardId: 'c1', x: false, y: [] }] })
  assert.equal(boolPlace.ok, false)

  // P0-1: Non-tool /v1/desk/* persistence routes fall through (return false) even when disabled
  const disabledHandler = createDeskToolsHttpHandler({
    enabled: () => false,
    send: (res, status, data) => { res.status = status; res.data = data },
    readBody: async () => ({}),
  })
  const fakeRes = {}
  assert.equal(await disabledHandler({ method: 'GET' }, fakeRes, new URL('http://127.0.0.1:39218/v1/desk/current')), false)
  assert.equal(await disabledHandler({ method: 'POST' }, fakeRes, new URL('http://127.0.0.1:39218/v1/desk/restore')), false)
  assert.equal(await disabledHandler({ method: 'GET' }, fakeRes, new URL('http://127.0.0.1:39218/v1/desk/inspect')), true)
  assert.equal(fakeRes.status, 404)

  // P0-2 + P1-1: Internal guard, 405 Method Not Allowed, offline PII/path redaction, transportId verification, status clamping, and disconnect fail-fast
  let allowGuard = true
  let lastEvent = null
  const secretTok = 'sk-' + 'TestSecretValue1234567890'
  const fakeLocalPath = '/Users/' + 'alice/private/q4-budget.xlsx'
  const fakeEmail = ['ops', 'example.com'].join('@')
  const responses = []
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    port: 39218,
    guard: () => allowGuard,
    send: (res, status, data) => { res.status = status; res.data = data; responses.push({ status, data }) },
    readBody: async (req) => req._body || {},
    clientCount: () => 0,
    dispatchEvent: (ev) => { lastEvent = ev; return { ok: true, transportId: 'trans-win-1' } },
    getOfflineContext: () => ({
      cards: [{ id: 'c1', title: `token=${secretTok} path=${fakeLocalPath} mail=${fakeEmail}` }],
    }),
    rpcTimeoutMs: 5000,
  })

  // Internal guard blocks non-loopback caller with 403
  allowGuard = false
  const rGuard = {}
  assert.equal(await handler({ method: 'GET' }, rGuard, new URL('http://127.0.0.1:39218/v1/desk/inspect')), true)
  assert.equal(rGuard.status, 403)
  allowGuard = true

  // Wrong HTTP method returns 405
  const rMethod = {}
  assert.equal(await handler({ method: 'POST' }, rMethod, new URL('http://127.0.0.1:39218/v1/desk/inspect')), true)
  assert.equal(rMethod.status, 405)

  // Offline inspect redacts secrets, emails, and local paths
  const rOffline = {}
  await handler({ method: 'GET' }, rOffline, new URL('http://127.0.0.1:39218/v1/desk/inspect'))
  assert.equal(rOffline.status, 200)
  assert.equal(rOffline.data.live, false)
  const offlineTitle = rOffline.data.cards[0].title
  assert.equal(offlineTitle.includes(secretTok), false)
  assert.equal(offlineTitle.includes('alice'), false)
  assert.equal(offlineTitle.includes(fakeEmail), false)

  // Transport binding + spoofed respond rejection + status clamp + result clobber protection + disconnect fail-fast
  const onlineHandler = createDeskToolsHttpHandler({
    enabled: () => true,
    port: 39218,
    guard: () => true,
    send: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => req._body || {},
    clientCount: () => 1,
    dispatchEvent: (ev) => { lastEvent = ev; return { ok: true, transportId: 'trans-win-1' } },
    rpcTimeoutMs: 5000,
  })

  // Launch inspect RPC and verify spoofed transportId is rejected, then valid transportId cannot clobber ok/live
  const rInspect = {}
  const pInspect = onlineHandler({ method: 'GET' }, rInspect, new URL('http://127.0.0.1:39218/v1/desk/inspect'))
  assert.ok(lastEvent?.requestId)
  const rSpoof = {}
  await onlineHandler({
    method: 'POST',
    _body: { requestId: lastEvent.requestId, transportId: 'trans-evil', ok: true, result: { cards: [] } },
  }, rSpoof, new URL('http://127.0.0.1:39218/v1/desk/respond'))
  assert.equal(rSpoof.data.accepted, false)
  assert.equal(onlineHandler.pendingCount(), 1)

  const rValid = {}
  await onlineHandler({
    method: 'POST',
    _body: { requestId: lastEvent.requestId, transportId: 'trans-win-1', ok: true, result: { ok: false, live: false, cards: [{ id: 'c1' }] } },
  }, rValid, new URL('http://127.0.0.1:39218/v1/desk/respond'))
  assert.equal(rValid.data.accepted, true)
  await pInspect
  assert.equal(rInspect.status, 200)
  assert.equal(rInspect.data.ok, true)
  assert.equal(rInspect.data.live, true)

  // Invalid error status 99999 clamped to 400 (no ERR_HTTP_INVALID_STATUS_CODE crash)
  const rErr = {}
  const pErr = onlineHandler({
    method: 'POST',
    _body: { placements: [{ cardId: 'c1', x: 10, y: 10 }] },
  }, rErr, new URL('http://127.0.0.1:39218/v1/desk/arrange'))
  await new Promise((r) => setImmediate(r))
  await onlineHandler({
    method: 'POST',
    _body: { requestId: lastEvent.requestId, transportId: 'trans-win-1', ok: false, status: 99999, error: 'boom' },
  }, {}, new URL('http://127.0.0.1:39218/v1/desk/respond'))
  await pErr
  assert.equal(rErr.status, 400)

  // Surface disconnect fails pending RPC immediately with 503 DESK_SURFACE_DISCONNECTED
  const rDisc = {}
  const pDisc = onlineHandler({
    method: 'POST',
    _body: { placements: [{ cardId: 'c1', x: 10, y: 10 }] },
  }, rDisc, new URL('http://127.0.0.1:39218/v1/desk/arrange'))
  await new Promise((r) => setImmediate(r))
  assert.equal(onlineHandler.onClientClose('trans-win-1'), 1)
  await pDisc
  assert.equal(rDisc.status, 503)
  assert.equal(rDisc.data.code, 'DESK_SURFACE_DISCONNECTED')
  onlineHandler.dispose()
})
