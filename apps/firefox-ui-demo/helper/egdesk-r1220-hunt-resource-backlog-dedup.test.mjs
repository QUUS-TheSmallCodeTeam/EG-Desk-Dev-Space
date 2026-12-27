import test from 'node:test'
import assert from 'node:assert/strict'
import { extractOntologyBacklog } from './resource-utilization.mjs'

test('extractOntologyBacklog deduplicates node IDs and dream_question changeIds and filters lint findings by kind', () => {
  const backlog = extractOntologyBacklog({
    graph: {
      nodes: [
        { id: 'goal:1', type: 'goal', label: 'Goal A' },
        { id: 'goal:1', type: 'goal', label: 'Goal A duplicate' },
        { id: 'q:1', type: 'open_question', label: 'Question A' },
        { id: 'q:1', type: 'open_question', label: 'Question A duplicate' },
        { id: 'proj:1', type: 'project', label: 'Project A' },
        { id: 'proj:1', type: 'project', label: 'Project A duplicate' },
      ],
      edges: [],
      membrainLog: [
        { changeId: 'dq-1', kind: 'dream_question', at: '2026-12-20T00:00:00Z' },
        { changeId: 'dq-1', kind: 'dream_question', at: '2026-12-20T00:00:00Z' },
        { changeId: 'dq-2', kind: 'dream_question', at: '2026-12-20T00:00:00Z' },
        { changeId: 'ans-2', kind: 'dream_answer', resolvesQuestion: 'dq-2' },
        { changeId: 'dq-3', kind: 'dream_question', at: '2026-12-20T00:00:00Z' },
        { changeId: 'ans-3', kind: 'dream_answer', resolvesQuestion: 'dq-3', revertedAt: '2026-12-20T01:00:00Z' },
      ],
    },
    nearDuplicateSubjects: {
      findings: [
        { kind: 'orphan_fact' },
        { kind: 'stale_edge' },
        { kind: 'near_duplicate_subject' },
      ],
    },
  })

  assert.equal(backlog.activeGoals, 1)
  assert.equal(backlog.activeProjects, 1)
  // 1 open_question node + dq-1 (deduped) + dq-3 (reverted answer) = 3
  assert.equal(backlog.openQuestions, 3)
  assert.equal(backlog.nearDuplicateTopics, 1)
})
