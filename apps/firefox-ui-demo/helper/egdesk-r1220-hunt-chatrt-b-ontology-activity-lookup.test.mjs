import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { workingMemoryActivity } from './egdesk-working-memory-wiring.mjs'

function makeOntologyRuntime() {
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      ontologyEvidenceFingerprint: true,
    },
  })
  chat.setConnection(true)
  chat.threads.set('conv-1', { id: 'conv-1', clientThreadId: 'room-onto', engineId: 'codex' })
  return chat
}

function sampleFingerprintMap() {
  return new Map([
    ['ontology:node-1', {
      id: 'ontology:node-1',
      kind: 'node',
      revision: 'rev-1',
      hash: 'a'.repeat(64),
      source: 'ontology',
      scope: { visibility: 'common', agentProfileId: null },
    }],
  ])
}

test('recordedOntologyEvidence without runId skips a newer run that only has turnMemory decisionContext activity', () => {
  const chat = makeOntologyRuntime()
  const run1 = chat.ensureRun('conv-1', 'turn-1', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-1',
    nativeTurnId: 'turn-1',
  }, false)
  chat.noteDecisionContext(run1, {
    mode: 'on',
    result: {
      status: 'ready',
      selected: [{ id: 'ontology:node-1', title: 'Node 1', timeSlice: 'present' }],
    },
    ontologyFingerprints: sampleFingerprintMap(),
    ontologyCallMeta: { appliedRevision: 'rev-1', rejected: [] },
    ontologyChannel: 'direct',
    contextDispatched: true,
  })

  const run2 = chat.ensureRun('conv-1', 'turn-2', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-2',
    nativeTurnId: 'turn-2',
  }, false)
  // Simulate turnMemory activity (created via decisionContextActivity with detail.feature = 'turnMemory')
  run2.activities.push({
    id: 'decision-context-mem-1',
    kind: 'decisionContext',
    status: 'completed',
    title: '기억 자료 1개',
    detail: { feature: 'turnMemory', mode: 'on', attached: true, items: [] },
    sourceRefs: [],
  })

  const evidence = chat.recordedOntologyEvidence({ clientThreadId: 'room-onto' })
  assert.equal(evidence.length, 1, 'must find run1 ontology evidence instead of run2 turnMemory activity')
  assert.equal(evidence[0].id, 'ontology:node-1')

  const callRec = chat.recordedOntologyCallEvidence({ clientThreadId: 'room-onto' })
  assert.ok(callRec)
  assert.equal(callRec.appliedRevision, 'rev-1')
  assert.deepEqual(callRec.allowedEvidenceIds.map(e => e.id), ['ontology:node-1'])
})

test('recordedOntologyEvidence with explicit runId skips turnMemory activity preceding noteDecisionContext in run.activities', () => {
  const chat = makeOntologyRuntime()
  const run = chat.ensureRun('conv-1', 'turn-3', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-3',
    nativeTurnId: 'turn-3',
  }, false)
  run.activities.push({
    id: 'decision-context-rec-0',
    kind: 'decisionContext',
    status: 'completed',
    title: '기록 확정 1건',
    detail: { feature: 'turnMemory', mode: 'on', confirmation: 'promoted', items: [] },
    sourceRefs: [],
  })
  chat.noteDecisionContext(run, {
    mode: 'on',
    result: {
      status: 'ready',
      selected: [{ id: 'ontology:node-1', title: 'Node 1', timeSlice: 'present' }],
    },
    ontologyFingerprints: sampleFingerprintMap(),
    ontologyCallMeta: { appliedRevision: 'rev-1', rejected: [] },
    ontologyChannel: 'direct',
    contextDispatched: true,
  })

  const evidence = chat.recordedOntologyEvidence({ clientThreadId: 'room-onto', runId: 'turn-3' })
  assert.equal(evidence.length, 1)
  assert.equal(evidence[0].id, 'ontology:node-1')

  const callRec = chat.recordedOntologyCallEvidence({ clientThreadId: 'room-onto', runId: 'turn-3' })
  assert.ok(callRec)
  assert.equal(callRec.appliedRevision, 'rev-1')
})

test('F5a: recordedOntologyEvidence without runId skips a newer run that only has workingMemoryActivity', () => {
  const chat = makeOntologyRuntime()
  const run1 = chat.ensureRun('conv-1', 'turn-wm-1', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-wm-1',
    nativeTurnId: 'turn-wm-1',
  }, false)
  chat.noteDecisionContext(run1, {
    mode: 'on',
    result: {
      status: 'ready',
      selected: [{ id: 'ontology:node-1', title: 'Node 1', timeSlice: 'present' }],
    },
    ontologyFingerprints: sampleFingerprintMap(),
    ontologyCallMeta: { appliedRevision: 'rev-1', rejected: [] },
    ontologyChannel: 'direct',
    contextDispatched: true,
  })

  const run2 = chat.ensureRun('conv-1', 'turn-wm-2', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-wm-2',
    nativeTurnId: 'turn-wm-2',
  }, false)
  run2.activities.push(workingMemoryActivity({ answerId: run2.answerId, tally: { results: 1, linesOmitted: 10, spilledResults: 0 } }))

  const evidence = chat.recordedOntologyEvidence({ clientThreadId: 'room-onto' })
  assert.equal(evidence.length, 1, 'must ignore workingMemoryActivity in newer run')
  assert.equal(evidence[0].id, 'ontology:node-1')
})

test('F5b: recordedOntologyEvidence with explicit runId skips workingMemoryActivity preceding noteDecisionContext', () => {
  const chat = makeOntologyRuntime()
  const run = chat.ensureRun('conv-1', 'turn-wm-3', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-wm-3',
    nativeTurnId: 'turn-wm-3',
  }, false)
  run.activities.push(workingMemoryActivity({ answerId: run.answerId, tally: { results: 2, linesOmitted: 20, spilledResults: 1 } }))
  chat.noteDecisionContext(run, {
    mode: 'on',
    result: {
      status: 'ready',
      selected: [{ id: 'ontology:node-1', title: 'Node 1', timeSlice: 'present' }],
    },
    ontologyFingerprints: sampleFingerprintMap(),
    ontologyCallMeta: { appliedRevision: 'rev-1', rejected: [] },
    ontologyChannel: 'direct',
    contextDispatched: true,
  })

  const evidence = chat.recordedOntologyEvidence({ clientThreadId: 'room-onto', runId: 'turn-wm-3' })
  assert.equal(evidence.length, 1)
  assert.equal(evidence[0].id, 'ontology:node-1')
})

test('F5c: noteDecisionCall attaches calls to the primary decisionContext row, not workingMemory or turnMemory rows', () => {
  const chat = makeOntologyRuntime()
  const run = chat.ensureRun('conv-1', 'turn-call-1', {
    clientThreadId: 'room-onto',
    conversationId: 'conv-1',
    requestId: 'req-call-1',
    nativeTurnId: 'turn-call-1',
  }, false)
  const wm = workingMemoryActivity({ answerId: run.answerId, tally: { results: 1, linesOmitted: 5, spilledResults: 0 } })
  const tm = {
    id: 'decision-context-tm-1',
    kind: 'decisionContext',
    status: 'completed',
    title: '기억 자료 1개',
    detail: { feature: 'turnMemory', mode: 'on', attached: true, items: [] },
    sourceRefs: [],
  }
  run.activities.push(wm, tm)
  chat.noteDecisionContext(run, {
    mode: 'on',
    result: { status: 'ready', selected: [] },
  })

  const calls = [{ op: 'select', ms: 12 }]
  chat.noteDecisionCall('req-call-1', { callsFor: () => calls })

  const wmAfter = run.activities.find(a => a.id === wm.id)
  const tmAfter = run.activities.find(a => a.id === tm.id)
  const primary = run.activities.find(a => a.id !== wm.id && a.id !== tm.id && a.kind === 'decisionContext')
  assert.equal(wmAfter.detail.calls, undefined, 'workingMemory row must not receive decision calls')
  assert.equal(tmAfter.detail.calls, undefined, 'turnMemory row must not receive decision calls')
  assert.deepEqual(primary.detail.calls, calls, 'primary decisionContext row must receive decision calls')
})
