import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs'
import { createBriefMcpServer, resolveBriefBridgeOrigin } from '../helper/egdesk-brief-mcp-core.mjs'
import { VISUAL_BRIEF_LIMITS } from '../helper/egdesk-brief-schema.mjs'
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { extractVisualBriefCanvasContext, guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bridgeSrc = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')

test('Visual Brief v2 and Side-Dock flags default ON, opt out cleanly, and register in BRIDGE_COMPOSITION', () => {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0]
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist in codex-bridge-server.mjs')

  for (const [flag, cap] of [
    ['EGDESK_VISUAL_BRIEF', 'visualBrief'],
    ['EGDESK_SIDE_DOCK', 'sideDock'],
    ['EGDESK_ONTOLOGY_LINT', 'ontologyLint'],
  ]) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} registered in BRIDGE_COMPOSITION`)
    const spreadLine = bridgeSrc
      .split('\n')
      .map(l => l.trim())
      .find(l => l.startsWith('...(') && l.includes(`process.env.${flag}`) && l.includes(`{ ${cap}: true }`))
    assert.ok(spreadLine, `capability spread for ${flag} -> ${cap} exists in /v1/state`)

    const evalCap = env => new Function('process', `${helperDecl}; return { ${spreadLine.replace(/,$/, '')} };`)({ env })
    for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
      assert.deepEqual(evalCap(onVal === undefined ? {} : { [flag]: onVal }), { [cap]: true })
    }
    for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' disabled ']) {
      const caps = evalCap({ [flag]: offVal })
      assert.deepEqual(caps, {})
      assert.equal(Object.hasOwn(caps, cap), false)
    }
  }
})

test('codex-bridge-server wires Visual Brief store/HTTP in dispatchBridgeRoute without altering pinned OPTIONS header', () => {
  assert.match(bridgeSrc, /import \{ createVisualBriefStore \} from '\.\/egdesk-brief-store\.mjs'/)
  assert.match(bridgeSrc, /import \{ createVisualBriefHttpHandler \} from '\.\/egdesk-brief-http\.mjs'/)
  assert.match(bridgeSrc, /const visualBriefStore = createVisualBriefStore\(\{ dataDir \}\)/)
  assert.match(bridgeSrc, /enabled: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_VISUAL_BRIEF\)/)
  assert.match(bridgeSrc, /getCanvasContext: \(\) => \{[\s\S]*?extractVisualBriefCanvasContext\(/)
  assert.match(bridgeSrc, /lint: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_LINT\),/)
  assert.match(bridgeSrc, /visualBrief: visualBriefEnabled, briefApi: visualBriefEnabled \? '\/v1\/brief' : null/)
  assert.match(bridgeSrc, /'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS'/, 'pinned CORS preflight header preserved')

  const dispatchStart = bridgeSrc.indexOf('async function dispatchBridgeRoute(req, res, url) {')
  assert.ok(dispatchStart > 0)
  const dispatchBody = bridgeSrc.slice(dispatchStart)
  assert.match(dispatchBody, /if \(await handleVisualBriefHttp\(req, res, url\)\) return/)
})

test('Visual Brief bridge HTTP handler supports present, latest, list, templates, POST dismiss, DELETE, SSE push, and =off opt-out', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-bridge-'))
  let enabled = true
  const events = []
  let port = 0
  const store = createVisualBriefStore({ dataDir: tmpDir })
  let handler = null

  const server = createServer(async (req, res) => {
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { error: 'Loopback origin required' })
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => enabled,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: event => events.push(event),
      clientCount: () => 2,
      getCanvasContext: () => extractVisualBriefCanvasContext({
        deskCurrent: {
          createdAt: 1700000000000,
          state: {
            agenda: { id: 'board-ops', title: '물류 보드' },
            cards: [
              {
                id: 'egd-browser-1',
                type: 'browser',
                runtimeState: { title: 'Docs', uri: `https://${['user', 'pass'].join(':')}@${'docs.example.com'}/private/path?token=secret123` },
              },
              {
                id: 'egd-browser-auth',
                type: 'browser',
                runtimeState: { title: 'Auth Tab', uri: 'https://accounts.google.com/o/oauth2/auth?client_id=123' },
              },
              {
                id: 'egd-memo-1',
                type: 'memo',
                runtimeState: { title: 'Memo Title', text: 'PRIVATE_MEMO_BODY_MUST_NOT_LEAK' },
              },
              {
                id: 'egd-ontology-1',
                type: 'ontology',
                runtimeState: { title: '기억 지도' },
              },
            ],
          },
        },
      }),
    })

    const base = `http://127.0.0.1:${port}`

    // 0. GET /v1/brief/context exposes sanitized open-board + card metadata only
    const ctxRes = await fetch(`${base}/v1/brief/context`)
    assert.equal(ctxRes.status, 200)
    const ctxJson = await ctxRes.json()
    assert.equal(ctxJson.ok, true)
    assert.equal(ctxJson.available, true)
    assert.equal(ctxJson.board.id, 'board-ops')
    assert.equal(ctxJson.board.title, '물류 보드')
    assert.equal(ctxJson.cards.length, 4)
    assert.equal(ctxJson.cards[0].host, 'docs.example.com')
    assert.equal(ctxJson.cards[1].host, undefined, 'auth-opaque host stripped')
    const serializedCtx = JSON.stringify(ctxJson)
    assert.equal(serializedCtx.includes('PRIVATE_MEMO_BODY_MUST_NOT_LEAK'), false)
    assert.equal(serializedCtx.includes('secret123'), false)
    assert.equal(serializedCtx.includes('user:pass'), false)
    assert.equal(serializedCtx.includes('accounts.google.com'), false)

    // 1. Present via local CLI/MCP (no Origin header)
    const presentRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bridge Wiring Brief',
        sourceAgent: 'claude-code',
        blocks: [{ type: 'hero', headline: 'Connected', summary: 'Visual Brief live on bridge' }],
      }),
    })
    assert.equal(presentRes.status, 201)
    const presentJson = await presentRes.json()
    assert.equal(presentJson.ok, true)
    assert.equal(presentJson.deliveredClients, 2)
    const briefId = presentJson.brief.id
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'brief.presented')
    assert.equal(events[0].brief.id, briefId)

    // 2. GET /v1/brief/latest + /v1/brief/list + /v1/brief/templates
    const latestJson = await (await fetch(`${base}/v1/brief/latest?includeHistory=1`)).json()
    assert.equal(latestJson.brief.id, briefId)
    assert.equal(latestJson.count, 1)

    const templatesJson = await (await fetch(`${base}/v1/brief/templates`)).json()
    assert.equal(templatesJson.ok, true)
    assert.ok(Array.isArray(templatesJson.templates) && templatesJson.templates.length >= 5)

    // 3. Firefox overlay dismiss via POST /v1/brief/:id/dismiss (no DELETE preflight needed)
    const dismissRes = await fetch(`${base}/v1/brief/${encodeURIComponent(briefId)}/dismiss`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser' },
    })
    assert.equal(dismissRes.status, 200)
    const dismissJson = await dismissRes.json()
    assert.equal(dismissJson.ok, true)
    assert.equal(events.at(-1).type, 'brief.dismissed')
    assert.equal(events.at(-1).id, briefId)

    // 4. Opt-out returns 404 VISUAL_BRIEF_DISABLED
    enabled = false
    const offRes = await fetch(`${base}/v1/brief/latest`)
    assert.equal(offRes.status, 404)
    const offJson = await offRes.json()
    assert.equal(offJson.code, 'VISUAL_BRIEF_DISABLED')
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 4 hardening: Visual Brief HTTP rejects oversized, malformed, wrong-type, and non-loopback requests and survives concurrent bursts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-hard-'))
  let port = 0
  const store = createVisualBriefStore({ dataDir: tmpDir })
  let handler = null

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => true,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: () => {},
      clientCount: () => 1,
    })
    const base = `http://127.0.0.1:${port}`

    // Non-loopback Origin rejected with 403
    const evilOrigin = await fetch(`${base}/v1/brief/latest`, {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(evilOrigin.status, 403)

    // Cross-site Sec-Fetch-Site rejected with 403
    const crossSite = await fetch(`${base}/v1/brief/context`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    })
    assert.equal(crossSite.status, 403)

    // Wrong Content-Type rejected with 415
    const wrongType = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"title":"x"}',
    })
    assert.equal(wrongType.status, 415)

    // Malformed JSON rejected with 400
    const badJson = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    })
    assert.equal(badJson.status, 400)

    // Oversized body (> maxBodyBytes) rejected with 413
    const oversized = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Big', summary: 'x'.repeat(VISUAL_BRIEF_LIMITS.maxBodyBytes + 1024) }),
    })
    assert.equal(oversized.status, 413)

    // 10 concurrent valid presents succeed with strictly unique monotonic seq
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => fetch(`${base}/v1/brief/present`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Concurrent Brief ${idx}`,
          blocks: [{ type: 'hero', headline: `Slide ${idx}`, summary: 'Concurrent test' }],
        }),
      }).then(async r => ({ status: r.status, body: await r.json() }))),
    )
    assert.ok(burst.every(r => r.status === 201 && r.body.ok === true))
    assert.equal(new Set(burst.map(r => r.body.seq)).size, 10)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 4 hardening: MCP port discovery honors env overrides, blocks non-loopback URLs, and reports actionable offline errors', async () => {
  assert.equal(resolveBriefBridgeOrigin({ env: { EGDESK_BRIDGE_PORT: '39911' } }), 'http://127.0.0.1:39911')
  assert.equal(resolveBriefBridgeOrigin({ env: { EGDESK_BRIEF_PORT: '39922', EGDESK_BRIDGE_PORT: '39911' } }), 'http://127.0.0.1:39922')
  assert.throws(() => resolveBriefBridgeOrigin({ baseUrl: 'https://evil.example:39911' }), TypeError)

  const mcp = createBriefMcpServer({
    port: 39998,
    fetchImpl: async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:39998'), { code: 'ECONNREFUSED' })
    },
  })
  const resp = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'egdesk_canvas_context', arguments: {} },
  })
  assert.equal(resp.result.isError, true)
  const payload = JSON.parse(resp.result.content[0].text)
  assert.equal(payload.ok, false)
  assert.equal(payload.error?.code, 'EGDESK_BRIDGE_UNREACHABLE')
  assert.match(payload.error?.message, /127\.0\.0\.1:39998.*EGDESK_BRIDGE_PORT/)
})

test('Phase 4 hardening: Ontology Phase 2-3 agency routes enforce origin, payload bounds, null-store 503, and flag opt-out', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const makeReq = ({ method = 'POST', pathname, origin = 'chrome://browser', token = binding.token, body = '{}', contentType = 'application/json' }) => ({
    method,
    url: pathname,
    headers: {
      host: '127.0.0.1:39999',
      origin,
      'x-egdesk-ontology-profile': binding.profileId,
      'x-egdesk-ontology-token': token,
      ...(method === 'POST' ? { 'content-type': contentType } : {}),
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (body !== null) yield Buffer.from(body)
    },
  })

  const callRoute = async (reqOpts, handlerOpts = {}) => {
    let reply = null
    const req = makeReq(reqOpts)
    await handleOntologyHttp(req, new URL(`http://127.0.0.1:39999${reqOpts.pathname}`), {
      binding,
      port: 39999,
      store: null,
      windowLog: () => true,
      lint: () => true,
      send: (status, data) => { reply = { status, data } },
      ...handlerOpts,
    })
    return reply
  }

  for (const pathname of ['/ontology/conflict/resolve', '/ontology/fact/forbid', '/ontology/lint/repair']) {
    // Non-loopback origin -> 403
    const evil = await callRoute({ pathname, origin: 'https://evil.example' })
    assert.equal(evil.status, 403, `${pathname} rejects external origin`)

    // Malformed JSON -> 400 ONTOLOGY_REQUEST_INVALID
    const badJson = await callRoute({ pathname, body: '{broken' })
    assert.equal(badJson.status, 400, `${pathname} rejects malformed JSON`)
    assert.equal(badJson.data.code, 'ONTOLOGY_REQUEST_INVALID')

    // Oversized body (> 8KB) -> 400 ONTOLOGY_REQUEST_INVALID
    const huge = await callRoute({ pathname, body: JSON.stringify({ pad: 'a'.repeat(12000) }) })
    assert.equal(huge.status, 400, `${pathname} rejects oversized body`)
    assert.equal(huge.data.code, 'ONTOLOGY_REQUEST_INVALID')

    // Null store -> 503 ONTOLOGY_STORE_UNAVAILABLE
    const noStore = await callRoute({ pathname, body: '{}' })
    assert.equal(noStore.status, 503, `${pathname} returns 503 when store unavailable`)
    assert.equal(noStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')
  }

  // Flag opt-out -> 404 ONTOLOGY_ROUTE_NOT_FOUND
  const lintOff = await callRoute({ method: 'GET', pathname: '/ontology/lint', body: null }, { lint: () => false })
  assert.equal(lintOff.status, 404)
  assert.equal(lintOff.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const repairOff = await callRoute({ pathname: '/ontology/lint/repair', body: '{}' }, { lint: () => false })
  assert.equal(repairOff.status, 404)
  assert.equal(repairOff.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const resolveOff = await callRoute({ pathname: '/ontology/conflict/resolve', body: '{}' }, { windowLog: () => false })
  assert.equal(resolveOff.status, 404)
  assert.equal(resolveOff.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')
})

test('Phase 5 persistence & disk safety: POST /v1/brief/:id/checklist persists across reload, broadcasts SSE, survives concurrent toggles, and recovers from corrupt JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-p5-'))
  const briefsDir = path.join(tmpDir, 'briefs')
  const jsonFile = path.join(briefsDir, 'visual-briefs.json')
  fs.mkdirSync(briefsDir, { recursive: true })
  // Seed corrupted truncated JSON on disk to verify safe cold-boot recovery.
  fs.writeFileSync(jsonFile, '{"version":2,"briefs":[{"id":"broken"', 'utf8')

  let enabled = true
  let port = 0
  const events = []
  const store = createVisualBriefStore({ dataDir: tmpDir })
  assert.equal(store.stats().count, 0, 'corrupt visual-briefs.json recovers cleanly to empty store')

  let handler = null
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => enabled,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: event => events.push(event),
      clientCount: () => 1,
    })
    const base = `http://127.0.0.1:${port}`

    // Present a brief with a 4-item checklist
    const presentRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Phase 5 Checklist Persistence',
        blocks: [
          {
            id: 'chk-main',
            type: 'checklist',
            title: 'Rollout Tasks',
            items: [
              { label: 'Step A', status: 'todo' },
              { label: 'Step B', status: 'todo' },
              { label: 'Step C', status: 'todo' },
              { label: 'Step D', status: 'done' },
            ],
          },
        ],
      }),
    })
    assert.equal(presentRes.status, 201)
    const { brief } = await presentRes.json()

    // Non-loopback Origin rejected -> 403
    const evil = await fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', itemIndex: 0, status: 'done' }),
    })
    assert.equal(evil.status, 403)

    // Oversized > 4KB body rejected -> 413
    const tooBig = await fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', itemIndex: 0, status: 'done', pad: 'x'.repeat(5000) }),
    })
    assert.equal(tooBig.status, 413)

    // Invalid status -> 400; out-of-range index -> 404
    const badStatus = await fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', itemIndex: 0, status: 'invalid-status' }),
    })
    assert.equal(badStatus.status, 400)

    const missingIdx = await fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', itemIndex: 99, status: 'done' }),
    })
    assert.equal(missingIdx.status, 404)

    // Concurrent checklist updates across items 0, 1, 2 -> all succeed + broadcast SSE
    const updates = await Promise.all([
      { itemIndex: 0, status: 'done' },
      { itemIndex: 1, status: 'in-progress' },
      { itemIndex: 2, status: 'done' },
      { itemIndex: 3, status: 'todo' },
    ].map(payload => fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', ...payload }),
    }).then(async r => ({ status: r.status, body: await r.json() }))))
    assert.ok(updates.every(u => u.status === 200 && u.body.ok === true))

    const checklistEvents = events.filter(e => e.type === 'brief.checklist.updated')
    assert.equal(checklistEvents.length, 4)

    // Reload brand-new store from disk -> every toggle persisted cleanly, zero .tmp leftovers
    const reloaded = createVisualBriefStore({ dataDir: tmpDir })
    const saved = reloaded.get(brief.id)
    assert.ok(saved)
    const chk = saved.blocks.find(b => b.id === 'chk-main')
    assert.deepEqual(chk.items.map(i => i.status), ['done', 'in-progress', 'done', 'todo'])
    const leftovers = fs.readdirSync(briefsDir).filter(f => f.endsWith('.tmp'))
    assert.deepEqual(leftovers, [], 'atomic persistence leaves zero .tmp files behind')

    // Opt-out disables checklist route cleanly
    enabled = false
    const offRes = await fetch(`${base}/v1/brief/${encodeURIComponent(brief.id)}/checklist`, {
      method: 'POST',
      headers: { Origin: 'chrome://browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockId: 'chk-main', itemIndex: 0, status: 'todo' }),
    })
    assert.equal(offRes.status, 404)
    assert.equal((await offRes.json()).code, 'VISUAL_BRIEF_DISABLED')
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 6 live updates: POST /v1/brief/:id/update updates in place, broadcasts SSE brief.updated, persists atomically, and enforces guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-p6-'))
  let enabled = true
  let port = 0
  const events = []
  let clock = 1700000100000
  const store = createVisualBriefStore({ dataDir: tmpDir, now: () => (clock += 500) })
  let handler = null

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => enabled,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: event => events.push(event),
      clientCount: () => 3,
    })
    const base = `http://127.0.0.1:${port}`

    // 1. Present initial brief
    const presentRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'brief-live-p6',
        title: 'Initial Draft',
        blocks: [{ type: 'hero', headline: 'Step 1', summary: 'Starting analysis' }],
      }),
    })
    assert.equal(presentRes.status, 201)
    const initial = (await presentRes.json()).brief

    // 2. Non-loopback Origin rejected -> 403
    const evil = await fetch(`${base}/v1/brief/brief-live-p6/update`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Blocked' }),
    })
    assert.equal(evil.status, 403)

    // 3. Wrong method GET -> 405
    const wrongMethod = await fetch(`${base}/v1/brief/brief-live-p6/update`)
    assert.equal(wrongMethod.status, 405)

    // 4. Unknown brief id -> 404 BRIEF_NOT_FOUND
    const unknown = await fetch(`${base}/v1/brief/no-such-brief/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Missing' }),
    })
    assert.equal(unknown.status, 404)
    assert.equal((await unknown.json()).code, 'BRIEF_NOT_FOUND')

    // 5. Oversized update payload -> 413 BODY_TOO_LARGE
    const huge = await fetch(`${base}/v1/brief/brief-live-p6/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'x'.repeat(VISUAL_BRIEF_LIMITS.maxBodyBytes + 1024) }),
    })
    assert.equal(huge.status, 413)

    // 6. Valid in-place update with appendBlocks -> preserves id + createdAt, bumps updatedAt, broadcasts SSE brief.updated
    const updRes = await fetch(`${base}/v1/brief/brief-live-p6/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Refined Brief',
        appendBlocks: [{ type: 'callout', tone: 'tip', title: 'Update', body: 'Added findings in place' }],
      }),
    })
    assert.equal(updRes.status, 200)
    const updJson = await updRes.json()
    assert.equal(updJson.ok, true)
    assert.equal(updJson.deliveredClients, 3)
    assert.equal(updJson.brief.id, 'brief-live-p6')
    assert.equal(updJson.brief.title, 'Refined Brief')
    assert.equal(updJson.brief.createdAt, initial.createdAt)
    assert.ok(updJson.brief.updatedAt > initial.createdAt, 'updatedAt strictly advances past createdAt')
    assert.equal(updJson.brief.blocks.length, 2)
    assert.equal(store.stats().count, 1, 'in-place update creates zero duplicate briefs')

    const updatedEvt = events.at(-1)
    assert.equal(updatedEvt.type, 'brief.updated')
    assert.equal(updatedEvt.id, 'brief-live-p6')
    assert.equal(updatedEvt.brief.blocks.length, 2)

    // 7. Markdown shorthand update replaces blocks cleanly and persists to disk
    const mdUpd = await fetch(`${base}/v1/brief/brief-live-p6/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        markdown: '# Final Brief\n\nSummary.\n\n> [!TIP] Persisted live update!\n',
      }),
    })
    assert.equal(mdUpd.status, 200)
    const reloaded = createVisualBriefStore({ dataDir: tmpDir })
    const saved = reloaded.get('brief-live-p6')
    assert.equal(saved.title, 'Refined Brief', 'markdown update without explicit title preserves existing title')
    assert.ok(saved.blocks.some(b => b.type === 'callout' && b.tone === 'tip'))
    const leftovers = fs.readdirSync(path.join(tmpDir, 'briefs')).filter(f => f.endsWith('.tmp'))
    assert.deepEqual(leftovers, [])

    // 8. Opt-out returns 404 VISUAL_BRIEF_DISABLED
    enabled = false
    const offRes = await fetch(`${base}/v1/brief/brief-live-p6/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Disabled' }),
    })
    assert.equal(offRes.status, 404)
    assert.equal((await offRes.json()).code, 'VISUAL_BRIEF_DISABLED')
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 8-9 hardening: POST /ontology/fact/record enforces origin, auth, payload bounds, null-store 503, windowLog=off 404, and duplicate_fact 409 rejection', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const makeReq = ({
    method = 'POST',
    pathname = '/ontology/fact/record',
    origin = 'chrome://browser',
    profileId = binding.profileId,
    token = binding.token,
    body = '{}',
    contentType = 'application/json',
  } = {}) => ({
    method,
    url: pathname,
    headers: {
      host: '127.0.0.1:39999',
      origin,
      'x-egdesk-ontology-profile': profileId,
      'x-egdesk-ontology-token': token,
      ...(method === 'POST' ? { 'content-type': contentType } : {}),
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (body !== null) yield Buffer.from(body)
    },
  })

  const callRoute = async (reqOpts = {}, handlerOpts = {}) => {
    let reply = null
    const pathname = reqOpts.pathname || '/ontology/fact/record'
    const req = makeReq({ ...reqOpts, pathname })
    await handleOntologyHttp(req, new URL(`http://127.0.0.1:39999${pathname}`), {
      binding,
      port: 39999,
      store: null,
      windowLog: () => true,
      send: (status, data, headers) => { reply = { status, data, headers: headers || {} } },
      ...handlerOpts,
    })
    return reply
  }

  // 1. Non-loopback Origin -> 403 ONTOLOGY_LOOPBACK_REQUIRED
  const evil = await callRoute({ origin: 'https://evil.example', body: JSON.stringify({ subjectTitle: 'Topic', factText: 'Blocked' }) })
  assert.equal(evil.status, 403)
  assert.equal(evil.data.code, 'ONTOLOGY_LOOPBACK_REQUIRED')

  // 2. Profile mismatch -> 409; invalid token -> 403
  const badProfile = await callRoute({ profileId: 'c'.repeat(64) })
  assert.equal(badProfile.status, 409)
  assert.equal(badProfile.data.code, 'ONTOLOGY_PROFILE_MISMATCH')

  const badToken = await callRoute({ token: 'd'.repeat(64) })
  assert.equal(badToken.status, 403)
  assert.equal(badToken.data.code, 'ONTOLOGY_TOKEN_REQUIRED')

  // 3. Malformed JSON -> 400 ONTOLOGY_REQUEST_INVALID
  const badJson = await callRoute({ body: '{broken-json' })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.data.code, 'ONTOLOGY_REQUEST_INVALID')

  // 4. Oversized payload (> 8KB) -> 400 ONTOLOGY_REQUEST_INVALID
  const huge = await callRoute({ body: JSON.stringify({ subjectTitle: 'Topic', factText: 'x'.repeat(12 * 1024) }) })
  assert.equal(huge.status, 400)
  assert.equal(huge.data.code, 'ONTOLOGY_REQUEST_INVALID')

  // 5. Null store or failing store provider -> 503 ONTOLOGY_STORE_UNAVAILABLE
  const noStore = await callRoute({ body: JSON.stringify({ subjectTitle: 'Topic', factText: 'Valid text' }) }, { store: null })
  assert.equal(noStore.status, 503)
  assert.equal(noStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')

  const failingStore = await callRoute(
    { body: JSON.stringify({ subjectTitle: 'Topic', factText: 'Valid text' }) },
    { store: async () => { throw new Error('store offline') } },
  )
  assert.equal(failingStore.status, 503)
  assert.equal(failingStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')

  // 6. windowLog=off, wrong method, or query string -> 404 ONTOLOGY_ROUTE_NOT_FOUND
  const flagOff = await callRoute({ body: JSON.stringify({ subjectTitle: 'Topic', factText: 'Valid text' }) }, { windowLog: () => false })
  assert.equal(flagOff.status, 404)
  assert.equal(flagOff.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const wrongMethod = await callRoute({ method: 'GET', body: null })
  assert.equal(wrongMethod.status, 404)
  assert.equal(wrongMethod.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const withQuery = await callRoute({ pathname: '/ontology/fact/record?extra=1' })
  assert.equal(withQuery.status, 404)
  assert.equal(withQuery.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  // 7. Live SQLite store: valid record -> 200, normalized duplicate -> 409 duplicate_fact (zero DB writes), revert -> re-record succeeds
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-onto-p9-'))
  let store = null
  try {
    const seed = JSON.parse(fs.readFileSync(path.join(appDir, 'overlay/resources/ontology/graph.json'), 'utf8'))
    store = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') })
    store.importGraph(seed)
    const baseline = store.readGraph()

    const created = await callRoute(
      {
        body: JSON.stringify({
          subjectTitle: 'Sprint Hardening',
          factText: 'Release window is Thursday 15:00',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(created.status, 200)
    assert.equal(created.headers['X-EGDesk-Ontology-Profile'], binding.profileId)
    assert.equal(created.data.status, 'recorded')
    assert.equal(created.data.createdSubject, true)
    assert.ok(created.data.factId && created.data.subjectId && created.data.changeId)

    const afterFirst = store.readGraph()
    const dup = await callRoute(
      {
        body: JSON.stringify({
          subjectTitle: 'Sprint Hardening',
          factText: '  release   window is THURSDAY 15:00  ',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(dup.status, 409)
    assert.equal(dup.headers['X-EGDesk-Ontology-Profile'], binding.profileId)
    assert.equal(dup.data.ok, false)
    assert.equal(dup.data.code, 'ONTOLOGY_DUPLICATE_FACT')
    assert.equal(dup.data.reason, 'duplicate_fact')
    assert.equal(dup.data.existingFactId, created.data.factId)
    assert.equal(dup.data.subjectId, created.data.subjectId)

    const afterDup = store.readGraph()
    assert.equal(afterDup.nodes.length, afterFirst.nodes.length, 'duplicate_fact writes zero nodes')
    assert.equal(afterDup.edges.length, afterFirst.edges.length, 'duplicate_fact writes zero edges')

    // Lossless revert restores exact baseline and allows re-recording the same fact cleanly
    const reverted = await callRoute(
      { pathname: '/ontology/log/revert', body: JSON.stringify({ changeId: created.data.changeId }) },
      { store },
    )
    assert.equal(reverted.status, 200)
    assert.equal(reverted.data.status, 'reverted')
    const afterRevert = store.readGraph()
    assert.equal(afterRevert.nodes.length, baseline.nodes.length)
    assert.equal(afterRevert.edges.length, baseline.edges.length)

    const reRecorded = await callRoute(
      {
        body: JSON.stringify({
          subjectTitle: 'Sprint Hardening',
          factText: 'Release window is Thursday 15:00',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(reRecorded.status, 200)
    assert.equal(reRecorded.data.status, 'recorded')
  } finally {
    try { store?.close() } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 8-9 bridge contract: Visual Brief HTTP accepts v4/v4.1 sequence + actions (focus-split) and exposes code-review-workbench template', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-p9-'))
  let port = 0
  const store = createVisualBriefStore({ dataDir: tmpDir })
  let handler = null

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => true,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: () => {},
      clientCount: () => 1,
    })
    const base = `http://127.0.0.1:${port}`

    const tplRes = await fetch(`${base}/v1/brief/templates`)
    assert.equal(tplRes.status, 200)
    const tplJson = await tplRes.json()
    assert.ok(tplJson.templates.some(t => t.name === 'code-review-workbench'), 'code-review-workbench template exposed')

    // Reject unsafe javascript: URL in actions block -> 400
    const unsafeRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Unsafe Action',
        blocks: [
          {
            type: 'actions',
            items: [{ type: 'open-url', label: 'XSS', url: 'javascript:alert(1)' }],
          },
        ],
      }),
    })
    assert.equal(unsafeRes.status, 400)

    const presentRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Phase 9 Sequence & Actions',
        blocks: [
          {
            type: 'sequence',
            title: 'Brief Action Flow',
            actors: [
              { id: 'agent', label: 'Agent' },
              { id: 'bridge', label: 'Bridge' },
            ],
            messages: [
              { from: 'agent', to: 'bridge', label: 'POST /v1/brief/present' },
              { from: 'bridge', to: 'agent', label: '201 Created', style: 'dashed' },
            ],
          },
          {
            type: 'actions',
            title: 'Workbench Actions',
            items: [
              {
                type: 'focus-split',
                label: 'Compare Side-by-Side',
                primary: { cardId: 'card-a', label: 'Card A' },
                secondary: { cardId: 'card-b', label: 'Card B' },
                ratio: 0.5,
              },
              { type: 'open-url', label: 'Docs', url: 'https://example.com/docs' },
            ],
          },
        ],
      }),
    })
    assert.equal(presentRes.status, 201)
    const body = await presentRes.json()
    assert.equal(body.ok, true)
    assert.deepEqual(body.brief.blocks.map(b => b.type), ['sequence', 'actions'])
    assert.equal(body.brief.blocks[1].items[0].type, 'focus-split')
    assert.equal(body.brief.blocks[1].items[0].primary.cardId, 'card-a')
    assert.equal(body.brief.blocks[1].items[0].secondary.cardId, 'card-b')
    assert.equal(body.brief.blocks[1].items[1].url, 'https://example.com/docs')
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 10 hardening: POST /ontology/fact/edit enforces origin, auth, payload bounds, null-store 503, windowLog=off 404, duplicate_fact 409, superseded 409, and lossless revert', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const makeReq = ({
    method = 'POST',
    pathname = '/ontology/fact/edit',
    origin = 'chrome://browser',
    profileId = binding.profileId,
    token = binding.token,
    body = '{}',
    contentType = 'application/json',
  } = {}) => ({
    method,
    url: pathname,
    headers: {
      host: '127.0.0.1:39999',
      origin,
      'x-egdesk-ontology-profile': profileId,
      'x-egdesk-ontology-token': token,
      ...(method === 'POST' ? { 'content-type': contentType } : {}),
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (body !== null) yield Buffer.from(body)
    },
  })

  const callRoute = async (reqOpts = {}, handlerOpts = {}) => {
    let reply = null
    const pathname = reqOpts.pathname || '/ontology/fact/edit'
    const req = makeReq({ ...reqOpts, pathname })
    await handleOntologyHttp(req, new URL(`http://127.0.0.1:39999${pathname}`), {
      binding,
      port: 39999,
      store: null,
      windowLog: () => true,
      send: (status, data, headers) => { reply = { status, data, headers: headers || {} } },
      ...handlerOpts,
    })
    return reply
  }

  // 1. Non-loopback Origin -> 403 ONTOLOGY_LOOPBACK_REQUIRED
  const evil = await callRoute({ origin: 'https://evil.example', body: JSON.stringify({ factId: 'f1', newFactText: 'Blocked' }) })
  assert.equal(evil.status, 403)
  assert.equal(evil.data.code, 'ONTOLOGY_LOOPBACK_REQUIRED')

  // 2. Profile mismatch -> 409; invalid token -> 403
  const badProfile = await callRoute({ profileId: 'c'.repeat(64) })
  assert.equal(badProfile.status, 409)
  assert.equal(badProfile.data.code, 'ONTOLOGY_PROFILE_MISMATCH')

  const badToken = await callRoute({ token: 'd'.repeat(64) })
  assert.equal(badToken.status, 403)
  assert.equal(badToken.data.code, 'ONTOLOGY_TOKEN_REQUIRED')

  // 3. Malformed JSON -> 400 ONTOLOGY_REQUEST_INVALID
  const badJson = await callRoute({ body: '{broken-json' })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.data.code, 'ONTOLOGY_REQUEST_INVALID')

  // 4. Oversized payload (> 8KB) -> 400 ONTOLOGY_REQUEST_INVALID
  const huge = await callRoute({ body: JSON.stringify({ factId: 'f1', newFactText: 'x'.repeat(12 * 1024) }) })
  assert.equal(huge.status, 400)
  assert.equal(huge.data.code, 'ONTOLOGY_REQUEST_INVALID')

  // 5. Null store or failing store provider -> 503 ONTOLOGY_STORE_UNAVAILABLE
  const noStore = await callRoute({ body: JSON.stringify({ factId: 'f1', newFactText: 'Updated text' }) }, { store: null })
  assert.equal(noStore.status, 503)
  assert.equal(noStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')

  const failingStore = await callRoute(
    { body: JSON.stringify({ factId: 'f1', newFactText: 'Updated text' }) },
    { store: async () => { throw new Error('store offline') } },
  )
  assert.equal(failingStore.status, 503)
  assert.equal(failingStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')

  // 6. windowLog=off, wrong method, or query string -> 404 ONTOLOGY_ROUTE_NOT_FOUND
  const flagOff = await callRoute({ body: JSON.stringify({ factId: 'f1', newFactText: 'Updated text' }) }, { windowLog: () => false })
  assert.equal(flagOff.status, 404)
  assert.equal(flagOff.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const wrongMethod = await callRoute({ method: 'GET', body: null })
  assert.equal(wrongMethod.status, 404)
  assert.equal(wrongMethod.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  const withQuery = await callRoute({ pathname: '/ontology/fact/edit?extra=1' })
  assert.equal(withQuery.status, 404)
  assert.equal(withQuery.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')

  // 7. Live SQLite store: unknown fact -> 404, no-op duplicate -> 409 duplicate_fact, valid edit -> 200, superseded edit -> 409, revert -> exact pre-edit restore
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-onto-p10-'))
  let store = null
  try {
    const seed = JSON.parse(fs.readFileSync(path.join(appDir, 'overlay/resources/ontology/graph.json'), 'utf8'))
    store = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') })
    store.importGraph(seed)

    const missing = await callRoute(
      { body: JSON.stringify({ factId: 'no-such-fact-id', newFactText: 'Updated value' }) },
      { store },
    )
    assert.equal(missing.status, 404)

    const created = await callRoute(
      {
        pathname: '/ontology/fact/record',
        body: JSON.stringify({
          subjectTitle: 'Sprint P10 Edit',
          factText: 'Release window is Thursday 15:00',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(created.status, 200)
    const afterRecord = store.readGraph()

    // Exact normalized no-op edit -> 409 ONTOLOGY_DUPLICATE_FACT with zero DB writes
    const noopDup = await callRoute(
      {
        body: JSON.stringify({
          factId: created.data.factId,
          newFactText: '  release   window is THURSDAY 15:00  ',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(noopDup.status, 409)
    assert.equal(noopDup.headers['X-EGDesk-Ontology-Profile'], binding.profileId)
    assert.equal(noopDup.data.ok, false)
    assert.equal(noopDup.data.code, 'ONTOLOGY_DUPLICATE_FACT')
    assert.equal(noopDup.data.reason, 'duplicate_fact')
    assert.equal(noopDup.data.existingFactId, created.data.factId)
    const afterDup = store.readGraph()
    assert.equal(afterDup.nodes.length, afterRecord.nodes.length)
    assert.equal(afterDup.edges.length, afterRecord.edges.length)

    // Valid edit -> 200, supersedes old fact and keeps history
    const edited = await callRoute(
      {
        body: JSON.stringify({
          factId: created.data.factId,
          newFactText: 'Release window moved to Friday 10:00',
          timeSlice: 'future',
        }),
      },
      { store },
    )
    assert.equal(edited.status, 200)
    assert.equal(edited.headers['X-EGDesk-Ontology-Profile'], binding.profileId)
    assert.ok(edited.data.factId && edited.data.factId !== created.data.factId)
    assert.ok(edited.data.changeId)

    const afterEdit = store.readGraph()
    const oldNode = afterEdit.nodes.find(n => n.id === created.data.factId)
    const newNode = afterEdit.nodes.find(n => n.id === edited.data.factId)
    assert.equal(oldNode.supersededBy, edited.data.factId)
    assert.equal(newNode.humanDecision, true)
    assert.equal(newNode.decisionOwner, 'person')
    assert.equal(newNode.value, 'Release window moved to Friday 10:00')

    // Re-editing already superseded fact -> 409
    const staleEdit = await callRoute(
      {
        body: JSON.stringify({
          factId: created.data.factId,
          newFactText: 'Another change on old fact',
        }),
      },
      { store },
    )
    assert.equal(staleEdit.status, 409)

    // Lossless revert restores exact pre-edit graph state
    const reverted = await callRoute(
      { pathname: '/ontology/log/revert', body: JSON.stringify({ changeId: edited.data.changeId }) },
      { store },
    )
    assert.equal(reverted.status, 200)
    assert.equal(reverted.data.status, 'reverted')
    const afterRevert = store.readGraph()
    assert.equal(afterRevert.nodes.length, afterRecord.nodes.length)
    assert.equal(afterRevert.edges.length, afterRecord.edges.length)
    const restoredOld = afterRevert.nodes.find(n => n.id === created.data.factId)
    assert.equal(restoredOld.supersededBy, undefined)
  } finally {
    try { store?.close() } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Phase 10 bridge contract: Visual Brief v5 HTTP exposes 15 block types and accepts quadrant + steps[].callout', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-vb-p10-'))
  let port = 0
  const store = createVisualBriefStore({ dataDir: tmpDir })
  let handler = null

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handler(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    handler = createVisualBriefHttpHandler({
      store,
      enabled: () => true,
      port,
      send: sendJson,
      readBody: readJsonBody,
      broadcast: () => {},
      clientCount: () => 1,
    })
    const base = `http://127.0.0.1:${port}`

    const tplRes = await fetch(`${base}/v1/brief/templates`)
    assert.equal(tplRes.status, 200)
    const tplJson = await tplRes.json()
    assert.equal(tplJson.blockTypes.length, 16)
    assert.ok(tplJson.blockTypes.includes('quadrant'))
    assert.ok(tplJson.blockTypes.includes('approval-receipt'))

    const presentRes = await fetch(`${base}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Phase 10 Quadrant & Callouts',
        blocks: [
          {
            id: 'q-main',
            type: 'quadrant',
            title: 'Impact vs Effort',
            xAxis: { low: 'Low Effort', high: 'High Effort' },
            yAxis: { low: 'Low Impact', high: 'High Impact' },
            quadrants: ['Quick Wins', 'Major Bets', 'Fill-Ins', 'Avoid'],
            points: [
              { label: 'Focus Capsule', x: 25, y: 90, tone: 'positive', cardRef: { cardId: 'card-a', label: 'Card A' } },
              { label: 'Clamped Point', x: 150, y: -20, tone: 'warning' },
            ],
          },
        ],
        steps: [
          {
            title: 'Inspect Focus Capsule',
            blockId: 'q-main',
            spotlight: { cardId: 'card-a', label: 'Card A' },
            callout: 'Check the unified capsule at bottom-right.',
          },
        ],
      }),
    })
    assert.equal(presentRes.status, 201)
    const body = await presentRes.json()
    assert.equal(body.ok, true)
    assert.equal(body.brief.blocks[0].type, 'quadrant')
    assert.equal(body.brief.blocks[0].points[1].x, 100)
    assert.equal(body.brief.blocks[0].points[1].y, 0)
    assert.equal(body.brief.steps[0].callout, 'Check the unified capsule at bottom-right.')
  } finally {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
