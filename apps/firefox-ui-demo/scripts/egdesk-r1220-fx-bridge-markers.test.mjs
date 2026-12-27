import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

const markers = [
  { PrivateBrowsing: true }, { 'private\u200bBrowsing': true }, { auth_opaque: true },
  { PRIVATE_BROWSING_ID: 1 }, { 'use-private-browsing': true }, { 'ａｕｔｈ＿ｏｐａｑｕｅ': true },
  { nested: [{ private_browsing: 'yes' }] }, { opaque: [true] }, { visibility: 'owner-private-dm' },
]

test('privacy markers cover normalized keys and nested containers without suppressing negative values', () => {
  for (const marker of markers) {
    const cards = [{ id: 'p', title: 'hidden', ...marker }, { id: 'x', aliasId: 'p', title: 'hidden' },
      { id: 'ok', private_browsing_id: '0', PrivateBrowsing: false, auth_opaque: false, title: 'safe' }]
    assert.deepEqual(clampScreenSnapshot({ windows: cards }).windows.map(w => w.id), ['ok'])
    assert.deepEqual(redactLegacyToolPayload({ cards }).cards.map(c => c.title), ['', '', 'safe'])
  }
})

const FORBIDDEN_PORTS = new Set([2828, 2829, 39218, 39219, 39228, 39229])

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

async function withBridge(fn) {
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-fx-bridge-'))
  const dataDir = path.join(tmpDir, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  const bridgePort = await freePort()
  const appPort = await freePort(new Set([bridgePort]))
  const baseUrl = `http://127.0.0.1:${bridgePort}`
  const env = {
    HOME: tmpDir, TMPDIR: tmpDir, PATH: process.env.PATH,
    EGDESK_BRIDGE_PORT: String(bridgePort),
    EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_DATA_DIR: dataDir,
    EGDESK_SCREEN_MAP: 'on',
    EGDESK_VPC: 'on',
    EGDESK_ENGINE_ANTIGRAVITY: 'off',
    EGDESK_CODEX_BIN: '/nonexistent/codex-disabled',
    EGDESK_CLAUDE_BIN: '/nonexistent/claude-disabled',
  }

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
      vpcId: 'vpc:r1220-fx-bridge',
      label: 'R1220 Bridge',
      agentProfileId: 'r1220-agent',
      computeAccount: 'local:r1220',
      lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-pub'] },
    })
    assert.equal(cv.status, 201)
    await fn({ reqJson })
  } finally {
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} resolve() }, 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}

for (const [name, variants] of [
  ['marker keys', markers.map((m, i) => ({ id: `p${i}`, title: 'hidden', ...m }))],
  ['alias order', [{ id: 'x', title: 'hidden' }, { id: 'y', title: 'hidden' },
    { opaque: true, aux: Array(4096).fill(0), id: 'x', cardId: 'y' }]],
]) {
  test(`four isolated HTTP responses: ${name}`, async () => {
    await withBridge(async ({ reqJson }) => {
      const cards = [{ id: 'ok', title: 'PUBLIC' }, ...variants].map(c => ({ ...c, kind: 'note', boardId: 'board-pub' }))
      const state = { agenda: { id: 'board-pub', title: 'Pub' }, cards }
      assert.equal((await reqJson('PUT', '/v1/desk/current', { parentGeneration: null, reason: 'explicit', state })).status, 201)
      const controls = cards.map(c => ({ label: c.title, windowId: c.id }))
      const windows = cards.map(c => ({ ...c, board: 'Pub' }))
      assert.equal((await reqJson('POST', '/v1/screen/snapshot', { activeBoard: 'Pub', windows, controls })).status, 200)
      const results = await Promise.all([
        reqJson('GET', '/v1/screen/snapshot'), reqJson('GET', '/v1/brief/context'), reqJson('GET', '/v1/desk/inspect'),
        reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-fx-bridge/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} }),
      ])
      for (const result of results) {
        assert.equal(result.status, 200)
        assert.match(result.text, /PUBLIC/)
        assert.doesNotMatch(result.text, /hidden/)
      }
    })
  })
}
