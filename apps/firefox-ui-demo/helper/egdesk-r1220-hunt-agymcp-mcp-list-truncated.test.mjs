import test from 'node:test'
import assert from 'node:assert/strict'
import { createEgdeskReadOnlyCardReader } from './antigravity-card-mcp-server.mjs'

test('MCP-3b: listCards truncated flag reflects actual omitted in-scope cards across live/desk/memo/screen and ignores duplicate IDs', async () => {
  // 1. Live + desk combined exceed maxCards (2 live + 2 desk = 4 > maxCards 3)
  const combinedReader = createEgdeskReadOnlyCardReader({
    limits: { maxCards: 3 },
    listLiveCards: async () => [
      { cardId: 'live-1', type: 'browser', title: 'L1', url: 'https://example.test/1' },
      { cardId: 'live-2', type: 'browser', title: 'L2', url: 'https://example.test/2' },
    ],
    getDeskStore: () => ({
      current: () => ({
        state: {
          cards: [
            { id: 'desk-1', type: 'memo', title: 'D1' },
            { id: 'desk-2', type: 'memo', title: 'D2' },
          ],
        },
      }),
    }),
  })
  const combined = await combinedReader.listCards({})
  assert.equal(combined.count, 3)
  assert.equal(combined.truncated, true, 'must report truncated=true when live+desk exceeds maxCards')

  // 2. Live cards alone exceed maxCards
  const liveOnlyReader = createEgdeskReadOnlyCardReader({
    limits: { maxCards: 2 },
    listLiveCards: async () => [
      { cardId: 'live-1', type: 'browser', title: 'L1', url: 'https://example.test/1' },
      { cardId: 'live-2', type: 'browser', title: 'L2', url: 'https://example.test/2' },
      { cardId: 'live-3', type: 'browser', title: 'L3', url: 'https://example.test/3' },
    ],
  })
  const liveOnly = await liveOnlyReader.listCards({})
  assert.equal(liveOnly.count, 2)
  assert.equal(liveOnly.truncated, true, 'must report truncated=true when liveItems exceeds maxCards')

  // 3. Standalone memos + screen windows exceed maxCards
  const memoScreenReader = createEgdeskReadOnlyCardReader({
    limits: { maxCards: 2 },
    getDeskStore: () => ({
      current: () => ({
        state: {
          cards: [],
          memos: [
            { id: 'memo-1', text: 'M1' },
            { id: 'memo-2', text: 'M2' },
          ],
        },
      }),
    }),
    getScreenSnapshot: () => ({
      windows: [{ id: 'win-1', kind: 'card', title: 'W1' }],
    }),
  })
  const memoScreen = await memoScreenReader.listCards({})
  assert.equal(memoScreen.count, 2)
  assert.equal(memoScreen.truncated, true, 'must report truncated=true when screen window is dropped by maxCards')

  // 4. Duplicate desk card IDs must NOT trigger false-positive truncated=true
  const dupReader = createEgdeskReadOnlyCardReader({
    limits: { maxCards: 2 },
    getDeskStore: () => ({
      current: () => ({
        state: {
          cards: [
            { id: 'same-1', type: 'memo', title: 'A' },
            { id: 'same-1', type: 'memo', title: 'A dup 1' },
            { id: 'same-1', type: 'memo', title: 'A dup 2' },
            { id: 'same-1', type: 'memo', title: 'A dup 3' },
          ],
        },
      }),
    }),
  })
  const dup = await dupReader.listCards({})
  assert.equal(dup.count, 1)
  assert.equal(dup.truncated, false, 'duplicate desk card IDs must not set truncated=true')

  // 5. Exact fit (live + desk == maxCards) reports truncated=false
  const exactReader = createEgdeskReadOnlyCardReader({
    limits: { maxCards: 3 },
    listLiveCards: async () => [
      { cardId: 'live-1', type: 'browser', title: 'L1', url: 'https://example.test/1' },
    ],
    getDeskStore: () => ({
      current: () => ({
        state: {
          cards: [
            { id: 'desk-1', type: 'memo', title: 'D1' },
            { id: 'desk-2', type: 'memo', title: 'D2' },
          ],
        },
      }),
    }),
  })
  const exact = await exactReader.listCards({})
  assert.equal(exact.count, 3)
  assert.equal(exact.truncated, false, 'exact fit must report truncated=false')
})
