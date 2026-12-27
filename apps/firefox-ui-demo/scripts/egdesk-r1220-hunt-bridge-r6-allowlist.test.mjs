import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isAuthOpaqueUrl,
} from '../helper/egdesk-auth-opaque.mjs'
import {
  clampScreenSnapshot,
  isAuthOpaqueOrInvalidUrl,
  isPrivateOrOpaqueCanvasEntry,
} from '../helper/egdesk-screen-snapshot.mjs'
import {
  createEgdeskMcpServer,
  redactLegacyToolPayload,
} from '../helper/egdesk-mcp-core.mjs'

const baseDeskState = () => ({
  activeBoardId: 'board-a',
  agenda: { id: 'board-a', title: 'Board A' },
  cards: [
    { id: 'foreign-1', boardId: 'board-b', type: 'chat', title: 'Foreign 1', threadId: 'th-shared', clientBindingId: 'cb-foreign', runtimeState: { threadBinding: { threadId: 'tb-foreign' } } },
    { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1', threadId: 'th-shared' },
    { id: 'c-priv', boardId: 'board-a', type: 'browser', title: 'PRIVATE_ORIG', opaque: true },
  ],
  chat: {
    threads: [
      { id: 'th-foreign-conv', boardId: 'board-b' },
      { id: 't-other', conversationId: 'conv-foreign-only', boardId: 'board-b' },
    ],
  },
})

test('R6-1: slashless, single-slash, backslash, wrapped, and invalid-port ws(s) URLs are blocked by allowlist', () => {
  const blocked = [
    'wss:claude.ai/ws',
    'ws:auth.openai.com/socket',
    'wss:/claude.ai/ws',
    'wss:\\claude.ai/ws',
    'WSS:CLAUDE.AI/ws',
    'view-source:wss:claude.ai/ws',
    'wss:claude.ai:99999/ws',
    'wss:docs.example.com/ws',
    'http:docs.example.com/page',
    'https:docs.example.com/page',
    '\x00view-source:https://claude.ai/login',
    'view-source:\x00https://claude.ai:99999/login',
    '\x01//claude.ai/login',
    '\u200bhttps://claude.ai/login',
    'https://claude\u200c.ai/login',
    'https://claude\u200d.ai/login',
    'https://docs.example.com/\u202e',
    'https://claude\uff0eai/login',
    'https://ｃlaude.ai/login',
    'wss://claude.ai/ws',
    'ws://auth.openai.com/socket',
  ]
  for (const url of blocked) {
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `allowlist must block ${JSON.stringify(url)}`)
  }
  for (const url of ['wss:claude.ai/ws', 'ws:auth.openai.com/socket', 'wss:/claude.ai/ws', 'wss:\\claude.ai/ws', 'view-source:wss:claude.ai/ws']) {
    assert.equal(isAuthOpaqueUrl(url), true, `isAuthOpaqueUrl must block ${JSON.stringify(url)}`)
  }
  // Canonical public URLs stay allowed.
  for (const ok of [
    'https://docs.example.com/',
    'wss://docs.example.com/ws',
    'ws://localhost:8080/dev',
    'http://localhost:3000/',
    'http://[::1]:8080/',
    'about:blank',
    'about:newtab',
    'blob:https://docs.example.com/550e8400-e29b-41d4-a716-446655440000',
  ]) {
    assert.equal(isAuthOpaqueOrInvalidUrl(ok), false, `canonical public URL must stay allowed: ${ok}`)
  }
})

test('R6-2: normal URLs containing emoji ZWJ or Persian ZWNJ in path stay allowed while host ZWJ/ZWNJ are blocked', () => {
  const emojiUrl = 'https://docs.example.com/team/\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
  const persianUrl = 'https://fa.wikipedia.org/wiki/\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'
  assert.equal(isAuthOpaqueUrl(emojiUrl), false)
  assert.equal(isAuthOpaqueOrInvalidUrl(emojiUrl), false)
  assert.equal(isAuthOpaqueUrl(persianUrl), false)
  assert.equal(isAuthOpaqueOrInvalidUrl(persianUrl), false)
  assert.equal(isAuthOpaqueOrInvalidUrl('https://docs\u200C.example.com/'), true)
  assert.equal(isAuthOpaqueOrInvalidUrl('https://docs\u200D.example.com/'), true)
  assert.equal(isPrivateOrOpaqueCanvasEntry({ id: 'c-zwj', kind: 'browser', host: 'docs\u200C.example.com' }), true)
})

test('R6-3: about:neterror and about:reader uppercase U/URL params, multi-params, and triple-encoded URLs are blocked', () => {
  const blocked = [
    'about:neterror?U=https://claude.ai/login',
    'about:reader?URL=https://claude.ai/login',
    'about:neterror?u=https://docs.example.com&u=https://claude.ai/login',
    'about:neterror?u=https%25253A%25252F%25252Fclaude.ai%25252Flogin',
    'about:reader?Url=https%3A%2F%2Fauth.openai.com%2Flog-in',
    'about:config',
    'javascript:alert(1)',
  ]
  for (const url of blocked) {
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `must block ${JSON.stringify(url)}`)
  }
  assert.equal(isAuthOpaqueUrl('about:neterror?U=https://claude.ai/login'), true)
  assert.equal(isAuthOpaqueUrl('about:reader?URL=https://claude.ai/login'), true)
  assert.equal(isAuthOpaqueUrl('about:neterror?u=https%25253A%25252F%25252Fclaude.ai%25252Flogin'), true)
  assert.equal(isAuthOpaqueOrInvalidUrl('about:neterror?u=https%3A%2F%2Fdocs.example.com%2F'), false)
  assert.equal(isAuthOpaqueOrInvalidUrl('about:neterror?e=connectionFailure'), false)
})

test('R6-6: clampScreenSnapshot drops controls referencing private windows via numeric, object, or padded prefixed windowId', () => {
  const snap = clampScreenSnapshot({
    activeBoard: 'Board A',
    windows: [
      { id: 42, opaque: true, title: 'NUM_PRIV' },
      { id: 'c-priv', opaque: true, title: 'STR_PRIV' },
      { id: 'c-dup', opaque: true, title: 'DUP_ORIG' },
      { id: 'c-dup', cardId: 'c-alias', title: 'DUP_BRIDGE' },
      { id: 'c-alias', title: 'DUP_LEAF' },
      { id: 'c-safe', title: 'SAFE_OK' },
    ],
    controls: [
      { label: 'NUM_CTRL_LEAK', kind: 'button', windowId: 42 },
      { label: 'OBJ_CTRL_LEAK', kind: 'button', windowId: { id: 'c-priv' } },
      { label: 'PAD_CTRL_LEAK', kind: 'button', windowId: `card:${' '.repeat(155)}c-priv` },
      { label: 'ALIAS_CTRL_LEAK', kind: 'button', windowId: 'c-alias' },
      { label: 'SAFE_CTRL', kind: 'button', windowId: 'c-safe' },
    ],
  })
  assert.deepEqual(snap.windows.map(w => w.id), ['c-safe'])
  assert.deepEqual(snap.controls.map(c => c.label), ['SAFE_CTRL'])
})

test('R6-7 & R5-F1-2a/b: admitsWork cross-checks clientThreadId and threadId fields without short-circuit or overwrite', async () => {
  const mockOk = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  const srv = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async url => {
      const p = new URL(url).pathname
      if (p === '/v1/desk/current') return mockOk({ state: baseDeskState() })
      if (p === '/v1/state') {
        return mockOk({
          chat: {
            threads: [
              { id: 'run-threadid-leak', threadId: 'th-foreign-conv', status: 'running', title: 'TID_LEAK' },
              { id: 'conv-foreign-only', status: 'running', title: 'CONV_ID_LEAK' },
              { id: 'th-foreign-conv', clientThreadId: 'th-decoy', cardId: 'local-1', status: 'running', title: 'DECOY_LEAK' },
              { id: 'w-dup', threadId: 'th-shared', status: 'running', title: 'DUP_THREAD_LEAK' },
              { id: 'w-cb', clientBindingId: 'cb-foreign', status: 'running', title: 'CB_LEAK' },
              { id: 'w-tb', threadId: 'tb-foreign', status: 'running', title: 'TB_LEAK' },
              { id: 'th-local', cardId: 'local-1', status: 'running', title: 'LOCAL_OK' },
            ],
          },
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r6-admits-work' })
  const runs = JSON.parse(g.content[0].text).context.ongoingWork?.activeRuns || []
  assert.deepEqual(runs.map(r => r.id), ['th-local'])
})

test('R6-8: redactLegacyToolPayload shares isPrivateOrOpaqueCanvasEntry with no drift on nested URLs/meta', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'c-bi-url', title: 'BI_URL_LEAK', browserIdentity: { url: 'https://claude.ai/login' } },
        { id: 'c-meta-redir', title: 'META_REDIR_LEAK', meta: { redirectUri: 'https://auth.openai.com/cb' } },
        { id: 'c-deep-opaque', title: 'DEEP_OPAQUE_LEAK', runtimeState: { sourceRef: { browserToolIdentity: { opaque: true } } } },
        { id: 'c-safe', title: 'SAFE_VISIBLE', url: 'https://docs.example.com/' },
      ],
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  const byId = new Map(out.cards.map(c => [c.id, c]))
  for (const id of ['c-bi-url', 'c-meta-redir', 'c-deep-opaque']) {
    assert.equal(byId.get(id)?.opaque, true, `${id} must be opaque`)
    assert.equal(byId.get(id)?.title, '', `${id} title must be redacted`)
  }
  assert.equal(byId.get('c-safe')?.title, 'SAFE_VISIBLE')
})

test('R6-9: summarizeBridgeContext normalizes scope.admits and opaqueCardIds, and deskCardsById keeps duplicate records', async () => {
  const mockOk = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  const deskState = {
    ...baseDeskState(),
    cards: [
      ...baseDeskState().cards,
      { id: 'card-dup', boardId: 'board-b', type: 'note', title: 'DUP_FOREIGN' },
      { id: 'card-dup', boardId: 'board-a', type: 'note', title: 'DUP_LOCAL' },
    ],
  }
  const dupOut = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [{ id: 'card-dup', title: 'DUP_LEAK' }, { id: 'local-1', title: 'SAFE' }],
    },
    { deskState, roomScoped: true },
  )
  assert.deepEqual(dupOut.cards.map(c => c.id), ['local-1'])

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
            { id: 'foreign-1\u200b', title: 'ZW_FOREIGN_LEAK' },
            { id: 'card: foreign-1', title: 'PREFIX_FOREIGN_LEAK' },
            { id: 'card: c-priv', title: 'OPAQUE_PREFIX_LEAK' },
            { id: 'local-1', title: 'LOCAL_OK' },
          ],
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r6-summarize' })
  const visible = JSON.parse(g.content[0].text).context.visibleCards || []
  const visById = new Map(visible.map(c => [c.cardId, c]))
  assert.equal(visById.has('foreign-1\u200b'), false, 'zero-width foreign id must not appear')
  assert.equal(visById.has('card: foreign-1'), false, 'prefixed foreign id must not appear')
  assert.equal(visById.get('card: c-priv')?.opaque, true, 'prefixed opaque card must be opaque')
  assert.equal(visById.get('card: c-priv')?.title, '', 'prefixed opaque card title must be blank')
  assert.equal(visById.get('local-1')?.title, 'Local 1')
})

test('R6-10 & R5-F1-1a/b/c/3a: array endpoints, single-card object id, frame opaqueCardIds, and prefixed/object dropped refs', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [{ id: 'card: card-b', boardId: 'board-b' }, { id: 'frame-b' }, { id: 'card-a', boardId: 'board-a' }],
      count: 3,
      frames: [
        { id: 'f-child', cardId: 'frame-b', label: 'CHILD_LEAK' },
        { id: { frameId: 'frame-b' }, boardId: 'board-b', label: 'FOREIGN_OBJ' },
        { id: 'card-b', label: 'FRAME_SHARING_DROPPED_CARD' },
        { id: 'c-priv', label: 'FRAME_OPAQUE_LEAK' },
      ],
      connections: [
        { from: ['card-b'], to: 'card-a', label: 'ARR_CONN_LEAK' },
        { from: 'card-a', to: 'frame-b', label: 'FRAME_CONN_LEAK' },
      ],
      selectedCardId: ['card-b'],
      selectedFrameId: 'frame-b',
    },
    { deskState: baseDeskState(), roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.count, 1)
  assert.equal(out.selectedCardId, null)
  assert.equal(out.selectedFrameId, null)
  assert.deepEqual(out.connections, [])
  const cPrivFrame = out.frames.find(f => f.id === 'c-priv')
  assert.ok(cPrivFrame)
  assert.equal(cPrivFrame.opaque, true)
  assert.equal(cPrivFrame.label, '')
  assert.equal(out.frames.some(f => f.label === 'CHILD_LEAK' || f.label === 'FOREIGN_OBJ' || f.label === 'FRAME_SHARING_DROPPED_CARD'), false)

  const single = redactLegacyToolPayload(
    { id: { cardId: 'c-priv' }, title: 'SINGLE_OBJ_ID_LEAK', url: 'https://docs.example.com/' },
    { deskState: baseDeskState(), roomScoped: false },
  )
  assert.equal(single.opaque, true)
  assert.equal(single.title, '')
  assert.equal(single.url, null)
})

test('Allowlist mutation matrix: non-canonical schemes, case variants, transitive chains, cycles, overflow, and throwing getters fail closed', () => {
  const nonPublicUrls = [
    'wss:CLAUDE.AI/ws',
    'WS:AUTH.OPENAI.COM/socket',
    'wss:/claude.ai/ws',
    'wss:\\\\claude.ai/ws',
    'http:example.com/a',
    'https:example.com/a',
    'ABOUT:CONFIG',
    'about:blank?x=1',
    'about:newtab#foo',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/hosts',
    'view-source:view-source:view-source:view-source:view-source:https://docs.example.com/',
    'about:neterror?u=about%3Aneterror%3Fu%3Dhttps%253A%252F%252Fclaude.ai%252Flogin',
  ]
  for (const url of nonPublicUrls) {
    assert.equal(isAuthOpaqueOrInvalidUrl(url), true, `allowlist must reject ${JSON.stringify(url)}`)
  }
  const throwing = { id: 'c-throw', get opaque() { throw new Error('boom') } }
  const deep = { id: 'c-deep' }
  let ptr = deep
  for (let i = 0; i < 12; i += 1) { ptr.runtimeState = {}; ptr = ptr.runtimeState }
  ptr.opaque = true
  const cyc = { id: 'c-cyc' }
  cyc.runtimeState = cyc
  assert.equal(isPrivateOrOpaqueCanvasEntry(throwing), true)
  assert.equal(isPrivateOrOpaqueCanvasEntry(deep), true)
  assert.equal(isPrivateOrOpaqueCanvasEntry(cyc), false)
  assert.equal(isPrivateOrOpaqueCanvasEntry({ id: 'c-nfkc-role', role: 'ａｕｔｈ' }), true)
  assert.equal(isPrivateOrOpaqueCanvasEntry({ id: 'c-scope-case', scope: 'OWNER_PRIVATE_DM' }), true)
  assert.equal(isPrivateOrOpaqueCanvasEntry({ id: 'c-ok', kind: 'browser', url: 'https://docs.example.com/' }), false)
})
