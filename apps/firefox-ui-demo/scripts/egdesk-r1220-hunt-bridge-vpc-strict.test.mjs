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
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-vpc-strict-'))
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
      vpcId: 'vpc:r1220-strict',
      label: 'R1220 Strict Check',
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

test('F4-1 & F4-2 & F4-3 & F4-4: strict host, nested scope/flags, sole opaque snapshot window, and no silent fallback', async t => {
  await withBridge(t, async ({ reqJson }) => {
    const saveDesk = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-pub', title: 'Pub' },
        cards: [
          { id: 'c-safe', type: 'browser', title: 'SAFE', host: 'docs.example.com:8443' },
          { id: 'c-bad-port', type: 'browser', title: 'BP1', host: 'claude.ai:notaport' },
          { id: 'c-bad-port2', type: 'browser', title: 'BP2', host: 'claude.ai:99999' },
          { id: 'c-bad-v6', type: 'browser', title: 'BV6', host: '[invalid]' },
          { id: 'c-rs-kind', type: 'browser', title: 'RK', runtimeState: { kind: 'credentials' } },
          { id: 'c-rs-type', type: 'browser', title: 'RT', runtimeState: { type: 'owner_private_dm' } },
          { id: 'c-bi-opaque', type: 'browser', title: 'BIO', browserIdentity: { opaque: true } },
          { id: 'c-bti-excl', type: 'browser', title: 'BTIE', browserToolIdentity: { userExcluded: true } },
          { id: 'c-bti-auth', type: 'browser', title: 'BTIA', browserToolIdentity: { authRole: true } },
        ],
      },
    })
    assert.equal(saveDesk.status, 201)

    await t.test('F4-1: invalid host ports and malformed IPv6 fail closed while valid host:port passes', async () => {
      const f = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-strict/feed', {
        tool: 'desk_inspect',
        leaseRevision: 1,
        params: {},
      })
      assert.equal(f.status, 200, f.text)
      assert.deepEqual(f.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
    })

    await t.test('F4-2: runtimeState.kind/type forbidden scopes and browserIdentity/browserToolIdentity flags blocked', async () => {
      const bc = await reqJson('GET', '/v1/brief/context')
      assert.equal(bc.status, 200, bc.text)
      assert.deepEqual(bc.json.cards.map(c => c.cardId), ['c-safe'])
    })

    await t.test('F4-4: brief/context and offline desk/inspect do not fall back to deskCurrent when all snapshot windows are filtered as private', async () => {
      const saveF44 = await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: saveDesk.json.generation,
        reason: 'explicit',
        state: {
          agenda: { id: 'board-pub', title: 'Pub' },
          cards: [
            { id: 'c-priv-only', type: 'browser', title: 'PRIV_ONLY', privateBrowsing: true },
            { id: 'c-other-board', type: 'browser', title: 'OTHER_BOARD', boardId: 'board-secret' },
          ],
        },
      })
      assert.equal(saveF44.status, 201)
      const putSnap = await reqJson('POST', '/v1/screen/snapshot', {
        reason: 'turn',
        capturedAt: Date.now(),
        activeBoard: 'Pub',
        windows: [{ id: 'c-priv-only', kind: 'browser', title: 'PO_WIN', host: 'docs.example.com' }],
      })
      assert.equal(putSnap.status, 200)

      const bc = await reqJson('GET', '/v1/brief/context')
      assert.equal(bc.status, 200, bc.text)
      assert.deepEqual(bc.json.cards, [])

      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.equal(di.status, 200, di.text)
      assert.equal(di.json.live, false)
      assert.deepEqual(di.json.cards, [])
    })

    await t.test('F4-3: sole opaque window c-snap-only in screenSnapshot blocks deskCurrent leak across vpc, brief, and offline inspect', async () => {
      const deskNow = await reqJson('GET', '/v1/desk/current')
      const saveF43 = await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: deskNow.json.generation,
        reason: 'explicit',
        state: {
          agenda: { id: 'board-pub', title: 'Pub' },
          cards: [
            { id: 'c-snap-only', type: 'browser', title: 'SNAP_ONLY_DESK_COPY', host: 'docs.example.com' },
            { id: 'c-other-visible', type: 'browser', title: 'OTHER_VISIBLE', host: 'docs.example.com' },
          ],
        },
      })
      assert.equal(saveF43.status, 201)
      const putSnap = await reqJson('POST', '/v1/screen/snapshot', {
        reason: 'turn',
        capturedAt: Date.now(),
        activeBoard: 'Pub',
        windows: [{ id: 'c-snap-only', kind: 'browser', title: 'SO_WIN', opaque: true, host: 'docs.example.com' }],
      })
      assert.equal(putSnap.status, 200)

      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-strict/feed', {
        tool: 'desk_inspect',
        leaseRevision: 1,
        params: {},
      })
      assert.equal(vpc.text.includes('c-snap-only'), false, `vpc leaked c-snap-only: ${vpc.text}`)

      const bc = await reqJson('GET', '/v1/brief/context')
      assert.equal(bc.status, 200, bc.text)
      assert.deepEqual(bc.json.cards, [])

      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.equal(di.status, 200, di.text)
      assert.equal(di.json.live, false)
      assert.deepEqual(di.json.cards, [])
    })
  })
})
