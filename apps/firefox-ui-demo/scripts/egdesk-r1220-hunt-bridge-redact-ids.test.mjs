import test from 'node:test'
import assert from 'node:assert/strict'

import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('redactLegacyToolPayload strips whitespace-padded dropped foreign card IDs from references', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local Card' },
        { id: ' card-b ', boardId: 'board-b', title: 'Foreign Card' },
      ],
      selectedCardId: 'card-b',
      activeCardId: 'card-b',
      focusedCardId: 'card-b',
      selectedCardIds: ['card-b', 'card-a'],
      focusedCardIds: ['card-b', 'card-a'],
      connections: [
        { fromCardId: 'card-b', toCardId: 'card-a', label: 'edge-foreign' },
        { fromCardId: 'card-a', toCardId: 'card-a', label: 'edge-local' },
      ],
      frames: [
        { id: 'frame-foreign', cardIds: ['card-b'], label: 'Foreign Only Frame' },
        { id: 'frame-mixed', cardIds: ['card-a', 'card-b'], label: 'Mixed Frame' },
      ],
    },
    {
      deskState: { activeBoardId: 'board-a', cards: [] },
      roomScoped: true,
    },
  )

  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.selectedCardId, null)
  assert.equal(out.activeCardId, null)
  assert.equal(out.focusedCardId, null)
  assert.deepEqual(out.selectedCardIds, ['card-a'])
  assert.deepEqual(out.focusedCardIds, ['card-a'])
  assert.deepEqual(out.connections.map(c => c.label), ['edge-local'])
  assert.deepEqual(out.frames.map(f => f.id), ['frame-mixed'])
  assert.deepEqual(out.frames[0].cardIds, ['card-a'])
})

test('redactLegacyToolPayload strips whitespace-padded dropped frame IDs from selection fields', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local Frame' },
        { id: 'frame-b', boardId: 'board-b', label: 'Foreign Frame' },
      ],
      selectedFrameId: ' frame-b ',
      selectedFrameIds: [' frame-b ', 'frame-a'],
    },
    {
      deskState: { activeBoardId: 'board-a', cards: [] },
      roomScoped: true,
    },
  )

  assert.deepEqual(out.frames.map(f => f.id), ['frame-a'])
  assert.equal(out.selectedFrameId, null)
  assert.deepEqual(out.selectedFrameIds, ['frame-a'])
})
