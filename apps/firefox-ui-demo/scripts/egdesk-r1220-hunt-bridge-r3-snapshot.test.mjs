import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229])

function tmpBase() {
  return fs.realpathSync.native(process.env.TMPDIR || os.tmpdir())
}

async function freePort(exclude = new Set()) {
  for (let i = 0; i < 25; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const p = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(err => (err ? reject(err) : resolve(p)))
      })
    })
    if (port >= 1024 && port <= 65535 && !FORBIDDEN_PORTS.has(port) && !exclude.has(port)) return port
  }
  throw new Error('Could not reserve free loopback port')
}

async function withBridge(t, fn) {
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-r3-snap-'))
  const dataDir = path.join(tmpDir, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  const bridgePort = await freePort()
  const appPort = await freePort(new Set([bridgePort]))
  const baseUrl = `http://127.0.0.1:${bridgePort}`
  const env = {
    ...process.env,
    EGDESK_BRIDGE_PORT: String(bridgePort),
    EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_DATA_DIR: dataDir,
    EGDESK_SCREEN_MAP: 'on',
    EGDESK_VPC: 'on',
    EGDESK_ENGINE_ANTIGRAVITY: 'off',
    EGDESK_CODEX_BIN: '/nonexistent/codex-disabled',
    EGDESK_CLAUDE_BIN: '/nonexistent/claude-disabled',
  }
  delete env.EGDESK_FIREFOX_PROFILE
  delete env.GEMINI_API_KEY
  delete env.OPENAI_API_KEY

  const child = spawn(process.execPath, ['helper/codex-bridge-server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })

  const reqJson = async (method, route, body) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: res.status, text, json }
  }

  try {
    let ready = false
    for (let i = 0; i < 80; i += 1) {
      try {
        const h = await reqJson('GET', '/health')
        if (h.status === 200 && h.json?.ok === true) { ready = true; break }
      } catch {}
      await new Promise(r => setTimeout(r, 100))
    }
    assert.equal(ready, true, `Isolated bridge failed to start: ${stderr}`)
    const cv = await reqJson('POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:r1220-r3',
      label: 'R1220 R3 Check',
      agentProfileId: 'r1220-agent',
      computeAccount: 'local:r1220',
      lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-pub'] },
    })
    assert.equal(cv.status, 201)
    await fn({ reqJson })
  } finally {
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', resolve)
      setTimeout(resolve, 3000).unref()
    })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

test('B3-1 & B3-2 & B3-3: nameless/numeric dropped snapshot windows, snapshot privacy filtering, and nested browserIdentity fields', async t => {
  await withBridge(t, async ({ reqJson }) => {
    const desk0 = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-pub', title: 'Pub' },
        cards: [
          { id: 'c-safe', type: 'browser', title: 'SAFE', host: 'docs.example.com' },
          { id: 'c-bi-url', type: 'browser', title: 'BI_URL', browserIdentity: { url: 'https://auth.openai.com/authorize' } },
          { id: 'c-bi-host', type: 'browser', title: 'BI_HOST', browserIdentity: { host: 'claude.ai' } },
          { id: 'c-bti-last', type: 'browser', title: 'BTI_LAST', browserToolIdentity: { lastObservedUrl: 'https://claude.ai/login' } },
          { id: 'c-bi-scope', type: 'browser', title: 'BI_SCOPE', browserIdentity: { scope: 'credentials' } },
          { id: 'c-bad-url-port', type: 'browser', title: 'BAD_URL_PORT', url: 'https://claude.ai:99999/login' },
        ],
      },
    })
    assert.equal(desk0.status, 201)

    await t.test('B3-3: nested browserIdentity/browserToolIdentity url/host/scope and malformed port URL are blocked', async () => {
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r3/feed', {
        tool: 'desk_inspect',
        leaseRevision: 1,
        params: {},
      })
      assert.equal(vpc.status, 200, vpc.text)
      assert.deepEqual(vpc.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
    })

    await t.test('B3-1a: nameless sole opaque snapshot window does not fall back to deskCurrent', async () => {
      const desk1 = await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: desk0.json.generation,
        reason: 'explicit',
        state: {
          agenda: { id: 'board-pub', title: 'Pub' },
          cards: [
            { id: 'c-pub-copy', type: 'browser', title: 'PUB_COPY' },
            { id: 'c-other-board', type: 'browser', title: 'OTHER', boardId: 'board-secret' },
          ],
        },
      })
      assert.equal(desk1.status, 201)
      await reqJson('POST', '/v1/screen/snapshot', {
        reason: 'turn',
        capturedAt: Date.now(),
        activeBoard: 'Pub',
        windows: [{ opaque: true, kind: 'browser', title: 'NAMELESS_SECRET' }],
      })
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r3/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
      const bc = await reqJson('GET', '/v1/brief/context')
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.deepEqual(vpc.json?.feed?.data?.cards ?? [], [])
      assert.deepEqual(bc.json?.cards ?? [], [])
      assert.deepEqual(di.json?.cards ?? [], [])
    })

    await t.test('B3-1b: numeric id 42 sole opaque snapshot window blocks deskCurrent card "42" and fallback', async () => {
      const cur = await reqJson('GET', '/v1/desk/current')
      const desk2 = await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: cur.json.generation,
        reason: 'explicit',
        state: {
          agenda: { id: 'board-pub', title: 'Pub' },
          cards: [
            { id: '42', type: 'browser', title: 'NUM_DESK_COPY' },
            { id: 'c-other', type: 'browser', title: 'OTHER', boardId: 'board-secret' },
          ],
        },
      })
      assert.equal(desk2.status, 201)
      await reqJson('POST', '/v1/screen/snapshot', {
        reason: 'turn',
        capturedAt: Date.now(),
        activeBoard: 'Pub',
        windows: [{ id: 42, opaque: true, kind: 'browser', title: 'NUM_SECRET' }],
      })
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r3/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
      const bc = await reqJson('GET', '/v1/brief/context')
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.deepEqual(vpc.json?.feed?.data?.cards ?? [], [])
      assert.deepEqual(bc.json?.cards ?? [], [])
      assert.deepEqual(di.json?.cards ?? [], [])
    })

    await t.test('B3-2: snapshot drops url, lastObservedUrl, host, privateBrowsing, and authRole without flags enabled', async () => {
      const cur = await reqJson('GET', '/v1/desk/current')
      await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: cur.json.generation,
        reason: 'explicit',
        state: { agenda: { id: 'board-pub', title: 'Pub' }, cards: [] },
      })
      await reqJson('POST', '/v1/screen/snapshot', {
        reason: 'turn',
        capturedAt: Date.now(),
        activeBoard: 'Pub',
        windows: [
          { id: 'c-safe', kind: 'browser', title: 'SAFE', host: 'docs.example.com' },
          { id: 'c-auth-url', kind: 'browser', title: 'AU', url: 'https://auth.openai.com/authorize' },
          { id: 'c-last-obs', kind: 'browser', title: 'LO', lastObservedUrl: 'https://claude.ai/login' },
          { id: 'c-auth-host', kind: 'browser', title: 'AH', host: 'claude.ai' },
          { id: 'c-priv-snap', kind: 'browser', title: 'PS', privateBrowsing: true },
          { id: 'c-auth-role', kind: 'browser', title: 'AR', authRole: true },
        ],
      })
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r3/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
      const bc = await reqJson('GET', '/v1/brief/context')
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.deepEqual(vpc.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(bc.json.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(di.json.cards.map(c => c.cardId), ['c-safe'])
    })
  })
})
