import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer, redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('B1-1: nested card/frame prefixes in connections and selections are stripped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [{ id: 'frame-a', boardId: 'board-a' }, { id: 'frame-b', boardId: 'board-b' }],
      connections: [
        { from: 'card: frame: frame-b', to: 'card-a', label: 'c-f-fb' },
        { from: 'frame: card: card-b', to: 'card-a', label: 'f-c-cb' },
        { from: 'frame: frame: frame-b', to: 'card-a', label: 'f-f-fb' },
        { from: 'card: card: card-b', to: 'card-a', label: 'c-c-cb' },
        { from: 'card: card-a', to: 'frame: frame-a', label: 'local-ok' },
      ],
      selectedCardId: 'card: card: card-b',
      selectedFrameId: 'frame: frame: frame-b',
      selectedCardIds: ['card: card: card-b', 'card-a'],
      selectedFrameIds: ['frame: frame: frame-b', 'frame-a'],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
  assert.equal(out.selectedCardId, null)
  assert.equal(out.selectedFrameId, null)
  assert.deepEqual(out.selectedCardIds, ['card-a'])
  assert.deepEqual(out.selectedFrameIds, ['frame-a'])
})

test('B1-2 frame.cardIds: prefixed foreign card id and mixed frame cardIds are stripped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [
        { id: 'f-prefixed', cardIds: ['card: card-b'] },
        { id: 'f-mixed', cardIds: ['card-a', 'card: card-b'] },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames, [{ id: 'f-mixed', cardIds: ['card-a'] }])
})

test('B1-2 conn.cardIds: prefixed foreign card id and dropped frame id are blocked', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [{ id: 'frame-b', boardId: 'board-b' }],
      connections: [
        { from: 'card-a', to: 'card-a', cardIds: ['card: card-b'], label: 'conn-prefixed-card' },
        { from: 'card-a', to: 'card-a', cardIds: ['frame-b'], label: 'conn-dropped-frame' },
        { from: 'card-a', to: 'card-a', cardIds: ['card-a'], label: 'local-ok' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
})

test('B1-3 noteDroppedFrame: frame.cardId alias is recorded when frame is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }],
      frames: [{ id: 'frame-b', cardId: 'alias-card-on-b', boardId: 'board-b' }],
      connections: [
        { from: 'alias-card-on-b', to: 'card-a', label: 'edge-alias' },
        { from: 'card-a', to: 'card-a', label: 'local-ok' },
      ],
      selectedCardId: 'alias-card-on-b',
      selectedFrameId: 'alias-card-on-b',
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames, [])
  assert.deepEqual(out.connections.map(c => c.label), ['local-ok'])
  assert.equal(out.selectedCardId, null)
  assert.equal(out.selectedFrameId, null)
})

test('B1-4 selection objects: object entries in selectedFrameIds and selectedCardId are checked', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-b', boardId: 'board-b' }],
      frames: [{ id: 'frame-a', boardId: 'board-a' }, { id: 'frame-b', boardId: 'board-b' }],
      selectedFrameIds: [{ frameId: 'frame-b' }, 'frame-a'],
      selectedCardId: { cardId: 'card-b' },
      selectedFrameId: { frameId: 'frame-b' },
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.selectedFrameIds, ['frame-a'])
  assert.equal(out.selectedCardId, null)
  assert.equal(out.selectedFrameId, null)
})

test('admitsWork dual-field: targetCardId pointing to foreign board is blocked even when cardId is local', async () => {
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
              { id: 'local-1', boardId: 'board-a', type: 'note', title: 'Local 1' },
              { id: 77, boardId: 'board-b', type: 'note', title: 'Foreign 77' },
            ],
          },
        })
      }
      if (p === '/v1/state') {
        return mockOk({
          chat: {
            threads: [
              { id: 'th-dual', status: 'running', title: 'DUAL_WORK', cardId: 'local-1', targetCardId: 77 },
              { id: 'th-local', status: 'running', title: 'LOCAL_WORK', cardId: 'local-1' },
            ],
          },
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'dual-work' })
  const runs = JSON.parse(g.content[0].text).context.ongoingWork?.activeRuns || []
  assert.deepEqual(runs.map(r => r.id), ['th-local'])
})
