// 임시 이름(승인 대기): http-svc-audit-1216 Pure-Node security & reliability regression test suite.
// Covers verified root-cause defects across 6 helper modules against base commit 57335822:
//   1. egdesk-browser-url-policy.mjs
//   2. egdesk-file-http.mjs
//   3. codex-bridge-http.mjs
//   4. egdesk-brief-http.mjs
//   5. egdesk-portable-service.mjs
//   6. egdesk-recording-timeline.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import vm from 'node:vm'

import {
  defaultSiteForHost,
  evaluateNavigation,
  normalizeNavigationPolicy,
  sitePatternsFromInput,
} from './egdesk-browser-url-policy.mjs'
import {
  EGDESK_FILE_ENDPOINTS,
  createEGDeskFileHttpAdapter,
  readEGDeskFileBody,
} from './egdesk-file-http.mjs'
import {
  createChatHttpHandler,
  extractVisualBriefCanvasContext,
  guardBridgeRequest,
  readJsonBody,
  sendJson,
  setBridgeCors,
} from './codex-bridge-http.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import {
  createExportSink,
  createPortableService,
  ensureExportDirectory,
  exportFileName,
  portableExportLocation,
  portableExportPassphrase,
  portableSourceBytes,
} from './egdesk-portable-service.mjs'
import {
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  SCREEN_RECORDING_FLAG,
  closeLeftoverTimelines,
  createRecordingTimelineService,
} from './egdesk-recording-timeline.mjs'

const TRAP = Object.freeze({ toString: 1, valueOf: 2 })
const PORT = 39218
const REC_ON = Object.freeze({ [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_FLAG]: 'on' })

function makeReq(method, urlPath, body = undefined, extraHeaders = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = urlPath
  req.headers = {
    host: `127.0.0.1:${PORT}`,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...extraHeaders,
  }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

function makeRes(overrides = {}) {
  return {
    status: null,
    headers: {},
    body: null,
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    setHeaderCalls: 0,
    setHeader(k, v) {
      this.setHeaderCalls += 1
      if (this.headersSent) {
        throw Object.assign(new Error('Cannot set headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      }
      this.headers[k] = v
    },
    writeHead(status, headers = {}) {
      if (!Number.isInteger(status) || status < 100 || status > 599) {
        throw Object.assign(new RangeError(`Invalid status code: ${status}`), { code: 'ERR_HTTP_INVALID_STATUS_CODE' })
      }
      this.status = status
      this.headersSent = true
      Object.assign(this.headers, headers)
    },
    end(chunk = '') {
      this.writableEnded = true
      this.body = chunk ? JSON.parse(String(chunk)) : null
    },
    ...overrides,
  }
}

// ── 1. egdesk-browser-url-policy.mjs ────────────────────────────────────────

test('BUP-01: defaultSiteForHost rejects empty DNS labels and non-string traps, matching runtime sameSiteNavigation', () => {
  assert.equal(defaultSiteForHost('victim.com..'), null)
  assert.equal(defaultSiteForHost('sub.example.com..'), null)
  assert.equal(defaultSiteForHost('victim..com'), null)
  assert.equal(defaultSiteForHost('.com'), null)
  assert.equal(defaultSiteForHost('.victim.com'), null)
  assert.equal(defaultSiteForHost('sub.example.com.'), 'example.com')
  assert.equal(defaultSiteForHost(TRAP), null)

  assert.equal(
    evaluateNavigation('https://attacker..com/', undefined, { fromUrl: 'https://victim..com/' }).allowed,
    false,
  )
  assert.equal(
    evaluateNavigation('https://victim.com../', undefined, { fromUrl: 'https://victim.com/' }).allowed,
    false,
  )
})

test('BUP-02: URL policy rejects empty DNS labels in allow-list wildcards, patterns, and sitePatternsFromInput', () => {
  const wildcardAllow = { scope: 'allow-list', allow: ['*.example.com'] }
  assert.equal(evaluateNavigation('https://.example.com/', wildcardAllow).allowed, false)
  assert.equal(evaluateNavigation('https://.example.com/', wildcardAllow).reason, 'invalid-url')
  assert.equal(evaluateNavigation('https://evil..example.com/', wildcardAllow).allowed, false)

  const exactAllow = { scope: 'allow-list', allow: ['example.com'] }
  assert.equal(evaluateNavigation('https://example.com../', exactAllow).allowed, false)
  assert.equal(evaluateNavigation('https://example.com./', exactAllow).allowed, true)

  assert.equal(normalizeNavigationPolicy({ allow: ['example.com..'] }).ok, false)
  assert.equal(normalizeNavigationPolicy({ allow: ['*.example.com..'] }).ok, false)
  assert.equal(normalizeNavigationPolicy({ allow: ['example.com.'] }).ok, true)

  assert.equal(sitePatternsFromInput('https://victim.com../').ok, false)
  assert.equal(sitePatternsFromInput('https://victim.com./').ok, true)
})

// ── 2. egdesk-file-http.mjs ─────────────────────────────────────────────────

test('FHTTP-01: cross-channel and non-native callers cannot destroy another channel picker request or selection', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-fhttp-picker-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'selected')
  await fsp.mkdir(root)
  const adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(temp, 'drafts'), port: PORT })
  t.after(() => adapter.close())

  const call = async (op, body, headers = {}) => {
    const res = makeRes()
    await adapter.handle(makeReq('POST', EGDESK_FILE_ENDPOINTS[op], body, headers), res)
    return res
  }

  const ch1 = (await call('openPickerChannel', {})).body.result.token
  const ch2 = (await call('openPickerChannel', {})).body.result.token
  const h1 = { 'x-egdesk-picker-channel': ch1 }
  const h2 = { 'x-egdesk-picker-channel': ch2 }

  const { requestId } = (await call('beginPicker', { purpose: 'folder' }, h1)).body.result
  // Channel 2 attempts to hijack/burn channel 1's requestId.
  const stealReq = await call('completePicker', { requestId, absolutePath: root }, h2)
  assert.equal(stealReq.status, 409)
  // Channel 1's legitimate grant must still succeed.
  const completed = await call('completePicker', { requestId, absolutePath: root }, h1)
  assert.equal(completed.status, 200)
  const { selectionId } = completed.body.result

  // A non-native chrome://browser request (passes loopback guard) tries to burn selectionId.
  const nonNative = await call('registerRoot', { selectionId }, { origin: 'chrome://browser' })
  assert.equal(nonNative.status, 403)
  // Channel 1's legitimate registration must still succeed.
  const registered = await call('registerRoot', { selectionId }, h1)
  assert.equal(registered.status, 200)
  assert.equal(registered.body.result.name, 'selected')
})

test('FHTTP-02: egdesk-file-http blocks trailing-slash symlink roots, NUL picker paths, falsy purpose, traps, and invalid status', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-fhttp-hard-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const realDir = path.join(temp, 'real')
  const linkDir = path.join(temp, 'link')
  await fsp.mkdir(realDir)
  await fsp.symlink(realDir, linkDir)

  const adapter = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(temp, 'drafts'),
    port: PORT,
    resolveRootSelection: async ({ selectionId }) => {
      if (selectionId === 'bad-status') throw { httpStatus: 'not-a-code', code: TRAP }
      return realDir
    },
  })
  t.after(() => adapter.close())

  const call = async (op, body, headers = {}) => {
    const res = makeRes()
    await adapter.handle(makeReq('POST', EGDESK_FILE_ENDPOINTS[op], body, headers), res)
    return res
  }

  const token = (await call('openPickerChannel', {})).body.result.token
  const nativeHeaders = { 'x-egdesk-picker-channel': token }

  // Falsy purpose values must be rejected, not silently coerced to 'folder'.
  for (const purpose of ['', false, 0, null]) {
    const badPurpose = await call('beginPicker', { purpose }, nativeHeaders)
    assert.equal(badPurpose.status, 400, `purpose=${String(purpose)}`)
    assert.equal(badPurpose.body.code, 'INVALID_PICKER_PURPOSE')
  }

  // NUL byte in completePicker absolutePath rejected with 400 upfront.
  const reqNul = (await call('beginPicker', { purpose: 'folder' }, nativeHeaders)).body.result.requestId
  const nulRes = await call('completePicker', { requestId: reqNul, absolutePath: `${realDir}\0evil` }, nativeHeaders)
  assert.equal(nulRes.status, 400)
  assert.equal(nulRes.body.code, 'INVALID_PICKER_PATH')

  // Trailing-slash symlink must NOT bypass lstat in registerRoot or registerAuthorizedRoot.
  const reqSym = (await call('beginPicker', { purpose: 'folder' }, nativeHeaders)).body.result.requestId
  const compSym = await call('completePicker', { requestId: reqSym, absolutePath: `${linkDir}/` }, nativeHeaders)
  assert.equal(compSym.status, 200)
  const regSym = await call('registerRoot', { selectionId: compSym.body.result.selectionId }, nativeHeaders)
  assert.equal(regSym.status, 400)
  assert.equal(regSym.body.code, 'INVALID_ROOT')

  await assert.rejects(
    adapter.registerAuthorizedRoot({ ownerScope: 'egdesk-local', absolutePath: `${linkDir}/` }),
    { code: 'INVALID_ROOT' },
  )

  // Non-string Content-Type trap in readEGDeskFileBody returns 415 instead of TypeError.
  await assert.rejects(
    readEGDeskFileBody(makeReq('POST', EGDESK_FILE_ENDPOINTS.readDraft, { draftId: 'd1' }, { 'content-type': TRAP }), 'readDraft'),
    { code: 'CONTENT_TYPE', httpStatus: 415 },
  )

  // Explicit pre-parsed null body must be rejected as 400 INVALID_JSON, not coerced to {}.
  const nullBodyRes = makeRes()
  await adapter.handle(makeReq('POST', EGDESK_FILE_ENDPOINTS.openPickerChannel), nullBodyRes, { body: null })
  assert.equal(nullBodyRes.status, 400)
  assert.equal(nullBodyRes.body.code, 'INVALID_JSON')

  // Malformed thrown error with non-integer httpStatus / non-string code still produces valid 500 JSON.
  const badErrRes = await call('registerRoot', { selectionId: 'bad-status' })
  assert.equal(badErrRes.status, 500)
  assert.equal(badErrRes.body.code, 'FILE_SERVICE_ERROR')
})

// ── 3. codex-bridge-http.mjs ────────────────────────────────────────────────

test('CBH-01: guardBridgeRequest blocks /\\\\host and control-char request-target smuggling and survives null req/headers', () => {
  assert.equal(guardBridgeRequest(makeReq('GET', '/\\evil.example/chat/state'), PORT), false)
  assert.equal(guardBridgeRequest(makeReq('GET', '/\t/evil.example/chat/state'), PORT), false)
  assert.equal(guardBridgeRequest(makeReq('GET', '/\n/evil.example/chat/state'), PORT), false)
  assert.equal(guardBridgeRequest(makeReq('GET', '/\r/evil.example/chat/state'), PORT), false)
  assert.equal(guardBridgeRequest(makeReq('GET', '/chat/\0state'), PORT), false)
  assert.equal(guardBridgeRequest(null, PORT), false)
  assert.equal(guardBridgeRequest({ url: '/chat/state' }, PORT), false)
  assert.equal(guardBridgeRequest(makeReq('GET', '/chat/state'), PORT), true)
})

test('CBH-02: setBridgeCors never echoes untrusted, cross-port, or CRLF origins and guards already-sent responses', () => {
  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:9999', `http://127.0.0.1:${PORT}\r\nX-Injected: 1`]) {
    const res = makeRes()
    setBridgeCors(makeReq('GET', '/chat/state', undefined, { origin }), res)
    assert.equal(res.headers['Access-Control-Allow-Origin'], undefined, `must not echo ${origin}`)
    assert.equal(res.headers.Vary, 'Origin')
  }

  // Ephemeral port derived from validated loopback Host still works without explicit port arg.
  const ephRes = makeRes()
  setBridgeCors(makeReq('GET', '/events', undefined, { host: '127.0.0.1:54321', origin: 'http://127.0.0.1:54321' }), ephRes)
  assert.equal(ephRes.headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:54321')

  // Already-sent/destroyed response must not call setHeader.
  for (const state of [{ headersSent: true }, { destroyed: true }, { writableEnded: true }]) {
    const res = makeRes(state)
    assert.doesNotThrow(() => setBridgeCors(makeReq('GET', '/chat/state', undefined, { origin: 'chrome://browser' }), res))
    assert.equal(res.setHeaderCalls, 0)
  }
})

test('CBH-03: codex-bridge-http survives non-object throws, non-string content-type, undefined sendJson, null canvas context, and empty-label opaque hosts', async () => {
  const handler = createChatHttpHandler(
    {
      async runProjectOrigin({ runId }) {
        if (runId === 'null-throw') throw null
        throw { httpStatus: 'bad-status', code: TRAP }
      },
    },
    async () => {},
  )

  for (const runId of ['null-throw', 'bad-status']) {
    const res = makeRes()
    const pathname = `/chat/run-project-origin?conversationId=c1&runId=${runId}`
    await assert.doesNotReject(() => handler(makeReq('GET', pathname), res, new URL(`http://127.0.0.1:${PORT}${pathname}`)))
    assert.equal(res.status, 500)
    assert.equal(res.body.code, 'RUN_ORIGIN_ERROR')
  }

  await assert.rejects(
    readJsonBody(makeReq('POST', '/chat/send', { a: 1 }, { 'content-type': TRAP })),
    { code: 'CONTENT_TYPE', httpStatus: 415 },
  )

  const undefRes = makeRes()
  assert.equal(sendJson(undefRes, 200, undefined), true)
  assert.equal(undefRes.status, 200)
  assert.equal(undefRes.body, null)

  assert.equal(extractVisualBriefCanvasContext(null), null)
  const ctx = extractVisualBriefCanvasContext({
    deskCurrent: {
      state: {
        agenda: { id: 'b1', title: 'Board' },
        cards: [{ id: 'c1', type: 'browser', runtimeState: { uri: 'https://claude.ai../login' } }],
      },
    },
  })
  assert.equal(ctx.cards[0].host, undefined)
})

// ── 4. egdesk-brief-http.mjs ────────────────────────────────────────────────

test('BRF-01: POST /v1/brief/:id/note sanitizes nodeId and blockIndex before SSE broadcast', async () => {
  const store = createVisualBriefStore({ dataDir: null })
  const broadcasts = []
  const handler = createVisualBriefHttpHandler({
    store,
    port: PORT,
    send: sendJson,
    readBody: readJsonBody,
    broadcast: ev => broadcasts.push(ev),
  })

  const call = async (method, pathname, body) => {
    const res = makeRes()
    await handler(makeReq(method, pathname, body), res, new URL(`http://127.0.0.1:${PORT}${pathname}`))
    return res
  }

  assert.equal((await call('POST', '/v1/brief/present', {
    id: 'brief-1',
    title: 'Brief',
    blocks: [{ id: 'h1', type: 'hero', headline: 'Hello' }],
  })).status, 201)

  const res1 = await call('POST', '/v1/brief/brief-1/note', {
    nodeId: '  node-1  ',
    blockIndex: { evil: 'injected', toString: 1 },
    text: 'first note',
  })
  assert.equal(res1.status, 200)
  assert.equal(broadcasts.at(-1).nodeId, 'node-1')
  assert.equal(broadcasts.at(-1).blockIndex, null)

  const res2 = await call('POST', '/v1/brief/brief-1/note', {
    nodeId: { evil: 'injected', toString: 1 },
    blockIndex: '0',
    text: 'second note',
  })
  assert.equal(res2.status, 200)
  assert.equal(broadcasts.at(-1).nodeId, null)
  assert.equal(broadcasts.at(-1).blockIndex, 0)
})

test('BRF-02: egdesk-brief-http survives trap/throwing clientCount, non-object store throws, destroyed responses, and minimal url', async () => {
  const store = createVisualBriefStore({ dataDir: null })
  const handler = createVisualBriefHttpHandler({
    store,
    port: PORT,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => TRAP,
  })

  const presRes = makeRes()
  await assert.doesNotReject(() => handler(
    makeReq('POST', '/v1/brief/present', { id: 'b-trap', title: 'Trap', blocks: [{ id: 'h1', type: 'hero', headline: 'Hi' }] }),
    presRes,
    new URL(`http://127.0.0.1:${PORT}/v1/brief/present`),
  ))
  assert.equal(presRes.status, 201)
  assert.equal(presRes.body.deliveredClients, 0)

  // Minimal URL without searchParams must not crash.
  const latestRes = makeRes()
  await assert.doesNotReject(() => handler(makeReq('GET', '/v1/brief/latest'), latestRes, { pathname: '/v1/brief/latest' }))
  assert.equal(latestRes.status, 200)

  // Store throwing null returns 500 BRIEF_ERROR instead of unhandled rejection.
  const failingHandler = createVisualBriefHttpHandler({
    store: { present: () => ({ ok: false, errors: [] }), latest() { throw null }, stats: () => ({ count: 0, seq: 0 }) },
    port: PORT,
    send: sendJson,
    readBody: readJsonBody,
  })
  const errRes = makeRes()
  await assert.doesNotReject(() => failingHandler(
    makeReq('GET', '/v1/brief/latest'),
    errRes,
    new URL(`http://127.0.0.1:${PORT}/v1/brief/latest`),
  ))
  assert.equal(errRes.status, 500)
  assert.equal(errRes.body.code, 'BRIEF_ERROR')

  // Custom send must never be called when response is already sent/destroyed.
  let sendCalled = 0
  const guardedHandler = createVisualBriefHttpHandler({
    store,
    port: PORT,
    send: () => { sendCalled += 1; throw new Error('must not call send') },
    readBody: readJsonBody,
  })
  await assert.doesNotReject(() => guardedHandler(
    makeReq('GET', '/v1/brief/templates'),
    makeRes({ headersSent: true }),
    new URL(`http://127.0.0.1:${PORT}/v1/brief/templates`),
  ))
  assert.equal(sendCalled, 0)
})

// ── 5. egdesk-portable-service.mjs ──────────────────────────────────────────

test('PS-01: portable service blocks symlink export dir in listExports and trailing-slash symlink bypass in ensureExportDirectory/readExportFile', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-ps-sym-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const outside = path.join(temp, 'outside')
  const link = path.join(temp, 'exports-link')
  await fsp.mkdir(outside)
  await fsp.writeFile(path.join(outside, 'secret.egdesk'), Buffer.from('secret-bundle'))
  await fsp.symlink(outside, link)

  const svcNoSlash = createPortableService({ desk: null, location: () => ({ directory: link, folder: 'custom' }) })
  const svcSlash = createPortableService({ desk: null, location: () => ({ directory: `${link}/`, folder: 'custom' }) })
  await assert.rejects(svcNoSlash.listExports(), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })
  await assert.rejects(svcSlash.listExports(), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })
  await assert.rejects(ensureExportDirectory(`${link}/`), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })
  await assert.rejects(
    portableSourceBytes({ fileRef: { exportFile: 'secret.egdesk' } }, () => ({ directory: `${link}/` }), 1024 * 1024),
    { code: 'PORTABLE_FILE_NOT_FOUND' },
  )
})

test('PS-02: createExportSink rejects path traversal filenames, double-publish, and removes .part temp file on publish failure', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-ps-sink-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const dir = path.join(temp, 'exports')
  await fsp.mkdir(dir)

  await assert.rejects(createExportSink(dir, '../escaped.egdesk'), { code: 'PORTABLE_HTTP_INPUT' })
  assert.equal(fs.existsSync(path.join(temp, 'escaped.egdesk')), false)
  assert.deepEqual(await fsp.readdir(dir), [])

  // Fill all 99 create-only slots so publishCreateOnly throws PORTABLE_EXPORT_NAME_TAKEN.
  await fsp.writeFile(path.join(dir, 'full.egdesk'), '0')
  for (let i = 2; i <= 99; i++) {
    await fsp.writeFile(path.join(dir, `full (${i}).egdesk`), String(i))
  }
  const sink = await createExportSink(dir, 'full.egdesk')
  sink.writable.end(Buffer.from('payload'))
  await assert.rejects(sink.publish(), { code: 'PORTABLE_EXPORT_NAME_TAKEN' })
  const leftoverParts = (await fsp.readdir(dir)).filter(n => n.endsWith('.part'))
  assert.deepEqual(leftoverParts, [], 'failed publish must not leak .egdesk-*.part temp files')

  // Publish after abort must reject cleanly.
  const aborted = await createExportSink(dir, 'other.egdesk')
  await aborted.abort()
  await assert.rejects(aborted.publish(), { code: 'PORTABLE_EXPORT_FAILED' })
})

test('PS-03: portable service blocks non-string passphrase plaintext downgrade, wrapped local file: URIs, invalid scope, null inputs, and NaN timestamps', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-ps-guard-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const exportDir = path.join(temp, 'exports')

  // Non-string passphrases must NEVER downgrade silently to unencrypted null.
  assert.throws(() => portableExportPassphrase(12345678), { code: 'PORTABLE_HTTP_INPUT' })
  assert.throws(() => portableExportPassphrase(TRAP), { code: 'PORTABLE_HTTP_INPUT' })

  // exportFileName survives NaN timestamp and coercion-trap title without producing NaN or throwing.
  const safeName = exportFileName({ scope: 'board', title: TRAP, at: NaN })
  assert.match(safeName, /^EG-Desk-Board-\d{8}-\d{6}\.egdesk$/)
  assert.equal(safeName.includes('NaN'), false)

  // portableExportLocation rejects NUL in EGDESK_EXPORT_DIR and survives null env.
  assert.throws(
    () => portableExportLocation({ env: { EGDESK_EXPORT_DIR: '/tmp/bad\0dir' } }),
    { code: 'PORTABLE_EXPORT_FOLDER_INVALID' },
  )
  assert.equal(portableExportLocation({ env: null, home: temp, appDataDir: temp }).folder, 'app-data')

  // portableSourceBytes rejects null fileRef with PORTABLE_HTTP_INPUT instead of TypeError.
  await assert.rejects(
    portableSourceBytes({ fileRef: null }, () => ({ directory: exportDir }), 1024),
    { code: 'PORTABLE_HTTP_INPUT' },
  )

  // Minimal fake codec/envelope to capture serialized exported payloads deterministically in Pure Node.
  const exportedObjects = []
  const fakeDeps = {
    codec: {
      encode(entries) {
        return Readable.from((async function* () {
          for (const entry of entries) {
            const chunks = []
            for await (const chunk of await entry.open()) chunks.push(Buffer.from(chunk))
            const buf = Buffer.concat(chunks)
            if (entry.name.startsWith('objects/')) exportedObjects.push(buf.toString('utf8'))
            yield buf
          }
        })())
      },
      read: async () => { throw new Error('not used') },
    },
    envelope: {
      isEncryptedPrefix: () => false,
      encrypt: s => s,
      decrypt: s => s,
    },
  }

  const fakeDesk = {
    board(id) {
      if (id !== 'board-1') return null
      return {
        boardId: 'board-1',
        title: 'Local Leak Board',
        head: {
          body: {
            cards: [
              {
                id: 'c1',
                type: 'browser',
                runtimeState: { uri: 'view-source:file:///Users/alice/private-secret.html' },
                sourceRef: { uri: 'jar:file:///Users/alice/archive.zip!/inside.html' },
              },
            ],
          },
        },
      }
    },
    current: () => ({ state: null }),
    listBoards: () => ({ boards: [] }),
  }

  const svc = createPortableService({
    desk: fakeDesk,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    dependencies: fakeDeps,
    now: () => NaN,
  })

  await assert.rejects(svc.exportBundle({ scope: 'bogus' }), { code: 'PORTABLE_HTTP_INPUT' })
  await assert.rejects(svc.exportBundle({ scope: 'desk', include: null }), { code: 'PORTABLE_HTTP_INPUT' })
  await assert.rejects(svc.exportBundle({ scope: 'board', boardId: 'board-1', passphrase: 12345678 }), { code: 'PORTABLE_HTTP_INPUT' })

  const out = await svc.exportBundle({ scope: 'board', boardId: 'board-1' })
  assert.ok(out.fileName.endsWith('.egdesk'))
  const combined = exportedObjects.join('\n')
  assert.equal(combined.includes('private-secret.html'), false, 'view-source:file:// URI must be blanked')
  assert.equal(combined.includes('archive.zip'), false, 'jar:file:// URI must be blanked')
  assert.equal(combined.includes('"about:blank"'), true)
})

// ── 6. egdesk-recording-timeline.mjs ────────────────────────────────────────

test('RTL-01: openSession blocks symlink/hard-link targets, trailing-slash symlink dirs, and .. traversal', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-rtl-open-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const dir = path.join(temp, 'rec')
  const outside = path.join(temp, 'outside')
  const dirLink = path.join(temp, 'rec-link')
  await fsp.mkdir(dir)
  await fsp.mkdir(outside)
  await fsp.symlink(outside, dirLink)

  const victimSym = path.join(outside, 'victim-sym.txt')
  const victimHard = path.join(outside, 'victim-hard.txt')
  await fsp.writeFile(victimSym, 'DO-NOT-TOUCH-SYM\n')
  await fsp.writeFile(victimHard, 'DO-NOT-TOUCH-HARD\n')

  const symId = 'rec-20261216000001-aa11bb'
  const hardId = 'rec-20261216000002-cc22dd'
  await fsp.symlink(victimSym, path.join(dir, `${symId}.timeline.jsonl`))
  await fsp.link(victimHard, path.join(dir, `${hardId}.timeline.jsonl`))

  const svc = createRecordingTimelineService({ env: REC_ON, reorderWindowMs: 0 })

  const symRes = await svc.onRecordingEvent({ status: 'started', id: symId, startedAtMs: 1000, dir })
  assert.equal(symRes.ok, false)
  assert.equal(symRes.reason, 'file-unwritable')
  assert.equal(await fsp.readFile(victimSym, 'utf8'), 'DO-NOT-TOUCH-SYM\n')

  const hardRes = await svc.onRecordingEvent({ status: 'started', id: hardId, startedAtMs: 1000, dir })
  assert.equal(hardRes.ok, false)
  assert.equal(hardRes.reason, 'file-unwritable')
  assert.equal(await fsp.readFile(victimHard, 'utf8'), 'DO-NOT-TOUCH-HARD\n')

  const dirLinkRes = await svc.onRecordingEvent({ status: 'started', id: 'rec-20261216000003-ee33ff', startedAtMs: 1000, dir: `${dirLink}/` })
  assert.equal(dirLinkRes.ok, false)
  assert.equal(dirLinkRes.reason, 'dir-unwritable')
  assert.equal(fs.existsSync(path.join(outside, 'rec-20261216000003-ee33ff.timeline.jsonl')), false)

  const travRes = await svc.onRecordingEvent({ status: 'started', id: 'rec-20261216000004-112233', startedAtMs: 1000, dir: `${dir}/../outside` })
  assert.equal(travRes.ok, false)
  assert.equal(travRes.reason, 'invalid-session')
})

test('RTL-02: closeLeftoverTimelines rejects symlink dirs (including trailing slash) and null opts', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-rtl-leftover-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))
  const outside = path.join(temp, 'outside')
  const link = path.join(temp, 'dir-link')
  await fsp.mkdir(outside)
  await fsp.symlink(outside, link)

  const id = 'rec-20261216000005-445566'
  const tlPath = path.join(outside, `${id}.timeline.jsonl`)
  const original = `${JSON.stringify({ tMs: 0, wallMs: 1000, source: 'desk', cardId: null, kind: 'recording.start', data: { recordingId: id, startedAtMs: 1000 } })}\n`
  await fsp.writeFile(tlPath, original)
  await fsp.writeFile(path.join(outside, `${id}.json`), JSON.stringify({
    schema: 'egdesk-screen-recording/1',
    id,
    state: 'recording',
    runtime: { bridgePid: 999999 },
    file: `${id}.mp4`,
  }))

  assert.deepEqual(closeLeftoverTimelines(null), [])
  assert.deepEqual(closeLeftoverTimelines({ dir: link, isAlive: () => false }), [])
  assert.deepEqual(closeLeftoverTimelines({ dir: `${link}/`, isAlive: () => false }), [])
  assert.equal(await fsp.readFile(tlPath, 'utf8'), original, 'symlink dir target must remain byte-identical')
})

test('RTL-03: handleHttp blocks whitespace-padded bookend spoofing, far-future wallMs poisoning, late 405 setHeader, and coercion traps', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-rtl-http-'))
  t.after(() => fsp.rm(temp, { recursive: true, force: true }))

  let clock = 1_765_740_000_000
  const id = 'rec-20261216000006-778899'
  assert.doesNotThrow(() => createRecordingTimelineService(null))
  const svc = createRecordingTimelineService({ env: REC_ON, now: () => clock, reorderWindowMs: 0 })
  assert.equal((await svc.onRecordingEvent({ status: 'started', id, startedAtMs: clock, dir: temp })).ok, true)

  // 1) Whitespace-padded recording.start / recording.stop must be dropped, not written as real bookends.
  clock += 100
  const spoofRes = makeRes()
  await svc.handleHttp(
    makeReq('POST', RECORDING_TIMELINE_INGEST_PATH, {
      id,
      events: [
        { wallMs: clock, source: 'desk', kind: ' recording.stop ', data: { reason: 'spoofed' } },
        { wallMs: clock, source: 'desk', kind: 'recording.start\t', data: { recordingId: id } },
      ],
    }),
    spoofRes,
    new URL(`http://127.0.0.1:${PORT}${RECORDING_TIMELINE_INGEST_PATH}`),
  )
  assert.equal(spoofRes.status, 200)
  assert.equal(spoofRes.body.accepted, 0)

  // 2) Far-future wallMs must not poison lastFlushedWallMs for subsequent events.
  clock += 100
  const futureRes = makeRes()
  await svc.handleHttp(
    makeReq('POST', RECORDING_TIMELINE_INGEST_PATH, {
      id,
      events: [
        { wallMs: 9_999_999_999_999, source: 'browser', cardId: 'c1', kind: 'click', data: {} },
      ],
    }),
    futureRes,
    new URL(`http://127.0.0.1:${PORT}${RECORDING_TIMELINE_INGEST_PATH}`),
  )
  assert.equal(futureRes.status, 200)

  // 3) Coercion traps & cross-realm Uint8Array in terminal/chat/http handlers.
  assert.equal(svc.onTerminalOutput('term-1', TRAP), false)
  const crossRealmBytes = vm.runInNewContext('new Uint8Array([97, 98, 10])')
  assert.equal(svc.onTerminalOutput('term-1', crossRealmBytes, null), true)
  assert.equal(svc.onChatEvent({ type: 'chat.event', event: TRAP }), false)
  assert.equal(await svc.handleHttp(makeReq('POST', RECORDING_TIMELINE_INGEST_PATH), makeRes(), null), false)

  // 4) Non-string content-type trap & already-sent 405 response.
  const badCtRes = makeRes()
  await svc.handleHttp(
    makeReq('POST', RECORDING_TIMELINE_INGEST_PATH, { id, events: [] }, { 'content-type': TRAP }),
    badCtRes,
    new URL(`http://127.0.0.1:${PORT}${RECORDING_TIMELINE_INGEST_PATH}`),
  )
  assert.equal(badCtRes.status, 415)

  const sentRes = makeRes({ headersSent: true })
  await assert.doesNotReject(() => svc.handleHttp(
    makeReq('GET', RECORDING_TIMELINE_INGEST_PATH),
    sentRes,
    new URL(`http://127.0.0.1:${PORT}${RECORDING_TIMELINE_INGEST_PATH}`),
  ))
  assert.equal(sentRes.setHeaderCalls, 0)

  clock += 100
  await svc.onRecordingEvent({ status: 'stopped', id })
  const rows = (await fsp.readFile(path.join(temp, `${id}.timeline.jsonl`), 'utf8'))
    .split('\n').filter(Boolean).map(line => JSON.parse(line))

  assert.equal(rows.filter(r => r.kind === 'recording.stop').length, 1, 'only the real stop bookend may exist')
  assert.equal(rows.filter(r => r.kind === 'recording.start').length, 1, 'only the real start bookend may exist')
  assert.ok(rows.every(r => r.wallMs < 2_000_000_000_000), 'far-future ingest event must not poison session clock')
  const termRow = rows.find(r => r.kind === 'terminal.output')
  assert.deepEqual([termRow.data.bytes, termRow.data.lines], [3, 1])
})
