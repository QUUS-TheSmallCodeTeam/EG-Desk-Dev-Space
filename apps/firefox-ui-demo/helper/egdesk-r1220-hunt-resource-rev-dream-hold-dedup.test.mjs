import test from 'node:test'
import assert from 'node:assert/strict'
import { extractOntologyBacklog } from './resource-utilization.mjs'

test('C6 adjacent: extractOntologyBacklog deduplicates dream_hold entries by changeId', () => {
  const backlog = extractOntologyBacklog({
    graph: {
      nodes: [],
      edges: [],
      membrainLog: [
        { changeId: 'dh-1', kind: 'dream_hold', at: '2026-12-20T00:00:00Z' },
        { changeId: 'dh-1', kind: 'dream_hold', at: '2026-12-20T00:00:00Z' },
        { changeId: 'dh-2', kind: 'dream_hold', at: '2026-12-20T01:00:00Z' },
        { changeId: 'dh-3', kind: 'dream_hold', at: '2026-12-20T02:00:00Z', revertedAt: '2026-12-20T03:00:00Z' },
      ],
    },
  })
  assert.equal(backlog.pendingDreamTurns, 2)
})
