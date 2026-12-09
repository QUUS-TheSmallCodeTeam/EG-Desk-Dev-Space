import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { guardBridgeRoute, sendJson } from './codex-bridge-http.mjs'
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
})
