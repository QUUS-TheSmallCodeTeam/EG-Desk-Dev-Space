import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer, redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('P1-1: frame whose id matches dropped card-b from payload.cards is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local' },
        { id: 'card-b', label: 'FRAME_SHARING_DROPPED_CARD_ID' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['Local'])
})

test('P1-2: frame with prefixed foreign id or frameId is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local' },
        { id: 'card: card-b', label: 'PREFIXED_ID' },
        { id: 'safe-id', frameId: 'card: card-b', label: 'PREFIXED_FRAME_ID' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['Local'])
})

test('P1-3: frame with object-shaped foreign cardId is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local' },
        { id: 'f-obj', cardId: { cardId: 'card-b' }, label: 'OBJ_CARD_ID' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.label), ['Local'])
})

test('P1-4: frame containing only dropped id plus empty object or bare prefix is dropped', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      cards: [{ id: 'card-a', boardId: 'board-a' }, { id: 'card-b', boardId: 'board-b' }],
      frames: [
        { id: 'f-empty-obj', cardIds: ['card-b', {}] },
        { id: 'f-bare-prefix', cardIds: ['card-b', 'card:'] },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames, [])
})

test('P1-5: reversed frame order cannot keep child frame referencing later dropped frame', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'A' },
      frames: [
        { id: 'f-child', cardId: 'frame-b', label: 'CHILD_OF_FOREIGN' },
        { id: 'frame-b', boardId: 'board-b', label: 'FOREIGN_PARENT' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames, [])
})

test('P1-6: admitsWork rejects work item spoofing local cardId with foreign-bound threadId', async () => {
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
              { id: 'foreign-1', boardId: 'board-b', type: 'chat', title: 'Foreign Chat', threadId: 'th-foreign' },
            ],
          },
        })
      }
      if (p === '/v1/state') {
        return mockOk({
          chat: {
            threads: [
              { id: 'th-spoof', status: 'running', title: 'SPOOF_WORK', cardId: 'local-1', threadId: 'th-foreign' },
              { id: 'th-local', status: 'running', title: 'LOCAL_WORK', cardId: 'local-1' },
            ],
          },
        })
      }
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return mockOk({})
    },
  })
  const g = await srv.callTool('egdesk', {}, { sessionId: 'r4-spoof' })
  const runs = JSON.parse(g.content[0].text).context.ongoingWork?.activeRuns || []
  assert.deepEqual(runs.map(r => r.id), ['th-local'])
})
