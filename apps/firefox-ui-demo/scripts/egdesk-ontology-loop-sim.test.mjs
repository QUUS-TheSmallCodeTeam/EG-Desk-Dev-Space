import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  SCENARIO_IDS,
  createIsolatedFixture,
  createMockDecisionClient,
  createRelayDecisionClient,
  formatReport,
  parseArgs,
  runSimulation,
  validateBridgeUrl,
  waitJob,
} from './egdesk-ontology-loop-sim.mjs'
import {
  CONCEPT_NONE_NEW,
  createMembrainOntology,
  planCompleteTarget,
  planStructureChange,
} from '../helper/egdesk-membrain-ontology.mjs'
import { priorFacts } from '../helper/egdesk-membrain-conflict.mjs'
import { factTargets } from '../helper/egdesk-membrain-facts.mjs'
import { graphForAgent } from '../helper/egdesk-ontology-agent-scope.mjs'

async function withStubRelayServer(t, handler) {
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      received.push({ method: req.method, url: req.url, body })
      const reply = handler(body, received.length)
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply.json))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  return { url, received }
}

test('full 6-scenario deterministic ontology closed-loop simulation passes with zero failures', async () => {
  const report = await runSimulation({ liveDecision: false })
  assert.equal(report.mode, 'deterministic-mock')
  assert.equal(report.summary.ok, true, JSON.stringify(report, null, 2))
  assert.equal(report.summary.total, 6)
  assert.equal(report.summary.passed, 6)
  assert.equal(report.summary.failed, 0)
  assert.deepEqual(report.scenarios.map(s => s.id), [...SCENARIO_IDS])
  const text = formatReport(report)
  assert.match(text, /6\/6 scenarios passed/)
  assert.equal(text.includes('\u2014'), false, 'report output must not contain em-dash U+2014')
})

test('createIsolatedFixture creates private temp dir under TMPDIR and cleans it completely', () => {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-iso-check-', seedMode: 'full' })
  assert.ok(fs.existsSync(fx.dir))
  assert.ok(fs.existsSync(fx.dbPath))
  assert.equal(fs.statSync(fx.dir).mode & 0o777, 0o700)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const dir = fx.dir
  fx.cleanup()
  assert.equal(fs.existsSync(dir), false)
})

test('parseArgs and validateBridgeUrl enforce loopback-only bridge and strict argument validation', () => {
  assert.deepEqual(parseArgs([]), {
    liveDecision: false,
    bridge: 'http://127.0.0.1:39218',
    maxCalls: 20,
    timeoutMs: 7000,
    only: null,
    json: false,
    out: null,
  })
  const parsed = parseArgs(['--live-decision', '--bridge', 'http://localhost:39218', '--max-calls', '12', '--only', 's1,s4', '--json'])
  assert.equal(parsed.liveDecision, true)
  assert.equal(parsed.bridge, 'http://localhost:39218')
  assert.equal(parsed.maxCalls, 12)
  assert.deepEqual(parsed.only, ['S1', 'S4'])
  assert.equal(parsed.json, true)

  for (const bad of ['https://127.0.0.1:39218', 'http://169.254.169.254:80', 'http://example.invalid:39218', 'not-a-url']) {
    assert.throws(() => validateBridgeUrl(bad), RangeError)
  }
  assert.throws(() => parseArgs(['--max-calls', '0']), RangeError)
  assert.throws(() => parseArgs(['--max-calls', '-5']), RangeError)
  assert.throws(() => parseArgs(['--only', 'S9']), RangeError)
  assert.throws(() => parseArgs(['--unknown-flag']), RangeError)
})

test('createRelayDecisionClient enforces hard maxCalls cap, stage selection, none mapping, and refusal safety', async t => {
  const { url, received } = await withStubRelayServer(t, body => {
    const pages = body.pages ?? []
    const probs = Object.fromEntries(pages.map((p, i) => [p.id, i === 0 ? 0.9 : Number((0.05 / Math.max(1, pages.length - 1)).toFixed(4))]))
    return {
      json: {
        ok: true,
        stage: body.stage,
        model: 'gemini-decision-2',
        usage: { inputTokens: 120, outputTokens: 0 },
        latencyMs: 42,
        picks: [{ none: 0.05, pages: probs }],
      },
    }
  })

  const client = createRelayDecisionClient({ bridgeUrl: url, maxCalls: 2 })
  client.setScenario('S2')
  // Call 1: 3 options -> stage 'body'
  const r1 = await client.decide({
    input: 'Message:\n테스트',
    questions: [{
      type: 'choice',
      name: 'membrain_fact_conflict',
      instructions: 'Pick mode',
      choices: [
        { value: 'replace', description: 'Replace' },
        { value: 'add', description: 'Add' },
        { value: 'conflict', description: 'Conflict' },
      ],
    }],
  })
  assert.equal(r1.answers.membrain_fact_conflict.choice, 'replace')
  assert.equal(received[0].body.stage, 'body')

  // Call 2: 18 options -> stage 'catalog'
  const manyChoices = Array.from({ length: 18 }, (_, i) => ({ value: `opt_${i}`, description: `desc ${i}` }))
  const r2 = await client.decide({
    input: 'Message:\n많은 후보',
    questions: [{ type: 'choice', name: 'membrain_fact_target', instructions: 'Pick target', choices: manyChoices }],
  })
  assert.equal(r2.answers.membrain_fact_target.choice, 'opt_0')
  assert.equal(received[1].body.stage, 'catalog')

  // Call 3: hard cap blocks BEFORE network dispatch
  await assert.rejects(
    () => client.decide({
      input: 'Message:\n한도 초과',
      questions: [{ type: 'choice', name: 'q3', instructions: 'Q3', choices: [{ value: 'a' }, { value: 'b' }] }],
    }),
    err => err.code === 'budget_exceeded',
  )
  assert.equal(client.callsSent, 2)
  assert.equal(client.stoppedByCap, true)
  assert.equal(received.length, 2, 'must never dispatch HTTP call past maxCalls')

  // High relay 'none' on a non-negative choice question must map to refusal rather than fabricating confidence.
  const refusalStub = await withStubRelayServer(t, body => ({
    json: {
      ok: true,
      stage: body.stage,
      model: 'gemini-decision-2',
      usage: { inputTokens: 80, outputTokens: 0 },
      latencyMs: 25,
      picks: [{ none: 0.94, pages: Object.fromEntries((body.pages ?? []).map(p => [p.id, 0.03])) }],
    },
  }))
  const refClient = createRelayDecisionClient({ bridgeUrl: refusalStub.url, maxCalls: 2 })
  const refOut = await refClient.decide({
    input: 'Message:\n모호한 말',
    questions: [{
      type: 'choice',
      name: 'membrain_fact_conflict',
      instructions: 'Pick mode',
      choices: [{ value: 'replace', description: 'R' }, { value: 'add', description: 'A' }],
    }],
  })
  assert.equal(refOut.answers.membrain_fact_conflict.type, 'refusal')
})

test('live-decision simulation flow completes end-to-end against local stub relay within maxCalls=20', async t => {
  const { url, received } = await withStubRelayServer(t, body => {
    const pages = body.pages ?? []
    const lastIdx = Math.max(0, pages.length - 1)
    const picks = Object.fromEntries(pages.map((p, i) => [p.id, i === 0 ? 0.92 : Number((0.04 / Math.max(1, lastIdx)).toFixed(4))]))
    return {
      json: {
        ok: true,
        stage: body.stage,
        model: 'gemini-decision-2',
        usage: { inputTokens: 100, outputTokens: 0 },
        latencyMs: 30,
        picks: [{ none: 0.04, pages: picks }],
      },
    }
  })
  const report = await runSimulation({ liveDecision: true, bridgeUrl: url, maxCalls: 20 })
  assert.equal(report.mode, 'live-decision')
  assert.equal(report.summary.ok, true, JSON.stringify(report, null, 2))
  assert.ok(report.liveDecision.callsSent >= 1 && report.liveDecision.callsSent <= 20)
  assert.equal(received.length, report.liveDecision.callsSent)
  const text = formatReport(report)
  assert.match(text, /Live Decision Relay/)
  assert.equal(text.includes('\u2014'), false)
})

test('regression: promoting an Agent-scoped concept fact to common writes cleanly instead of failing ONTOLOGY_CHANGE_REFUSED', async t => {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-promote-', seedMode: 'concepts', correctedValues: true })
  t.after(() => fx.cleanup())
  const AGENT_A = { profileId: 'agent-promote-a', label: '알파' }
  const membrain = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    factTargets: () => true,
    newThing: () => true,
    agentScope: () => true,
    agentOf: () => AGENT_A,
    store: () => fx.store,
    client: createMockDecisionClient(),
    writeText: async () => '한빛물산',
  })

  // Turn 1: create Agent A scoped concept "한빛물산" + fact #1.
  const p1 = await membrain.propose({ message: '한빛물산 견적은 52만 원이야', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  assert.equal(p1.status, 'proposal')
  const j1 = await waitJob(membrain, membrain.confirm({ proposalId: p1.proposalId, turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } }).jobId)
  assert.equal(j1.status, 'done')
  assert.ok(factTargets(graphForAgent(fx.store.readGraph(), AGENT_A.profileId), { focus: true, agentProfileId: AGENT_A.profileId }).some(x => x.label === '한빛물산'))

  // Turn 2: second fact on "한빛물산", confirmed with scope: 'common' (Promote button).
  const p2 = await membrain.propose({ message: '한빛물산 견적은 48만 원으로 바뀌었어', turn: { conversationId: 'c1', runId: 'r2', answerId: 'a2' } })
  assert.equal(p2.status, 'proposal')
  assert.equal(p2.newThing, undefined)
  const j2 = await waitJob(membrain, membrain.confirm({ proposalId: p2.proposalId, turn: { conversationId: 'c1', runId: 'r2', answerId: 'a2' }, scope: 'common' }).jobId)
  assert.equal(j2.status, 'done', `promote failed: ${JSON.stringify(j2)}`)
  assert.equal(j2.scope, 'common')
  const commonView = graphForAgent(fx.store.readGraph(), null)
  assert.ok(commonView.nodes.some(n => n.type === 'fact' && n.value === '한빛물산 견적은 48만 원으로 바뀌었어'))
  assert.equal(commonView.nodes.some(n => n.type === 'fact' && n.value === '한빛물산 견적은 52만 원이야'), false)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('regression: planCompleteTarget, planStructureChange, and priorFacts respect structureQuestion, scope, and prohibition guards', async t => {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-guards-', seedMode: 'full', correctedValues: true })
  t.after(() => fx.cleanup())
  const g = fx.store.readGraph()

  // 1. planCompleteTarget forwards structureQuestion=true
  const reqs = []
  const spy = { decide: async req => { reqs.push(structuredClone(req)); return createMockDecisionClient().decide(req) } }
  const ct = await planCompleteTarget({
    graph: g,
    snapshotId: 'company-server@future',
    planTitle: '회사 서버 · 미래',
    message: '서버랙 말고 미니 PC로 바꿔서 끝났어',
    client: spy,
    structureQuestion: true,
  })
  assert.equal(ct.status, 'structure')
  assert.ok(reqs.some(r => r.questions.some(q => q.name === 'plan_part' && q.instructions.includes('X 말고 Y'))))
  assert.ok(reqs.some(r => r.questions.some(q => q.name === 'replacement' && q.choices.some(c => c.value === CONCEPT_NONE_NEW))))

  // 2. planStructureChange strips Agent-scoped and prohibited concepts
  const rack = g.nodes.find(n => n.id === 'server-rack')
  const dirty = structuredClone(g)
  dirty.nodes.push(
    { id: 'scoped-hw', label: 'SCOPED_HW_LEAK', layer: rack.layer, type: rack.type, scope: { agentProfileId: 'a1' } },
    { id: 'prohib-hw', label: 'PROHIB_HW_LEAK', layer: rack.layer, type: rack.type, prohibited: true },
  )
  const sReqs = []
  await planStructureChange({
    graph: dirty,
    snapshotId: 'company-server@future',
    planTitle: '회사 서버 · 미래',
    message: '서버랙 말고 NAS로 가기로 했어.',
    client: { decide: async req => { sReqs.push(req); return createMockDecisionClient().decide(req) } },
    structureQuestion: true,
  })
  assert.equal(JSON.stringify(sReqs).includes('SCOPED_HW_LEAK'), false)
  assert.equal(JSON.stringify(sReqs).includes('PROHIB_HW_LEAK'), false)

  // 3. priorFacts filters out prohibitedValueFactIds
  const serverId = g.nodes.find(n => n.id === 'server')?.id ?? g.nodes.find(n => n.type === 'concept_handle' && n.snapshotId == null)?.id
  const f1 = fx.store.applyFactNote({ aboutConceptId: serverId, label: '회사 서버 · 사실', text: '비밀코드 X77', provenance: { confirmationId: 'p1', auto: true } })
  const f2 = fx.store.applyFactNote({ aboutConceptId: serverId, label: '회사 서버 · 사실', text: '비밀코드 X77', provenance: { confirmationId: 'p2', auto: true } })
  fx.store.applyMemoryForbid({ factId: f2.nodeId, provenance: { source: 'test' } })
  const priors = priorFacts(fx.store.readGraph(), serverId, null, { message: '비밀코드 Y88' })
  assert.equal(priors.some(p => p.id === f1.nodeId || p.value.includes('X77')), false)
})
