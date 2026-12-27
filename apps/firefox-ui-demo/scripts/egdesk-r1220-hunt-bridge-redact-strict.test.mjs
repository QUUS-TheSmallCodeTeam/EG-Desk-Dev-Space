import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer, redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('F2-1 blank: frame with blank id and foreign frameId is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local' },
        { id: '   ', frameId: 'frame-b', label: 'BLANK_ID_FRAME' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [{ id: 'frame-b', boardId: 'board-b' }] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['Local'])
})

test('F2-1 alias: frame with local-looking alias id and foreign frameId is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local' },
        { id: 'frame-alias', frameId: 'frame-b', label: 'ALIAS_FRAME' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [{ id: 'frame-b', boardId: 'board-b' }] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['Local'])
})

test('F2-2 frame-prefix-card: connection endpoint "frame: card-b" is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [{ id: 'frame-a', boardId: 'board-a' }],
      connections: [
        { from: 'frame: card-b', to: 'card-a', label: 'frame-prefix-card-b' },
        { from: 'card: card-a', to: 'frame: frame-a', label: 'local-ok' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
})

test('F2-2 obj-prefixed-card: connection endpoint { cardId: "card: card-b" } is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      connections: [
        { from: { cardId: 'card: card-b' }, to: 'card-a', label: 'obj-prefixed-card' },
        { from: 'card: card-a', to: 'card-a', label: 'local-ok' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
})

test('F2-2 obj-prefixed-frame: connection endpoint { frameId: "frame: frame-b" } is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }],
      frames: [{ id: 'frame-a', boardId: 'board-a' }, { id: 'frame-b', boardId: 'board-b' }],
      connections: [
        { from: { frameId: 'frame: frame-b' }, to: 'card-a', label: 'obj-prefixed-frame' },
        { from: 'frame: frame-a', to: 'card-a', label: 'local-ok' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
})

test('F2-2 obj-card-as-frame: connection endpoint { id: "card-b", kind: "frame" } is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      connections: [
        { from: { id: 'card-b', kind: 'frame' }, to: 'card-a', label: 'obj-card-as-frame' },
        { from: 'card: card-a', to: 'card-a', label: 'local-ok' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
})

test('F2-3 zero-id: collectOpaqueCardIds preserves numeric id 0', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 0, title: 'ZERO_SECRET' }],
    },
    { deskState: { activeBoardId: 'board-a', cards: [{ id: 0, privateBrowsing: true }] }, roomScoped: true },
  )
  assert.equal(out.cards[0].opaque, true)
  assert.equal(out.cards[0].title, '')
})

test('F2-3 single-numeric: single-card response with numeric id is redacted', () => {
  const out = redactLegacyToolPayload(
    { id: 42, title: 'SINGLE_NUM_SECRET' },
    { deskState: { activeBoardId: 'board-a', cards: [{ id: 42, privateBrowsing: true }] }, roomScoped: false },
  )
  assert.equal(out.opaque, true)
  assert.equal(out.title, '')
})

test('F2-4 frame-cardIds-blank: frame containing only dropped id and whitespace is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 42, boardId: 'board-b' }],
      frames: [{ id: 'f-sneaky', cardIds: [42, '   '] }],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames, [])
})

test('F2-6 prefixed-selection: prefixed foreign selectedCardId and selectedFrameId are nulled', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-b', boardId: 'board-b' }],
      frames: [{ id: 'frame-b', boardId: 'board-b' }],
      selectedCardId: 'card:card-b',
      selectedFrameId: 'frame:frame-b',
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.equal(out.selectedCardId, null)
  assert.equal(out.selectedFrameId, null)
})

test('admitsWork numeric cardId/cardIds: foreign numeric work item is excluded from guidance', async () => {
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
            cards: [{ id: 77, boardId: 'board-b', type: 'note', title: 'Foreign 77' }],
          },
        })
      }
      if (p === '/v1/state') {
        return mockOk({
          chat: {
            threads: [
              { id: 'th-foreign-num', status: 'running', title: 'FOREIGN_NUM_WORK', cardIds: [77] },
              { id: 'th-local', status: 'running', title: 'LOCAL_WORK' },
            ],
          },
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'num-work' })
  const runs = JSON.parse(g.content[0].text).context.ongoingWork?.activeRuns || []
  assert.deepEqual(runs.map(r => r.id), ['th-local'])
})
