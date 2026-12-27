import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {
  isAuthOpaqueUrl,
  isExplicitlyPublicCanvasUrl,
} from '../helper/egdesk-auth-opaque.mjs'
import {
  isPrivateOrOpaqueCanvasEntry, clampScreenSnapshot,
} from '../helper/egdesk-screen-snapshot.mjs'
import {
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
      vpcId: 'vpc:r1220-fx-bridge',
      label: 'R1220 Bridge Live',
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

test('R9 F2: isAuthOpaqueUrl catches multi/NFKC/authority ZWNJ/ZWJ while keeping double-wrapped literal %25 public URLs and path ZWJ/ZWNJ allowed', () => {
  const mustFlag = [
    'h\u200ct\u200ctps://claude.ai/login',
    'h\u200dt\u200dtps://claude.ai/login',
    'v\u200ci\u200cew-source:https://claude.ai/login',
    '\uff48\u200cttps://claude.ai/login',
    'h\u200cttps\uff1a//claude.ai/login',
    'https\u200c ://claude.ai/login',
    'view\u200c-source :https://claude.ai/login',
    'https:\u200c//claude.ai/login',
    'https://cl\u200caude.ai/login',
    'https://\u200cclaude.ai/login',
    '//\u200cclaude.ai/login',
    'view-source:\u200chttps://claude.ai/login',
  ]
  for (const url of mustFlag) {
    assert.equal(isAuthOpaqueUrl(url), true, `isAuthOpaqueUrl must flag ${JSON.stringify(url)}`)
  }

  assert.equal(
    isExplicitlyPublicCanvasUrl('about:neterror?u=view-source%3Ablob%3Ahttps%3A%2F%2Fdocs.example.test%2Fsearch%3Fq%3D100%2525'),
    true,
    'double-wrapped public URL with literal %25 must stay allowed',
  )
  assert.equal(
    isExplicitlyPublicCanvasUrl('https://docs.example.test/team/\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'),
    true,
  )
  assert.equal(
    isExplicitlyPublicCanvasUrl('https://fa.example.test/wiki/\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'),
    true,
  )
})

test('R9 F1: origin/location soft URL checks trim invisible-stripped probes, inspect plain objects & boxed Strings, and block javascript:/data: while preserving normal metadata', () => {
  const blocked = [
    { id: 'c-zwnj-sp', kind: 'note', location: '\u200c https://claude.ai/login' },
    { id: 'c-zwj-sp', kind: 'browser', origin: '\u200d https://claude.ai' },
    { id: 'c-zwnj-u3000', kind: 'note', location: '\u200c\u3000https://claude.ai/login' },
    { id: 'c-sp-zwnj-sp', kind: 'browser', location: ' \u200c https://claude.ai/login' },
    { id: 'c-zwnj-sp-file', kind: 'browser', location: '\u200c file:///demo' },
    { id: 'c-bi-zwnj-sp-file', kind: 'file', browserIdentity: { location: '\u200c file:///demo' } },
    { id: 'c-zwnj-sp-rel', kind: 'note', location: '\u200c //claude.ai/login' },
    { id: 'c-loc-obj', kind: 'browser', location: { href: 'https://claude.ai/login' } },
    { id: 'c-loc-boxed', kind: 'browser', location: new String('https://claude.ai/login') },
    { id: 'c-note-js', kind: 'note', location: 'javascript:alert(1)' },
    { id: 'c-file-data', kind: 'file', location: 'data:text/html,secret' },
  ]
  for (const card of blocked) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), true, `must block ${card.id}`)
  }

  const allowed = [
    { id: 'c-coord', kind: 'note', location: { x: 10, y: 20 }, meta: { origin: 'user' } },
    { id: 'c-note-section', kind: 'note', location: 'section: intro' },
    { id: 'c-boxed-ok', kind: 'note', origin: new String('user') },
  ]
  for (const card of allowed) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(card), false, `must allow ${card.id}`)
  }
})

test('R9 F1 live: isolated bridge blocks ZWNJ/ZWJ+space origin/location and plain location object across all 3 paths', async () => {
  await withBridge(async ({ reqJson }) => {
    const cards = [
      { id: 'c-safe', boardId: 'board-pub', kind: 'browser', title: 'SAFE', url: 'https://docs.example.test/' },
      { id: 'c-leak-zwnj-sp-loc', boardId: 'board-pub', kind: 'note', title: 'LEAK_1', location: '\u200c https://claude.ai/login' },
      { id: 'c-leak-zwj-sp-org', boardId: 'board-pub', kind: 'browser', title: 'LEAK_2', origin: '\u200d https://claude.ai' },
      { id: 'c-leak-bi-zwnj-sp-file', boardId: 'board-pub', kind: 'file', title: 'LEAK_3', browserIdentity: { location: '\u200c file:///demo' } },
      { id: 'c-leak-loc-obj', boardId: 'board-pub', kind: 'browser', title: 'LEAK_4', location: { href: 'https://claude.ai/login' } },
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

    const vpc = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-fx-bridge/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })
    assert.equal(vpc.status, 200)
    assert.deepEqual((vpc.json?.feed?.data?.cards || []).map(c => c.cardId || c.id), ['c-safe'])

    const brief = await reqJson('GET', '/v1/brief/context')
    assert.equal(brief.status, 200)
    assert.deepEqual((brief.json?.cards || []).map(c => c.cardId || c.id), ['c-safe'])

    const offline = await reqJson('GET', '/v1/desk/inspect')
    assert.equal(offline.status, 200)
    assert.deepEqual((offline.json?.cards || []).map(c => c.cardId || c.id), ['c-safe'])
  })
})

test('R9 F3: sourceRef.viewId-only frame forged boardId is blocked and collectOpaqueCardIds propagates overflow aliases', () => {
  const deskState = {
    activeBoardId: 'board-a',
    agenda: { id: 'board-a', title: 'Board A' },
    boardProjections: {
      activeBoardId: 'board-a',
      activeProjectionId: 'proj-a',
      projections: {
        'proj-a': { id: 'proj-a', boardId: 'board-a', members: [{ id: 'local-1' }] },
        'proj-b': { id: 'proj-b', boardId: 'board-b', members: [{ viewId: 'foreign-proj-card' }] },
      },
    },
    cards: [{ id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1' }],
  }

  const outProj = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { sourceRef: { viewId: 'foreign-proj-card' }, boardId: 'board-a', label: 'LEAK_VIEWID_FRAME' },
        { id: 'local-1', boardId: 'board-a', label: 'OK_FRAME' },
      ],
    },
    { deskState, roomScoped: true },
  )
  assert.deepEqual(outProj.frames.map(f => f.label), ['OK_FRAME'])

  const outOvfUnscoped = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: `${'frame:'.repeat(20)}x`, cardId: 'c-ovf', title: 'OVF_1' },
        { id: 'c-ovf', title: 'OVF_2_LEAK' },
        { id: 'local-1', title: 'Local 1' },
      ],
    },
    { deskState, roomScoped: false },
  )
  const cOvf = outOvfUnscoped.cards.find(c => c.id === 'c-ovf')
  assert.equal(cOvf?.opaque, true)
  assert.equal(cOvf?.title, '')
  assert.equal(outOvfUnscoped.cards.find(c => c.id === 'local-1')?.title, 'Local 1')

  const outOvfScoped = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: `${'frame:'.repeat(20)}x`, cardId: 'c-ovf', title: 'OVF_1' },
        { id: 'c-ovf', title: 'OVF_2_LEAK' },
        { id: 'local-1', title: 'Local 1' },
      ],
    },
    { deskState, roomScoped: true },
  )
  assert.deepEqual(outOvfScoped.cards.map(c => c.id), ['local-1'])
})

const normal = [
  { kind: 'file', sourceRef: { uri: 'file:///demo' } },
  { kind: 'task', uri: 'task://graph/1' },
  { kind: 'note', location: { x: 10, y: 20 }, meta: { origin: 'user' }, title: 'topic: intro' },
  { kind: 'browser', origin: 'null', url: 'https://docs.example.test/?q=100%25' },
  { kind: 'browser', url: 'about:reader?url=' + encodeURIComponent('https://docs.example.test/?q=100%25') },
  { kind: 'browser', url: 'wss://docs.example.test/path' },
].map((c, i) => ({ id: `normal-${i}`, boardId: 'same', title: 'safe', ...c }))

test('normal matrix: preserve same-board siblings, non-browser URI, coordinate, metadata and literal percent', () => {
  assert.deepEqual(redactLegacyToolPayload({ cards: normal }), { cards: normal.map((c, i) => i < 4 ? c : { ...c, opaque: true, title: "", url: null }) })
  assert.deepEqual(clampScreenSnapshot({ windows: normal }).windows.map(w => w.id), normal.map(w => w.id))
})

test('deep matrix: unknown containers, disguised schemes, percent layers, scopes and bounded walk', () => {
  let url = 'https://claude.ai/login'
  for (let i = 0; i < 6; i++) {
    url = encodeURIComponent(url)
    assert.ok(isPrivateOrOpaqueCanvasEntry({ kind: 'note', x: [{ extra: url }] }))
    assert.ok(isAuthOpaqueUrl(`about:reader?url=${url}`))
  }
  for (const v of ['h t\u200dt\u00adps : //claude.ai', 'ｈｔｔｐｓ：//claude.ai', 'about:config', 'file:///demo', 'chrome://demo', '//claude.ai', 'data:text/plain,hidden', 'javascript:void(0)']) {
    assert.ok(isPrivateOrOpaqueCanvasEntry({ kind: 'browser', aux: [{ deep: v }] }), v)
  }
  const cyclic = {}; cyclic.loop = cyclic
  assert.equal(clampScreenSnapshot({ windows: [cyclic] }).windows.length, 0)
  for (const v of [{ role: ' a u t h ' }, { privateBrowsing: true }, { opaque: true }, Array(10000).fill('x')]) {
    assert.ok(isPrivateOrOpaqueCanvasEntry({ aux: [v] }))
  }
})

test('alias matrix: unknown ID suffixes, nested IDs, hidden fields, frame, connection, anonymous card', () => {
  for (const key of ['windowId', 'otherID', 'viewId', 'deviceId']) {
    const out = redactLegacyToolPayload({
      cards: [{ id: 'x', detail: [{ [key]: 'card: p' }], title: 'hidden' }, { id: 'p', extra: { url: 'https://claude.ai/hidden' } }],
      frames: [{ id: 'f', sourceRef: { viewId: 'x' }, label: 'hidden' }],
      connections: [{ from: { [key]: 'f' }, label: 'hidden' }],
    })
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
  }
  assert.doesNotMatch(JSON.stringify(redactLegacyToolPayload({ title: 'hidden', url: 'https://claude.ai/hidden' })), /hidden/)
})

test('snapshot: late duplicate, alias-only window and alternate control IDs', () => {
  const windows = [{ id: 'x' }, ...Array.from({ length: 59 }, (_, i) => ({ id: `w-${i}` })), { id: 'p', viewId: 'x', opaque: true }]
  const snap = clampScreenSnapshot({ windows, controls: [{ label: 'hidden', aux: { refId: 'x' } }, { label: 'safe', windowId: 'w-1' }] })
  assert.equal(snap.windows.length, 59)
  assert.deepEqual(snap.controls.map(c => c.label), ['safe'])
})

test('HTTP: desk-only opacity propagates to all routes, nested aliases and controls', async () => {
  await withBridge(async ({ reqJson }) => {
    const cards = [{ id: 'p', opaque: true }, { id: 'ok', title: 'safe' }].map(c => ({ boardId: 'board-pub', kind: 'note', ...c }))
    assert.equal((await reqJson('PUT', '/v1/desk/current', { parentGeneration: null, reason: 'explicit', state: { agenda: { id: 'board-pub', title: 'Pub' }, cards } })).status, 201)
    const windows = [{ id: 'ok', title: 'safe' }, { id: 'v', other: [{ viewId: 'p' }], title: 'hidden' }, { id: 'p', title: 'hidden' }].map(w => ({ ...w, board: 'Pub', kind: 'note' }))
    const controls = [{ label: 'hidden', windowId: 'v' }, { label: 'hidden', ownerId: 'p' }, { label: 'safe', windowId: 'ok' }]
    assert.equal((await reqJson('POST', '/v1/screen/snapshot', { activeBoard: 'Pub', windows, controls })).status, 200)
    for (const response of [await reqJson('GET', '/v1/screen/snapshot'), await reqJson('GET', '/v1/brief/context'), await reqJson('GET', '/v1/desk/inspect'), await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-fx-bridge/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} })]) {
      assert.equal(response.status, 200)
      assert.doesNotMatch(response.text, /hidden/)
      assert.match(response.text, /safe/)
    }
  })
})
