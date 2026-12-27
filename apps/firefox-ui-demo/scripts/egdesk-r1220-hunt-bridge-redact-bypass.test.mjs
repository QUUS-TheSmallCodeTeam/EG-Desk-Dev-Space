import test from 'node:test'
import assert from 'node:assert/strict'

import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('2A-blank: blank cardId with foreign id registers id in droppedIds', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local' },
        { cardId: '   ', id: 'card-b', boardId: 'board-b', title: 'Foreign' },
      ],
      selectedCardId: 'card-b',
      selectedCardIds: ['card-b', 'card-a'],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.selectedCardId, null)
  assert.deepEqual(out.selectedCardIds, ['card-a'])
})

test('2A-alias: distinct cardId and foreign id both register in droppedIds', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local' },
        { cardId: 'card-b-alias', id: 'card-b', boardId: 'board-b', title: 'Foreign' },
      ],
      selectedCardId: 'card-b',
      selectedCardIds: ['card-b', 'card-b-alias', 'card-a'],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.selectedCardId, null)
  assert.deepEqual(out.selectedCardIds, ['card-a'])
})

test('2B: padded card id drops card when foreign boardId exists only in deskState', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local' },
        { id: ' card-b ', title: 'Foreign Secret' },
      ],
    },
    {
      deskState: { activeBoardId: 'board-a', cards: [{ id: 'card-b', boardId: 'board-b' }] },
      roomScoped: true,
    },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
})

test('2C-num-card: numeric foreign card id is stripped from selection and connections', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local' },
        { id: 42, boardId: 'board-b', title: 'Foreign Numeric' },
      ],
      selectedCardId: '42',
      activeCardId: 42,
      selectedCardIds: [42, '42', 'card-a'],
      connections: [
        { fromCardId: 42, toCardId: 'card-a', label: 'edge-num' },
        { fromCardId: 'card-a', toCardId: 'card-a', label: 'edge-local' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.cards.map(c => c.id), ['card-a'])
  assert.equal(out.selectedCardId, null)
  assert.equal(out.activeCardId, null)
  assert.deepEqual(out.selectedCardIds, ['card-a'])
  assert.deepEqual(out.connections.map(c => c.label), ['edge-local'])
})

test('2C-num-frame: numeric foreign frame id is stripped from selection and connections', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local Frame' },
        { id: 99, boardId: 'board-b', label: 'Foreign Numeric Frame' },
      ],
      selectedFrameId: 99,
      selectedFrameIds: [99, '99', 'frame-a'],
      connections: [
        { fromFrameId: 99, toCardId: 'card-a', label: 'edge-num-frame' },
        { fromFrameId: 'frame-a', toCardId: 'card-a', label: 'edge-local-frame' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.frames.map(f => f.id), ['frame-a'])
  assert.equal(out.selectedFrameId, null)
  assert.deepEqual(out.selectedFrameIds, ['frame-a'])
  assert.deepEqual(out.connections.map(c => c.label), ['edge-local-frame'])
})

test('2C-prefix-space: endpoint prefixes with spaces after colon cannot bypass dropped frame/card IDs', () => {
  const out = redactLegacyToolPayload(
    {
      board: { id: 'board-a', title: 'Board A' },
      cards: [
        { id: 'card-a', boardId: 'board-a', title: 'Local' },
        { id: 42, boardId: 'board-b', title: 'Foreign Num' },
      ],
      frames: [
        { id: 'frame-a', boardId: 'board-a', label: 'Local Frame' },
        { id: 'frame-b', boardId: 'board-b', label: 'Foreign Frame' },
      ],
      connections: [
        { from: 'frame: frame-b ', to: 'card-a', label: 'edge-space-frame' },
        { from: 'card: frame-b ', to: 'card-a', label: 'edge-card-prefix-frame' },
        { from: 'card: 42', to: 'card-a', label: 'edge-card-space-num' },
        { from: 'card: card-a', to: 'frame: frame-a', label: 'edge-local' },
      ],
    },
    { deskState: { activeBoardId: 'board-a', cards: [] }, roomScoped: true },
  )
  assert.deepEqual(out.connections.map(c => c.label), ['edge-local'])
})
