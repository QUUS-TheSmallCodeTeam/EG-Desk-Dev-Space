import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {
  isAuthOpaqueOrInvalidUrl,
  isExplicitlyPublicCanvasUrl,
} from '../helper/egdesk-auth-opaque.mjs'
import {
  clampScreenSnapshot,
  isPrivateOrOpaqueCanvasEntry,
} from '../helper/egdesk-screen-snapshot.mjs'
import {
  createEgdeskMcpServer,
  redactLegacyToolPayload,
} from '../helper/egdesk-mcp-core.mjs'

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
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-merge-r7-'))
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
      vpcId: 'vpc:r1220-merge-r7',
      label: 'R1220 Merge R7 Live',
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

const baseDeskState = () => ({
  activeBoardId: 'board-a',
  agenda: { id: 'board-a', title: 'Board A' },
  cards: [
    { id: 'foreign-1', boardId: 'board-b', type: 'chat', title: 'Foreign 1' },
    { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1' },
    { id: 'c-priv', boardId: 'board-a', type: 'browser', title: 'PRIVATE_ORIG', opaque: true },
  ],
})

test('R7 P1-A: about:neterror and about:reader with literal %25 stay allowed while encoded auth targets and empty wrappers/hashes fail closed', () => {
  const allowed = [
    'about:neterror?u=https%3A%2F%2Fdocs.example.com%2Fsearch%3Fq%3D100%2525',
    'about:reader?url=https%3A%2F%2Fdocs.example.com%2F50%2525-off',
    'about:neterror?u=https%3A%2F%2Fdocs.example.com%2Fpath%3Fpct%3D100%25',
  ]
  for (const url of allowed) {
    assert.equal(isExplicitlyPublicCanvasUrl(url), true, `literal %25 URL must stay allowed: ${url}`)
    assert.equal(isAuthOpaqueOrInvalidUrl(url), false, `literal %25 URL must not be flagged: ${url}`)
  }

  const blocked = [
    'about:neterror?u=https%253A%252F%252Fclaude.ai%252Flogin',
    'about:neterror?u=about%3Aneterror%3Fu%3Dhttps%253A%252F%252Fclaude.ai%252Flogin',
    'view-source:   ',
    'blob:',
    'jar:',
    'about:neterror?e=netOffline#https://claude.ai/login',
    'about:reader?url=https://docs.example.com/#https://claude.ai/login',
  ]
  for (const url of blocked) {
    assert.equal(isExplicitlyPublicCanvasUrl(url), false, `unsafe wrapper/hash must be blocked: ${JSON.stringify(url)}`)
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `unsafe wrapper/hash must be flagged: ${JSON.stringify(url)}`)
  }
})

test('R7 P2-A: non-browser cards with file:// or task:// URIs and general origin/location metadata stay allowed without weakening browser/auth checks', () => {
  const allowedCards = [
    { id: 'c-file', kind: 'file', title: 'README', sourceRef: { uri: 'file:///workspace/README.md' } },
    { id: 'c-task', kind: 'task', title: 'Task Graph', uri: 'task://graph/1' },
    { id: 'c-note', kind: 'note', title: 'Note', location: { x: 10, y: 20 }, meta: { origin: 'user' } },
    { id: 'c-browser-null-origin', kind: 'browser', title: 'Docs', url: 'https://docs.example.com/', origin: 'null' },
  ]
  for (const card of allowedCards) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), false, `normal card must stay allowed: ${card.id}`)
  }

  const mcpOut = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: allowedCards,
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(mcpOut.cards.map(c => c.id), allowedCards.map(c => c.id))
  for (const card of mcpOut.cards) {
    assert.notEqual(card.opaque, true, `MCP must not mark normal card opaque: ${card.id}`)
    assert.ok(card.title, `MCP must keep title of normal card: ${card.id}`)
  }

  const blockedCards = [
    { id: 'b-file', kind: 'browser', url: 'file:///etc/hosts' },
    { id: 'u-file', sourceRef: { uri: 'file:///etc/hosts' } },
    { id: 'f-bi-file', kind: 'file', sourceRef: { uri: 'file:///workspace/README.md' }, browserIdentity: { uri: 'file:///etc/hosts' } },
    { id: 'f-auth-url', kind: 'file', url: 'https://claude.ai/login' },
    { id: 'n-auth-loc', kind: 'note', location: 'https://claude.ai/login' },
    { id: 'n-auth-origin', kind: 'note', origin: 'https://auth.openai.com' },
    { id: 'n-bidi-loc', kind: 'note', location: '\u202ehttps://claude.ai/login' },
    { id: 'f-ctrl-uri', kind: 'file', sourceRef: { uri: 'file:///workspace/a\x00b' } },
    { id: 'f-mixed-kind-type', kind: 'file', type: 'browser', uri: 'file:///etc/hosts' },
  ]
  for (const card of blockedCards) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), true, `unsafe card must stay blocked: ${card.id}`)
  }
})

test('R7 L1 & L2 live: isolated bridge preserves normal non-browser cards, metadata, and literal %25 error URLs across all 3 paths', async () => {
  await withBridge(async ({ reqJson }) => {
    const sync = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        activeBoardId: 'board-pub',
        agenda: { id: 'board-pub', title: 'Public Board' },
        cards: [
          { id: 'c-file-live', boardId: 'board-pub', kind: 'file', title: 'File Card', sourceRef: { uri: 'file:///workspace/README.md' } },
          { id: 'c-task-live', boardId: 'board-pub', kind: 'task', title: 'Task Card', sourceRef: { uri: 'task://graph/1' } },
          { id: 'c-note-meta', boardId: 'board-pub', kind: 'note', title: 'Note Card', location: { x: 10, y: 20 }, meta: { origin: 'user' } },
          { id: 'c-browser-origin-null', boardId: 'board-pub', kind: 'browser', title: 'Docs', url: 'https://docs.example.com/', origin: 'null' },
          { id: 'c-neterror-pct', boardId: 'board-pub', kind: 'browser', title: 'Search', url: 'about:neterror?u=https%3A%2F%2Fdocs.example.com%2Fsearch%3Fq%3D100%2525' },
          { id: 'c-auth-drop', boardId: 'board-pub', kind: 'browser', title: 'AUTH_DROP', url: 'https://claude.ai/login' },
        ],
      },
    })
    assert.equal(sync.status, 201)

    const snap = await reqJson('POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Public Board',
      windows: [
        { id: 'c-file-live', kind: 'file', title: 'File Card', board: 'Public Board', sourceRef: { uri: 'file:///workspace/README.md' } },
        { id: 'c-task-live', kind: 'task', title: 'Task Card', board: 'Public Board', sourceRef: { uri: 'task://graph/1' } },
        { id: 'c-note-meta', kind: 'note', title: 'Note Card', board: 'Public Board', location: { x: 10, y: 20 }, meta: { origin: 'user' } },
        { id: 'c-browser-origin-null', kind: 'browser', title: 'Docs', board: 'Public Board', url: 'https://docs.example.com/', origin: 'null' },
        { id: 'c-neterror-pct', kind: 'browser', title: 'Search', board: 'Public Board', url: 'about:neterror?u=https%3A%2F%2Fdocs.example.com%2Fsearch%3Fq%3D100%2525' },
        { id: 'c-auth-drop', kind: 'browser', title: 'AUTH_DROP', board: 'Public Board', url: 'https://claude.ai/login' },
      ],
    })
    assert.equal(snap.status, 200)

    const expected = ['c-browser-origin-null', 'c-file-live', 'c-neterror-pct', 'c-note-meta', 'c-task-live']

    const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-merge-r7/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
    assert.equal(vpc.status, 200)
    const vpcIds = (vpc.json?.feed?.data?.cards || []).map(c => c.cardId || c.id).sort()
    assert.deepEqual(vpcIds, expected)

    const brief = await reqJson('GET', '/v1/brief/context')
    assert.equal(brief.status, 200)
    const briefIds = (brief.json?.cards || []).map(c => c.cardId || c.id).sort()
    assert.deepEqual(briefIds, expected)

    const offline = await reqJson('GET', '/v1/desk/inspect')
    assert.equal(offline.status, 200)
    const offlineIds = (offline.json?.cards || []).map(c => c.cardId || c.id).sort()
    assert.deepEqual(offlineIds, expected)
  })
})

test('R7 P2-B: clampScreenSnapshot rejects non-primitive object/array controls windowId while preserving valid string/number windowId', () => {
  const snap = clampScreenSnapshot({
    reason: 'r7-ctrl',
    activeBoard: 'Public Board',
    windows: [
      { id: 'c-pub-snap', kind: 'browser', title: 'Docs', url: 'https://docs.example.com/' },
      { id: 'c-priv-snap', kind: 'browser', title: 'Login', url: 'https://claude.ai/login' },
    ],
    controls: [
      { label: 'CTRL_OBJ_WID_LEAK', kind: 'button', windowId: { windowId: 'c-priv-snap' } },
      { label: 'CTRL_ARR_WID_LEAK', kind: 'button', windowId: ['c-priv-snap'] },
      { label: 'CTRL_NUM_PRIV_LEAK', kind: 'button', windowId: 42 },
      { label: 'CTRL_OK_STR', kind: 'button', windowId: 'c-pub-snap' },
    ],
  })
  assert.deepEqual(snap.controls.map(c => c.label), ['CTRL_NUM_PRIV_LEAK', 'CTRL_OK_STR'])
  assert.equal(snap.controls.some(c => c.label === 'CTRL_OBJ_WID_LEAK' || c.label === 'CTRL_ARR_WID_LEAK'), false)
})

test('R7 P3-A: deskCardsById indexes prefixed id and cardId aliases so foreign records cannot leak through redactLegacyToolPayload', () => {
  const deskState = {
    ...baseDeskState(),
    cards: [
      ...baseDeskState().cards,
      { id: 'card: foreign-prefixed', boardId: 'board-b', type: 'note', title: 'FOREIGN_PREF' },
      { id: 'alias-holder', cardId: 'foreign-cardid-only', boardId: 'board-b', type: 'note', title: 'FOREIGN_CARDID' },
    ],
  }
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'foreign-prefixed', title: 'PREF_LEAK' },
        { id: 'foreign-cardid-only', title: 'CARDID_LEAK' },
        { id: 'local-1', title: 'SAFE_LOCAL' },
      ],
    },
    { deskState, roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['local-1'])
})

test('R7 P3-B: summarizeBridgeContext checks both id and cardId across inspect, screenSnapshot, briefCtx, and deskCurrent', async () => {
  const mockOk = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  const deskState = {
    ...baseDeskState(),
    cards: [
      ...baseDeskState().cards,
      { id: 'desk-dual-alias', cardId: 'foreign-1', boardId: 'board-a', title: 'DESK_DUAL_FOREIGN_LEAK' },
    ],
  }
  const srv = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async url => {
      const p = new URL(url).pathname
      if (p === '/v1/desk/current') return mockOk({ state: deskState })
      if (p === '/v1/desk/inspect') {
        return mockOk({
          board: { id: 'board-a', title: 'Board A' },
          cards: [
            { id: 'innocent-alias', cardId: 'foreign-1', title: 'DUAL_FOREIGN_LEAK' },
            { id: 'innocent-priv', cardId: 'c-priv', title: 'DUAL_OPAQUE_LEAK' },
            { id: 'local-1', title: 'LOCAL_OK' },
          ],
        })
      }
      if (p === '/v1/screen/snapshot') {
        return mockOk({
          snapshot: {
            activeBoard: 'Board A',
            windows: [
              { id: 'snap-alias', cardId: 'foreign-1', title: 'SNAP_DUAL_FOREIGN_LEAK' },
              { id: 'snap-priv', cardId: 'c-priv', title: 'SNAP_DUAL_OPAQUE_LEAK' },
            ],
          },
        })
      }
      if (p === '/v1/brief/context') {
        return mockOk({
          board: { id: 'board-a', title: 'Board A' },
          cards: [
            { id: 'brief-alias', cardId: 'foreign-1', title: 'BRIEF_DUAL_FOREIGN_LEAK' },
            { id: 'brief-priv', cardId: 'c-priv', title: 'BRIEF_DUAL_OPAQUE_LEAK' },
            { cardId: 'brief-priv-2', id: 'c-priv', title: 'BRIEF_DUAL_OPAQUE_LEAK_2' },
          ],
        })
      }
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r7-p3b-dual-id' })
  const ctx = JSON.parse(g.content[0].text).context
  const visible = ctx.visibleCards || []
  const ids = visible.map(c => c.cardId)
  assert.equal(ids.includes('innocent-alias'), false)
  assert.equal(ids.includes('snap-alias'), false)
  assert.equal(ids.includes('brief-alias'), false)
  assert.equal(ids.includes('desk-dual-alias'), false)
  for (const privId of ['innocent-priv', 'snap-priv', 'brief-priv-2', 'c-priv']) {
    const entry = visible.find(c => c.cardId === privId)
    assert.ok(entry, `${privId} should be present as opaque`)
    assert.equal(entry.opaque, true, `${privId} must be opaque`)
    assert.equal(entry.title, '', `${privId} title must be redacted`)
  }
  assert.equal(visible.every(c => !String(c.title || '').includes('LEAK')), true)
  assert.equal(visible.find(c => c.cardId === 'local-1')?.title, 'Local 1')
})

test('R7 P3-C: redactLegacyToolPayload propagates payload opaque cards to duplicates, visibleCards, frames, and masks connections referencing opaqueCardIds', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'c-new-priv', title: 'ORIG_NEW_PRIV', url: 'https://claude.ai/login' },
        { id: 'c-new-priv', title: 'DUP_NEW_PRIV_LEAK' },
        { id: 'local-1', title: 'SAFE_LOCAL' },
      ],
      visibleCards: [
        { id: 'c-new-priv', title: 'VC_NEW_PRIV_LEAK' },
      ],
      frames: [
        { id: 'c-new-priv', label: 'FRAME_NEW_PRIV_LEAK' },
      ],
      connections: [
        { from: 'local-1', to: 'c-priv', label: 'CONN_PRIV_LEAK' },
        { from: 'local-1', to: 'c-new-priv', label: 'CONN_NEW_PRIV_LEAK' },
        { from: 'local-1', to: 'local-2', label: 'CONN_SAFE' },
      ],
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  for (const c of out.cards.filter(x => x.id === 'c-new-priv')) {
    assert.equal(c.opaque, true)
    assert.equal(c.title, '')
  }
  assert.equal(out.visibleCards[0].opaque, true)
  assert.equal(out.visibleCards[0].title, '')
  assert.equal(out.frames[0].opaque, true)
  assert.equal(out.frames[0].label, '')
  const connPriv = out.connections.find(c => c.to === 'c-priv')
  const connNewPriv = out.connections.find(c => c.to === 'c-new-priv')
  const connSafe = out.connections.find(c => c.to === 'local-2')
  assert.equal(connPriv?.opaque, true)
  assert.equal(connPriv?.label, '')
  assert.equal(connNewPriv?.opaque, true)
  assert.equal(connNewPriv?.label, '')
  assert.equal(connSafe?.label, 'CONN_SAFE')
})
