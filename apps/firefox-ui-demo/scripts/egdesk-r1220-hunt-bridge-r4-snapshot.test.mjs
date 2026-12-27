import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'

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
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-r4-snap-'))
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
      vpcId: 'vpc:r1220-r4',
      label: 'R1220 R4 Check',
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

test('P3-2: clampScreenSnapshot drops wrapped invalid-port URLs and scheme-relative auth URLs', () => {
  const clamped = clampScreenSnapshot({
    activeBoard: 'Pub',
    windows: [
      { id: 'c-safe', kind: 'browser', title: 'SAFE', url: 'https://docs.example.com/' },
      { id: 'c-view-source', kind: 'browser', title: 'VS', url: 'view-source:https://claude.ai:99999/login' },
      { id: 'c-blob', kind: 'browser', title: 'BLOB', url: 'blob:https://claude.ai:99999/uuid' },
      { id: 'c-neterr', kind: 'browser', title: 'NETERR', url: 'about:neterror?u=https%3A%2F%2Fclaude.ai%3A99999%2Flogin' },
      { id: 'c-scheme-rel', kind: 'browser', title: 'REL', url: '//claude.ai/login' },
    ],
  })
  assert.deepEqual(clamped.windows.map(w => w.id), ['c-safe'])
})

test('P3-3: clampScreenSnapshot removes duplicate unflagged window matching a dropped private window id', () => {
  const clamped = clampScreenSnapshot({
    activeBoard: 'Pub',
    windows: [
      { id: 'c-dup', opaque: true, kind: 'browser', title: 'OPAQUE_ORIG' },
      { id: 'c-dup', kind: 'browser', title: 'DUP_COPY' },
      { id: 'c-safe', kind: 'browser', title: 'SAFE' },
    ],
  })
  assert.deepEqual(clamped.windows.map(w => w.id), ['c-safe'])
})

test('P3-1 & P3-4 & P3-5: live bridge blocks snapshot metadata parity drift and wrapped invalid-port deskCurrent URLs', async t => {
  await withBridge(t, async ({ reqJson }) => {
    await t.test('P3-4: deskCurrent wrapped invalid-port and scheme-relative auth URLs are blocked across all 3 paths', async () => {
      const save = await reqJson('PUT', '/v1/desk/current', {
        parentGeneration: null,
        reason: 'explicit',
        state: {
          agenda: { id: 'board-pub', title: 'Pub' },
          cards: [
            { id: 'c-safe', type: 'browser', title: 'SAFE', url: 'https://docs.example.com/' },
            { id: 'c-view-source', type: 'browser', title: 'VS', url: 'view-source:https://claude.ai:99999/login' },
            { id: 'c-blob', type: 'browser', title: 'BLOB', url: 'blob:https://claude.ai:99999/uuid' },
            { id: 'c-neterr', type: 'browser', title: 'NETERR', url: 'about:neterror?u=https%3A%2F%2Fclaude.ai%3A99999%2Flogin' },
            { id: 'c-scheme-rel', type: 'browser', title: 'REL', url: '//claude.ai/login' },
          ],
        },
      })
      assert.equal(save.status, 201)
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r4/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
      const bc = await reqJson('GET', '/v1/brief/context')
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.deepEqual(vpc.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(bc.json.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(di.json.cards.map(c => c.cardId), ['c-safe'])
    })

    await t.test('P3-1 & P3-5: snapshot windows with originAttributes, nested browserIdentity, privateDm, authOpaque, string privateBrowsing, and forbidden scope/visibility are blocked across all 3 paths', async () => {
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
          { id: 'c-oa-priv', kind: 'browser', title: 'OA', originAttributes: { privateBrowsingId: 1 } },
          { id: 'c-bi-oa-priv', kind: 'browser', title: 'BIOA', browserIdentity: { originAttributes: { privateBrowsingId: 1 } } },
          { id: 'c-rt-bi', kind: 'browser', title: 'RTBI', runtimeState: { browserIdentity: { privateBrowsing: true, url: 'https://claude.ai/login' } } },
          { id: 'c-str-pb', kind: 'browser', title: 'STRPB', privateBrowsing: 'true' },
          { id: 'c-str-pbid', kind: 'browser', title: 'STRPBID', privateBrowsingId: '1' },
          { id: 'c-dm', kind: 'browser', title: 'DM', privateDm: true },
          { id: 'c-ao', kind: 'browser', title: 'AO', authOpaque: true },
          { id: 'c-scope', kind: 'browser', title: 'SC', scope: 'credentials' },
          { id: 'c-vis', kind: 'browser', title: 'VIS', visibility: 'owner_private_dm' },
        ],
      })
      const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r4/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
      const bc = await reqJson('GET', '/v1/brief/context')
      const di = await reqJson('GET', '/v1/desk/inspect')
      assert.deepEqual(vpc.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(bc.json.cards.map(c => c.cardId), ['c-safe'])
      assert.deepEqual(di.json.cards.map(c => c.cardId), ['c-safe'])
    })
  })
})
