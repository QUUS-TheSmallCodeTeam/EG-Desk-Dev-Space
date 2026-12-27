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
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-vpc-byp-'))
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
      vpcId: 'vpc:r1220-byp',
      label: 'R1220 Bypass Check',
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

test('5A & 5B & 5C: VPC deskInspector and adjacent canvas endpoints block cross-source and flag bypasses', async t => {
  await withBridge(t, async ({ reqJson }) => {
    const saveDesk = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-pub', title: 'Pub' },
        cards: [
          { id: 'c-safe', type: 'browser', title: 'SAFE_CARD', runtimeState: { uri: 'https://docs.example.com/' } },
          { id: 'c-priv-cross', type: 'browser', title: 'PRIV_CROSS_DESK', privateBrowsing: true, runtimeState: { uri: 'https://docs.example.com/pc' } },
          { id: 'c-snap-cross', type: 'browser', title: 'PRIV_CROSS_SNAP', runtimeState: { uri: 'https://docs.example.com/sc' } },
          { id: 'c-role-upper', type: 'browser', title: 'ROLE_UPPER', role: 'AUTH' },
          { id: 'c-codex-trim', type: 'browser', title: 'CODEX_TRIM', codexRole: ' auth ' },
          { id: 'c-rs-opaque', type: 'browser', title: 'RS_OPAQUE', runtimeState: { opaque: true } },
          { id: 'c-rs-sens', type: 'browser', title: 'RS_SENS', runtimeState: { sensitive: true } },
          { id: 'c-rs-bti', type: 'browser', title: 'RS_BTI', runtimeState: { browserToolIdentity: { privateBrowsing: true } } },
          { id: 'c-sr-bti', type: 'browser', title: 'SR_BTI', sourceRef: { browserToolIdentity: { privateBrowsing: true } } },
          { id: 'c-host-claude', type: 'browser', title: 'HOST_CLAUDE', host: 'claude.ai' },
          { id: 'c-host-upper', type: 'browser', title: 'HOST_UPPER', host: 'CLAUDE.AI:443' },
          { id: 'c-host-malformed', type: 'browser', title: 'HOST_MALFORMED', host: 'user\x40docs.example.com' },
        ],
      },
    })
    assert.equal(saveDesk.status, 201)

    await t.test('5B: role uppercase, codexRole trimmed, runtimeState opaque/sensitive, nested browserToolIdentity, auth/malformed hosts blocked', async () => {
      const f = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-byp/feed', {
        tool: 'desk_inspect',
        leaseRevision: 1,
        params: {},
      })
      assert.equal(f.status, 200, f.text)
      assert.deepEqual(f.json.feed.data.cards.map(c => c.cardId), ['c-safe', 'c-snap-cross'])
    })

    const snap = await reqJson('POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Pub',
      windows: [
        { id: 'c-safe', kind: 'browser', title: 'SAFE_WIN', host: 'docs.example.com' },
        { id: 'c-priv-cross', kind: 'browser', title: 'LEAKED_VIA_SNAP', host: 'docs.example.com' },
        { id: 'c-snap-cross', kind: 'browser', title: 'MARKED_PRIV_IN_SNAP', opaque: true, host: 'docs.example.com' },
      ],
    })
    assert.equal(snap.status, 200)

    await t.test('5A: deskCurrent private card cannot leak via unflagged screenSnapshot window (and vice versa)', async () => {
      const f = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-byp/feed', {
        tool: 'desk_inspect',
        leaseRevision: 1,
        params: {},
      })
      assert.equal(f.status, 200, f.text)
      assert.deepEqual(f.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
      assert.equal(f.text.includes('LEAKED_VIA_SNAP'), false)
      assert.equal(f.text.includes('MARKED_PRIV_IN_SNAP'), false)
    })

    await t.test('5C-brief: GET /v1/brief/context strips private/auth/excluded/cross-source cards', async () => {
      const bc = await reqJson('GET', '/v1/brief/context')
      assert.equal(bc.status, 200, bc.text)
      assert.deepEqual(bc.json.cards.map(c => c.cardId), ['c-safe'])
    })

    await t.test('5C-offline: offline GET /v1/desk/inspect strips private/auth/excluded/cross-source cards', async () => {
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.equal(di.status, 200, di.text)
      assert.equal(di.json.live, false)
      assert.deepEqual(di.json.cards.map(c => c.cardId), ['c-safe'])
    })
  })
})
