// 임시 이름(승인 대기): Cycle AQ — Cross-Stack Adversarial E2E Regression Suite
// Covers Stack 1 (Multi-Engine Adapters, Antigravity Card MCP Stdio/Server, Profiles, Own-Tools),
// Stack 2 (Browser Procedure Recording, Disk Journal, Replay, Service, HTTP, Talk),
// and Stack 3 (Workflow Store/Runtime, MCP Cores, Page Tools, Claude Browser Route).
// Pure Node only (no Gecko/Firefox launches).

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createAntigravityCardMcpServer, createEgdeskReadOnlyCardReader } from './antigravity-card-mcp-server.mjs'
import { attachStdioMcpBridge } from './antigravity-card-mcp-stdio.mjs'
import { prepareAntigravityNeutralFolder } from './antigravity-engine-adapter.mjs'
import { createAntigravityEngineStatus, probeAntigravityEngine } from './antigravity-engine-auth.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { buildAntigravityResumeSummary, readPriorMessagesFromStore } from './antigravity-engine-resume.mjs'
import { buildControlRequest, classifyControlMessage, controlErrorResponse, createClaudePermissionBroker, routePermissionRequest } from './claude-engine-permissions.mjs'
import { createClaudeTranslator } from './claude-stream-translate.mjs'
import { createBriefMcpServer, resolveBriefBridgeOrigin } from './egdesk-brief-mcp-core.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { createProcedureHttp } from './egdesk-browser-procedure-http.mjs'
import { createActJournal } from './egdesk-browser-procedure-journal.mjs'
import { runProcedure } from './egdesk-browser-procedure-run.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { createProcedureTools, validateProcedureArgs } from './egdesk-browser-procedure-tools.mjs'
import { draftFromJournal, normalizeProcedure } from './egdesk-browser-procedure.mjs'
import { browserSchemaReady, claudeBrowserLive } from './egdesk-claude-browser-route.mjs'
import { createDeskMcpServer, resolveDeskBridgeBaseUrl } from './egdesk-desk-mcp-core.mjs'
import { createEngineProfilesHttpHandler } from './egdesk-engine-profiles-http.mjs'
import { normalizeProfileLabel, openEngineProfiles } from './egdesk-engine-profiles.mjs'
import { buildUnifiedActionCatalog, createEgdeskMcpServer, sanitizeGuidanceText, validateArgsAgainstSchema } from './egdesk-mcp-core.mjs'
import { loadOwnToolsIsolation } from './egdesk-own-tools-isolation.mjs'
import { prepareEngineFolder } from './egdesk-own-tools-wiring.mjs'
import { createPageToolsProvider } from './egdesk-page-tools.mjs'
import { createProcedureTalk } from './egdesk-procedure-talk.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import { openWorkflowStore, readLegacyFile } from './egdesk-workflow-store.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STDIO_SCRIPT = path.join(HERE, 'antigravity-card-mcp-stdio.mjs')

const SECRET_UPPER_AIZA = 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ12345'
const SECRET_LOWER_AIZA = 'aizasyabcdefghijklmnopqrstuvwxyz12345'
const SECRET_YA29_LOWER = 'ya29.a0AfB_byC1234567890abcdef'
const SECRET_YA29_UPPER = 'YA29.A0AfB_byC1234567890abcdef'
const SECRET_COOKIE = 'Cookie: session_id=supersecretcookie99'
const SECRET_KO_NFD = `${'비밀번호'.normalize('NFD')}: koSecretPass99`
const GATE_120_SAFE = '13,579토큰: PG'
const NFD_ZWC_PW_LABEL = '\u1107\u200B\u1175\u1106\u1175\u11AF\u1107\u1165\u11AB\u1112\u1169'

function makeDeepObject(depth) {
  let obj = { leaf: 'ok' }
  for (let i = 0; i < depth; i++) obj = { nested: obj }
  return obj
}

function sendRawHttp(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    const chunks = []
    let done = false
    const finish = (err, val) => {
      if (done) return
      done = true
      try { socket.destroy() } catch {}
      if (err) reject(err)
      else resolve(val)
    }
    const timer = setTimeout(() => finish(new Error('raw HTTP timeout')), 5000)
    timer.unref?.()
    socket.on('connect', () => socket.write(rawRequest))
    socket.on('data', chunk => chunks.push(chunk))
    socket.on('end', () => {
      clearTimeout(timer)
      const str = Buffer.concat(chunks).toString('utf8')
      const [head, ...rest] = str.split('\r\n\r\n')
      const status = Number((head.split('\r\n')[0] || '').split(' ')[1] || 0)
      const headers = {}
      for (const line of head.split('\r\n').slice(1)) {
        const idx = line.indexOf(':')
        if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim()
      }
      const rawBody = rest.join('\r\n\r\n')
      let body = rawBody
      if ((headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
        let out = ''
        let pos = 0
        while (pos < rawBody.length) {
          const crlf = rawBody.indexOf('\r\n', pos)
          if (crlf < 0) break
          const len = parseInt(rawBody.slice(pos, crlf).trim(), 16)
          if (!Number.isFinite(len) || len <= 0) break
          out += rawBody.slice(crlf + 2, crlf + 2 + len)
          pos = crlf + 2 + len + 2
        }
        body = out
      }
      finish(null, { status, headers, body })
    })
    socket.on('error', err => {
      clearTimeout(timer)
      if (chunks.length > 0) {
        const str = Buffer.concat(chunks).toString('utf8')
        const [head, ...rest] = str.split('\r\n\r\n')
        const status = Number((head.split('\r\n')[0] || '').split(' ')[1] || 0)
        finish(null, { status, headers: {}, body: rest.join('\r\n\r\n') })
      } else finish(err)
    })
  })
}

async function startTempServer(handler) {
  const srv = http.createServer((req, res) => {
    const port = srv.address().port
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
    Promise.resolve(handler(req, res, url, port)).then(handled => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end('{"error":"not_found"}')
      }
    }).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end('{"error":"internal"}')
      }
    })
  })
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: srv.address().port,
    close: () => new Promise(resolve => { srv.close(() => resolve()); srv.closeAllConnections?.() }),
  }
}

function waitChildExit(child, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', d => { stdout += d.toString('utf8') })
    child.stderr?.on('data', d => { stderr += d.toString('utf8') })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`child timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }) })
    child.once('error', err => { clearTimeout(timer); reject(err) })
  })
}

function withTempWorkspace(fn) {
  const tmpRoot = fs.mkdtempSync('/private/tmp/egd-aq-reg-')
  const outsideDir = path.join(tmpRoot, 'outside')
  fs.mkdirSync(outsideDir, { mode: 0o700 })
  const symDir = path.join(tmpRoot, 'symDir')
  fs.symlinkSync(outsideDir, symDir)
  return Promise.resolve().then(() => fn({ tmpRoot, outsideDir, symDir }))
    .finally(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))
}

test('Stack 1 — antigravity-card-mcp-stdio live child SSRF, depth>32, __proto__, invalid UTF-8, oversize, secret masking & clean EOF exit', async () => {
  for (const badUrl of ['http://169.254.169.254/latest/meta-data/mcp', 'http://evil.example:9999/mcp']) {
    const child = spawn(process.execPath, [STDIO_SCRIPT], {
      env: { PATH: process.env.PATH || '', EGDESK_CARD_MCP_URL: badUrl, EGDESK_CARD_MCP_NONCE: 'nonce-1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.end()
    const res = await waitChildExit(child)
    assert.equal(res.code, 2)
    assert.equal(res.stdout, '')
  }

  const server = createAntigravityCardMcpServer({
    cardReader: {
      async listCards() { return { status: 'ok', readOnly: true, count: 0, cards: [] } },
      async readCard() { return { isError: false, body: { status: 'read' } } },
    },
  })
  let child = null
  try {
    const { url } = await server.ensureStarted()
    const nonce = server.registerSession({ threadId: 't-stdio-live' })
    child = spawn(process.execPath, [STDIO_SCRIPT], {
      env: { PATH: process.env.PATH || '', EGDESK_CARD_MCP_URL: url, EGDESK_CARD_MCP_NONCE: nonce },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const lines = []
    let buf = ''
    child.stdout.on('data', d => {
      buf += d.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        lines.push(buf.slice(0, idx))
        buf = buf.slice(idx + 1)
      }
    })
    const sendWait = async (raw, n) => {
      child.stdin.write(raw)
      const deadline = Date.now() + 3000
      while (lines.length < n && Date.now() < deadline) await new Promise(r => setTimeout(r, 15))
      assert.ok(lines.length >= n, `missing reply #${n}`)
      return JSON.parse(lines[n - 1])
    }

    const deepReply = await sendWait(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: makeDeepObject(40) } })}\n`,
      1,
    )
    assert.equal(deepReply.error?.code, -32600)

    const protoReply = await sendWait(
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"egdesk_list_cards","arguments":{"__proto__":{"polluted":true},"constructor":{"x":1}}}}\n',
      2,
    )
    assert.equal(({}).polluted, undefined)
    assert.ok(protoReply.result?.content && !protoReply.error)

    const badUtf8Reply = await sendWait(
      Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":3,"method":"ping","x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]),
      3,
    )
    assert.equal(badUtf8Reply.error?.code, -32700)

    const overReply = await sendWait(`{"jsonrpc":"2.0","id":4,"method":"ping","pad":"${'a'.repeat(270 * 1024)}"}\n`, 4)
    assert.equal(overReply.error?.code, -32600)

    child.stdin.end()
    const exit = await waitChildExit(child)
    assert.equal(exit.code, 0)
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.stdin?.end?.() } catch {}
      try { child.kill('SIGKILL') } catch {}
    }
    await server.close()
  }

  // Secret masking on thrown error preserves Gate 120
  const input = new PassThrough()
  const output = new PassThrough()
  const outChunks = []
  output.on('data', d => outChunks.push(d.toString('utf8')))
  const bridge = attachStdioMcpBridge({
    input,
    output,
    forward: async () => {
      throw new Error(`err ${SECRET_UPPER_AIZA} ${SECRET_LOWER_AIZA} ${SECRET_YA29_LOWER} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`)
    },
  })
  input.write('{"jsonrpc":"2.0","id":9,"method":"ping"}\n')
  input.end()
  await bridge.drained()
  bridge.close()
  const errMsg = JSON.parse(outChunks.join('').trim()).error?.message || ''
  for (const leak of ['ABCDEFGHIJKLMNOPQRSTUVWXYZ12345', 'abcdefghijklmnopqrstuvwxyz12345', 'a0AfB_byC1234567890abcdef', 'A0AfB_byC1234567890abcdef', 'supersecretcookie99', 'koSecretPass99']) {
    assert.equal(errMsg.includes(leak), false, `leaked ${leak}`)
  }
  assert.equal(errMsg.includes(GATE_120_SAFE), true)
})

test('Stack 1 — antigravity-card-mcp-server HTTP attacks (Origin/null/Host/auth/405 Allow/invalid UTF-8/depth/chunked) & faulted scope fail-closed', async () => {
  const server = createAntigravityCardMcpServer({
    limits: { maxBodyBytes: 1024 },
    cardReader: { async listCards() { return { status: 'ok', cards: [] } }, async readCard() { return { isError: false, body: {} } } },
  })
  try {
    const { port } = await server.ensureStarted()
    const nonce = server.registerSession({ threadId: 't-srv' })
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })

    const noAuth = await sendRawHttp(port, `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${ping.length}\r\nConnection: close\r\n\r\n${ping}`)
    assert.equal(noAuth.status, 403)

    const evilHost = await sendRawHttp(port, `POST /mcp HTTP/1.1\r\nHost: evil.example:${port}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nContent-Type: application/json\r\nContent-Length: ${ping.length}\r\nConnection: close\r\n\r\n${ping}`)
    assert.equal(evilHost.status, 403)

    for (const origin of ['https://evil.example', 'null']) {
      const evilOrigin = await sendRawHttp(port, `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nContent-Type: application/json\r\nContent-Length: ${ping.length}\r\nConnection: close\r\n\r\n${ping}`)
      assert.equal(evilOrigin.status, 403, `Origin ${origin} must be 403`)
    }

    const m405 = await sendRawHttp(port, `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nConnection: close\r\n\r\n`)
    assert.equal(m405.status, 405)
    assert.match(m405.headers.allow || '', /POST/)

    const badUtf8Body = Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping","x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')])
    const badUtf8 = await sendRawHttp(port, Buffer.concat([
      Buffer.from(`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nContent-Type: application/json\r\nContent-Length: ${badUtf8Body.length}\r\nConnection: close\r\n\r\n`),
      badUtf8Body,
    ]))
    assert.equal(badUtf8.status, 400)

    const deepBody = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: makeDeepObject(40) })
    const deepRes = await sendRawHttp(port, `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(deepBody)}\r\nConnection: close\r\n\r\n${deepBody}`)
    assert.equal(JSON.parse(deepRes.body).error?.code, -32600)

    const overChunk = 'a'.repeat(1200)
    const chunked = await sendRawHttp(port, `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-EGDesk-Mcp-Nonce: ${nonce}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${overChunk.length.toString(16)}\r\n${overChunk}\r\n0\r\n\r\n`)
    assert.equal(chunked.status, 413)
  } finally {
    await server.close()
  }

  // Faulted resolveScope & bridge getChatStore fail closed
  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => ({ current: () => ({ state: { cards: [{ id: 'c1', type: 'memo', title: 'Private', text: 'secret' }] } }) }),
    resolveScope: () => { throw new Error('scope failure') },
  })
  assert.equal((await reader.listCards({ clientThreadId: 'th-1' })).cards.length, 0)
  const readRefused = await reader.readCard('c1', { clientThreadId: 'th-1' })
  assert.equal(readRefused.body?.status, 'refused')
  assert.equal(readRefused.body?.code, 'CARD_OUT_OF_SCOPE')

  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: { register: () => {} },
    publicEngines: () => [],
    sendJson: () => {},
    getDeskStore: () => ({ current: () => ({ state: { cards: [{ id: 'cB', type: 'memo', boardId: 'board-B', title: 'B', text: 'B' }] } }) }),
    getChatStore: () => { throw new Error('chatStore unavailable') },
  })
  try {
    const rpc = await wiring.mcpServer.handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'cB' } } },
      { clientThreadId: 'th-A', boardId: 'board-B' },
    )
    const body = JSON.parse(rpc.result.content[0].text)
    assert.equal(body.status, 'refused')
    assert.equal(body.code, 'CARD_OUT_OF_SCOPE')
  } finally {
    await wiring.dispose()
  }
})

test('Stack 1 — claude-engine-permissions smuggling/demotion/secrets & claude-stream-translate surrogates/paths', () => {
  const ctrl = buildControlRequest('req-1', 'set_permission_mode', {
    mode: 'default',
    permissionMode: 'bypassPermissions',
    dangerouslySkipPermissions: true,
  })
  assert.deepEqual(ctrl.request, { mode: 'default', subtype: 'set_permission_mode' })
  assert.throws(() => buildControlRequest('req-2', 'initialize', { extra: 'bypassPermissions' }))

  // permission_suggestions bypassPermissions refused, destination forced to 'session'
  const routedBad = routePermissionRequest({
    tool_name: 'Bash',
    tool_use_id: 'tu-bad',
    input: { command: 'ls' },
    permission_suggestions: [{ type: 'setMode', mode: 'bypassPermissions' }],
  }, { threadId: 't1', rpcId: 'r1', offerSessionGrant: true })
  assert.equal(routedBad.serverRequest.params.availableDecisions.includes('acceptForSession'), false)

  // Mid-flight demotion of offerSessionGrant
  let allowSession = true
  const broker = createClaudePermissionBroker({ threadId: 't1', offerSessionGrant: () => allowSession })
  const r = broker.request({
    type: 'control_request',
    request_id: 'cr-1',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      tool_use_id: 'tu-1',
      input: { command: 'echo ok' },
      permission_suggestions: [{ type: 'addRules', behavior: 'allow', destination: 'userSettings', rules: [{ toolName: 'Bash', ruleContent: 'echo ok' }] }],
    },
  }, { turnId: 'turn-1' })
  assert.equal(r.serverRequest.params.availableDecisions.includes('acceptForSession'), true)
  allowSession = false
  const denied = broker.respond(r.serverRequest.id, { decision: 'acceptForSession' })
  assert.equal(denied.write.response.response.behavior, 'deny')
  assert.equal(broker.respond(r.serverRequest.id, { decision: 'accept' }), null)

  // Error redaction preserves Gate 120
  const errOut = controlErrorResponse('req-e', `err ${SECRET_LOWER_AIZA} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`)
  assert.equal(errOut.response.error.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
  assert.equal(errOut.response.error.includes('A0AfB_byC1234567890abcdef'), false)
  assert.equal(errOut.response.error.includes('koSecretPass99'), false)
  assert.equal(errOut.response.error.includes('supersecretcookie99'), false)
  assert.equal(errOut.response.error.includes(GATE_120_SAFE), true)

  const classified = classifyControlMessage({
    type: 'control_response',
    response: { subtype: 'error', request_id: 'req-e', error: `bad ${SECRET_LOWER_AIZA} ${SECRET_YA29_UPPER}` },
  })
  assert.equal(classified.error.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
  assert.equal(classified.error.includes('A0AfB_byC1234567890abcdef'), false)

  // claude-stream-translate well-formed UTF-16 & sanitized file path
  const tr = createClaudeTranslator({ threadId: 't-surr', turnId: 'u-1' })
  const evs = tr.translate({
    type: 'assistant',
    message: {
      id: 'm1',
      content: [
        { type: 'text', text: 'hi\uD800there' },
        { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/tmp/a\u0000\n\uD800b.txt' } },
      ],
    },
  })
  const msgEv = evs.find(e => e.params?.item?.type === 'agentMessage')
  const fileEv = evs.find(e => e.params?.item?.type === 'fileChange')
  assert.equal(msgEv.params.item.text.isWellFormed(), true)
  assert.equal(fileEv.params.item.changes[0].path.isWellFormed(), true)
  assert.equal(/[\u0000\n]/.test(fileEv.params.item.changes[0].path), false)
})

test('Stack 1 — engine-profiles, profiles-http, own-tools, antigravity symlink ancestors, clocks, surrogates & clean modules', async () => {
  await withTempWorkspace(async ({ tmpRoot, outsideDir, symDir }) => {
    // Symlink ancestor blocked in engine-profiles, own-tools-wiring, antigravity-adapter & antigravity-auth
    const profSym = openEngineProfiles({ dataDir: path.join(symDir, 'profiles'), log: () => {} })
    assert.equal(profSym.status, 'unavailable')
    assert.equal(profSym.writable, false)
    assert.equal(fs.existsSync(path.join(outsideDir, 'profiles')), false)

    assert.equal(prepareEngineFolder(path.join(symDir, 'own-sub')), null)
    assert.equal(fs.existsSync(path.join(outsideDir, 'own-sub')), false)

    assert.equal(prepareAntigravityNeutralFolder({ dataDir: path.join(symDir, 'agy-data') }), null)
    assert.equal(fs.existsSync(path.join(outsideDir, 'agy-data')), false)
    assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: path.join(symDir, 'agy-tmp') } }), null)
    assert.equal(fs.existsSync(path.join(outsideDir, 'agy-tmp')), false)

    // Throwing/NaN clock & lone surrogate in engine-profiles
    const pDir = path.join(tmpRoot, 'prof-ok')
    fs.mkdirSync(pDir, { mode: 0o700 })
    fs.writeFileSync(path.join(pDir, 'engine-profiles.json'), '{corrupt', { mode: 0o600 })
    const profRec = openEngineProfiles({ dataDir: pDir, log: () => {}, now: () => { throw new Error('clock') } })
    assert.equal(profRec.status, 'recovered')
    assert.equal(fs.readdirSync(pDir).some(f => f.includes('NaN')), false)
    assert.equal(normalizeProfileLabel('Work\uD800'), null)

    // Profiles HTTP 405 Allow + error secret masking
    const fakeStore = {
      writable: true,
      list: () => [],
      add: () => { throw Object.assign(new Error(`err ${SECRET_LOWER_AIZA} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`), { code: 'PROFILE_FAIL', httpStatus: 400 }) },
    }
    const srv = await startTempServer((req, res, url, port) => createEngineProfilesHttpHandler({ profiles: fakeStore, port })(req, res, url))
    try {
      const m405 = await sendRawHttp(srv.port, `PUT /settings/engine-profiles HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nConnection: close\r\n\r\n`)
      assert.equal(m405.status, 405)
      assert.match(m405.headers.allow || '', /GET/)

      const body = JSON.stringify({ engine: 'claude', label: 'A' })
      const errRes = await sendRawHttp(srv.port, `POST /settings/engine-profiles HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`)
      const errMsg = JSON.parse(errRes.body).error
      assert.equal(errMsg.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
      assert.equal(errMsg.includes('A0AfB_byC1234567890abcdef'), false)
      assert.equal(errMsg.includes('koSecretPass99'), false)
      assert.equal(errMsg.includes(GATE_120_SAFE), true)
    } finally {
      await srv.close()
    }

    // Antigravity auth NaN clock + symlink TMPDIR
    const probeRes = await probeAntigravityEngine({
      env: { TMPDIR: path.join(symDir, 'probe-tmp') },
      resolve: () => '/usr/bin/true',
      run: async () => ({ status: 0, stdout: '1.5.24', stderr: '' }),
      now: () => NaN,
    })
    assert.equal(fs.existsSync(path.join(outsideDir, 'probe-tmp')), false)
    assert.equal(Number.isFinite(probeRes.checkedAt), true)

    const statusObj = createAntigravityEngineStatus({
      probe: async () => ({ installed: true, version: '1.5.24', versionStatus: 'verified', auth: { status: 'signedIn' }, models: [], checkedAt: NaN }),
      now: () => NaN,
    })
    assert.equal(Number.isFinite((await statusObj.refresh({ force: true })).checkedAt), true)

    // Genuinely clean Stack 1 modules: resume & own-tools-isolation stay fail-safe
    assert.deepEqual(readPriorMessagesFromStore({ listMessages: () => { throw new Error('boom') } }, 'th1'), { messages: [], totalCount: 0, truncated: false })
    assert.equal(buildAntigravityResumeSummary([{ role: 'user', text: 'hi' }]).includes('hi'), true)
    const iso = await loadOwnToolsIsolation(async () => { throw new Error('rpc down') }, '/tmp')
    assert.equal(iso.mcp, 'unchecked')
  })
})

test('Stack 2 — Browser Procedure privacy, disk journal, replay mid-flight demotion, HTTP & talk cross-conv isolation', async () => {
  await withTempWorkspace(async ({ tmpRoot, symDir }) => {
    for (const sensName of ['비밀번호', '비밀번호'.normalize('NFD'), '카드번호', '인증번호', NFD_ZWC_PW_LABEL, 'ｐａｓｓｗｏｒｄ']) {
      const norm = normalizeProcedure({
        name: 'Login',
        start: { url: 'https://shop.example/login' },
        params: [{ name: sensName, default: 'PlainSecretValue99!', sensitive: false }],
        steps: [{ id: 's1', op: 'fill', target: { label: '입력창' }, value: { param: sensName } }],
      })
      assert.equal(norm.ok, true)
      assert.equal(norm.procedure.params[0].sensitive, true)
      assert.equal(norm.procedure.params[0].default, null)
      assert.equal(norm.procedure.steps[0].person, true)
    }

    assert.equal(normalizeProcedure({
      name: 'ByName',
      start: { url: 'https://shop.example/login' },
      params: [],
      steps: [{ id: 's1', op: 'fill', target: { label: '입력', name: 'password' }, value: { text: 'pw123' } }],
    }).ok, false)

    assert.equal(normalizeProcedure({
      name: 'JsHref',
      start: { url: 'https://shop.example/home' },
      params: [],
      steps: [{ id: 's1', op: 'click', target: { label: 'Go', tag: 'a', href: 'javascript:alert(1)' } }],
    }).ok, false)

    assert.equal(normalizeProcedure({
      name: 'DataExpect',
      start: { url: 'https://shop.example/home' },
      params: [],
      steps: [{ id: 's1', op: 'click', target: { label: 'Go' }, expect: { kind: 'url', value: 'data:text/html,hi' } }],
    }).ok, false)

    const draft = draftFromJournal([{
      tool: 'egdesk_browser_fill', displaySafe: true, pageUrl: 'https://shop.example/login',
      expectedTarget: { label: '입력', name: '카드번호', role: 'textbox', href: 'javascript:alert(1)' },
      text: '4111-1111-1111-1111',
    }])
    assert.equal(draft.params[0].sensitive, true)
    assert.equal(draft.params[0].default, null)
    assert.equal(draft.steps[0].target.href, undefined)

    // Disk journal: symlink rejected, throwing clock safe, zero secrets or javascript: URLs persisted on disk
    assert.throws(() => openDiskActJournal({ filename: path.join(symDir, 'j.sqlite') }))
    const jDir = path.join(tmpRoot, 'j-dir')
    fs.mkdirSync(jDir, { mode: 0o700 })
    const jFile = path.join(jDir, 'act.sqlite')
    const journal = openDiskActJournal({ filename: jFile, now: () => { throw new Error('broken clock') } })
    try {
      journal.record('th1', 'card1', {
        runId: 'r1', tool: 'egdesk_browser_fill', displaySafe: true,
        pageUrl: 'https://shop.example/login',
        pageTitle: `Page ${SECRET_LOWER_AIZA}`,
        expectedTarget: { label: NFD_ZWC_PW_LABEL, role: 'textbox', value: 'ZwcSecret123!' },
        text: 'ZwcSecret123!',
        postcondition: { kind: 'target-value', value: 'ZwcSecret123!' },
      })
      journal.record('th1', 'card1', {
        runId: 'r1', tool: 'egdesk_browser_fill', displaySafe: true,
        pageUrl: 'https://shop.example/login',
        expectedTarget: { label: '입력', name: 'password', role: 'textbox', value: 'NameSecret456!' },
        text: 'NameSecret456!',
      })
      journal.record('th1', 'card1', {
        runId: 'r1', tool: 'egdesk_browser_navigate',
        url: 'javascript:alert(1)', pageUrl: 'https://shop.example/login',
      })
      const entriesStr = JSON.stringify(journal.lastRun('th1', 'card1'))
      for (const leak of ['ZwcSecret123!', 'NameSecret456!', 'abcdefghijklmnopqrstuvwxyz12345', 'javascript:alert(1)']) {
        assert.equal(entriesStr.includes(leak), false, `journal leaked ${leak}`)
      }
      const runsStr = JSON.stringify(journal.runs())
      assert.equal(runsStr.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
    } finally {
      journal.close()
    }
    const rawBytes = fs.readFileSync(jFile).toString('latin1')
    assert.equal(rawBytes.includes('ZwcSecret123!'), false)
    assert.equal(rawBytes.includes('NameSecret456!'), false)

    // In-memory journal clean contract
    const memJ = createActJournal({ maxEntries: 5, maxKeys: 2 })
    memJ.record('t1', 'c1', { runId: 'r1', tool: 'egdesk_browser_scroll' })
    assert.equal(memJ.lastRun('t1', 'c1').length, 1)

    // Procedure tools: mid-flight demotion stops after step 1; __proto__ in args rejected
    assert.notEqual(validateProcedureArgs('egdesk_browser_procedure_run', {
      procedureId: 'proc-0123456789ab',
      values: JSON.parse('{"__proto__":"x"}'),
    }), null)

    const run = { clientThreadId: 'th-p', conversationId: 'conv-p', browserBinding: { cards: [{ cardId: 'card-p1', permission: 'interact' }] } }
    const twoStep = {
      id: 'proc-0123456789ab', version: 1, name: 'Two Step',
      start: { url: 'https://shop.example/start', host: 'shop.example' }, params: [],
      steps: [{ id: 's1', op: 'scroll', direction: 'down' }, { id: 's2', op: 'scroll', direction: 'down' }],
    }
    let scrolls = 0
    const pTools = createProcedureTools({
      env: { EGDESK_BROWSER_PROCEDURES: 'on' },
      procedures: { list: () => [twoStep], get: () => twoStep, save: () => ({ ok: true }), update: () => ({ ok: true }), captureDraft: () => null },
      browser: {
        reflexScope: () => ({
          callTool: async name => {
            if (name === 'egdesk_browser_observe') return { observationId: 'o1', snapshot: { url: 'https://shop.example/start', revision: 1, interactiveElements: [] } }
            if (name === 'egdesk_browser_scroll') {
              scrolls++
              if (scrolls === 1) run.browserBinding.cards[0].permission = 'observe'
              return { status: 'ok' }
            }
            return { status: 'ok' }
          },
        }),
      },
    })
    const runOut = JSON.parse((await pTools.handle(run, { tool: 'egdesk_browser_procedure_run', arguments: { procedureId: twoStep.id, cardId: 'card-p1' }, callId: 'c1' })).contentItems[0].text)
    assert.equal(runOut.status, 'cannot_proceed')
    assert.equal(runOut.code, 'BROWSER_INTERACTION_NOT_GRANTED')
    assert.equal(scrolls, 1)

    // runProcedure: BROWSER_GRANT_REVOKED fail-closed, javascript: URL refused, confirmed[] never bypasses human_step, NaN clock safe
    const navRevoked = await runProcedure({
      procedure: { id: 'proc-0123456789ac', version: 1, name: 'Nav', start: { url: 'https://shop.example/a', host: 'shop.example' }, params: [], steps: [{ id: 's1', op: 'navigate', url: 'https://shop.example/b' }] },
      cardId: 'c1',
      clock: () => NaN,
      tools: {
        callTool: async name => {
          if (name === 'egdesk_browser_observe') return { observationId: 'o1', snapshot: { url: 'https://shop.example/a', revision: 1, interactiveElements: [] } }
          throw Object.assign(new Error('revoked'), { code: 'BROWSER_GRANT_REVOKED' })
        },
      },
    })
    assert.equal(navRevoked.status, 'cannot_proceed')
    assert.equal(navRevoked.code, 'BROWSER_GRANT_REVOKED')

    const jsNav = await runProcedure({
      procedure: { id: 'proc-0123456789ad', version: 1, name: 'JS', start: { url: 'https://shop.example/a', host: 'shop.example' }, params: [], steps: [{ id: 's1', op: 'navigate', url: 'javascript:alert(1)' }] },
      cardId: 'c1',
      tools: {
        callTool: async name => {
          if (name === 'egdesk_browser_observe') return { observationId: 'o1', snapshot: { url: 'https://shop.example/a', revision: 1, interactiveElements: [] } }
          throw new Error('must not execute javascript: navigate')
        },
      },
    })
    assert.equal(jsNav.status, 'cannot_proceed')

    const humanBypass = await runProcedure({
      procedure: { id: 'proc-0123456789ae', version: 1, name: 'PW', start: { url: 'https://shop.example/a', host: 'shop.example' }, params: [], steps: [{ id: 's1', op: 'fill', target: { label: NFD_ZWC_PW_LABEL }, value: { text: 'x' } }] },
      cardId: 'c1',
      confirmed: ['s1'],
      tools: {
        callTool: async name => {
          if (name === 'egdesk_browser_observe') return { observationId: 'o1', snapshot: { url: 'https://shop.example/a', revision: 1, interactiveElements: [{ ref: 'f1', tag: 'input', role: 'textbox', label: NFD_ZWC_PW_LABEL }] } }
          throw new Error('must not fill sensitive field')
        },
      },
    })
    assert.equal(humanBypass.status, 'human_step')

    // Procedure HTTP + Talk cross-conversation hijack blocked & throwing clock safe
    const wfStore = openWorkflowStore({ directory: path.join(tmpRoot, 'wf-proc') })
    const svc = createProcedureService({ store: wfStore, now: () => { throw new Error('clock') } })
    const talk = createProcedureTalk({
      enabled: () => true,
      procedures: () => svc,
      now: () => { throw new Error('clock') },
      client: {
        decide: async () => ({
          answers: {
            procedure_edit_confirm: { type: 'choice', choice: 'remove_step', confidence: 0.95, probabilities: [{ value: 'remove_step', probability: 0.95 }, { value: 'none', probability: 0.02 }] },
            procedure_edit_step: { type: 'choice', choice: 'step_2', confidence: 0.95, probabilities: [{ value: 'step_2', probability: 0.95 }, { value: 'none', probability: 0.02 }] },
          },
        }),
      },
    })
    const srv = await startTempServer((req, res, url, port) => createProcedureHttp({ service: svc, enabled: () => true, talk, port }).handle(req, res, url))
    try {
      const badUtf8 = Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')])
      const utf8Res = await sendRawHttp(srv.port, Buffer.concat([
        Buffer.from(`POST /v1/procedures HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nContent-Type: application/json\r\nContent-Length: ${badUtf8.length}\r\nConnection: close\r\n\r\n`),
        badUtf8,
      ]))
      assert.equal(utf8Res.status, 400)

      const saved = svc.save({
        name: 'Pay',
        source: { clientThreadId: 'th-A', cardId: 'card-1' },
        start: { url: 'https://shop.example/pay' },
        params: [],
        steps: [{ id: 's1', op: 'scroll', direction: 'down' }, { id: 's2', op: 'click', target: { label: '결제하기' }, confirm: 'payment' }],
      })
      assert.equal(saved.ok, true)
      talk.note({ clientThreadId: 'th-A', procedureId: saved.procedure.id })
      const ask = await talk.intent({ message: '2단계 빼줘', clientThreadId: 'th-A', turn: { conversationId: 'conv-A', runId: 'r1' } })
      assert.equal(ask.status, 'ask')
      assert.equal(Number.isFinite(talk.judgments()[0].at), true)

      const hijack = await talk.answer({ pendingId: ask.pendingId, answer: 'yes', turn: { conversationId: 'conv-EVIL', runId: 'r2' } })
      assert.equal(hijack.status, 'none')
      assert.equal(svc.get(saved.procedure.id).steps.length, 2)
    } finally {
      await srv.close()
      wfStore.close()
    }
  })
})

test('Stack 3 — Page Tools mid-flight demotion & obfuscated credentials; Workflow Store/Runtime; MCP Cores & Claude Browser Route', async () => {
  await withTempWorkspace(async ({ tmpRoot, outsideDir, symDir }) => {
    // 1) Page Tools mid-flight demotion & obfuscated credential labels
    let acts = 0
    const snapshot = {
      url: 'https://shop.example/form', title: 'Form', revision: 1, documentId: 'd1', text: ['Form'],
      interactiveElements: [
        { ref: 'lnk', tag: 'a', role: 'link', label: 'Details', href: 'https://shop.example/details' },
        { ref: 'pw-nfd', tag: 'input', role: 'textbox', label: NFD_ZWC_PW_LABEL, value: 'v1' },
        { ref: 'pw-fw', tag: 'input', role: 'textbox', label: 'ｐａｓｓｗｏｒｄ', value: 'v2' },
        { ref: 'pw-name', tag: 'input', role: 'textbox', label: '입력', name: 'password', value: 'v3' },
      ],
    }
    const run1 = { runId: 'r1', conversationId: 'c1', browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } }
    const pt1 = createPageToolsProvider({
      mode: () => 'on',
      browser: {
        async dispatch(_r, ev) {
          if (ev.tool === 'egdesk_browser_observe') return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ observationId: 'o1', snapshot }) }] }
          acts++
          return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ status: 'postcondition-observed' }) }] }
        },
      },
    })
    const struct = JSON.parse((await pt1.handle(run1, { tool: 'egdesk_card_read', arguments: { cardId: 'card-1', mode: 'structure' }, callId: 'rd1' })).contentItems[0].text)
    for (const ref of ['pw-nfd', 'pw-fw', 'pw-name']) {
      const el = struct.elements.find(e => e.ref === ref)
      assert.equal(el.act, 'person')
      assert.equal('value' in el, false)
      const typed = JSON.parse((await pt1.handle(run1, { tool: 'egdesk_card_type', arguments: { cardId: 'card-1', ref, text: '1234' }, callId: `t-${ref}` })).contentItems[0].text)
      assert.equal(typed.status, 'person_step')
    }
    assert.equal(acts, 0)

    const run2 = { runId: 'r2', conversationId: 'c2', browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } }
    const pt2 = createPageToolsProvider({
      mode: () => 'on',
      browser: {
        async dispatch(_r, ev) {
          if (ev.tool === 'egdesk_browser_observe') {
            run2.browserBinding.cards[0].permission = 'observe' // mid-flight demotion!
            return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ observationId: 'o2', snapshot }) }] }
          }
          acts++
          return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ status: 'postcondition-observed' }) }] }
        },
      },
    })
    const pressed = JSON.parse((await pt2.handle(run2, { tool: 'egdesk_card_press', arguments: { cardId: 'card-1', ref: 'lnk' }, callId: 'pr-d' })).contentItems[0].text)
    assert.equal(pressed.status, 'refused')
    assert.equal(pressed.code, 'PAGE_NO_INTERACT_GRANT')
    assert.equal(acts, 0)

    // 2) Workflow store symlink ancestor + WAL/SHM 0600 permissions
    fs.writeFileSync(path.join(outsideDir, 'legacy.json'), '{}', { mode: 0o600 })
    assert.throws(() => readLegacyFile(symDir, 'legacy.json'))
    const wfStore = openWorkflowStore({ directory: path.join(tmpRoot, 'wf-perm') })
    try {
      wfStore.records.insert('plan', 'p1', '{"ok":true}')
      for (const suffix of ['', '-wal', '-shm']) {
        const fp = `${wfStore.filename}${suffix}`
        if (fs.existsSync(fp)) assert.equal(fs.lstatSync(fp).mode & 0o077, 0)
      }
    } finally {
      wfStore.close()
    }

    // 3) Workflow runtime error secret masking + watchPopupLoad non-http rejection
    const rt = await openWorkflowRuntime({
      dataDir: path.join(tmpRoot, 'wf-rt'),
      ensureAuth: async () => true,
      getOwnerKey: () => 'owner-1',
      openStores: async () => { throw new Error(`open failed ${SECRET_LOWER_AIZA} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`) },
    })
    try {
      const err = rt.snapshot().taskError
      assert.equal(err.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
      assert.equal(err.includes('A0AfB_byC1234567890abcdef'), false)
      assert.equal(err.includes('koSecretPass99'), false)
      assert.equal(err.includes('supersecretcookie99'), false)
      assert.equal(err.includes(GATE_120_SAFE), true)
      assert.equal(rt.watchPopupLoad('card-1', 'javascript:alert(1)'), null)
      assert.equal(rt.watchPopupLoad('card-1', 'not-a-url'), null)
    } finally {
      await rt.close()
    }

    // 4) Brief/Desk/Unified MCP cores: getter-trap forged approval-receipt, nested __proto__, depth>32, NaN timeout, secrets & Gate 120
    assert.throws(
      () => resolveDeskBridgeBaseUrl({ baseUrl: `http://u:${SECRET_UPPER_AIZA}@evil.example:9999` }),
      err => !err.message.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ12345'),
    )
    assert.throws(
      () => resolveBriefBridgeOrigin({ baseUrl: `http://u:${SECRET_UPPER_AIZA}@evil.example:9999` }),
      err => !err.message.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ12345'),
    )

    const deskSrv = createDeskMcpServer({
      baseUrl: 'http://127.0.0.1:39218',
      fetchImpl: async () => { throw new Error(`boom ${SECRET_LOWER_AIZA} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`) },
    })
    const deskErr = JSON.parse((await deskSrv.callTool('desk_inspect', {})).content[0].text).error
    assert.equal(deskErr.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
    assert.equal(deskErr.includes('A0AfB_byC1234567890abcdef'), false)
    assert.equal(deskErr.includes('koSecretPass99'), false)
    assert.equal(deskErr.includes('supersecretcookie99'), false)
    assert.equal(deskErr.includes(GATE_120_SAFE), true)

    const briefSrv = createBriefMcpServer({
      baseUrl: 'http://127.0.0.1:39218',
      timeoutMs: NaN,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{"briefs":[]}' }),
    })
    let reads = 0
    const trapBlock = { type: 'approval-receipt', headline: 'Send', targetLabel: 'Team', previewLines: ['Note'] }
    Object.defineProperty(trapBlock, 'status', { enumerable: true, get() { return ++reads <= 2 ? 'pending' : 'approved' } })
    const trapBody = JSON.parse((await briefSrv.callTool('egdesk_present_brief', { title: 'T', dryRun: true, blocks: [trapBlock] })).content[0].text)
    assert.notEqual(trapBody?.brief?.blocks?.[0]?.status, 'approved')
    assert.equal((await briefSrv.callTool('egdesk_brief_list', {})).isError, undefined)
    assert.equal((await briefSrv.callTool('egdesk_brief_templates', { name: SECRET_LOWER_AIZA })).content[0].text.includes('abcdefghijklmnopqrstuvwxyz12345'), false)

    const gText = sanitizeGuidanceText(`${SECRET_LOWER_AIZA} ${SECRET_YA29_LOWER} ${SECRET_YA29_UPPER} ${SECRET_KO_NFD} ${GATE_120_SAFE}\n${SECRET_COOKIE}`, 400)
    assert.equal(gText.includes('abcdefghijklmnopqrstuvwxyz12345'), false)
    assert.equal(gText.includes('a0AfB_byC1234567890abcdef'), false)
    assert.equal(gText.includes('A0AfB_byC1234567890abcdef'), false)
    assert.equal(gText.includes('koSecretPass99'), false)
    assert.equal(gText.includes('supersecretcookie99'), false)
    assert.equal(gText.includes(GATE_120_SAFE), true)

    const annotateSchema = buildUnifiedActionCatalog().byName.get('desk_annotate').argsSchema
    assert.equal(validateArgsAgainstSchema(JSON.parse('{"kind":"widget","spec":{"nested":{"__proto__":{"pwn":true}}}}'), annotateSchema).ok, false)
    assert.equal(validateArgsAgainstSchema({ kind: 'widget', spec: makeDeepObject(40) }, annotateSchema).ok, false)

    const uniSrv = createEgdeskMcpServer({ baseUrl: 'http://127.0.0.1:39218', timeoutMs: NaN, fetchImpl: async () => ({ ok: false, status: 404, text: async () => '{}' }) })
    const g = await uniSrv.callTool('egdesk', {}, { sessionId: 's-1' })
    const tok = JSON.parse(g.content[0].text).sessionToken
    uniSrv.clearSession('s-1') // mid-flight session revocation
    const afterClear = JSON.parse((await uniSrv.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken: tok }, { sessionId: 's-1' })).content[0].text)
    assert.equal(afterClear.error?.code, 'GUIDANCE_REQUIRED')
    assert.equal((await uniSrv.callTool(SECRET_LOWER_AIZA, {})).content[0].text.includes('abcdefghijklmnopqrstuvwxyz12345'), false)

    // 5) Clean claude-browser-route fail-closed check
    assert.equal(claudeBrowserLive(null), false)
    assert.equal(browserSchemaReady({ claudeLive: () => { throw new Error('boom') }, claudeReady: () => true, codexReady: () => true })({ engineId: 'claude' }), false)
  })
})
