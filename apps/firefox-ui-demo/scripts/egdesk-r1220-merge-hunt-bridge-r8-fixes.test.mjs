import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {
  isAuthOpaqueOrInvalidUrl,
  isAuthOpaqueUrl,
  isExplicitlyPublicCanvasUrl,
} from '../helper/egdesk-auth-opaque.mjs'
import {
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
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-merge-r8-'))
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
      vpcId: 'vpc:r1220-merge-r8',
      label: 'R1220 Merge R8 Live',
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

test('R8 F3: isAuthOpaqueUrl catches wrapped/nested percent-encoded auth targets and leading or in-scheme ZWNJ/ZWJ while keeping literal %25 and path ZWJ/ZWNJ allowed', () => {
  const mustFlag = [
    'about:neterror?u=view-source%3Ahttps%253A%252F%252Fclaude.ai%252Flogin',
    'about:neterror?u=about%3Aneterror%253Fu%253Dhttps%25253A%25252F%25252Fclaude.ai',
    '\u200chttps://claude.ai/login',
    '\u200dhttps://claude.ai/login',
    'h\u200cttps://claude.ai/login',
    'view-source:\u200chttps://claude.ai/login',
  ]
  for (const url of mustFlag) {
    assert.equal(isAuthOpaqueUrl(url), true, `isAuthOpaqueUrl must flag ${JSON.stringify(url)}`)
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `isAuthOpaqueOrInvalidUrl must flag ${JSON.stringify(url)}`)
  }

  const mustAllow = [
    'about:neterror?u=https%3A%2F%2Fdocs.example.com%2Fsearch%3Fq%3D100%2525',
    'about:neterror?u=view-source%3Ahttps%3A%2F%2Fdocs.example.com%2Fsearch%3Fq%3D100%2525',
    'https://docs.example.com/team/\u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
    'https://fa.wikipedia.org/wiki/\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
  ]
  for (const url of mustAllow) {
    assert.equal(isAuthOpaqueUrl(url), false, `isAuthOpaqueUrl must allow ${JSON.stringify(url)}`)
    assert.equal(isExplicitlyPublicCanvasUrl(url), true, `isExplicitlyPublicCanvasUrl must allow ${JSON.stringify(url)}`)
  }
})

test('R8 F1: origin/location soft URL checks block spaced/prefixed bidi, ZWSP/ZWNJ/ZWJ schemes, URL instances, and non-network schemes on browser cards without overblocking normal metadata', () => {
  const blockedCards = [
    { id: 'c-sp-bidi-loc', kind: 'note', location: ' \u202ehttps://claude.ai/login' },
    { id: 'c-sp-bidi-org', kind: 'note', origin: ' \u202ehttps://claude.ai' },
    { id: 'c-zwsp-bidi', kind: 'note', location: '\u200b\u202ehttps://claude.ai/login' },
    { id: 'c-zwnj-loc', kind: 'note', location: '\u200chttps://claude.ai/login' },
    { id: 'c-zwj-loc', kind: 'note', location: '\u200dhttps://claude.ai/login' },
    { id: 'c-url-obj', kind: 'note', location: new URL('https://claude.ai/login') },
    { id: 'c-zwsp-scheme', kind: 'note', origin: 'h\u200bttps://claude.ai' },
    { id: 'c-browser-file-loc', kind: 'browser', location: 'file:///etc/passwd' },
    { id: 'c-browser-js-loc', kind: 'browser', location: 'javascript:alert(1)' },
  ]
  for (const card of blockedCards) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), true, `must block ${card.id}`)
  }

  const allowedCards = [
    { id: 'c-note-meta', kind: 'note', location: { x: 10, y: 20 }, meta: { origin: 'user' } },
    { id: 'c-note-url-obj', kind: 'note', location: new URL('https://docs.example.com/guide') },
    { id: 'c-browser-null', kind: 'browser', url: 'https://docs.example.com/', origin: 'null' },
    { id: 'c-note-section', kind: 'note', location: 'section: intro' },
  ]
  for (const card of allowedCards) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), false, `must allow ${card.id}`)
  }
})

test('R8 F2: browser-only container and browser-kind recursion latch prevents nested non-browser URI bypasses', () => {
  const blocked = [
    { id: 'f1', kind: 'file', browserIdentity: { sourceRef: { uri: 'file:///etc/hosts' } } },
    { id: 'f2', kind: 'file', auth: { sourceRef: { uri: 'file:///etc/hosts' } } },
    { id: 'f3', kind: 'file', runtimeState: { kind: 'browser', sourceRef: { uri: 'file:///etc/hosts' } } },
    { id: 'f4', kind: 'file', browserToolIdentity: { meta: { url: 'file:///etc/hosts' } } },
  ]
  for (const card of blocked) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), true, `must block ${card.id}`)
  }
  assert.equal(isPrivateOrOpaqueCanvasEntry({ id: 'f-ok', kind: 'file', sourceRef: { uri: 'file:///workspace/README.md' } }), false)
})

test('R8 F1 & F2 live: isolated bridge blocks space-bidi location, ZWNJ origin, and nested browserIdentity file URI across all 3 paths', async () => {
  await withBridge(async ({ reqJson }) => {
    const cards = [
      { id: 'c-safe', boardId: 'board-pub', kind: 'browser', title: 'SAFE', url: 'https://docs.example.com/' },
      { id: 'c-file-ok', boardId: 'board-pub', kind: 'file', title: 'FILE_OK', sourceRef: { uri: 'file:///workspace/README.md' } },
      { id: 'c-leak-space-bidi', boardId: 'board-pub', kind: 'note', title: 'SPACE_BIDI_AUTH_LEAK', location: ' \u202ehttps://claude.ai/login' },
      { id: 'c-leak-zwnj-origin', boardId: 'board-pub', kind: 'browser', title: 'ZWNJ_ORIGIN_LEAK', origin: '\u200chttps://claude.ai' },
      { id: 'c-leak-nested-bi', boardId: 'board-pub', kind: 'file', title: 'NESTED_BI_FILE_LEAK', browserIdentity: { sourceRef: { uri: 'file:///etc/hosts' } } },
    ]
    const put = await reqJson('PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: { agenda: { id: 'board-pub', title: 'Pub' }, cards },
    })
    assert.equal(put.status, 201)
    const snap = await reqJson('POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Pub',
      windows: cards.map(c => ({ ...c, board: 'Pub' })),
    })
    assert.equal(snap.status, 200)

    const expected = ['c-file-ok', 'c-safe']
    const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-merge-r8/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
    assert.equal(vpc.status, 200)
    assert.deepEqual((vpc.json?.feed?.data?.cards || []).map(c => c.cardId || c.id).sort(), expected)

    const brief = await reqJson('GET', '/v1/brief/context')
    assert.equal(brief.status, 200)
    assert.deepEqual((brief.json?.cards || []).map(c => c.cardId || c.id).sort(), expected)

    const offline = await reqJson('GET', '/v1/desk/inspect')
    assert.equal(offline.status, 200)
    assert.deepEqual((offline.json?.cards || []).map(c => c.cardId || c.id).sort(), expected)
  })
})

test('R8 F4: boardProjections-only foreign card cannot bypass createGuidanceRoomScope.admits via forged boardId', async () => {
  const deskState = {
    activeBoardId: 'board-a',
    agenda: { id: 'board-a', title: 'Board A' },
    boardProjections: {
      activeBoardId: 'board-a',
      activeProjectionId: 'proj-a',
      projections: {
        'proj-a': { id: 'proj-a', boardId: 'board-a', members: [{ id: 'local-1' }] },
        'proj-b': { id: 'proj-b', boardId: 'board-b', members: [{ viewId: 'foreign-proj-card' }, { id: 'foreign-proj-id' }] },
      },
    },
    cards: [
      { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1' },
    ],
  }

  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'innocent-local', cardId: 'foreign-proj-card', boardId: 'board-a', title: 'LEAK_DUAL' },
        { id: 'foreign-proj-card', boardId: 'board-a', title: 'LEAK_SINGLE' },
        { id: 'foreign-proj-id', boardId: 'board-a', title: 'LEAK_ID' },
        { id: 'local-1', boardId: 'board-a', title: 'Local 1' },
      ],
    },
    { deskState, roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['local-1'])

  const mockOk = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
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
            { id: 'innocent-local', cardId: 'foreign-proj-card', boardId: 'board-a', title: 'LEAK_DUAL' },
            { id: 'foreign-proj-card', boardId: 'board-a', title: 'LEAK_SINGLE' },
            { id: 'foreign-proj-id', boardId: 'board-a', title: 'LEAK_ID' },
            { id: 'local-1', boardId: 'board-a', title: 'Local 1' },
          ],
        })
      }
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r8-f4-proj' })
  const visible = JSON.parse(g.content[0].text).context.visibleCards || []
  assert.deepEqual(visible.map(c => c.cardId), ['local-1'])
})

test('R8 F5: collectOpaqueCardIds collects frameId and propagates opaque aliases transitively across 2-hop chains', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'c-p1', title: 'ORIG_P1', url: 'https://claude.ai/login' },
        { id: 'c-p1', cardId: 'c-p2', title: 'BRIDGE_P1_P2' },
        { id: 'c-p2', title: 'TRANSITIVE_OPAQUE_LEAK' },
        { id: 'local-1', title: 'SAFE_LOCAL' },
      ],
      frames: [
        { frameId: 'f-priv', opaque: true, label: 'ORIG_FRAME' },
        { frameId: 'f-priv', label: 'FRAME_DUP_LEAK' },
      ],
      connections: [
        { fromFrameId: 'f-priv', to: 'local-1', label: 'CONN_FRAMEID_LEAK' },
        { from: 'local-1', to: 'c-p2', label: 'CONN_TRANSITIVE_LEAK' },
        { from: 'local-1', to: 'local-2', label: 'CONN_SAFE' },
      ],
    },
    {
      deskState: {
        activeBoardId: 'board-a',
        agenda: { id: 'board-a', title: 'Board A' },
        cards: [{ id: 'local-1', boardId: 'board-a', type: 'note', title: 'SAFE_LOCAL' }],
      },
      roomScoped: true,
    },
  )
  const p2 = out.cards.find(c => c.id === 'c-p2')
  assert.equal(p2?.opaque, true)
  assert.equal(p2?.title, '')
  assert.equal(out.frames[1]?.opaque, true)
  assert.equal(out.frames[1]?.label, '')
  const connFrame = out.connections.find(c => c.fromFrameId === 'f-priv')
  const connTrans = out.connections.find(c => c.to === 'c-p2')
  const connSafe = out.connections.find(c => c.to === 'local-2')
  assert.equal(connFrame?.opaque, true)
  assert.equal(connFrame?.label, '')
  assert.equal(connTrans?.opaque, true)
  assert.equal(connTrans?.label, '')
  assert.equal(connSafe?.label, 'CONN_SAFE')
})
