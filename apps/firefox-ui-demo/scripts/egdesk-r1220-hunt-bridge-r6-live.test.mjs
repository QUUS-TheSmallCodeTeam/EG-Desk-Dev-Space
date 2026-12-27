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

async function withBridge(fn) {
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-r6-live-'))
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
      vpcId: 'vpc:r1220-r6',
      label: 'R1220 R6 Live',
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

async function readAllThreePaths(reqJson) {
  const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-r6/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
  const brief = await reqJson('GET', '/v1/brief/context')
  const inspect = await reqJson('GET', '/v1/desk/inspect')
  assert.equal(vpc.status, 200)
  assert.equal(brief.status, 200)
  assert.equal(inspect.status, 200)
  const ids = list => (list || []).map(c => c.cardId || c.id)
  return {
    vpc: ids(vpc.json?.feed?.data?.cards),
    brief: ids(brief.json?.cards),
    inspect: ids(inspect.json?.cards),
  }
}

test('R6-1 & R6-4 live: slashless wss, C0/zero-width/multi-u/reader URLs, ctrl ref id, and object cardId transitive alias blocked on all 3 paths', async () => {
  await withBridge(async ({ reqJson }) => {
    const put = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-pub', title: 'Pub' },
        cards: [
          { id: 'c-safe', type: 'browser', title: 'SAFE', url: 'https://docs.example.com/', boardId: 'board-pub' },
          { id: 'c-wss-noslash', type: 'browser', title: 'WSS_NOSLASH', url: 'wss:claude.ai/ws', boardId: 'board-pub' },
          { id: 'c-c0-vs', type: 'browser', title: 'C0_VS', url: '\x00view-source:https://claude.ai/login', boardId: 'board-pub' },
          { id: 'c-multi-u', type: 'browser', title: 'MULTI_U', url: 'about:neterror?U=https://docs.example.com&U=https://claude.ai/login', boardId: 'board-pub' },
          { id: 'c-priv\x01', type: 'browser', title: 'CTRL_ORIG', opaque: true, boardId: 'board-pub' },
          { id: 'c-cross-a', type: 'browser', title: 'CROSS_ORIG', opaque: true, boardId: 'board-pub' },
          { id: 'c-cross-b', type: 'browser', title: 'CROSS_ALIAS_LEAK', boardId: 'board-pub' },
        ],
      },
    })
    assert.equal(put.status, 201)
    const snap = await reqJson('POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Pub',
      windows: [
        { id: 'c-safe', kind: 'browser', title: 'SAFE', url: 'https://docs.example.com/', board: 'Pub' },
        { id: 'c-wss-noslash', kind: 'browser', title: 'WSS_NOSLASH', url: 'wss:claude.ai/ws', board: 'Pub' },
        { id: 'c-c0-vs', kind: 'browser', title: 'C0_VS', url: '\x00view-source:https://claude.ai/login', board: 'Pub' },
        { id: 'c-multi-u', kind: 'browser', title: 'MULTI_U', url: 'about:neterror?U=https://docs.example.com&U=https://claude.ai/login', board: 'Pub' },
        { id: 'c-priv\x01', kind: 'browser', title: 'CTRL_SNAP_LEAK', board: 'Pub' },
        { id: 'c-cross-b', cardId: { cardId: 'c-cross-a' }, kind: 'browser', title: 'CROSS_OBJ_LEAK', board: 'Pub' },
      ],
    })
    assert.equal(snap.status, 200)
    const out = await readAllThreePaths(reqJson)
    assert.deepEqual(out.vpc, ['c-safe'])
    assert.deepEqual(out.brief, ['c-safe'])
    assert.deepEqual(out.inspect, ['c-safe'])
  })
})

test('R6-5 live: overflow-only snapshot window must not fall back to deskCurrent on any of the 3 live bridge paths', async () => {
  await withBridge(async ({ reqJson }) => {
    const put = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-pub', title: 'Pub' },
        cards: [
          { id: 'c-other-board', type: 'note', title: 'OTHER_BOARD_LEAK', boardId: 'board-secret' },
        ],
      },
    })
    assert.equal(put.status, 201)

    let deep = {}
    let cur = deep
    for (let i = 0; i < 10; i += 1) {
      cur.id = {}
      cur = cur.id
    }
    const snap = await reqJson('POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Pub',
      windows: [{ id: deep, kind: 'browser', title: 'OVERFLOW_ONLY', board: 'Pub' }],
    })
    assert.equal(snap.status, 200)
    const out = await readAllThreePaths(reqJson)
    assert.deepEqual(out.vpc, [])
    assert.deepEqual(out.brief, [])
    assert.deepEqual(out.inspect, [])
  })
})
