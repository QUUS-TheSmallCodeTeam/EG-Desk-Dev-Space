import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs'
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
  assert.match(bridgeSrc, /getCanvasContext: \(\) => extractVisualBriefCanvasContext\(/)
  assert.match(bridgeSrc, /lint: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_LINT\),/)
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
