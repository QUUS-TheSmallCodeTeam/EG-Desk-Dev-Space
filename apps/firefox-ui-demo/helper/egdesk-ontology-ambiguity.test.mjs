import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AMBIGUITY_HINT_RULE, DECISION_CONTEXT_KEY, candidatesFromOntologyGraph, formatAmbiguityHint, ontologyAmbiguityView, prepareTurnContext } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { evidenceFromPacket } from './egdesk-draft-check.mjs'
import { entryUnits } from './egdesk-engine-context.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))

function fakeDecisionClient(selectIds, { timeIntent = 'present', answerType = 'answer' } = {}) {
  const requests = []
  const want = new Set(selectIds)
  return {
    requests,
    async decide(request) {
      requests.push(request)
      const catalog = request.input.find(m => Array.isArray(m.content))?.content?.[0]?.text ?? ''
      const lines = catalog.replace(/^Catalog:\n/, '').split('\n').filter(Boolean)
      const answers = {
        answer_type: { type: 'choice', choice: answerType, confidence: 0.95, probabilities: [{ value: answerType, probability: 0.95 }] },
        time_intent: { type: 'choice', choice: timeIntent, confidence: 0.95, probabilities: [{ value: timeIntent, probability: 0.95 }] },
      }
      for (const q of request.questions) {
        if (!q.name.startsWith('rel_')) continue
        const idx = Number(q.name.slice(4))
        const line = lines[idx] ?? ''
        const hit = [...want].some(token => line.includes(token))
        answers[q.name] = { type: 'predicate', probability: hit ? 0.95 : 0.05 }
      }
      return { answers, model: 'fake-decision', latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    },
  }
}

test('ontologyAmbiguityView detects multi-candidate concepts and multi-snapshot subjects purely from structure on seed graph', () => {
  const { byCandidateId } = ontologyAmbiguityView(seedGraph)

  // Shared part concepts across present (MacBook) and planned (서버랙) snapshots carry multi-occurrence candidates.
  const ram = byCandidateId.get('ontology:ram')
  assert.ok(ram, 'RAM has multiple occurrences in seed graph')
  assert.equal(ram.kind, 'shared_concept')
  assert.equal(ram.candidates.length, 2)
  assert.ok(ram.candidates.some(c => c.snapshotId === 'company-server@present' && c.timeSlice === 'present' && c.path.includes('MacBook')))
  assert.ok(ram.candidates.some(c => c.snapshotId === 'company-server@future' && c.timeSlice === 'planned' && c.path.includes('서버랙')))

  for (const id of ['ontology:cpu', 'ontology:disk', 'ontology:computer', 'ontology:server']) {
    const entry = byCandidateId.get(id)
    assert.ok(entry && entry.candidates.length >= 2, `${id} is shared across both snapshots`)
  }

  // Multi-snapshot subject candidates carry both snapshots and their distinctive/shared parts.
  for (const id of [
    'ontology-snapshot:company-server@present',
    'ontology-snapshot:company-server@future',
    'ontology:snapshot.company_server.present',
    'ontology:snapshot.company_server.future',
  ]) {
    const entry = byCandidateId.get(id)
    assert.ok(entry, `${id} carries subject snapshot ambiguity`)
    assert.equal(entry.kind, 'subject_snapshots')
    assert.equal(entry.candidates.length, 2)
    assert.ok(entry.sharedParts.includes('RAM'))
    assert.ok(entry.candidates.some(c => c.distinctive.includes('MacBook')))
    assert.ok(entry.candidates.some(c => c.distinctive.includes('서버랙')))
  }

  // Single-occurrence or non-occurrence concepts have NO ambiguity entry.
  for (const id of ['ontology:macbook', 'ontology:server-rack', 'ontology:macos', 'ontology:windows-os', 'ontology:egdesk.desk', 'ontology:desktop']) {
    assert.equal(byCandidateId.get(id), undefined, `${id} has at most one occurrence and must not be marked ambiguous`)
  }
})

test('ontologyAmbiguityView handles single-snapshot subjects, intra-snapshot duplicates, and term_sense homonyms', () => {
  const singleSnapshotGraph = {
    nodes: [
      { id: 'snap.a', label: 'Node A', type: 'composite_snapshot', timeSlice: 'present', snapshotId: 'a@present', subjectId: 'a' },
      { id: 'box', label: 'Box', type: 'hardware_resource' },
      { id: 'part1', label: 'Sensor', type: 'hardware_resource' },
      { id: 'part2', label: 'Valve', type: 'hardware_resource' },
    ],
    snapshots: [
      { id: 'snap.a', snapshotId: 'a@present', subjectId: 'a', timeSlice: 'present', status: 'observed', rootRef: 'a.root', label: 'A Present', occurrences: [] },
    ],
    occurrences: [
      { refId: 'a.root', conceptId: 'box', snapshotId: 'a@present', parentRef: null, label: 'Box' },
      { refId: 'a.s1', conceptId: 'part1', snapshotId: 'a@present', parentRef: 'a.root', label: 'Sensor' },
      { refId: 'a.v1', conceptId: 'part2', snapshotId: 'a@present', parentRef: 'a.root', label: 'Valve' },
    ],
  }
  assert.equal(ontologyAmbiguityView(singleSnapshotGraph).byCandidateId.size, 0, 'unique single-snapshot graph yields zero ambiguities')

  const intraSnapshotDuplicate = {
    ...singleSnapshotGraph,
    nodes: [...singleSnapshotGraph.nodes, { id: 'bay1', label: 'Bay 1' }, { id: 'bay2', label: 'Bay 2' }],
    occurrences: [
      { refId: 'a.root', conceptId: 'box', snapshotId: 'a@present', parentRef: null, label: 'Box' },
      { refId: 'a.b1', conceptId: 'bay1', snapshotId: 'a@present', parentRef: 'a.root', label: 'Bay 1' },
      { refId: 'a.b2', conceptId: 'bay2', snapshotId: 'a@present', parentRef: 'a.root', label: 'Bay 2' },
      { refId: 'a.b1.s', conceptId: 'part1', snapshotId: 'a@present', parentRef: 'a.b1', label: 'Sensor' },
      { refId: 'a.b2.s', conceptId: 'part1', snapshotId: 'a@present', parentRef: 'a.b2', label: 'Sensor' },
    ],
  }
  const intra = ontologyAmbiguityView(intraSnapshotDuplicate).byCandidateId
  assert.equal(intra.get('ontology:part1')?.candidates.length, 2)
  assert.equal(intra.get('ontology:bay1'), undefined)
  assert.equal(intra.get('ontology-snapshot:a@present'), undefined, 'only one snapshot exists')

  const homonymGraph = {
    nodes: [
      { id: 'ts1', type: 'term_sense', term: 'CT', boundary: 'power-engineering', definition: 'Current Transformer' },
      { id: 'ts2', type: 'term_sense', term: 'CT', boundary: 'medical', definition: 'Computed Tomography' },
      { id: 'ts3', type: 'term_sense', term: 'RAM', boundary: 'old', definition: 'Old', supersededBy: 'ts4' },
      { id: 'ts4', type: 'term_sense', term: 'RAM', boundary: 'hardware', definition: 'Random Access Memory' },
    ],
    snapshots: [],
    occurrences: [],
  }
  const hom = ontologyAmbiguityView(homonymGraph).byCandidateId
  assert.equal(hom.get('ontology:ts1')?.kind, 'term_senses')
  assert.equal(hom.get('ontology:ts2')?.candidates.length, 2)
  assert.equal(hom.get('ontology:ts4'), undefined, 'superseded sense does not create ambiguity')
})

test('prepareTurnContext attaches ambiguity hint ONLY when ambiguityHint=true and selected items have multiple candidates, without altering Decision catalog or packet parsing', async () => {
  const candidatesOff = candidatesFromOntologyGraph(seedGraph)
  const candidatesOn = candidatesFromOntologyGraph(seedGraph, { ambiguityHint: true })
  assert.ok(candidatesOff.every(c => !Object.hasOwn(c, 'ambiguity')), 'flag off attaches no ambiguity metadata')
  assert.ok(candidatesOn.find(c => c.id === 'ontology:ram')?.ambiguity, 'flag on attaches ambiguity to shared concept RAM')
  assert.equal(candidatesOn.find(c => c.id === 'ontology:macbook')?.ambiguity, undefined, 'flag on leaves single-occurrence MacBook unmarked')

  // 1. Ambiguous selection: e.g., user says "그 서버 메모리는 지금 32GB야." and Decision model selects RAM + present snapshot.
  const msg = '그 서버 메모리는 지금 32GB야.'
  const clientOff = fakeDecisionClient(['| RAM |', '| 회사 서버 · 현재'])
  const clientOn = fakeDecisionClient(['| RAM |', '| 회사 서버 · 현재'])
  const offRes = await prepareTurnContext({ message: msg, candidates: candidatesOff, client: clientOff, ambiguityHint: false })
  const onRes = await prepareTurnContext({ message: msg, candidates: candidatesOn, client: clientOn, ambiguityHint: true })

  // Decision catalog and questions are identical (zero keyword rules, zero catalog change).
  assert.deepEqual(clientOn.requests[0].input, clientOff.requests[0].input)
  assert.deepEqual(clientOn.requests[0].questions, clientOff.requests[0].questions)
  assert.equal(onRes.receipt.catalogHash, offRes.receipt.catalogHash)

  // Off path has no ambiguity hint; on path includes AMBIGUITY_HINT_RULE + both candidate machines in preamble.
  const offPacket = offRes.extraContext[DECISION_CONTEXT_KEY]
  const onPacket = onRes.extraContext[DECISION_CONTEXT_KEY]
  assert.ok(!offPacket.includes(AMBIGUITY_HINT_RULE))
  assert.ok(onPacket.includes(AMBIGUITY_HINT_RULE))
  assert.ok(onPacket.includes('MacBook'))
  assert.ok(onPacket.includes('서버랙'))
  assert.ok(onPacket.indexOf(AMBIGUITY_HINT_RULE) < onPacket.indexOf('[item id='), 'hint sits in preamble before [item] blocks')

  // Downstream parsers (draft check evidenceFromPacket and engine context entryUnits) stay clean.
  assert.deepEqual(evidenceFromPacket(onPacket), evidenceFromPacket(offPacket))
  assert.equal(entryUnits(onPacket).length, entryUnits(offPacket).length)

  // 2. Unambiguous selection: ONLY single-occurrence concept MacBook selected -> NO ambiguity hint even when flag is ON.
  const singleClient = fakeDecisionClient(['| MacBook |'])
  const singleRes = await prepareTurnContext({ message: 'Tell me about the notebook hardware.', candidates: candidatesOn, client: singleClient, ambiguityHint: true })
  const singlePacket = singleRes.extraContext[DECISION_CONTEXT_KEY]
  assert.ok(singlePacket.includes('ontology:macbook'))
  assert.ok(!singlePacket.includes(AMBIGUITY_HINT_RULE), 'single-candidate selection must NOT attach ambiguity hint')

  // 3. Even if candidate objects carry ambiguity metadata, prepareTurnContext with ambiguityHint=false stays silent.
  const mutedClient = fakeDecisionClient(['| RAM |'])
  const mutedRes = await prepareTurnContext({ message: msg, candidates: candidatesOn, client: mutedClient, ambiguityHint: false })
  assert.ok(!mutedRes.extraContext[DECISION_CONTEXT_KEY].includes(AMBIGUITY_HINT_RULE))
})

test('formatAmbiguityHint deduplicates entries and returns empty string for empty or invalid input', () => {
  assert.equal(formatAmbiguityHint([]), '')
  assert.equal(formatAmbiguityHint([null, { key: 'x', candidates: [{}] }]), '')
  const { byCandidateId } = ontologyAmbiguityView(seedGraph)
  const snapPresent = byCandidateId.get('ontology-snapshot:company-server@present')
  const docPresent = byCandidateId.get('ontology:snapshot.company_server.present')
  const formatted = formatAmbiguityHint([snapPresent, docPresent])
  assert.equal(formatted.split('subject "company-server"').length - 1, 1, 'duplicate subject entries are emitted once')
})

test('CodexChatRuntime wires ambiguityHint through collectDecisionCandidates into turn/start additionalContext', async () => {
  const ontologyStore = { readGraph: () => seedGraph }
  const wire = []
  const chat = new CodexChatRuntime({
    respond() {},
    emit() {},
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 'c-amb' } }
      if (method === 'turn/start') { wire.push(params); return { turn: { id: 't1', status: 'inProgress' } } }
      return {}
    },
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: fakeDecisionClient(['| RAM |', '| 회사 서버 · 현재']),
      ambiguityHint: () => true,
      collect: async ({ body, context, memoryEvidenceFor, speech }) => (await collectDecisionCandidates({
        body, memoryEvidenceFor, speech, clientThreadId: context.clientThreadId, ontologyStore, ontologyAmbiguityHint: true,
      })).candidates,
    },
  })
  chat.setConnection(true)
  await chat.send({ message: '그 서버 메모리는 지금 32GB야.', requestId: 'r1', clientThreadId: 'room-amb' })
  assert.equal(wire.length, 1)
  const ctx = wire[0].additionalContext?.[DECISION_CONTEXT_KEY]?.value ?? ''
  assert.ok(ctx.includes(AMBIGUITY_HINT_RULE))
  assert.ok(ctx.includes('MacBook'))
  assert.ok(ctx.includes('서버랙'))
})
