// 임시 이름 (HELPERERR): helper/egdesk-error-text.mjs 공유 규칙과
// 수정된 helper/ 모듈들의 오류 문자열화(객체·빈 값·Error·문자열·음성 대조) 단위 시험.
import assert from 'node:assert/strict'
import test from 'node:test'
import { extractErrorCode, extractErrorText } from './egdesk-error-text.mjs'
import {
  extractErrorCode as overlayExtractErrorCode,
  extractErrorText as overlayExtractErrorText,
} from '../overlay/resources/EGDeskErrorText.sys.mjs'
import { publicError } from './codex-chat-values.mjs'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'
import { createBriefMcpServer } from './egdesk-brief-mcp-core.mjs'
import { createDeskMcpServer } from './egdesk-desk-mcp-core.mjs'
import { createAntigravitySingleToolRpcWrapper } from './egdesk-engine-single-mcp.mjs'
import { callToolResultFromResponse } from './egdesk-claude-mcp.mjs'
import { classifyAntigravityError } from './antigravity-acp-translate.mjs'
import { classifyControlMessage } from './claude-engine-permissions.mjs'
import { AppServerRpc } from './codex-app-server-rpc.mjs'
import { createDeskToolsHttpHandler } from './egdesk-desk-tools-http.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createEGDeskFileHttpAdapter } from './egdesk-file-http.mjs'
import { createHostControlHttpHandler } from './egdesk-host-control.mjs'
import { createTerminalHttpHandler } from './terminal-http.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function mockRes() {
  let status = 0
  let body = ''
  const headers = {}
  return {
    destroyed: false,
    writableEnded: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v },
    writeHead(code, h = {}) { status = code; for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v },
    end(chunk = '') { body += String(chunk); this.writableEnded = true },
    json() { return JSON.parse(body) },
    get status() { return status },
    get raw() { return body },
  }
}

test('extractErrorText and extractErrorCode match overlay/resources/EGDeskErrorText.sys.mjs across all input shapes', () => {
  const errWithCode = Object.assign(new Error(''), { code: 'E_CONN' })
  const errIgnored = Object.assign(new Error(''), { code: 'FILE_REQUEST_FAILED' })
  const errObjObj = Object.assign(new Error('[object Object]'), { code: 'E_FALLBACK' })
  const cases = [
    ['  hello error  ', null, 'hello error'],
    ['', null, ''],
    ['   \t\n  ', null, ''],
    ['[object Object]', null, ''],
    ['  [object Object]  ', null, ''],
    [new Error('normal error'), null, 'normal error'],
    [new Error('   '), null, ''],
    [new Error('[object Object]'), null, ''],
    [errWithCode, null, 'E_CONN'],
    [errObjObj, null, 'E_FALLBACK'],
    [errIgnored, { ignoreErrorCodes: ['FILE_REQUEST_FAILED'] }, ''],
    [{ code: 'FILE_REQUEST_FAILED' }, { ignoreErrorCodes: ['FILE_REQUEST_FAILED'] }, 'FILE_REQUEST_FAILED'],
    [{ code: 'E_CODE', message: 'real message' }, null, 'real message'],
    [{ code: 'E_CODE', message: '' }, null, 'E_CODE'],
    [{ code: 'E_CODE', message: '   ' }, null, 'E_CODE'],
    [{ code: 'E_CODE', message: '[object Object]' }, null, 'E_CODE'],
    [{ code: 'E_CODE', message: { nested: 1 } }, null, 'E_CODE'],
    [{ code: 'E_CODE' }, null, 'E_CODE'],
    [{ code: 404 }, null, ''],
    [{ message: 123, code: '  [object Object]  ' }, null, ''],
    [{}, null, ''],
    [null, null, ''],
    [undefined, null, ''],
    [42, null, ''],
    [42, { coercePrimitive: true }, '42'],
    [null, { coercePrimitive: true }, ''],
    [undefined, { coercePrimitive: true }, ''],
  ]
  for (const [input, opts, expected] of cases) {
    assert.equal(extractErrorText(input, opts), expected)
    assert.equal(extractErrorText(input, opts), overlayExtractErrorText(input, opts))
  }

  const packets = [
    [{ code: 'TOP_CODE', error: { code: 'INNER' } }, 'TOP_CODE'],
    [{ code: '  ', error: { code: 'INNER' } }, 'INNER'],
    [{ code: '[object Object]', error: { code: 'INNER' } }, 'INNER'],
    [{ error: { code: '[object Object]' } }, ''],
    [{ error: 'plain' }, ''],
    [null, ''],
  ]
  for (const [pkt, expected] of packets) {
    assert.equal(extractErrorCode(pkt), expected)
    assert.equal(extractErrorCode(pkt), overlayExtractErrorCode(pkt))
  }
})

test('publicError extracts object message/code, filters [object Object]/empty, and preserves normal text + redaction (negative control)', () => {
  assert.equal(publicError({ code: 'E_REMOTE', message: 'Quota exceeded' }, 'TURN_ERROR').message, 'Quota exceeded')
  assert.equal(publicError({ code: 'E_REMOTE' }, 'TURN_ERROR').message, 'E_REMOTE')
  assert.equal(publicError({ message: '[object Object]', code: 'E_REMOTE' }, 'TURN_ERROR').message, 'E_REMOTE')
  assert.equal(publicError({ message: '[object Object]' }, 'TURN_ERROR').message, 'Codex request failed')
  assert.equal(publicError({}, 'TURN_ERROR').message, 'Codex request failed')
  assert.equal(publicError('   ', 'TURN_ERROR').message, 'Codex request failed')
  assert.equal(publicError(null, 'TURN_ERROR').message, 'Codex request failed')
  // Negative control: normal Error and string keep exact content, secret still redacted
  assert.equal(publicError(new Error('Normal bridge error'), 'CHAT_ERROR').message, 'Normal bridge error')
  assert.equal(publicError('Plain message', 'CHAT_ERROR').message, 'Plain message')
  const redacted = publicError(new Error('failed with Bearer sk-secret123456'), 'CHAT_ERROR')
  assert.equal(redacted.message.includes('sk-secret123456'), false)
  assert.deepEqual(Object.keys(redacted), ['code', 'origin', 'message', 'kind'])
})

test('egdesk-mcp-core and egdesk-brief-mcp-core unwrap object data.error from bridge HTTP responses', async () => {
  const cases = [
    [{ error: { code: 'E_BRIDGE_OBJ', message: 'Board missing' } }, 'E_BRIDGE_OBJ', 'Board missing'],
    [{ error: { code: 'E_ONLY_CODE' } }, 'E_ONLY_CODE', 'E_ONLY_CODE'],
    [{ error: { message: '[object Object]' } }, 'HTTP_404', 'EG-Desk bridge returned HTTP 404'],
    [{ error: {} }, 'HTTP_404', 'EG-Desk bridge returned HTTP 404'],
    [{ code: 'E_STR', error: 'Plain bridge error' }, 'E_STR', 'Plain bridge error'], // negative control
  ]
  for (const [body, expectedCode, expectedMessage] of cases) {
    const fakeFetch = async () => ({
      ok: false,
      status: 404,
      text: async () => JSON.stringify(body),
      body: null,
    })
    const briefServer = createBriefMcpServer({ baseUrl: 'http://127.0.0.1:39218', fetchImpl: fakeFetch })
    const reply = await briefServer.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'egdesk_brief_list', arguments: {} },
    })
    assert.equal(reply.result.isError, true)
    const parsed = JSON.parse(reply.result.content[0].text)
    assert.equal(parsed.ok, false)
    assert.equal(parsed.error.code, expectedCode)
    assert.equal(parsed.error.message, expectedMessage)
    assert.equal(reply.result.content[0].text.includes('[object Object]'), false)
  }

  // egdesk-mcp-core: in-process cardServer.handleRpc returning object error
  const mcpObjReply = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    cardServer: {
      handleRpc: async () => ({ error: { code: 'CARD_REJECTED', message: '[object Object]' } }),
    },
  })
  const initReply = await mcpObjReply.handleMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} },
  })
  const token = JSON.parse(initReply.result.content[0].text).sessionToken
  const cardRes = await mcpObjReply.handleMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: token } },
  })
  const cardParsed = JSON.parse(cardRes.result.content[0].text)
  assert.equal(cardParsed.error.code, 'INVALID_ARGS')
  assert.equal(cardParsed.error.message, 'CARD_REJECTED')
  assert.equal(cardRes.result.content[0].text.includes('[object Object]'), false)

  // egdesk-mcp-core: externalCardForwarder fetch rejecting with empty object
  const mcpRejectObj = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    env: { EGDESK_CARD_MCP_URL: 'http://127.0.0.1:49999/mcp', EGDESK_CARD_MCP_NONCE: 'nonce-test' },
    fetchImpl: async url => {
      if (String(url).includes(':49999/mcp')) throw {}
      return { ok: true, status: 200, text: async () => '{}' }
    },
  })
  const init2 = await mcpRejectObj.handleMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} },
  })
  const token2 = JSON.parse(init2.result.content[0].text).sessionToken
  const rejRes = await mcpRejectObj.handleMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: token2 } },
  })
  const rejParsed = JSON.parse(rejRes.result.content[0].text)
  assert.equal(rejParsed.error.code, 'EGDESK_CARD_MCP_UNREACHABLE')
  assert.equal(rejParsed.error.message, 'Failed to reach card MCP server')
})

test('egdesk-desk-mcp-core and egdesk-engine-single-mcp handle object/empty/Error/string rejections cleanly', async () => {
  for (const [thrown, expected] of [
    [{ code: 'ECONNREFUSED' }, 'ECONNREFUSED'],
    [{}, 'Bridge connection failed'],
    [new Error('[object Object]'), 'Bridge connection failed'],
    ['raw disconnect', 'raw disconnect'],
    [new Error('connect failed'), 'connect failed'], // negative control
  ]) {
    const desk = createDeskMcpServer({
      baseUrl: 'http://127.0.0.1:39218',
      fetchImpl: async () => { throw thrown },
    })
    const res = await desk.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'desk_inspect', arguments: {} },
    })
    assert.equal(res.result.isError, true)
    const parsed = JSON.parse(res.result.content[0].text)
    assert.equal(parsed.ok, false)
    assert.equal(parsed.error, expected)
    assert.equal(res.result.content[0].text.includes('[object Object]'), false)
  }

  // egdesk-engine-single-mcp: innerHandleRpc returning object/empty error
  const single = createAntigravitySingleToolRpcWrapper({
    port: 39218,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }),
  })
  const innerHandleRpc = async req => {
    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'egdesk_list_cards', description: 'List cards', inputSchema: { type: 'object', properties: {} } }] } }
    }
    return { jsonrpc: '2.0', id: req.id, error: { code: 'INNER_CODE', message: '   ' } }
  }
  const sInit = await single.rpcWrapper(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    {},
    'nonce-1',
    innerHandleRpc,
  )
  const sTok = JSON.parse(sInit.result.content[0].text).sessionToken
  const sCall = await single.rpcWrapper(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: sTok } } },
    {},
    'nonce-1',
    innerHandleRpc,
  )
  const sParsed = JSON.parse(sCall.result.content[0].text)
  assert.equal(sParsed.error.code, 'INVALID_ARGS')
  assert.equal(sParsed.error.message, 'INNER_CODE')
})

test('egdesk-claude-mcp, antigravity-acp-translate, claude-engine-permissions, and codex-app-server-rpc sanitize object errors', async () => {
  // egdesk-claude-mcp
  for (const [err, expected] of [
    [{ code: 'E_DENIED' }, 'E_DENIED'],
    [{ message: '[object Object]' }, 'EG-Desk refused the tool call'],
    [{}, 'EG-Desk refused the tool call'],
    ['plain refusal', 'plain refusal'],
    [new Error('Tool blocked'), 'Tool blocked'], // negative control
  ]) {
    const out = callToolResultFromResponse(null, err)
    assert.equal(out.isError, true)
    const parsed = JSON.parse(out.content[0].text)
    assert.equal(parsed.error.code, 'EGDESK_TOOL_REFUSED')
    assert.equal(parsed.error.message, expected)
  }

  // antigravity-acp-translate
  assert.equal(classifyAntigravityError({ message: '[object Object]' }).message, 'Antigravity 요청을 처리하지 못했습니다.')
  assert.equal(classifyAntigravityError({ message: '   ' }).message, 'Antigravity 요청을 처리하지 못했습니다.')
  assert.equal(classifyAntigravityError({}).message, 'Antigravity 요청을 처리하지 못했습니다.')
  assert.equal(classifyAntigravityError({ code: 'CUSTOM_FAIL' }).message, 'CUSTOM_FAIL')
  assert.equal(classifyAntigravityError({ message: 'Normal failure' }).message, 'Normal failure') // negative control

  // claude-engine-permissions
  assert.equal(
    classifyControlMessage({ type: 'control_response', response: { subtype: 'error', request_id: 'r1', error: { code: 'E_CTL', message: 'Denied by CLI' } } }).error,
    'Denied by CLI',
  )
  assert.equal(
    classifyControlMessage({ type: 'control_response', response: { subtype: 'error', request_id: 'r2', error: '[object Object]' } }).error,
    'error',
  )
  assert.equal(
    classifyControlMessage({ type: 'control_response', response: { subtype: 'error', request_id: 'r3', error: {} } }).error,
    'error',
  )
  assert.equal(
    classifyControlMessage({ type: 'control_response', response: { subtype: 'error', request_id: 'r4', error: 'normal cli err' } }).error,
    'normal cli err',
  ) // negative control

  // codex-app-server-rpc
  for (const [rpcErr, expectedMsg] of [
    [{ code: 'E_RPC_ONLY' }, 'E_RPC_ONLY'],
    [{ code: -32000, message: { nested: 1 } }, 'Codex request failed'],
    [{ code: -32000, message: '[object Object]' }, 'Codex request failed'],
    ['string rpc error', 'string rpc error'],
    [{ code: -32600, message: 'Invalid params' }, 'Invalid params'], // negative control
  ]) {
    let sentId = null
    const rpc = new AppServerRpc({ send: raw => { sentId = JSON.parse(raw).id } })
    const p = rpc.request('test/method', {}, true)
    rpc.receive(JSON.stringify({ id: sentId, error: rpcErr }))
    await assert.rejects(p, err => err instanceof Error && err.message === expectedMsg && !err.message.includes('[object Object]'))
  }
})

test('HTTP route handlers (brief, desk-tools, file, host-control, terminal) and recording timeline preserve response shape and never emit [object Object] or empty error', async () => {
  // egdesk-file-http: dispatch catches known object/blank/[object Object] error from store
  const fileTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-errtext-file-'))
  try {
    for (const [thrown, expectedStatus, expectedError] of [
      [{ httpStatus: 400, code: 'BAD_FILE', message: { nested: 1 } }, 400, 'BAD_FILE'],
      [{ httpStatus: 400, code: 'BAD_FILE', message: '[object Object]' }, 400, 'BAD_FILE'],
      [{ httpStatus: 400, message: '   ' }, 400, 'The file operation could not be completed'],
      [{ httpStatus: 404, code: 'NOT_FOUND', message: 'No such file' }, 404, 'No such file'], // negative control
    ]) {
      const fileHttp = createEGDeskFileHttpAdapter({
        draftDirectory: fileTmp,
        projectDirectory: fileTmp,
        storeForOwner: () => { throw thrown },
      })
      const res = await fileHttp.dispatch({ method: 'POST', pathname: '/v1/files/list', body: {}, ownerScope: 'egdesk-local' })
      assert.equal(res.status, expectedStatus)
      assert.equal(res.body.ok, false)
      assert.equal(res.body.error, expectedError)
      assert.equal(JSON.stringify(res.body).includes('[object Object]'), false)
    }
  } finally {
    fs.rmSync(fileTmp, { recursive: true, force: true })
  }

  // egdesk-recording-timeline: agent event with object/[object Object]/normal error
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-errtext-tl-'))
  try {
    const tl = createRecordingTimelineService({
      env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' },
    })
    const recId = 'rec-20261215010101-abcdef'
    await tl.onRecordingEvent({ type: 'recording', state: 'started', id: recId, dir: tmpDir, startedAtMs: 1_700_000_000_000 })
    tl.onChatEvent({ type: 'chat.event', event: 'tool.failed', details: { activity: { id: 'a1', kind: 'tool', status: 'failed', error: { code: 'E_TOOL_OBJ' } } } })
    tl.onChatEvent({ type: 'chat.event', event: 'tool.failed', details: { activity: { id: 'a2', kind: 'tool', status: 'failed', error: {} } } })
    tl.onChatEvent({ type: 'chat.event', event: 'tool.failed', details: { activity: { id: 'a3', kind: 'tool', status: 'failed', error: { message: '[object Object]' } } } })
    tl.onChatEvent({ type: 'chat.event', event: 'tool.failed', details: { activity: { id: 'a4', kind: 'tool', status: 'failed', error: 'normal tool error' } } }) // negative control
    await tl.onRecordingEvent({ type: 'recording', state: 'stopped', id: recId, dir: tmpDir })
    const raw = fs.readFileSync(path.join(tmpDir, `${recId}.timeline.jsonl`), 'utf8')
    assert.equal(raw.includes('[object Object]'), false)
    const rows = raw.trim().split('\n').map(l => JSON.parse(l)).filter(r => r.source === 'agent')
    assert.equal(rows.find(r => r.data?.callId === 'a1')?.data?.error, 'E_TOOL_OBJ')
    assert.equal(rows.find(r => r.data?.callId === 'a2')?.data?.error, undefined)
    assert.equal(rows.find(r => r.data?.callId === 'a3')?.data?.error, undefined)
    assert.equal(rows.find(r => r.data?.callId === 'a4')?.data?.error, 'normal tool error')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // egdesk-brief-http: readBody rejects with object / [object Object] / normal Error
  for (const [thrown, expected] of [
    [{ httpStatus: 400, code: 'BAD_JSON', message: { detail: 1 } }, 'BAD_JSON'],
    [{ httpStatus: 400, message: '[object Object]' }, 'Invalid JSON body'],
    [Object.assign(new Error('Malformed JSON'), { httpStatus: 400 }), 'Malformed JSON'], // negative control
  ]) {
    const handler = createVisualBriefHttpHandler({
      store: { present() {} },
      port: 39218,
      readBody: async () => { throw thrown },
    })
    const res = mockRes()
    await handler(
      { method: 'POST', url: '/v1/brief/present', headers: { host: '127.0.0.1:39218' }, socket: { remoteAddress: '127.0.0.1' } },
      res,
      new URL('http://127.0.0.1:39218/v1/brief/present'),
    )
    assert.equal(res.status, 400)
    const json = res.json()
    assert.deepEqual(Object.keys(json).sort(), ['code', 'error', 'ok'])
    assert.equal(json.ok, false)
    assert.equal(json.error, expected)
    assert.equal(res.raw.includes('[object Object]'), false)
  }

  // egdesk-desk-tools-http: broadcast throw with empty object + /v1/desk/respond object body.error
  const deskHandler = createDeskToolsHttpHandler({
    guard: () => true,
    send: (res, status, data) => { res.writeHead(status); res.end(JSON.stringify(data)) },
    clientCount: () => 1,
    broadcast: () => { throw { message: '[object Object]' } },
  })
  const deskRes = mockRes()
  await deskHandler({ method: 'GET', headers: {} }, deskRes, new URL('http://127.0.0.1:39218/v1/desk/inspect'))
  assert.equal(deskRes.status, 200)
  assert.equal(deskRes.raw.includes('[object Object]'), false)

  // egdesk-host-control: control throws non-Error object with object message
  const hostHandler = createHostControlHttpHandler(
    { control: async () => { throw { httpStatus: 400, code: 'HOST_BAD', message: { x: 1 } } } },
    { port: 39218 },
  )
  const hostRes = mockRes()
  const fakeReq = {
    method: 'POST',
    url: '/host/control',
    headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"action":"pause"}') },
  }
  await hostHandler(fakeReq, hostRes, new URL('http://127.0.0.1:39218/host/control'))
  assert.equal(hostRes.status, 400)
  assert.deepEqual(hostRes.json(), { code: 'HOST_BAD', error: 'HOST_BAD' })

  // terminal-http: spawn throws object with blank message
  const termHandler = createTerminalHttpHandler({
    registry: { spawn: async () => { throw { httpStatus: 500, message: '   ' } } },
    factory: { create: async () => { throw { httpStatus: 500, message: '   ' } }, catalog: () => ({ shells: [] }) },
    port: 39218,
  })
  const termRes = mockRes()
  const termReq = {
    method: 'POST',
    url: '/terminal/spawn',
    headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{}') },
  }
  await termHandler(termReq, termRes, new URL('http://127.0.0.1:39218/terminal/spawn'))
  assert.equal(termRes.status, 500)
  assert.equal(termRes.json().error, 'Terminal operation failed')
  assert.equal(termRes.raw.includes('[object Object]'), false)
})
