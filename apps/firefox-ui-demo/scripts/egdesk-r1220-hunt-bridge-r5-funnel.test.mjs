import test from 'node:test'
import assert from 'node:assert/strict'

import {
  collectRefAliases,
  isAuthOpaqueOrInvalidHost,
  isAuthOpaqueOrInvalidUrl,
  isAuthOpaqueUrl,
  normalizeRefIdCanonical,
} from '../helper/egdesk-auth-opaque.mjs'
import {
  clampScreenSnapshot,
  isPrivateOrOpaqueCanvasEntry,
  normalizeCanvasRefId,
} from '../helper/egdesk-screen-snapshot.mjs'
import { createEgdeskMcpServer, redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

const baseDeskState = () => ({
  activeBoardId: 'board-a',
  agenda: { id: 'board-a', title: 'Board A' },
  cards: [
    { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1', threadId: 'th-shared' },
    {
      id: 'foreign-1',
      boardId: 'board-b',
      type: 'chat',
      title: 'Foreign 1',
      threadId: 'th-shared',
      clientBindingId: 'cb-foreign',
      runtimeState: { threadBinding: { threadId: 'tb-foreign' } },
    },
  ],
  chat: {
    threads: [{ id: 'th-foreign-conv', boardId: 'board-b' }],
  },
})

test('F1-1a: dropped frame with prefixed id blocks child frame, selectedFrameId, and connections', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { id: 'f-child', cardId: 'frame-b', label: 'CHILD_LEAK' },
        { id: 'frame: frame-b', boardId: 'board-b', label: 'FOREIGN' },
      ],
      selectedFrameId: 'frame-b',
      connections: [{ from: 'card-a', to: 'frame-b', label: 'CONN_LEAK' }],
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), [])
  assert.equal(out.selectedFrameId, null)
  assert.deepEqual(out.connections.map(c => c.label), [])
})

test('F1-1b: dropped frame with object-shaped id blocks child frame and selectedFrameId', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { id: 'f-child', cardId: 'frame-b', label: 'CHILD_LEAK' },
        { id: { frameId: 'frame-b' }, boardId: 'board-b', label: 'FOREIGN_OBJ' },
      ],
      selectedFrameId: 'frame-b',
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), [])
  assert.equal(out.selectedFrameId, null)
})

test('F1-1c: dropped card with prefixed id blocks matching frame and selectedCardId', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [{ id: 'card: card-b', boardId: 'board-b' }],
      frames: [{ id: 'card-b', label: 'FRAME_LEAK' }],
      selectedCardId: 'card-b',
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), [])
  assert.equal(out.selectedCardId, null)
})

test('F1-3a: card without boardId is dropped when later frame with same id is dropped, and duplicate card id with foreign copy drops both', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'frame-b' },
        { id: 'card-dup', boardId: 'board-a' },
        { id: 'card-dup', boardId: 'board-b' },
        { id: 'card-a', boardId: 'board-a' },
      ],
      count: 4,
      frames: [{ id: 'frame-b', boardId: 'board-b', label: 'FOREIGN_FRAME' }],
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.count, 1)
  assert.deepEqual(out.frames, [])
})

test('F1-2a/F1-2b: admitsWork rejects decoy clientThreadId, overwritten shared threadId, clientBindingId, and threadBinding.threadId', async () => {
  const mockOk = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  const srv = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async url => {
      const p = new URL(url).pathname
      if (p === '/v1/desk/current') {
        return mockOk({
          state: {
            activeBoardId: 'board-a',
            agenda: { id: 'board-a', title: 'Board A' },
            cards: [
              // Foreign card listed BEFORE local card with the same threadId (tests overwrite bug)
              {
                id: 'foreign-1',
                boardId: 'board-b',
                type: 'chat',
                title: 'Foreign 1',
                threadId: 'th-shared',
                clientBindingId: 'cb-foreign',
                runtimeState: { threadBinding: { threadId: 'tb-foreign' } },
              },
              { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1', threadId: 'th-shared' },
            ],
            chat: {
              threads: [{ id: 'th-foreign-conv', boardId: 'board-b' }],
            },
          },
        })
      }
      if (p === '/v1/state') {
        return mockOk({
          chat: {
            threads: [
              { id: 'th-foreign-conv', clientThreadId: 'th-decoy', cardId: 'local-1', status: 'running', title: 'DECOY_LEAK' },
              { id: 'w-dup', threadId: 'th-shared', status: 'running', title: 'DUP_THREAD_LEAK' },
              { id: 'w-cb', clientBindingId: 'cb-foreign', status: 'running', title: 'CLIENT_BINDING_LEAK' },
              { id: 'w-tb', threadId: 'tb-foreign', status: 'running', title: 'THREAD_BINDING_LEAK' },
              { id: 'th-local', cardId: 'local-1', status: 'running', title: 'LOCAL_OK' },
            ],
          },
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r5-admits-work' })
  const runs = JSON.parse(g.content[0].text).context.ongoingWork?.activeRuns || []
  assert.deepEqual(runs.map(r => r.id), ['th-local'])
})

test('F2-1: isAuthOpaqueOrInvalidUrl blocks C0/zero-width/NFKC prefixes, multi-u, about:reader, wss, and double-encoded u', () => {
  const blocked = [
    '\x00view-source:https://claude.ai/login',
    'view-source:\x00https://claude.ai:99999/login',
    '\x01//claude.ai/login',
    '\x01https://claude.ai:99999/login',
    '\x01about:neterror?u=https%3A%2F%2Fclaude.ai%3A99999%2Flogin',
    'about:neterror?u=https://docs.example.com&u=https://claude.ai/login',
    'about:neterror?u=https%3A%2F%2Fdocs.example.com&u=https%3A%2F%2Fclaude.ai%3A99999%2Flogin',
    'about:neterror?u=https%253A%252F%252Fclaude.ai%252Flogin',
    'about:reader?url=https%3A%2F%2Fdocs.example.com&url=https%3A%2F%2Fclaude.ai%2Flogin',
    'about:reader?url=https%3A%2F%2Fclaude.ai%2Flogin',
    'wss://claude.ai/ws',
    'ws://auth.openai.com/socket',
    'VIEW-SOURCE\u00a0:https://claude.ai/login',
    '\u200bhttps://claude.ai/login',
    '\ufeffview-source:https://chatgpt.com/',
    'https://\u200bdocs.example.com/',
    'https://docs.example.com/\u202e',
    'https://claude\uff0eai/login',
    'https://ｃlaude.ai/login',
  ]
  for (const url of blocked) {
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `isAuthOpaqueOrInvalidUrl must block ${JSON.stringify(url)}`)
  }
  assert.equal(isAuthOpaqueUrl('about:reader?url=https%3A%2F%2Fclaude.ai%2Flogin'), true)
  assert.equal(isAuthOpaqueUrl('about:neterror?u=https://docs.example.com&u=https://claude.ai/login'), true)
  assert.equal(isAuthOpaqueUrl('wss://claude.ai/ws'), true)
  assert.equal(isAuthOpaqueUrl('\x00view-source:https://claude.ai/login'), true)
  assert.equal(isAuthOpaqueUrl('\u200bhttps://claude.ai/login'), true)
})

test('F2-1 host mutations: isAuthOpaqueOrInvalidHost blocks control/format/NFKC/port mutations', () => {
  const blocked = [
    'claude.ai:notaport',
    'claude.ai:99999',
    '[invalid]',
    '\x00claude.ai',
    'claude\u200b.ai',
    'ｃｌａｕｄｅ.ａｉ',
    'claude\uff0eai',
    'claude.ai..',
  ]
  for (const host of blocked) {
    assert.equal(isAuthOpaqueOrInvalidHost(host), true, `host must be blocked: ${JSON.stringify(host)}`)
  }
  for (const ok of ['docs.example.com', 'localhost:3000', '[::1]:8080', '']) {
    assert.equal(isAuthOpaqueOrInvalidHost(ok), false, `host must stay allowed: ${JSON.stringify(ok)}`)
  }
})

test('F2-3a: clampScreenSnapshot closes transitive alias chains across duplicate window ids', () => {
  const snap = clampScreenSnapshot({
    activeBoard: 'Board A',
    windows: [
      { id: 'c-dup', opaque: true, title: 'ORIG_OPAQUE' },
      { id: 'c-dup', cardId: 'c-alias', title: 'BRIDGE_1' },
      { id: 'c-alias', cardId: 'c-alias-2', title: 'BRIDGE_2' },
      { id: 'c-alias-2', title: 'LEAF_LEAK' },
      { id: 'c-safe', title: 'SAFE_OK' },
    ],
    controls: [
      { label: 'Ctrl on alias-2', kind: 'button', windowId: 'c-alias-2' },
      { label: 'Ctrl on safe', kind: 'button', windowId: 'c-safe' },
    ],
  })
  assert.deepEqual(snap.windows.map(w => w.id), ['c-safe'])
  assert.deepEqual(snap.controls.map(c => c.label), ['Ctrl on safe'])
})

test('Single-funnel mutation matrix: isPrivateOrOpaqueCanvasEntry handles Unicode, nesting, cycles, depth overflow, and throwing getters', () => {
  const cyclic = { id: 'c-cyc' }
  cyclic.runtimeState = cyclic
  const throwing = {
    id: 'c-throw',
    get opaque() { throw new Error('boom') },
  }
  const deep = { id: 'c-deep' }
  let cur = deep
  for (let i = 0; i < 12; i += 1) {
    cur.runtimeState = {}
    cur = cur.runtimeState
  }
  cur.opaque = true

  const blocked = [
    { id: 'c-nfkc-role', role: 'ａｕｔｈ' },
    { id: 'c-zw-role', role: 'au\u200bth' },
    { id: 'c-ctrl-scope', scope: '\x00OWNER_PRIVATE_DM' },
    { id: 'c-nfkc-scope', visibility: 'ｏｗｎｅｒ＿ｐｒｉｖａｔｅ＿ｄｍ' },
    { id: 'c-deep-nested', runtimeState: { sourceRef: { browserToolIdentity: { opaque: true } } } },
    { id: 'c-nested-host', sourceRef: { browserIdentity: { hostname: 'claude.ai' } } },
    { id: 'c-redirect', meta: { redirectUri: 'https://auth.openai.com/callback' } },
    { id: 'c-page-url', runtimeState: { pageUrl: 'about:reader?url=https%3A%2F%2Fclaude.ai%2Flogin' } },
    deep,
    throwing,
  ]
  for (const entry of blocked) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(entry), true, `entry must fail closed: ${entry.id}`)
  }
  // Cyclic benign object must not infinite-loop; it stays safe when no opaque field exists.
  assert.equal(isPrivateOrOpaqueCanvasEntry(cyclic), false)
  // Benign controls stay allowed.
  for (const ok of [
    { id: 'c-safe', kind: 'browser', title: 'Docs', url: 'https://docs.example.com/' },
    { id: 'c-local', kind: 'browser', title: 'Dev', url: 'http://localhost:3000/' },
    { id: 'c-v6', kind: 'browser', title: 'V6', url: 'http://[::1]:8080/' },
    { id: 'c-blank', kind: 'browser', url: 'about:blank' },
    { id: 'c-newtab', kind: 'browser', url: 'about:newtab' },
    { id: 'c-flags', privateBrowsing: false, privateBrowsingId: 0, originAttributes: { privateBrowsingId: 0 } },
    { id: 42, kind: 'note', title: 'Numeric id note' },
  ]) {
    assert.equal(isPrivateOrOpaqueCanvasEntry(ok), false, `benign entry must stay allowed: ${ok.id}`)
  }
})

test('Single-funnel ref normalizer: canonical IDs, NFKC/control prefixes, numeric 0, cycle/depth overflow', () => {
  assert.equal(normalizeRefIdCanonical('c-priv\x01'), 'c-priv')
  assert.equal(normalizeCanvasRefId('c-priv\x01'), 'c-priv')
  assert.equal(normalizeCanvasRefId('c-priv\u200b'), 'c-priv')
  assert.equal(normalizeRefIdCanonical(0), '0')
  assert.equal(normalizeRefIdCanonical(-1), '-1')

  const nfkcAliases = collectRefAliases('ｆｒａｍｅ\u00a0:\u200bcard: card-b')
  assert.equal(nfkcAliases.overflow, false)
  assert.equal(nfkcAliases.hasEffective, true)
  assert.ok(nfkcAliases.ids.includes('card-b'), `expected card-b in ${JSON.stringify(nfkcAliases.ids)}`)

  for (const bare of ['card:', 'frame: card: ', 'ｆｒａｍｅ\u00a0:', {}]) {
    const r = collectRefAliases(bare)
    assert.equal(r.overflow, false, `bare prefix must not overflow: ${JSON.stringify(bare)}`)
    assert.equal(r.hasEffective, false, `bare prefix must not count as effective ref: ${JSON.stringify(bare)}`)
  }

  const deepRef = {}
  let ptr = deepRef
  for (let i = 0; i < 12; i += 1) {
    ptr.id = {}
    ptr = ptr.id
  }
  ptr.id = 'card-b'
  assert.equal(collectRefAliases(deepRef).overflow, true)

  const cycRef = {}
  cycRef.id = cycRef
  assert.equal(collectRefAliases(cycRef).overflow, true)

  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { id: 'f-deep', cardId: deepRef, label: 'DEEP_LEAK' },
        { id: 'f-cyc', cardId: cycRef, label: 'CYC_LEAK' },
        { id: 'f-safe', cardId: 'card-a', label: 'SAFE_OK' },
      ],
      selectedFrameId: deepRef,
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['SAFE_OK'])
  assert.equal(out.selectedFrameId, null)
})
