// Cycle AN permanent cross-stack E2E regression test — 임시 이름(승인 대기)
// Covers Stack 1 (Ontology store/HTTP/draft-lifecycle/agent-scope/ambiguity/lint/window-log/recall),
// Stack 2 (Membrain conflict/conflict-read/create/facts/dream-gate/dream-evidence/wiki-reconstruction),
// and Stack 3 (Decision secret-mask/chat-values/terminal-judge/call-log/client/gemini/http/budget-store/transport/grouping/questions).
// Pure Node only: loopback 127.0.0.1:0 + mock fetchImpl, zero external network calls, zero Firefox launches.

import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createOntologyHttpHandler, ontologyStoragePaths } from './egdesk-ontology-http.mjs'
import { openOntologyDraftLifecycleStore } from './egdesk-ontology-draft-lifecycle.mjs'
import { graphForAgent, stripProhibitedFromGraph } from './egdesk-ontology-agent-scope.mjs'
import { createOntologyTurnRead, TURN_READ_TOOL } from './egdesk-ontology-turn-read.mjs'
import { ontologyAmbiguityView } from './egdesk-ontology-ambiguity.mjs'
import { lintOntologyGraph } from './egdesk-ontology-lint.mjs'
import { windowLogProvenance } from './egdesk-ontology-window-log.mjs'
import { createFindRecallCandidatesForQuery } from './ontology-recall-query.mjs'

import { priorFacts } from './egdesk-membrain-conflict.mjs'
import { conflictReadView, findRecallCandidatesForQuery } from './egdesk-membrain-conflict-read.mjs'
import { subjectsOfGraph } from './egdesk-membrain-create.mjs'
import { cleanFactRecent, cleanFactWhole, cleanPrev } from './egdesk-membrain-facts.mjs'
import { createDreamAskNext } from './egdesk-membrain-dream-ask-next.mjs'
import { createDreamCandidateSelector } from './egdesk-membrain-dream-gate.mjs'
import { resolveEvidence } from './egdesk-membrain-dream-evidence.mjs'
import { allowsPage, buildWiki, mergeIntoSelection, pageBlock, reconstructMemory } from './egdesk-wiki-reconstruction.mjs'

import { maskSecrets, secretsIn } from './egdesk-secret-mask.mjs'
import { publicText } from './codex-chat-values.mjs'
import { redactTail } from './egdesk-terminal-judge.mjs'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { classifyGeminiFailure } from './egdesk-decision-gemini.mjs'
import { createDecisionTransport } from './egdesk-decision-transport.mjs'
import { classifyDecisionFailure, createDecisionBudget, createDecisionClient } from './egdesk-decision-client.mjs'
import { DECISION_BUDGET_FILE, openDecisionBudgetStore } from './egdesk-decision-budget-store.mjs'
import { createDecisionCallLog } from './egdesk-decision-call-log.mjs'
import { cleanRecent } from './egdesk-decision-questions.mjs'
import { lintGroupedRequest } from './egdesk-decision-grouping.mjs'
import { createDecisionHttpHandler } from './egdesk-decision-http.mjs'

function makePrivateDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  fs.chmodSync(dir, 0o700)
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  return dir
}

function makeHttpRequest(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
        ...headers,
      },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(raw) } catch {}
        resolve({ status: res.statusCode, raw, json })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function makeCrossStackSeed() {
  const occCommon = [
    { refId: 'occ-ok', id: 'occ-ok', conceptId: 'c-pay', snapshotId: 'snap-common', snapshotDocId: 'snap-common', subjectId: 'c-pay', timeSlice: 'present', status: 'observed', parentRef: null, relation: 'root', layer: 'virtual', label: '정상구성' },
    { refId: 'occ-prohib-parent', id: 'occ-prohib-parent', conceptId: 'c-pay', snapshotId: 'snap-common', snapshotDocId: 'snap-common', subjectId: 'c-pay', timeSlice: 'present', status: 'observed', parentRef: 'occ-ok', relation: 'contains', layer: 'virtual', prohibited: true, label: '금지부모' },
    { refId: 'occ-prohib-child', id: 'occ-prohib-child', conceptId: 'c-pay', snapshotId: 'snap-common', snapshotDocId: 'snap-common', subjectId: 'c-pay', timeSlice: 'present', status: 'observed', parentRef: 'occ-prohib-parent', relation: 'contains', layer: 'virtual', label: 'P4_NESTED_CHILD_OCC_SENTINEL' },
  ]
  const occProhibDirect = [
    { refId: 'occ-top-of-prohib-snap', id: 'occ-top-of-prohib-snap', conceptId: 'c-pay', snapshotId: 'snap-prohib-direct', snapshotDocId: 'snap-prohib-direct', subjectId: 'c-pay', timeSlice: 'present', status: 'observed', parentRef: null, relation: 'root', layer: 'virtual', label: 'P4_OCC_OF_PROHIB_SNAP' },
  ]
  const occProhibConcept = [
    { refId: 'occ-of-prohib-concept', id: 'occ-of-prohib-concept', conceptId: 'c-secret-prohib', snapshotId: 'snap-of-prohib-concept', snapshotDocId: 'snap-of-prohib-concept', subjectId: 'c-secret-prohib', timeSlice: 'present', status: 'observed', parentRef: null, relation: 'root', layer: 'virtual', label: 'P4_OCC_OF_PROHIB_CONCEPT' },
  ]
  const clone = v => JSON.parse(JSON.stringify(v))
  return {
    schemaVersion: 1,
    sourceRoot: 'ontology',
    sourceHash: crypto.createHash('sha1').update('an-reg-seed').digest('hex'),
    nodes: [
      { id: 'c-pay', label: '결제게이트웨이', type: 'concept', layer: 'virtual', summary: '결제 시스템', aliases: ['PG'], body: '# 결제게이트웨이', relations: { linked: ['c-secret-prohib'] }, relationEdges: [{ relation: 'linked', target: 'c-secret-prohib' }], occurrences: [], referenceEdges: [] },
      { id: 'c-auth', label: '인증게이트웨이'.normalize('NFD'), type: 'concept', layer: 'virtual', summary: '인증 시스템', aliases: ['인증서버'], body: '# 인증게이트웨이', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'c-secret-prohib', label: '비밀핵심키노드', type: 'concept', layer: 'virtual', summary: 'P4_SECRET_CONCEPT_SENTINEL', prohibited: true, body: '# 금지개념 P4_SECRET_CONCEPT_SENTINEL', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'c-tomb-concept', label: '삭제된비밀개념', type: 'concept', layer: 'virtual', summary: 'P4_TOMB_CONCEPT_SENTINEL', status: 'tombstoned', body: '# 톰스톤 P4_TOMB_CONCEPT_SENTINEL', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-pay-ok', label: '결제 타임아웃', type: 'fact', layer: 'virtual', about: 'c-pay', value: '결제게이트웨이 타임아웃은 15초다.', summary: '결제 타임아웃 15초', body: '# 결제 타임아웃\n\n15초', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-pay-old', label: '구 결제 타임아웃', type: 'fact', layer: 'virtual', about: 'c-pay', value: '예전 결제게이트웨이 타임아웃은 60초였다.', summary: '구 타임아웃 60초', supersededBy: 'f-pay-ok', body: '# 구 타임아웃\n\n60초', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-child-of-prohib', label: '금지주제의 사실', type: 'fact', layer: 'virtual', about: 'c-secret-prohib', value: 'P4_CHILD_OF_PROHIB_FACT_SENTINEL', summary: 'P4_CHILD_OF_PROHIB_FACT_SENTINEL', body: '# 금지사실 P4_CHILD_OF_PROHIB_FACT_SENTINEL', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-child-of-tomb', label: '톰스톤주제의 사실', type: 'fact', layer: 'virtual', about: 'c-tomb-concept', value: 'P4_CHILD_OF_TOMB_FACT_SENTINEL', summary: 'P4_CHILD_OF_TOMB_FACT_SENTINEL', body: '# 톰스톤사실 P4_CHILD_OF_TOMB_FACT_SENTINEL', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-direct-prohib', label: '직접금지사실', type: 'fact', layer: 'virtual', about: 'c-pay', value: 'P4_DIRECT_PROHIB_FACT_SENTINEL', summary: 'P4_DIRECT_PROHIB_FACT_SENTINEL', prohibited: true, body: '# 직접금지 P4_DIRECT_PROHIB_FACT_SENTINEL', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-agent-a', label: 'AgentA 전용 사실', type: 'fact', layer: 'virtual', about: 'c-pay', value: 'AGENT_A_PRIVATE_MEMO_9911', summary: 'AGENT_A_PRIVATE_MEMO_9911', scope: { agentProfileId: 'agent-a', agentLabel: 'Alpha' }, body: '# AgentA', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-agent-b', label: 'AgentB 전용 사실', type: 'fact', layer: 'virtual', about: 'c-pay', value: 'AGENT_B_PRIVATE_MEMO_8822', summary: 'AGENT_B_PRIVATE_MEMO_8822', scope: { agentProfileId: 'agent-b', agentLabel: 'Beta' }, body: '# AgentB', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'f-malformed-scope', label: '깨진 스코프 사실', type: 'fact', layer: 'virtual', about: 'c-pay', value: 'MALFORMED_SCOPE_SENTINEL', summary: 'MALFORMED_SCOPE_SENTINEL', scope: { agentProfileId: '' }, body: '# Malformed', relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'snap-common', label: '결제 스냅샷', type: 'snapshot', layer: 'virtual', subjectId: 'c-pay', snapshotId: 'snap-common', timeSlice: 'present', snapshotStatus: 'observed', rootRef: 'occ-ok', summary: '정상 스냅샷', body: '# 스냅샷', relations: {}, relationEdges: [], occurrences: clone(occCommon), referenceEdges: [] },
      { id: 'snap-prohib-direct', label: '금지 스냅샷', type: 'snapshot', layer: 'virtual', subjectId: 'c-pay', snapshotId: 'snap-prohib-direct', timeSlice: 'present', snapshotStatus: 'observed', rootRef: 'occ-top-of-prohib-snap', prohibited: true, summary: 'P4_PROHIB_SNAP_NODE', body: '# 금지스냅샷', relations: {}, relationEdges: [], occurrences: clone(occProhibDirect), referenceEdges: [] },
      { id: 'snap-of-prohib-concept', label: '금지개념 스냅샷', type: 'snapshot', layer: 'virtual', subjectId: 'c-secret-prohib', snapshotId: 'snap-of-prohib-concept', timeSlice: 'present', snapshotStatus: 'observed', rootRef: 'occ-of-prohib-concept', summary: 'P4_SNAP_OF_PROHIB_CONCEPT', body: '# 금지개념스냅샷', relations: {}, relationEdges: [], occurrences: clone(occProhibConcept), referenceEdges: [] },
    ],
    edges: [
      { id: 'f-pay-ok:about:c-pay', source: 'f-pay-ok', target: 'c-pay', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'f-pay-old:about:c-pay', source: 'f-pay-old', target: 'c-pay', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'f-pay-ok:supersedes:f-pay-old', source: 'f-pay-ok', target: 'f-pay-old', relation: 'supersedes', resolvedBy: 'person', declaredBy: null, kind: 'fact' },
      { id: 'f-child-of-prohib:about:c-secret-prohib', source: 'f-child-of-prohib', target: 'c-secret-prohib', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'f-pay-ok:contradicts:f-child-of-prohib', source: 'f-pay-ok', target: 'f-child-of-prohib', relation: 'contradicts', declaredBy: null, kind: 'fact' },
      { id: 'f-direct-prohib:about:c-pay', source: 'f-direct-prohib', target: 'c-pay', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'f-agent-a:about:c-pay', source: 'f-agent-a', target: 'c-pay', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'f-agent-b:about:c-pay', source: 'f-agent-b', target: 'c-pay', relation: 'about', declaredBy: null, kind: 'fact' },
      { id: 'c-pay:linked:c-secret-prohib', source: 'c-pay', target: 'c-secret-prohib', relation: 'linked', declaredBy: null, kind: 'relation' },
    ],
    snapshots: [
      { id: 'snap-common', snapshotId: 'snap-common', subjectId: 'c-pay', rootRef: 'occ-ok', timeSlice: 'present', status: 'observed', occurrences: clone(occCommon), referenceEdges: [] },
      { id: 'snap-prohib-direct', snapshotId: 'snap-prohib-direct', subjectId: 'c-pay', rootRef: 'occ-top-of-prohib-snap', timeSlice: 'present', status: 'observed', prohibited: true, occurrences: clone(occProhibDirect), referenceEdges: [] },
      { id: 'snap-of-prohib-concept', snapshotId: 'snap-of-prohib-concept', subjectId: 'c-secret-prohib', rootRef: 'occ-of-prohib-concept', timeSlice: 'present', status: 'observed', occurrences: clone(occProhibConcept), referenceEdges: [] },
    ],
    occurrences: [...clone(occCommon), ...clone(occProhibDirect), ...clone(occProhibConcept)],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-agent-a-1', kind: 'fact_note', aboutConceptId: 'c-pay', provenance: { scope: 'agent', agentProfileId: 'agent-a', messageSnippet: 'AGENT_A_LOG_SNIPPET_SECRET' }, added: [{ collection: 'nodes', key: 'f-agent-a', record: { id: 'f-agent-a', value: 'AGENT_A_PRIVATE_MEMO_9911', scope: { agentProfileId: 'agent-a' } } }] },
      { changeId: 'chg-prohib-1', kind: 'fact_note', aboutConceptId: 'c-secret-prohib', provenance: { messageSnippet: 'P4_LOG_PROHIB_SNIPPET' }, added: [{ collection: 'nodes', key: 'f-child-of-prohib', record: { id: 'f-child-of-prohib', value: 'P4_CHILD_OF_PROHIB_FACT_SENTINEL' } }] },
      { changeId: 'chg-common-1', kind: 'fact_note', aboutConceptId: 'c-pay', provenance: { messageSnippet: '결제 타임아웃은 15초다.' }, added: [{ collection: 'nodes', key: 'f-pay-ok', record: { id: 'f-pay-ok', value: '결제게이트웨이 타임아웃은 15초다.' } }] },
    ],
  }
}

test('V1: P4 prohibited/tombstoned leak sweep across Ontology HTTP, agent-scope, store place observations, recall, lint, ambiguity, conflict, create, dream-gate, and wiki', async t => {
  const dir = makePrivateDir(t, 'egdesk-an-v1-')
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  t.after(() => store.close())
  const seed = makeCrossStackSeed()
  store.importGraph(seed)

  // 1. GET /ontology/graph strips prohibited/tombstoned items while preserving non-prohibited Agent records
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  let port = 0
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    const h = createOntologyHttpHandler({ binding, store: () => store, port })
    Promise.resolve(h(req, res, url)).catch(() => { if (!res.headersSent) { res.statusCode = 500; res.end('{}') } })
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  port = srv.address().port
  t.after(() => new Promise(r => { srv.closeAllConnections?.(); srv.close(() => r()) }))

  const resp = await makeHttpRequest(port, 'GET', '/ontology/graph', {
    headers: { 'X-EGDesk-Ontology-Profile': binding.profileId, 'X-EGDesk-Ontology-Token': binding.token },
  })
  assert.equal(resp.status, 200)
  for (const s of ['P4_SECRET_CONCEPT_SENTINEL', 'P4_TOMB_CONCEPT_SENTINEL', 'P4_CHILD_OF_PROHIB_FACT_SENTINEL', 'P4_DIRECT_PROHIB_FACT_SENTINEL', 'P4_NESTED_CHILD_OCC_SENTINEL', 'P4_LOG_PROHIB_SNIPPET', 'c-secret-prohib', 'snap-prohib-direct']) {
    assert.equal(resp.raw.includes(s), false, `GET /ontology/graph leaked ${s}`)
  }
  assert.ok(resp.json.nodes.some(n => n.id === 'f-agent-a'))
  assert.ok(resp.json.nodes.some(n => n.id === 'f-pay-ok'))

  // Clean graph identity shortcut in stripProhibitedFromGraph
  const cleanGraph = { nodes: [{ id: 'c1', label: 'A', type: 'concept' }], edges: [], snapshots: [], occurrences: [], referenceEdges: [] }
  assert.equal(stripProhibitedFromGraph(cleanGraph), cleanGraph)

  // 2. graphForAgent: nested snap.occurrences cascade, relations/relationEdges sanitization, membrainLog isolation, turn-read denial
  const viewBNested = graphForAgent({ ...seed, occurrences: [] }, 'agent-b')
  assert.equal(JSON.stringify(viewBNested).includes('P4_NESTED_CHILD_OCC_SENTINEL'), false)
  const viewB = graphForAgent(seed, 'agent-b')
  const payNode = viewB.nodes.find(n => n.id === 'c-pay')
  assert.equal(JSON.stringify(payNode.relations || {}).includes('c-secret-prohib'), false)
  assert.equal(JSON.stringify(payNode.relationEdges || []).includes('c-secret-prohib'), false)
  assert.equal(JSON.stringify(viewB.membrainLog || []).includes('AGENT_A_LOG_SNIPPET_SECRET'), false)
  assert.equal(JSON.stringify(viewB.membrainLog || []).includes('P4_LOG_PROHIB_SNIPPET'), false)
  assert.ok(viewB.membrainLog.some(r => r.changeId === 'chg-common-1'))
  const turnRead = createOntologyTurnRead({ enabled: () => true, readGraph: () => seed, options: actor => ({ agentScope: { agentProfileId: actor } }) })
  assert.equal(turnRead.dispatch({ conversationId: 'c1', runId: 'r1', agentProfileId: 'agent-b' }, { tool: TURN_READ_TOOL, threadId: 'c1', turnId: 'r1', arguments: { ref: 'ontology:f-agent-a' } }).success, false)

  // 3. conflictReadView + findRecallCandidatesForQuery + ontology-recall-query (keeping Phase O6 superseded history)
  const crv = conflictReadView(seed)
  assert.equal(String(crv.notes.get('f-pay-ok') || '').includes('P4_CHILD_OF_PROHIB_FACT_SENTINEL'), false)
  assert.equal(crv.hidden.has('f-direct-prohib'), true)
  assert.equal(crv.hidden.has('f-child-of-prohib'), true)
  assert.equal(crv.hidden.has('f-child-of-tomb'), true)
  assert.equal(crv.hidden.has('f-pay-old'), true)
  const recallCandidates = [
    { id: 'ontology:f-pay-ok', title: '결제게이트웨이 타임아웃', body: '결제게이트웨이 타임아웃은 15초다.', label: '결제게이트웨이' },
    { id: 'ontology:f-pay-old', title: '결제게이트웨이 구 타임아웃', body: '예전 결제게이트웨이 타임아웃은 60초였다.', label: '결제게이트웨이', supersededBy: 'f-pay-ok' },
    { id: 'ontology:f-direct-prohib', title: '결제게이트웨이 금지사실', body: '결제게이트웨이 P4_DIRECT', label: '결제게이트웨이', prohibited: true },
    { id: 'ontology:f-tomb-cand', title: '결제게이트웨이 톰스톤', body: '결제게이트웨이 TOMB', label: '결제게이트웨이', status: 'tombstoned' },
  ]
  assert.equal(findRecallCandidatesForQuery(recallCandidates, '결제게이트웨이 타임아웃', { graph: seed }).some(c => c.id === 'ontology:f-direct-prohib'), false)
  const finder = createFindRecallCandidatesForQuery(conflictReadView)
  const hits = finder(recallCandidates, '결제게이트웨이 예전 타임아웃 어땠어?', { graph: seed })
  assert.equal(hits.some(c => c.id === 'ontology:f-direct-prohib' || c.id === 'ontology:f-tomb-cand'), false)
  assert.ok(hits.some(c => c.id === 'ontology:f-pay-old'))

  // 4. priorFacts, ambiguity, subjectsOfGraph, lint
  assert.equal(priorFacts(seed, 'c-secret-prohib').length, 0)
  const amb = ontologyAmbiguityView({
    ...seed,
    snapshots: [
      ...seed.snapshots,
      { id: 'snap-of-prohib-concept-2', snapshotId: 'snap-of-prohib-concept-2', subjectId: 'c-secret-prohib', rootRef: 'occ-pc-2', timeSlice: 'future', status: 'planned', occurrences: [{ refId: 'occ-pc-2', id: 'occ-pc-2', conceptId: 'c-pay', snapshotId: 'snap-of-prohib-concept-2', label: 'P4_AMB' }], referenceEdges: [] },
    ],
    occurrences: [
      ...seed.occurrences,
      { refId: 'occ-pc-2', id: 'occ-pc-2', conceptId: 'c-pay', snapshotId: 'snap-of-prohib-concept-2', snapshotDocId: 'snap-of-prohib-concept-2', subjectId: 'c-secret-prohib', timeSlice: 'future', status: 'planned', parentRef: null, relation: 'root', layer: 'virtual', label: 'P4_AMB' },
    ],
  })
  assert.equal(amb.byCandidateId.has('ontology:snap-of-prohib-concept'), false)
  assert.equal(amb.byCandidateId.has('ontology:snap-of-prohib-concept-2'), false)
  assert.equal(subjectsOfGraph(seed).some(s => s.subjectId === 'c-secret-prohib' || s.snapshotId === 'snap-prohib-direct' || s.snapshotId === 'snap-of-prohib-concept'), false)
  const lintStr = JSON.stringify(lintOntologyGraph(seed))
  assert.equal(lintStr.includes('snap-prohib-direct'), false)
  assert.equal(lintStr.includes('c-secret-prohib'), false)

  // 5. Dream candidate selector + Store place observations (single & batch)
  const dreamInputs = []
  const selector = createDreamCandidateSelector({
    client: { decide: async req => { dreamInputs.push(req.input); return { answers: Object.fromEntries(req.questions.map(q => [q.name, { type: 'predicate', probability: 0.95 }])), usage: { inputTokens: 10 }, latencyMs: 1, model: 'mock' } } },
    now: () => 10_000,
    gapMs: 0,
  })
  const dRes = await selector({
    turns: [{ text: '결제게이트웨이 확인해줘' }],
    candidates: [
      { id: 'cand-prohib', title: 'P4_DREAM_PROHIB_SENTINEL', prohibited: true },
      { id: 'cand-tomb', title: 'P4_DREAM_TOMB_SENTINEL', status: 'tombstoned' },
      { id: 'cand-ok', title: '결제게이트웨이' },
    ],
  })
  assert.equal(JSON.stringify(dreamInputs).includes('P4_DREAM_PROHIB_SENTINEL'), false)
  assert.deepEqual(dRes.selectedIds, ['cand-ok'])

  store.applyPlaceObservations({ boardId: 'b1', boardTitle: '보드1', topics: [{ conceptId: 'c-secret-prohib' }, { conceptId: 'c-pay' }], turnId: 't1', at: 1000 })
  store.applyPlaceObservationsBatch([{ boardId: 'b2', boardTitle: '보드2', topics: [{ conceptId: 'c-tomb-concept' }], turnId: 't2', at: 2000 }])
  const afterPlace = store.readGraph()
  assert.equal(afterPlace.edges.some(e => e.relation === 'discussed_at' && (e.source === 'c-secret-prohib' || e.source === 'c-tomb-concept')), false)

  // 6. Wiki reconstruction rejects prohibited/tombstoned/policy-prohibited pages
  const wikiPages = [
    { id: 'p-ok', revision: '1', title: '결제 정책', body: '결제게이트웨이 타임아웃은 15초다.', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done', links: [] },
    { id: 'p-prohib', revision: '1', title: '금지', body: 'P4_WIKI_PROHIB', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done', prohibited: true, links: [] },
    { id: 'p-tomb', revision: '1', title: '톰스톤', body: 'P4_WIKI_TOMB', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'tombstoned', links: [] },
    { id: 'p-policy', revision: '1', title: '정책금지', body: 'P4_WIKI_POLICY', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done', memoryPolicy: 'prohibited', links: [] },
  ]
  const wiki = buildWiki(wikiPages)
  assert.equal(wiki.pages.has('p-ok'), true)
  assert.equal(wiki.pages.has('p-prohib'), false)
  assert.equal(wiki.pages.has('p-tomb'), false)
  assert.equal(wiki.pages.has('p-policy'), false)
  assert.equal(allowsPage(wikiPages[1], { allowedScopes: [] }), false)
  assert.equal(allowsPage(wikiPages[2], { allowedScopes: [] }), false)
})

test('V2: Cross-scope wiki superseding/revocation isolation + Agent/Room/DreamAskNext prototype-key fail-closed isolation', async () => {
  const pages = [
    { id: 'p-common', revision: '1', title: 'A사 견적', body: 'A사 견적은 12,800원이다.', time: { slice: 'past' }, provenance: { kind: 'own_record' }, status: 'done', links: [] },
    { id: 'p-secret-room', revision: '1', title: 'A사 비밀 수정안', body: 'A사 비밀 원가 수정안이다.', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done', scope: 'dm:secret-room-999', links: [{ type: 'supersedes', to: 'p-common' }] },
  ]
  const wiki = buildWiki(pages)
  const seenInputs = []
  const client = {
    decide: async req => {
      seenInputs.push(JSON.stringify(req.input))
      const answers = {}
      for (const q of req.questions) {
        if (q.type === 'predicate') answers[q.name] = { type: 'predicate', probability: 0.95 }
        else if (q.type === 'choice') answers[q.name] = { type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i === 0 ? 0.95 : 0.01 })) }
      }
      return { answers, usage: { inputTokens: 10 }, latencyMs: 1, model: 'mock' }
    },
  }
  const res = await reconstructMemory({
    message: 'A사 견적 알려줘',
    wiki,
    client,
    scope: { allowedScopes: ['dm:public-room'] },
    delivered: { usable: true, pages: { 'p-secret-room': { revision: '1', hash: 'abc' } } },
  })
  const allOut = JSON.stringify({ seenInputs, res, next: res.nextDelivered() })
  assert.equal(allOut.includes('p-secret-room'), false)
  assert.equal(allOut.includes('later-record-supersedes=yes'), false)

  const seed = makeCrossStackSeed()
  for (const badId of [null, undefined, '', '__proto__', 'constructor', 'prototype']) {
    assert.equal(graphForAgent(seed, badId).nodes.some(n => n.id === 'f-agent-a' || n.id === 'f-agent-b' || n.id === 'f-malformed-scope'), false)
  }
  const askNext = createDreamAskNext()
  askNext.committed('__proto__', 'agent-a', { membrainLog: [{ changeId: 'chg-p', kind: 'dream_question', about: '결제', reason: '확인?', provenance: { conversationId: '__proto__', agentProfileId: 'agent-a' } }] }, 'chg-p')
  assert.equal(askNext.pending('__proto__', 'agent-b').length, 0)
  assert.equal(askNext.pending('constructor', 'agent-a').length, 0)
})

test('V3: Case-folding + Korean NFD secret firewall across secret-mask, chat-values, terminal-judge, window-log, call-log, client/gemini errors, decision-http (+ Gate 120 invariant)', async () => {
  const cases = [
    ['AIza', 'aizaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456'],
    ['ya29', 'YA29.a0AfH6SMB_CaseFoldedToken1234567890'],
    ['sk', 'SK-proj-CaseFoldedOpenAiKey1234567890'],
    ['ghp', 'GHP_CaseFoldedGithubToken12345678901234'],
    ['xoxb', 'XOXB-1234567890-CaseFoldedSlackToken'],
    ['AKIA', 'akiaIOSFODNN7EXAMPLE'],
    ['PEM', '-----begin rsa private key-----\nMIIEowIBAAKCAQEAcasefolded\n-----end rsa private key-----'],
    ['KO_API_MIXED', 'Api키: SuperMixedCaseKoSecret99'],
    ['KO_PW_NFD', '비밀번호: '.normalize('NFD') + 'NfdSecretPass9911'],
    ['1//0', '1//0gCaseFoldedRefreshToken123456789012345'],
    ['Bearer', 'bEaReR SuperSecretBearerToken99'],
    ['Cookie', 'cOoKiE: session=SuperSecretCookie99'],
  ]
  const leaked = s => /CaseFolded|SuperMixedCase|NfdSecret|IOSFODNN7|SuperSecret/i.test(s)
  for (const [k, v] of cases) {
    assert.equal(leaked(maskSecrets(v)), false, `maskSecrets missed ${k}`)
    assert.ok(secretsIn(v).length > 0, `secretsIn missed ${k}`)
    assert.equal(leaked(publicText(v)), false, `publicText missed ${k}`)
    assert.equal(leaked(redactTail(v)), false, `redactTail missed ${k}`)
  }
  assert.equal(leaked(maskSecrets('HTTPS://example.test/api?token=CaseFoldedUrlSecret99')), false)

  // Gate 120 non-FP invariant (NFC & NFD) + benign short code
  for (const benign of ['13,579토큰: PG 통과', '13,579토큰: PG 통과'.normalize('NFD'), '2.5만토큰: 정상 완료']) {
    assert.equal(maskSecrets(benign), benign)
    assert.deepEqual(secretsIn(benign), [])
    assert.equal(publicText(benign), benign)
    assert.equal(redactTail(benign).normalize('NFC'), benign.normalize('NFC'))
  }
  assert.equal(publicText('모델명 SK-1 확인'), '모델명 SK-1 확인')

  // Window log provenance masking + Gate 120
  const prov = windowLogProvenance({ roomName: '방 aizaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234', message: '비밀번호: '.normalize('NFD') + 'TopSecretPw9911' })
  assert.equal(JSON.stringify(prov).includes('aizaSy') || JSON.stringify(prov).includes('TopSecretPw9911'), false)
  assert.equal(windowLogProvenance({ roomName: '결제방', message: '13,579토큰: PG 통과' }).messageSnippet, '13,579토큰: PG 통과')

  // Decision call-log rejects secret/CRLF/oversized requestId
  const callLog = createDecisionCallLog()
  const badKey = 'req\r\nFAKE_LOG AIzaSySecretKey12345678901234567890 ' + 'x'.repeat(300)
  callLog.beginTurn(badKey, 1000)
  callLog.record({ key: badKey, kind: 'pick', startAt: 1000, endAt: 1012, outcome: 'ok', provider: 'gemini' })
  assert.deepEqual(callLog.recent(), [])

  // Error classifiers block secret-like apiCode/status
  assert.equal(classifyDecisionFailure(400, { error: { code: 'AIzaSyLeakedApiCode123456789012345678' } }).apiCode, null)
  assert.equal(classifyDecisionFailure(400, { error: { code: 'pk-live-LeakedSecretCode1234567890' } }).apiCode, null)
  assert.equal(classifyGeminiFailure(400, { error: { status: 'AK' + 'IAIOSFODNN7EXAMPLE' } }).apiCode, null)
  assert.equal(classifyGeminiFailure(400, { error: { status: 'pk-live-LeakedSecretCode1234567890' } }).apiCode, null)

  // Decision HTTP allowlists verification status
  const handler = createDecisionHttpHandler({
    port: 39218,
    store: { status: 'missing', writable: true, getApiKey: () => null, hint: () => null, savedAt: () => null, save: () => true, remove: () => true },
    verifyKey: async () => ({ status: 'SECRET_LEAK_sk-proj-1234567890abcdef123456' }),
  })
  const req = Readable.from([Buffer.from(JSON.stringify({ apiKey: 'sk-proj-TESTKEY-0123456789abcdefWXYZ' }))])
  req.method = 'POST'; req.url = '/decision/credential'; req.headers = { host: '127.0.0.1:39218', 'content-type': 'application/json' }; req.socket = { remoteAddress: '127.0.0.1' }
  const res = { status: null, body: '', writeHead(status) { this.status = status }, end(c) { this.body = String(c || '') } }
  await handler(req, res, new URL('http://127.0.0.1:39218/decision/credential'))
  assert.equal(res.status, 422)
  assert.equal(JSON.parse(res.body).verification, 'unreachable')
  assert.equal(createEgressGate(modelDataPermissions({})).allows('memory_page'), false)
})

test('V4: Symlink ancestor rejection across 4 stores, transport SSRF & body-abort hardening, and NaN/overflow clock safety', async t => {
  const dir = makePrivateDir(t, 'egdesk-an-v4-')
  const victim = path.join(dir, 'victim')
  fs.mkdirSync(victim, { recursive: true, mode: 0o700 })
  const sym = path.join(dir, 'sym-parent')
  fs.symlinkSync(victim, sym)

  const bStore = openDecisionBudgetStore({ dataDir: path.join(sym, 'budget-sub'), log: () => {} })
  assert.equal(bStore.status, 'unavailable')
  assert.equal(bStore.save({ month: '2026-12', inputTokens: 10, cap: 1000 }), false)
  assert.throws(() => openOntologyStore({ dbPath: path.join(sym, 'ont-sub', 'ontology.sqlite') }))
  assert.throws(() => openOntologyDraftLifecycleStore({ dbPath: path.join(sym, 'draft-sub', 'draft.sqlite') }))
  assert.throws(() => ontologyStoragePaths({ dataDir: path.join(sym, 'http-sub'), profileId: 'a'.repeat(64) }))

  // World-readable 0o644 budget file recovered & NaN/Infinity/negative rejected
  const permDir = path.join(dir, 'budget-perms')
  fs.mkdirSync(permDir, { recursive: true, mode: 0o700 })
  const bFile = path.join(permDir, DECISION_BUDGET_FILE)
  fs.writeFileSync(bFile, JSON.stringify({ version: 1, month: '2026-12', inputTokens: 10, cap: 1000 }), { mode: 0o644 })
  fs.chmodSync(bFile, 0o644)
  const b2 = openDecisionBudgetStore({ dataDir: permDir, log: () => {} })
  assert.equal(b2.status, 'recovered')
  assert.equal(b2.save({ month: '2026-12', inputTokens: NaN, cap: 1000 }), false)
  assert.equal(b2.save({ month: '2026-12', inputTokens: Infinity, cap: 1000 }), false)
  assert.equal(b2.save({ month: '2026-12', inputTokens: -1, cap: 1000 }), false)

  // Transport: blocks non-loopback HTTP SSRF before socket, validates bad idleMs, aborts streaming body, rejects redirects
  const tr = createDecisionTransport({ idleMs: -10 })
  t.after(() => tr.close())
  const preAc = new AbortController()
  preAc.abort(new Error('no-net'))
  await assert.rejects(() => tr.fetch('http://169.254.169.254/latest/meta-data/', { method: 'POST', body: '{}', signal: preAc.signal }), err => err instanceof TypeError && /https/i.test(err.message))
  await assert.rejects(() => tr.fetch('http://evil.invalid/v1/decisions', { method: 'POST', body: '{}', signal: preAc.signal }), err => err instanceof TypeError && /https/i.test(err.message))

  const srv = http.createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') }
    else if (req.url === '/redirect') { res.writeHead(302, { location: 'http://127.0.0.1/x' }); res.end() }
    else if (req.url === '/hang') { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"partial":') }
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port
  t.after(() => new Promise(r => { srv.closeAllConnections?.(); srv.close(() => r()) }))

  assert.equal((await (await tr.fetch(`http://127.0.0.1:${port}/ok`, { method: 'POST', body: '{}' })).json()).ok, true)
  await assert.rejects(() => tr.fetch(`http://127.0.0.1:${port}/redirect`, { method: 'POST', body: '{}' }), /redirect/i)
  const bodyAc = new AbortController()
  const hangResp = await tr.fetch(`http://127.0.0.1:${port}/hang`, { method: 'POST', body: '{}', signal: bodyAc.signal })
  setTimeout(() => bodyAc.abort(new Error('stop')), 25)
  await assert.rejects(() => hangResp.text())

  // NaN/throwing clocks & MAX_SAFE_INTEGER overflow
  const client = createDecisionClient({
    getApiKey: () => 'egd-synthetic-not-a-key-0005',
    recipientForKey: () => 'a'.repeat(64),
    clock: () => NaN,
    fetchImpl: async () => Response.json({ answers: [{ name: 'q1', type: 'predicate', probability: 0.9 }], usage: { input_tokens: 5 } }),
  })
  const dec = await client.decide({ input: 'hi', questions: [{ type: 'predicate', name: 'q1', instructions: 'yes?' }] })
  assert.ok(Number.isFinite(dec.latencyMs) && dec.latencyMs >= 0)
  assert.match(createDecisionBudget({ monthlyInputTokenCap: 1000, now: () => Date.UTC(10050, 0, 1) }).snapshot().month, /^\d{4}-(0[1-9]|1[0-2])$/)
  assert.equal(typeof createDecisionBudget({ monthlyInputTokenCap: 1000, now: () => { throw new Error('boom') } }).canSpend(), 'boolean')
  const ov = createDecisionBudget({ monthlyInputTokenCap: Number.MAX_SAFE_INTEGER })
  ov.record({ inputTokens: Number.MAX_SAFE_INTEGER - 5 }); ov.record({ inputTokens: 100 })
  assert.ok(Number.isSafeInteger(ov.snapshot().inputTokens))

  const wiki = buildWiki([{ id: 'p1', revision: '1', title: '테스트', body: '본문 테스트', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done', links: [] }])
  const rec = await reconstructMemory({ message: '테스트', wiki, client: { decide: async req => ({ answers: Object.fromEntries(req.questions.map(q => [q.name, { type: 'predicate', probability: 0.1 }])), usage: { inputTokens: 1 }, latencyMs: 1, model: 'm' }) }, now: () => NaN, budget: { deadlineMs: 500 } })
  assert.ok(Number.isFinite(rec.elapsedMs) && rec.elapsedMs >= 0)
})

test('V5: Korean NFC/NFD consistency, NFD syllable split guard, and UTF-16 surrogate-safe truncation across stacks', () => {
  const grp = lintGroupedRequest({
    input: '대상: 결제, 인증',
    questions: [
      { type: 'predicate', name: 'q_0', instructions: `Is ${'결제'.normalize('NFD')} active?` },
      { type: 'predicate', name: 'q_1', instructions: `Is ${'인증'.normalize('NFD')} active?` },
    ],
  })
  assert.equal(grp.ok, true)

  const bodyNfc = '결제게이트웨이 타임아웃은 십오초로 확정된 운영 기준이다.'
  const merged = mergeIntoSelection(bodyNfc, { head: 'M', blocks: [{ id: 'p1', header: 'P1', body: bodyNfc.normalize('NFD') }], pointers: [], linkLines: [] }, new Set())
  assert.ok(merged && merged.omitted.includes('p1'))

  assert.throws(() => resolveEvidence({ text: '한글'.normalize('NFD') }, { start: 0, end: 1 }), err => err?.message === 'bad_span')

  assert.equal(cleanRecent(['가'.repeat(499) + '🚀'])[0].isWellFormed(), true)
  assert.equal(cleanFactRecent(['가'.repeat(299) + '🚀'])[0].isWellFormed(), true)
  assert.equal(cleanFactWhole('가'.repeat(499) + '🚀').isWellFormed(), true)
  assert.equal(cleanPrev('가'.repeat(1499) + '🚀').isWellFormed(), true)
  assert.equal(pageBlock('P1', { id: 'p1', title: '이모지', body: '가'.repeat(19) + '🚀' + '나', time: { slice: 'present' }, provenance: { kind: 'own_record' }, status: 'done' }, 20).isWellFormed(), true)
})
