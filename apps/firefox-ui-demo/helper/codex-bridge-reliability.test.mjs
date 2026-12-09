import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createChatHttpHandler, createComputerControlHttpHandler, guardBridgeRoute, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { BoundedSseClient } from './codex-bridge-sse.mjs'
import { handleDeskHttp } from './egdesk-desk-http.mjs'
import { handlePortableHttp } from './egdesk-portable-http.mjs'
import { createTerminalHttpHandler } from './terminal-http.mjs'

function mockResponse(overrides = {}) {
  const res = {
    status: null,
    headers: {},
    body: null,
    writeHeadCalls: 0,
    endCalls: 0,
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers = {}) {
      this.writeHeadCalls += 1
      this.status = status
      Object.assign(this.headers, headers)
    },
    end(chunk = '') {
      this.endCalls += 1
      this.body = chunk ? JSON.parse(String(chunk)) : null
    },
    ...overrides,
  }
  return res
}

test('sendJson writes JSON on live responses and safely no-ops on destroyed, ended, or already-sent responses', () => {
  const live = mockResponse()
  assert.equal(sendJson(live, 200, { ok: true }), true)
  assert.equal(live.status, 200)
  assert.deepEqual(live.body, { ok: true })
  assert.equal(live.writeHeadCalls, 1)

  for (const state of [{ destroyed: true }, { writableEnded: true }, { headersSent: true }]) {
    const res = mockResponse(state)
    assert.equal(sendJson(res, 500, { code: 'LATE' }), false)
    assert.equal(res.writeHeadCalls, 0)
    assert.equal(res.endCalls, 0)
  }
  assert.equal(sendJson(null, 500, { code: 'NONE' }), false)
})

test('guardBridgeRoute catches unexpected async rejections and responds with sanitized 500 without crashing', async () => {
  const res = mockResponse()
  const seen = []
  const result = await guardBridgeRoute(res, async () => {
    throw Object.assign(new Error('sensitive internal detail /tmp/secret.db'), { code: 'E_TEST_BOOM' })
  }, { onError: error => seen.push(error?.code) })

  assert.equal(result, false)
  assert.deepEqual(seen, ['E_TEST_BOOM'])
  assert.equal(res.status, 500)
  assert.deepEqual(res.body, {
    code: 'BRIDGE_INTERNAL_ERROR',
    error: 'Bridge request could not be completed',
  })

  // If client already disconnected mid-request, guardBridgeRoute stays quiet and never throws.
  const aborted = mockResponse({ destroyed: true })
  const abortedResult = await guardBridgeRoute(aborted, async () => {
    throw new Error('aborted socket')
  })
  assert.equal(abortedResult, false)
  assert.equal(aborted.writeHeadCalls, 0)

  // If onError itself throws, guardBridgeRoute still responds cleanly.
  const res2 = mockResponse()
  await guardBridgeRoute(res2, async () => { throw new Error('boom') }, { onError: () => { throw new Error('logger failed') } })
  assert.equal(res2.status, 500)
  assert.equal(res2.body.code, 'BRIDGE_INTERNAL_ERROR')
})

test('Desk, Portable, and Terminal HTTP handlers survive non-object throws without secondary TypeError', async () => {
  const trustedReq = (method, pathname) => ({
    method,
    url: pathname,
    headers: { host: '127.0.0.1:39218', origin: 'chrome://browser' },
    socket: { remoteAddress: '127.0.0.1' },
  })

  // Desk HTTP
  let deskReply = null
  const deskHandled = await handleDeskHttp(
    trustedReq('GET', '/v1/desk/current'),
    new URL('http://127.0.0.1:39218/v1/desk/current'),
    {
      port: 39218,
      store: { current() { throw null } },
      send: (status, data) => { deskReply = { status, data } },
    },
  )
  assert.equal(deskHandled, true)
  assert.equal(deskReply.status, 500)
  assert.equal(deskReply.data.code, 'DESK_ERROR')

  // Portable HTTP
  let portableReply = null
  const portableHandled = await handlePortableHttp(
    trustedReq('GET', '/v1/portable/exports'),
    new URL('http://127.0.0.1:39218/v1/portable/exports'),
    {
      port: 39218,
      service: { async listExports() { throw undefined } },
      send: (status, data) => { portableReply = { status, data } },
    },
  )
  assert.equal(portableHandled, true)
  assert.equal(portableReply.status, 500)
  assert.equal(portableReply.data.code, 'PORTABLE_ERROR')

  // Terminal HTTP
  const termHandler = createTerminalHttpHandler({
    port: 39218,
    registry: {},
    factory: { catalog() { throw null }, async create() { return {} } },
  })
  const termRes = mockResponse()
  const termHandled = await termHandler(
    trustedReq('GET', '/terminal/shells'),
    termRes,
    new URL('http://127.0.0.1:39218/terminal/shells'),
  )
  assert.equal(termHandled, true)
  assert.equal(termRes.status, 500)
  assert.equal(termRes.body.code, 'TERMINAL_OPERATION_FAILED')
})

test('codex-bridge-server wires guardBridgeRoute, terminal shutdown stop, and guards /health ontologyHealth and /engines/claude/refresh', async () => {
  const src = await readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(src, /await guardBridgeRoute\(res, \(\) => dispatchBridgeRoute\(req, res, url\),/)
  assert.match(src, /async function dispatchBridgeRoute\(req, res, url\) \{/)
  assert.match(src, /let ontology = \{ profileId: ontologyBinding\?\.profileId \?\? null, ready: false, sqlite: sqliteRuntime \}/)
  assert.match(src, /code: 'CLAUDE_REFRESH_FAILED'/)
  const shutdownBody = src.slice(src.indexOf('async function shutdown() {'), src.indexOf('process.on(\'SIGINT\', shutdown)'))
  assert.match(shutdownBody, /terminalRegistry\.requestStopAll\(\)/, 'shutdown stops active terminals before async dispose/exit')
  assert.match(shutdownBody, /if \(typeof clients !== 'undefined'\) for \(const client of \[\.\.\.clients\]\) \{ try \{ client\.close\('shutdown', true\) \} catch \{\} \}/, 'shutdown closes active SSE clients immediately')
  assert.match(src, /if \(req\.method === 'GET' && route === '\/events'\) \{\n\s+if \(shuttingDown\) \{\n\s+sendJson\(res, 503, \{ code: 'BRIDGE_SHUTTING_DOWN',/)
})

test('readJsonBody enforces UTF-8 byte limits on string chunks and Chat/ComputerControl HTTP survive non-object throws', async () => {
  const stringReq = text => ({
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield text },
  })
  // '가' is 3 UTF-8 bytes; {"a":"가가"} is 14 UTF-8 bytes (10 UTF-16 chars).
  assert.deepEqual(await readJsonBody(stringReq('{"a":"가가"}'), { maxBytes: 14 }), { a: '가가' })
  await assert.rejects(readJsonBody(stringReq('{"a":"가가"}'), { maxBytes: 12 }), err => err?.code === 'BODY_TOO_LARGE' && err?.httpStatus === 413)

  const chatHandler = createChatHttpHandler(
    { send() { throw null } },
    async () => {},
    { listLocalThreads() { throw undefined } },
  )
  const histRes = mockResponse()
  await chatHandler(
    { method: 'GET', url: '/chat/history/threads', headers: { host: '127.0.0.1:39999', origin: 'chrome://browser' }, socket: { remoteAddress: '127.0.0.1' } },
    histRes,
    new URL('http://127.0.0.1:39999/chat/history/threads'),
  )
  assert.equal(histRes.status, 500)
  assert.equal(histRes.body.code, 'CHAT_HISTORY_ERROR')

  const sendRes = mockResponse()
  await chatHandler(
    {
      method: 'POST',
      url: '/chat/send',
      headers: { host: '127.0.0.1:39999', origin: 'chrome://browser', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{"conversationId":"conv-1","text":"hi"}') },
    },
    sendRes,
    new URL('http://127.0.0.1:39999/chat/send'),
  )
  assert.equal(sendRes.status, 500)
  assert.equal(sendRes.body.accepted, false)
  assert.equal(sendRes.body.code, 'CHAT_ERROR')

  const ccHandler = createComputerControlHttpHandler({ setComputerControlPolicy() { throw null } }, { port: 39999 })
  const ccRes = mockResponse()
  await ccHandler(
    {
      method: 'POST',
      url: '/settings/computer-control',
      headers: { host: '127.0.0.1:39999', origin: 'chrome://browser', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{"policy":"off"}') },
    },
    ccRes,
    new URL('http://127.0.0.1:39999/settings/computer-control'),
  )
  assert.equal(ccRes.status, 500)
  assert.equal(ccRes.body.code, 'SETTINGS_ERROR')
})

test('BoundedSseClient leaves zero lingering response listeners across repeated connect/disconnect cycles', () => {
  const closedReasons = []
  for (let i = 0; i < 10; i++) {
    const res = new EventEmitter()
    res.destroyed = false
    res.writableEnded = false
    res.writableLength = 0
    res.write = () => true
    res.destroy = () => { res.destroyed = true }
    const client = new BoundedSseClient(res, { onClose: reason => closedReasons.push(reason) })
    assert.equal(client.send('event: ready\ndata: {}\n\n'), true)
    res.emit('close')
    assert.equal(res.listenerCount('drain'), 0)
    assert.equal(res.listenerCount('close'), 0)
    assert.equal(res.listenerCount('error'), 0)
  }
  assert.equal(closedReasons.length, 10)
  assert.ok(closedReasons.every(r => r === 'closed'))
})
