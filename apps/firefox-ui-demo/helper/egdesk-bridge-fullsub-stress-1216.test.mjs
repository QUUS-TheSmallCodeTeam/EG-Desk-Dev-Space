// 임시 이름(승인 대기): Cycle M (bridge-fullsub-stress-1216) live HTTP & subsystem security/reliability regression tests.
// Covers verified root-cause defects discovered against base commit 9d58d841:
//   1. codex-bridge-http.mjs: POST /chat/choice hangs forever on real HTTP oversized body (Content-Length & chunked)
//      because readJsonBody's early for-await exit destroys IncomingMessage and triggers req 'aborted' before 413 is sent.
//   2. codex-bridge-server.mjs: POST /auth/start, /auth/cancel, /auth/signout return HTTP 500 instead of 503 BRIDGE_OFFLINE
//      when Codex app-server is offline.
//   3. Standalone CSRF flag-oracle leaks & unguarded res.setHeader('Allow', ...) on headersSent across 5 mounted handlers:
//      egdesk-presence-mirror.mjs, egdesk-user-guidance.mjs, egdesk-hud-routing.mjs,
//      egdesk-trackpad-three-finger.mjs, egdesk-work-placement.mjs.
//   4. egdesk-ontology-http.mjs: unguarded synchronous throw escape on GET /ontology/*-receipts outside guardBridgeRoute.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { createChatHttpHandler, guardBridgeRequest, sendJson } from './codex-bridge-http.mjs'
import {
  PRESENCE_MIRROR,
  RUN_REQUESTER,
  RUN_REQUESTER_READ_PATH,
  createPresenceMirror,
  createPresenceMirrorHttpHandler,
  createRunRequesterHttpHandler,
  createRunRequesterReadHttpHandler,
  createRunRequesters,
} from './egdesk-presence-mirror.mjs'
import { USER_GUIDANCE_PATH, createUserGuidanceHttpHandler } from './egdesk-user-guidance.mjs'
import { HUD_ROUTING_PATH, createHudRouting, createHudRoutingHttpHandler } from './egdesk-hud-routing.mjs'
import { TRACKPAD_THREE_FINGER_HTTP, createTrackpadThreeFingerService } from './egdesk-trackpad-three-finger.mjs'
import { createWorkPlacement, createWorkPlacementHttpHandler } from './egdesk-work-placement.mjs'
import { handleOntologyHttp, prepareOntologyProfileBinding } from './egdesk-ontology-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BRIDGE_SCRIPT = path.join(HERE, 'codex-bridge-server.mjs')
const TEST_PORT = 39218

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

function makeMockReq(method, urlPath, { headers = {}, body = undefined } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = urlPath
  req.headers = { host: `127.0.0.1:${TEST_PORT}`, ...headers }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

function makeMockRes(overrides = {}) {
  return {
    status: null,
    headers: {},
    body: null,
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    setHeader(k, v) {
      if (this.headersSent) {
        throw Object.assign(new Error('Cannot set headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      }
      this.headers[k.toLowerCase()] = v
    },
    writeHead(status, headers = {}) {
      this.status = status
      this.headersSent = true
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v
    },
    end(chunk = '') {
      this.writableEnded = true
      this.body = chunk ? JSON.parse(String(chunk)) : null
    },
    ...overrides,
  }
}

function liveHttpRequest(port, { method = 'POST', reqPath = '/chat/choice', headers = {}, body = '', chunked = false, timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(body, 'utf8')
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        'Content-Type': 'application/json',
        ...(chunked ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': String(buf.length) }),
        ...headers,
      },
      agent: false,
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, text, json })
      })
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP_CLIENT_TIMEOUT after ${timeoutMs}ms`))
    })
    req.on('error', reject)
    if (chunked && buf.length > 1024) {
      const mid = Math.floor(buf.length / 2)
      req.write(buf.subarray(0, mid))
      setImmediate(() => {
        if (!req.destroyed) {
          req.write(buf.subarray(mid))
          req.end()
        }
      })
    } else {
      req.end(buf)
    }
  })
}

test('CHAT-CHOICE-01: real HTTP POST /chat/choice with oversized Content-Length returns 413 immediately without hanging', async t => {
  const prevPort = process.env.EGDESK_BRIDGE_PORT
  const handle = createChatHttpHandler(
    { async chatChoice() { throw new Error('must not run on oversized body') } },
    async () => { throw new Error('must not call ensureAuth') },
  )
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${server.address().port}`)
    if (await handle(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  process.env.EGDESK_BRIDGE_PORT = String(port)
  t.after(() => {
    if (prevPort === undefined) delete process.env.EGDESK_BRIDGE_PORT
    else process.env.EGDESK_BRIDGE_PORT = prevPort
    server.closeAllConnections?.()
    server.close()
  })

  const huge = JSON.stringify({ pad: 'A'.repeat(20 * 1024) })
  const res = await liveHttpRequest(port, { reqPath: '/chat/choice', body: huge, chunked: false, timeoutMs: 1500 })
  assert.equal(res.status, 413)
  assert.deepEqual(res.json, { code: 'BODY_TOO_LARGE' })
})

test('CHAT-CHOICE-02: real HTTP POST /chat/choice with oversized chunked body returns 413 immediately without hanging', async t => {
  const prevPort = process.env.EGDESK_BRIDGE_PORT
  const handle = createChatHttpHandler(
    { async chatChoice() { throw new Error('must not run on oversized chunked body') } },
    async () => { throw new Error('must not call ensureAuth') },
  )
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${server.address().port}`)
    if (await handle(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  process.env.EGDESK_BRIDGE_PORT = String(port)
  t.after(() => {
    if (prevPort === undefined) delete process.env.EGDESK_BRIDGE_PORT
    else process.env.EGDESK_BRIDGE_PORT = prevPort
    server.closeAllConnections?.()
    server.close()
  })

  const huge = JSON.stringify({ pad: 'B'.repeat(20 * 1024) })
  const res = await liveHttpRequest(port, { reqPath: '/chat/choice', body: huge, chunked: true, timeoutMs: 1500 })
  assert.equal(res.status, 413)
  assert.deepEqual(res.json, { code: 'BODY_TOO_LARGE' })
})

test('AUTH-OFFLINE-01: isolated bridge returns 503 BRIDGE_OFFLINE (not 500) on POST /auth/start and /auth/signout when app-server is offline', async t => {
  const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egd-auth-offline-')))
  const binDir = path.join(tmpRoot, 'bin')
  const homeDir = path.join(tmpRoot, 'home')
  const dataDir = path.join(tmpRoot, 'data')
  const profileDir = path.join(tmpRoot, 'profile')
  for (const d of [binDir, homeDir, dataDir, profileDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(profileDir, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n')
  prepareOntologyProfileBinding({ profilePath: profileDir, dataDir })

  const codexBin = path.join(binDir, 'fake-codex')
  fs.writeFileSync(codexBin, '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-test"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi\nexit 0\n', { mode: 0o755 })
  const claudeBin = path.join(binDir, 'fake-claude')
  fs.writeFileSync(claudeBin, '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; exit 0; fi\nexit 0\n', { mode: 0o755 })

  const bridgePort = await freePort()
  const appPort = await freePort()
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: path.resolve(HERE, '..'),
    env: {
      PATH: '/usr/bin:/bin',
      HOME: homeDir,
      TMPDIR: tmpRoot,
      EGDESK_DATA_DIR: dataDir,
      EGDESK_FIREFOX_PROFILE: profileDir,
      EGDESK_FIREFOX_BIN: '/nonexistent',
      EGDESK_BRIDGE_PORT: String(bridgePort),
      EGDESK_APP_SERVER_PORT: String(appPort),
      EGDESK_CODEX_BIN: codexBin,
      EGDESK_CLAUDE_BIN: claudeBin,
      EGDESK_ENGINE_ANTIGRAVITY: 'off',
      EGDESK_PERF_FAST_BRIDGE_BOOT: 'on',
      EGDESK_GRACEFUL_EXIT: 'on',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let out = ''
  child.stdout.on('data', c => { out += c.toString('utf8') })
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      await Promise.race([exited, new Promise(r => setTimeout(r, 2000))])
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  const deadline = Date.now() + 3500
  while (!out.includes(`listening on http://127.0.0.1:${bridgePort}`) && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 25))
  }
  assert.ok(out.includes(`listening on http://127.0.0.1:${bridgePort}`), 'isolated bridge should listen')

  const startRes = await liveHttpRequest(bridgePort, { reqPath: '/auth/start', body: '{}' })
  assert.equal(startRes.status, 503)
  assert.equal(startRes.json?.code, 'BRIDGE_OFFLINE')

  const signoutRes = await liveHttpRequest(bridgePort, { reqPath: '/auth/signout', body: '{}' })
  assert.equal(signoutRes.status, 503)
  assert.equal(signoutRes.json?.code, 'BRIDGE_OFFLINE')

  const badModeRes = await liveHttpRequest(bridgePort, { reqPath: '/auth/start', body: '{"mode":"invalid"}' })
  assert.equal(badModeRes.status, 400)
})

test('ORACLE-01: presence mirror & requester handlers enforce loopback/Origin guard BEFORE enabled() flag check (zero flag-oracle leak)', async () => {
  const mirror = createPresenceMirror()
  const requesters = createRunRequesters({ presence: mirror })
  const hSnap = createPresenceMirrorHttpHandler({ mirror, enabled: () => false, port: TEST_PORT })
  const hReq = createRunRequesterHttpHandler({ requesters, enabled: () => false, port: TEST_PORT })
  const hRead = createRunRequesterReadHttpHandler({ requesters, presence: mirror, enabled: () => false, port: TEST_PORT })

  for (const [handler, pathname] of [
    [hSnap, PRESENCE_MIRROR.path],
    [hReq, RUN_REQUESTER.path],
    [hRead, RUN_REQUESTER_READ_PATH],
  ]) {
    // Cross-origin MUST get 403 even when flag is off (no 404-vs-403 flag oracle!)
    const resEvil = makeMockRes()
    await handler(makeMockReq('POST', pathname, { headers: { origin: 'https://evil.example' }, body: {} }), resEvil, new URL(pathname, `http://127.0.0.1:${TEST_PORT}`))
    assert.equal(resEvil.status, 403, `${pathname} evil origin when flag off must be 403`)

    // Trusted loopback STILL gets 404 { status: 'off' } when flag is off
    const resLocal = makeMockRes()
    await handler(makeMockReq('POST', pathname, { headers: { 'content-type': 'application/json' }, body: {} }), resLocal, new URL(pathname, `http://127.0.0.1:${TEST_PORT}`))
    assert.equal(resLocal.status, 404, `${pathname} loopback when flag off must be 404`)
    assert.deepEqual(resLocal.body, { status: 'off' })
  }
})

test('ORACLE-02: user-guidance handler enforces guard BEFORE enabled() and guards res.setHeader on headersSent', async () => {
  const store = { list: () => [], setStatus: () => ({ ok: false, reason: 'not_found' }) }
  const hOff = createUserGuidanceHttpHandler({ store, enabled: () => false, port: TEST_PORT, guard: guardBridgeRequest, send: sendJson })

  const resEvil = makeMockRes()
  await hOff(makeMockReq('GET', USER_GUIDANCE_PATH, { headers: { origin: 'https://evil.example' } }), resEvil, new URL(USER_GUIDANCE_PATH, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resEvil.status, 403)

  const resLocal = makeMockRes()
  await hOff(makeMockReq('GET', USER_GUIDANCE_PATH), resLocal, new URL(USER_GUIDANCE_PATH, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resLocal.status, 404)

  const hOn = createUserGuidanceHttpHandler({ store, enabled: () => true, port: TEST_PORT, guard: guardBridgeRequest, send: sendJson })
  const resSent = makeMockRes({ headersSent: true })
  await assert.doesNotReject(() => hOn(makeMockReq('DELETE', USER_GUIDANCE_PATH), resSent, new URL(USER_GUIDANCE_PATH, `http://127.0.0.1:${TEST_PORT}`)))
})

test('ORACLE-03: hud-routing handler enforces guard BEFORE enabled() and guards res.setHeader on headersSent', async () => {
  const routing = createHudRouting({ client: { decide: async () => ({}) }, mode: () => 'off', enabled: () => false })
  const hOff = createHudRoutingHttpHandler({ routing, enabled: () => false, port: TEST_PORT })

  const resEvil = makeMockRes()
  await hOff(makeMockReq('POST', HUD_ROUTING_PATH, { headers: { origin: 'https://evil.example' }, body: {} }), resEvil, new URL(HUD_ROUTING_PATH, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resEvil.status, 403)

  const resLocal = makeMockRes()
  await hOff(makeMockReq('POST', HUD_ROUTING_PATH), resLocal, new URL(HUD_ROUTING_PATH, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resLocal.status, 404)

  const hOn = createHudRoutingHttpHandler({ routing, enabled: () => true, port: TEST_PORT })
  const resSent = makeMockRes({ headersSent: true })
  await assert.doesNotReject(() => hOn(makeMockReq('GET', HUD_ROUTING_PATH), resSent, new URL(HUD_ROUTING_PATH, `http://127.0.0.1:${TEST_PORT}`)))
})

test('ORACLE-04: trackpad-three-finger handler enforces guard BEFORE flag check and guards res.setHeader on headersSent', async () => {
  const svcOff = createTrackpadThreeFingerService({ env: {}, port: TEST_PORT })
  const resEvil = makeMockRes()
  await svcOff.handle(makeMockReq('GET', TRACKPAD_THREE_FINGER_HTTP.base, { headers: { origin: 'https://evil.example' } }), resEvil, new URL(TRACKPAD_THREE_FINGER_HTTP.base, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resEvil.status, 403)

  const resLocal = makeMockRes()
  await svcOff.handle(makeMockReq('GET', TRACKPAD_THREE_FINGER_HTTP.base), resLocal, new URL(TRACKPAD_THREE_FINGER_HTTP.base, `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resLocal.status, 404)

  const svcOn = createTrackpadThreeFingerService({ env: { EGDESK_TRACKPAD_THREE_FINGER_SCROLL: 'on' }, port: TEST_PORT })
  const resSent = makeMockRes({ headersSent: true })
  await assert.doesNotReject(() => svcOn.handle(makeMockReq('DELETE', TRACKPAD_THREE_FINGER_HTTP.base), resSent, new URL(TRACKPAD_THREE_FINGER_HTTP.base, `http://127.0.0.1:${TEST_PORT}`)))
})

test('ORACLE-05: work-placement handler enforces guard BEFORE route-404 check and guards res.setHeader on headersSent', async () => {
  const placement = createWorkPlacement({ client: { decide: async () => ({}) }, mode: () => 'off', enabled: () => false })
  const h = createWorkPlacementHttpHandler({ placement, heartbeatFor: () => null, port: TEST_PORT })

  const resEvil = makeMockRes()
  await h(makeMockReq('POST', '/decision/work-placement/nonexistent', { headers: { origin: 'https://evil.example' } }), resEvil, new URL('/decision/work-placement/nonexistent', `http://127.0.0.1:${TEST_PORT}`))
  assert.equal(resEvil.status, 403)

  const resSent = makeMockRes({ headersSent: true })
  await assert.doesNotReject(() => h(makeMockReq('GET', '/decision/work-placement/request'), resSent, new URL('/decision/work-placement/request', `http://127.0.0.1:${TEST_PORT}`)))
})

test('ONTO-SAFE-01: handleOntologyHttp catches throws from GET /ontology/*-receipts instead of leaking unhandled rejections outside guardBridgeRoute', async () => {
  const profileId = 'a'.repeat(64)
  const token = 'b'.repeat(64)
  const binding = { profileId, token }
  const explodingTalk = {
    intent: async () => ({ status: 'none' }),
    pick: async () => ({ status: 'none' }),
    record: () => ({ status: 'ok' }),
    receipts: () => { throw new Error('SQLITE_BUSY') },
  }
  const cases = [
    { path: '/ontology/chat-settings-receipts?conversationId=c1', opt: { settingsTalk: explodingTalk } },
    { path: '/ontology/board-bind-receipts?clientThreadId=t1', opt: { boardBindTalk: explodingTalk } },
    { path: '/ontology/run-project-receipts?conversationId=c1', opt: { runProjectTalk: explodingTalk } },
    { path: '/ontology/board-membership-receipts?clientThreadId=t1', opt: { boardMembershipTalk: explodingTalk } },
    { path: '/ontology/memo-by-talk-receipts?clientThreadId=t1', opt: { memoTalk: explodingTalk } },
  ]
  for (const c of cases) {
    let status = null
    let body = null
    const req = makeMockReq('GET', c.path, {
      headers: { 'x-egdesk-ontology-profile': profileId, 'x-egdesk-ontology-token': token },
    })
    const handled = await handleOntologyHttp(req, new URL(c.path, `http://127.0.0.1:${TEST_PORT}`), {
      binding,
      store: null,
      runtime: {},
      port: TEST_PORT,
      send: (s, b) => { status = s; body = b },
      ...c.opt,
    })
    assert.equal(handled, true)
    assert.equal(status, 503, `${c.path} must return 503 on store error`)
    assert.equal(body?.code, 'ONTOLOGY_STORE_UNAVAILABLE')
  }
})
