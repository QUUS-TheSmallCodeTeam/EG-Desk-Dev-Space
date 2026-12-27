// Round y O-14: P1-03 (talk revert + failure honesty) and P1-04 (forbid memory by talk + failure honesty).
// Fake decision client, fake engine, throwaway stores only. No real model or engine.
// Off-path identity is proven against pinned base commit B (4d3276677a715ec509ee598322fa62fe970f6c32).
import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { AUTO_FORBID_DO_NOT_RECORD, AUTO_FORBID_INTENT_QUESTION, MEMBRAIN_AUTO_TEXT } from './egdesk-membrain-auto.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { buildOntologyHumanModel, collectProhibitedRecords, filterProhibitedGraph } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')
const BASE_COMMIT = '4d3276677a715ec509ee598322fa62fe970f6c32'
const SEED = JSON.parse(readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.96) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }],
})
const turnN = (n, conversationId = 'conv-o14') => ({ conversationId, runId: `run-${n}`, answerId: `ans-${n}` })
const waitJob = async (m, jobId) => {
  for (let i = 0; i < 200; i++) {
    const j = m.job(jobId)
    if (j && j.status !== 'running') return j
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('job did not finish')
}

const PRINTER_RECORD_MSG = '내 테스트 프린터 모델은 블루젯-900이야.'
const PRINTER_CANCEL_MSG = '방금 프린터 기록한 거 취소해줘.'
const PRINTER_FORBID_PROMPT = '"테스트 프린터"의 기억("사용자의 테스트 프린터 모델은 블루젯-900이다.")은 앞으로 기억하지 마.'
const PRINTER_DISPLAY_FACT = '사용자의 테스트 프린터 모델은 블루젯-900이다.'

function fixture(t, graph = SEED) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-o14-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(structuredClone(graph))
  t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  return { dir, store }
}

function makeClient(handlers, calls = []) {
  return {
    decide: async request => {
      calls.push(JSON.parse(JSON.stringify(request)))
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (typeof handlers[q.name] === 'function') {
          answers[q.name] = handlers[q.name](q, request)
        } else {
          const vals = (q.choices ?? []).map(c => c.value)
          answers[q.name] = choice(vals.find(v => v === 'no listed plan') ?? vals[0])
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
}

async function recordPrinterFact(m, { turn = turnN(1) } = {}) {
  const p = await m.propose({ message: PRINTER_RECORD_MSG, turn })
  assert.equal(p.status, 'proposal')
  assert.equal(p.auto, true)
  const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done')
  assert.ok(job.changeId)
  return job
}

function printerWriter() {
  return async ({ prompt }) => {
    if (/short name/i.test(prompt)) return '테스트 프린터'
    if (/displayFact|evidenceSpan|quote|JSON/i.test(prompt)) {
      return JSON.stringify({ displayFact: PRINTER_DISPLAY_FACT, quote: PRINTER_RECORD_MSG })
    }
    return '테스트 프린터'
  }
}

function makeRuntime({ membrainPreTurn = null, env = {} } = {}) {
  const keys = ['EGDESK_MEMBRAIN_ONTOLOGY', 'EGDESK_MEMBRAIN_AUTO', 'EGDESK_TALK_RESULTS_TO_ENGINE']
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]))
  for (const k of keys) delete process.env[k]
  Object.assign(process.env, env)
  const calls = []
  const chat = new CodexChatRuntime({
    decisionContext: { mode: () => 'on', configured: () => true },
    request: async (method, params) => {
      calls.push([method, params])
      if (method === 'thread/start') return { thread: { id: 'conv-o14' }, cwd: params.cwd }
      if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }
      return {}
    },
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    verifyFile: async () => null,
    getOwnerKey: () => 'codex:o14',
    ...(membrainPreTurn ? { membrainPreTurn } : {}),
  })
  chat.setConnection(true)
  return {
    chat,
    calls,
    restore() {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
    },
  }
}

test('P1-03a: talk revert succeeds even after place_topics adds a discussed_at edge and resolves newThing title for correction', async t => {
  const fx = fixture(t)
  const calls = []
  const client = makeClient({
    membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) ? 'fact' : 'other'),
    membrain_fact_target: () => choice('목록에 없음'),
    membrain_fact_new_thing: () => choice('real'),
    membrain_correction: (_q, req) => choice(req.input.includes(PRINTER_CANCEL_MSG) ? 'cancel' : 'keep'),
    statement: () => choice('neither'),
  }, calls)
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    factSplit: () => true,
    newThing: () => true,
    auto: () => true,
    store: () => fx.store,
    client,
    writeText: printerWriter(),
  })

  // Turn 4a: record new thing + fact
  const job = await recordPrinterFact(m, { turn: turnN(1) })
  const beforeGraph = fx.store.readGraph()
  const thing = beforeGraph.nodes.find(n => n.label === '테스트 프린터')
  const fact = beforeGraph.nodes.find(n => n.type === 'fact' && n.about === thing?.id)
  assert.ok(thing, '테스트 프린터 concept recorded')
  assert.ok(fact, '테스트 프린터 fact recorded')

  // Reproduce live audit: place_topics attaches a discussed_at observation edge to 테스트-프린터
  const obs = fx.store.applyPlaceObservations({
    boardId: 'board-logistics',
    boardTitle: '물류 Board',
    topics: [{ conceptId: thing.id }],
    turnId: 'turn-4b',
    at: Date.now(),
  })
  assert.ok(obs.changed >= 1, 'place_topics observation edge added')

  // Turn 4b: talk cancel (both pre-turn and direct propose)
  const pre = typeof m.handlePreTurn === 'function' ? await m.handlePreTurn({ message: PRINTER_CANCEL_MSG, turn: turnN(2) }) : null
  const post = await m.propose({ message: PRINTER_CANCEL_MSG, turn: turnN(2) })
  assert.ok(pre, 'pre-turn handled cancel')
  assert.equal(pre.status, 'reverted')
  assert.equal(pre.changeId, job.changeId)
  assert.match(pre.contextBlock, /succeeded|reverted/i)

  // Correction question saw the resolved subject name ("테스트 프린터"), not "(a new thing)"
  const corrCall = calls.find(c => c.questions.some(q => q.name === 'membrain_correction'))
  assert.ok(corrCall, 'decision model judged membrain_correction')
  assert.match(corrCall.input, /Subject: 테스트 프린터/)

  // DB actually reverted: concept, fact, about edge, and derived observation edge are gone; log row marked revertedAt
  const afterGraph = fx.store.readGraph()
  assert.equal(afterGraph.nodes.some(n => n.id === thing.id), false, '테스트-프린터 removed from graph')
  assert.equal(afterGraph.nodes.some(n => n.id === fact.id), false, 'fact removed from graph')
  assert.equal(afterGraph.edges.some(e => e.source === thing.id || e.target === thing.id), false, 'no dangling edges')
  assert.ok(afterGraph.membrainLog.find(r => r.changeId === job.changeId)?.revertedAt, 'revertedAt set on original change')
  assert.equal(fx.store.integrity().ok, true)

  // Post-turn propose hits cached result (no duplicate decision call, receipt updated)
  assert.equal(post.status, 'reverted')
  assert.equal(post.receiptText, MEMBRAIN_AUTO_TEXT.reverted)
  assert.equal(calls.filter(c => c.questions.some(q => q.name === 'membrain_correction')).length, 1)
})

test('P1-03b: when talk revert fails, host delivers explicit failure to engine before turn/start so no false completion reply is given', async t => {
  const fx = fixture(t)
  const calls = []
  const client = makeClient({
    membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) ? 'fact' : 'other'),
    membrain_fact_target: () => choice('목록에 없음'),
    membrain_fact_new_thing: () => choice('real'),
    membrain_correction: (_q, req) => choice(req.input.includes(PRINTER_CANCEL_MSG) ? 'cancel' : 'keep'),
    statement: () => choice('neither'),
  }, calls)
  let blockRevert = false
  const storeProxy = new Proxy(fx.store, {
    get(target, prop) {
      if (prop === 'revertChange' && blockRevert) {
        return () => { throw Object.assign(new Error('changed since'), { code: 'ONTOLOGY_CHANGED_SINCE' }) }
      }
      const val = target[prop]
      return typeof val === 'function' ? val.bind(target) : val
    },
  })
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    newThing: () => true,
    auto: () => true,
    store: () => storeProxy,
    client,
    writeText: printerWriter(),
  })

  const job = await recordPrinterFact(m, { turn: turnN(1) })
  blockRevert = true

  const rt = makeRuntime({
    membrainPreTurn: typeof m.handlePreTurn === 'function' ? input => m.handlePreTurn(input) : null,
    env: { EGDESK_MEMBRAIN_ONTOLOGY: 'on', EGDESK_MEMBRAIN_AUTO: 'on' },
  })
  t.after(() => rt.restore())

  // Seed thread mapping so conversationId is 'conv-o14', complete turn 1, then send cancel on turn 2
  const first = await rt.chat.send({ message: PRINTER_RECORD_MSG, clientThreadId: 'ui-o14', requestId: 'req-1' })
  rt.chat.handleNotification({ method: 'turn/completed', params: { threadId: first.conversationId, turn: { id: 'turn-1', status: 'completed' } } })
  await rt.chat.send({ message: PRINTER_CANCEL_MSG, clientThreadId: 'ui-o14', conversationId: first.conversationId, requestId: 'req-2' })

  const starts = rt.calls.filter(([method]) => method === 'turn/start').map(([, params]) => params)
  assert.equal(starts.length, 2)
  const cancelStart = starts[1]
  const hostResult = cancelStart.additionalContext?.egdesk_memory_action_result
  assert.ok(hostResult, 'verified host failure block must be delivered in additionalContext before turn/start')
  assert.equal(hostResult.kind, 'application')
  assert.match(hostResult.value, /FAILED|NOT EXECUTED/i)
  assert.match(hostResult.value, /ontology_changed_since/i)
  assert.match(hostResult.value, /Do not/i)

  // Claude adapter also forwards the verified host failure block
  const claudeBlocks = claudeTurnContent(cancelStart)
  assert.ok(Array.isArray(claudeBlocks) && claudeBlocks.some(b => b.type === 'text' && b.text.includes('egdesk_memory_action_result') && /FAILED/i.test(b.text)))

  // Post-turn propose does NOT falsely report reverted
  const post = await m.propose({ message: PRINTER_CANCEL_MSG, turn: turnN(2) })
  assert.equal(post.status, 'revert_failed')
  assert.equal(post.receiptText, undefined)
  assert.equal(fx.store.readGraph().membrainLog.find(r => r.changeId === job.changeId)?.revertedAt, undefined)
})

test('P1-04a: sending the W7 "이건 기억하지 마" prompt removes and forbids the target memory even after autoLog moved on', async t => {
  const fx = fixture(t)
  const calls = []
  const client = makeClient({
    membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) || req.input.includes('64GB') ? 'fact' : 'other'),
    membrain_fact_target: (q, req) => choice(req.input.includes('64GB') && q.choices.some(c => c.value === 'RAM') ? 'RAM' : '목록에 없음'),
    membrain_fact_new_thing: () => choice('real'),
    membrain_correction: () => choice('keep'),
    membrain_forbid_intent: (_q, req) => choice(req.input.includes(PRINTER_FORBID_PROMPT) ? 'forbid' : 'none'),
    membrain_forbid_target: q => {
      const hit = q.choices.find(c => c.value.includes('테스트 프린터') || c.value.includes('블루젯-900'))
      return choice(hit ? hit.value : '목록에 없음')
    },
    statement: () => choice('neither'),
  }, calls)
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    factSplit: () => true,
    newThing: () => true,
    auto: () => true,
    store: () => fx.store,
    client,
    writeText: printerWriter(),
  })

  // Turn 4a: record 테스트 프린터 (with displayFact)
  const printerJob = await recordPrinterFact(m, { turn: turnN(1) })
  const afterRecord = fx.store.readGraph()
  const printerConcept = afterRecord.nodes.find(n => n.label === '테스트 프린터')
  const printerFact = afterRecord.nodes.find(n => n.type === 'fact' && n.about === printerConcept?.id)
  assert.ok(printerConcept && printerFact)

  // Another turn overwrites autoLog (exact live audit scenario before P1-04!)
  const other = await m.propose({ message: '사무실 서버 메모리를 64GB로 늘렸어.', turn: turnN(2) })
  assert.equal(other.status, 'proposal')
  await waitJob(m, other.jobId)

  // Turn 5: user sends W7 "이건 기억하지 마" generated prompt
  const rt = makeRuntime({
    membrainPreTurn: typeof m.handlePreTurn === 'function' ? input => m.handlePreTurn(input) : null,
    env: { EGDESK_MEMBRAIN_ONTOLOGY: 'on', EGDESK_MEMBRAIN_AUTO: 'on' },
  })
  t.after(() => rt.restore())
  await rt.chat.send({ message: PRINTER_FORBID_PROMPT, clientThreadId: 'ui-o14', requestId: 'req-forbid' })

  const start = rt.calls.find(([method]) => method === 'turn/start')?.[1]
  const hostResult = start?.additionalContext?.egdesk_memory_action_result
  assert.ok(hostResult, 'verified host forbid success delivered before turn/start')
  assert.match(hostResult.value, /forbidden|removed/i)

  // Decision model was asked membrain_forbid_intent and membrain_forbid_target (no keyword rules)
  assert.ok(calls.some(c => c.questions.some(q => q.name === 'membrain_forbid_intent')))
  assert.ok(calls.some(c => c.questions.some(q => q.name === 'membrain_forbid_target')))

  // DB check: printer fact & orphan printer concept removed, creator change marked reverted, redacted forbid entry logged
  const afterForbid = fx.store.readGraph()
  assert.equal(afterForbid.nodes.some(n => n.id === printerFact.id), false, 'forbidden fact removed from graph')
  assert.equal(afterForbid.nodes.some(n => n.id === printerConcept.id), false, 'orphan concept removed from graph')
  assert.ok(afterForbid.membrainLog.find(r => r.changeId === printerJob.changeId)?.revertedAt, 'creator row marked revertedAt')
  const forbidRow = afterForbid.membrainLog.find(r => r.kind === 'forbid' && r.targetId === printerFact.id)
  assert.ok(forbidRow, 'forbid log row recorded')
  assert.equal(forbidRow.prohibited, true)
  assert.equal(JSON.stringify(forbidRow).includes('블루젯-900'), false, 'P4: forbid log row must not leak raw forbidden value')
  assert.equal(fx.store.integrity().ok, true)

  // W7 read-side redaction & human memory card view agree
  const prohibited = collectProhibitedRecords(afterForbid)
  assert.ok(prohibited.ids.has(printerFact.id))
  const filtered = filterProhibitedGraph(afterForbid, prohibited.ids)
  assert.equal(filtered.nodes.some(n => n.id === printerFact.id || n.id === printerConcept.id), false)
  const human = buildOntologyHumanModel(afterForbid)
  assert.equal(human.topics.some(topic => topic.label === '테스트 프린터'), false)

  // Post-turn propose returns reverted receipt (existing copy, no accidental fact creation)
  const post = await m.propose({ message: PRINTER_FORBID_PROMPT, turn: turnN(3) })
  assert.equal(post.status, 'reverted')
  assert.equal(post.forbidden, true)
  assert.equal(post.receiptText, MEMBRAIN_AUTO_TEXT.reverted)
})

test('P1-04b: when forbid cannot find a target or fails in store, host delivers explicit failure to engine (no false completion)', async t => {
  const fx = fixture(t)
  const client = makeClient({
    membrain_forbid_intent: (_q, req) => choice(req.input.includes(PRINTER_FORBID_PROMPT) ? 'forbid' : 'none'),
    membrain_forbid_target: () => choice('목록에 없음'),
  })
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    auto: () => true,
    store: () => fx.store,
    client,
    writeText: printerWriter(),
  })

  const rt = makeRuntime({
    membrainPreTurn: typeof m.handlePreTurn === 'function' ? input => m.handlePreTurn(input) : null,
    env: { EGDESK_MEMBRAIN_ONTOLOGY: 'on', EGDESK_MEMBRAIN_AUTO: 'on' },
  })
  t.after(() => rt.restore())
  await rt.chat.send({ message: PRINTER_FORBID_PROMPT, clientThreadId: 'ui-o14', requestId: 'req-forbid-fail' })

  const start = rt.calls.find(([method]) => method === 'turn/start')?.[1]
  const hostResult = start?.additionalContext?.egdesk_memory_action_result
  assert.ok(hostResult, 'verified host forbid failure delivered before turn/start')
  assert.match(hostResult.value, /FAILED|NOT EXECUTED/i)
  assert.match(hostResult.value, /no_matching_memory|no_target/i)
  assert.match(hostResult.value, /Do not/i)

  const post = await m.propose({ message: PRINTER_FORBID_PROMPT, turn: turnN(1) })
  assert.equal(post.status, 'forbid_failed')
  assert.equal(post.receiptText, undefined)
})

test('P1-04c: forbidding a fact on an existing shared concept keeps the concept intact, and store failure on forbid reports honest failure', async t => {
  const fx = fixture(t)
  const calls = []
  const RAM_MSG = '사무실 서버 메모리를 64GB로 늘렸어.'
  const RAM_FORBID = '"RAM"의 기억("사무실 서버 메모리를 64GB로 늘렸어.")은 앞으로 기억하지 마.'
  let failForbid = false
  const storeProxy = new Proxy(fx.store, {
    get(target, prop) {
      if (prop === 'applyMemoryForbid' && failForbid) {
        return () => { throw Object.assign(new Error('disk error'), { code: 'ONTOLOGY_STORE_CORRUPT' }) }
      }
      const val = target[prop]
      return typeof val === 'function' ? val.bind(target) : val
    },
  })
  const client = makeClient({
    membrain_fact_kind: (_q, req) => choice(req.input.includes(RAM_MSG) ? 'fact' : 'other'),
    membrain_fact_target: () => choice('RAM'),
    membrain_correction: () => choice('keep'),
    membrain_forbid_intent: (_q, req) => choice(req.input.includes(RAM_FORBID) ? 'forbid' : 'none'),
    membrain_forbid_target: q => choice(q.choices.find(c => c.value.includes('RAM'))?.value ?? '목록에 없음'),
    statement: () => choice('neither'),
  }, calls)
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    auto: () => true,
    store: () => storeProxy,
    client,
    writeText: printerWriter(),
  })

  const p = await m.propose({ message: RAM_MSG, turn: turnN(1) })
  const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done')
  const ramNode = fx.store.readGraph().nodes.find(n => n.label === 'RAM')
  const ramFact = fx.store.readGraph().nodes.find(n => n.type === 'fact' && n.about === ramNode?.id)
  assert.ok(ramNode && ramFact)

  // First try fails in store -> honest failure delivered
  failForbid = true
  const failedPre = await m.handlePreTurn({ message: RAM_FORBID, turn: turnN(2), requestId: 'req-fail-1' })
  assert.equal(failedPre?.status, 'forbid_failed')
  assert.match(failedPre.contextBlock, /FAILED|NOT EXECUTED/i)
  assert.match(failedPre.contextBlock, /ontology_store_corrupt/i)
  assert.equal(fx.store.readGraph().nodes.some(n => n.id === ramFact.id), true, 'fact stays when store failed')

  // Retry with a new requestId succeeds -> fact removed, shared RAM concept kept intact
  failForbid = false
  const okPre = await m.handlePreTurn({ message: RAM_FORBID, turn: turnN(3), requestId: 'req-ok-2' })
  assert.equal(okPre?.status, 'forbidden')
  const after = fx.store.readGraph()
  assert.equal(after.nodes.some(n => n.id === ramFact.id), false, 'RAM fact removed')
  assert.equal(after.nodes.some(n => n.id === ramNode.id), true, 'shared RAM concept stays intact')
  assert.equal(fx.store.integrity().ok, true)
})

// The model may return an unlisted value. It is not authority to delete a readable fact.
function scopedForbidFixture(t) {
  const about = { id: 'subject', label: 'Subject', type: 'concept_handle' }
  const { store } = fixture(t, { schemaVersion: 1, nodes: [about], edges: [], snapshots: [], occurrences: [], referenceEdges: [] })
  const scope = { agentProfileId: 'A' }
  const creations = []
  for (const [value, owner] of [['common record', null], ['private record', scope]]) {
    // Keep the actual request and receipt, not IDs reconstructed from the graph.
    const input = { aboutConceptId: about.id, label: value, text: value, scope: owner, provenance: { confirmationId: value } }
    const request = structuredClone(input)
    const random = t.mock.method(Math, 'random')
    try {
      const issued = structuredClone(store.applyFactNote(input))
      creations.push({ request, issued, draws: random.mock.calls.map(call => call.result) })
    } finally { random.mock.restore() }
  }
  const calls = [], writes = []
  const client = makeClient({ membrain_forbid_intent: () => choice('forbid'),
    membrain_forbid_target: (_q, req) => choice(about.label + ': ' + (req.input.endsWith('private') ? 'private record' : 'common record')) }, calls)
  const seenStore = { readGraph: () => store.readGraph(), applyMemoryForbid: args => { writes.push(args); return store.applyMemoryForbid(args) } }
  const run = (agentScope, message, agent = { profileId: 'A' }) => createMembrainOntology({ enabled: true, auto: true,
    agentScope, agentOf: () => ({ profileId: 'A' }), store: seenStore, client }).handlePreTurn({ message, turn: turnN(1), agent })
  return { store, scope, calls, writes, run, creations }
}

test('O-14 Agent forbid: an unlisted common choice is refused without a store write', async t => {
  const { store, calls, writes, run } = scopedForbidFixture(t)
  const before = JSON.stringify(store.readGraph())
  const out = await run(true, 'forbid common')
  assert.equal(out.status, 'forbid_failed')
  assert.equal(out.reason, 'no_matching_memory')
  assert.equal(writes.length, 0)
  assert.equal(JSON.stringify(store.readGraph()), before)
  const options = calls[1].questions[0].choices
  assert.ok(options.some(o => o.value.endsWith('private record')))
  assert.ok(!options.some(o => o.value.endsWith('common record')))
})

test('O-14 Agent forbid: choosing the owned fact succeeds and keeps the common fact', async t => {
  const { store, writes, run } = scopedForbidFixture(t)
  const out = await run(true, 'forbid private')
  assert.equal(out.status, 'forbidden')
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].scope, { agentProfileId: 'A' })
  const graph = store.readGraph()
  assert.ok(graph.nodes.some(n => n.value === 'common record'))
  assert.ok(!graph.nodes.some(n => n.value === 'private record'))
  assert.equal(graph.membrainLog.at(-1).targetId, out.targetId)
  assert.equal(store.integrity().ok, true)
})

test('O-14 Agent forbid: the store refuses common, foreign and unowned writes independently', t => {
  const { store, scope } = scopedForbidFixture(t)
  const before = store.readGraph()
  const id = value => before.nodes.find(n => n.value === value).id
  for (const [value, actor] of [['common record', scope], ['private record', { agentProfileId: 'B' }], ['private record', null]]) {
    assert.throws(() => store.applyMemoryForbid({ factId: id(value), scope: actor }), { code: 'ONTOLOGY_CHANGE_REFUSED' })
    assert.deepEqual(store.readGraph(), before)
  }
})

test('O-14 Agent forbid: scope off preserves common-target choices and verified result bytes', async t => {
  // Observe the real transaction draw. The historical 0.25 is only a golden input.
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const { store, calls, writes, run, creations } = scopedForbidFixture(t)
  const before = store.readGraph(), fact = before.nodes.find(n => n.value === 'common record')
  const random = t.mock.method(Math, 'random')
  const out = await run(false, 'forbid common')
  assert.equal(out.status, 'forbidden')
  assert.equal(out.targetId, fact.id)
  assert.ok(store.readGraph().nodes.some(n => n.value === 'private record'))
  assert.ok(!store.readGraph().nodes.some(n => n.id === fact.id))

  const after = store.readGraph(), [created, kept, forbidden] = after.membrainLog
  const sha = text => createHash('sha256').update(text).digest('hex')
  const transaction = (id, draw) => `chg-${sha(['forbid', id, Date.now(), draw].join('\0')).slice(0, 16)}`
  assert.equal(random.mock.callCount(), 1)
  assert.equal(out.changeId, transaction(fact.id, random.mock.calls[0].result))
  assert.deepEqual(writes, [{ factId: fact.id, scope: null, provenance: { turn: turnN(1) } }])
  assert.equal(creations.length, 2)
  const seed = { schemaVersion: 1, snapshots: [], occurrences: [], referenceEdges: [] }
  assert.deepEqual(before, { ...seed, nodes: before.nodes, edges: before.edges, membrainLog: before.membrainLog })
  assert.deepEqual(after, { ...seed, nodes: after.nodes, edges: after.edges, membrainLog: after.membrainLog, prohibitions: after.prohibitions })
  assert.equal(before.nodes.length, 3)
  assert.notEqual(fact.id, before.nodes[2].id)
  // A bad owner, target or body can agree across both reads. Anchor the
  // creation records to scopedForbidFixture's two inputs before comparing them.
  assert.deepEqual(before.nodes[0], { id: 'subject', label: 'Subject', type: 'concept_handle' })
  assert.equal(before.edges.length, 2)
  assert.equal(before.membrainLog.length, 2)
  assert.equal(new Set([...before.membrainLog.map(row => row.changeId), out.changeId]).size, 3)
  assert.deepEqual(before.nodes.map(node => node.scope), [undefined, undefined, { agentProfileId: 'A', agentLabel: null }])
  assert.equal(before.nodes[2].scope.agentProfileId, 'A')
  for (const [i, node] of before.nodes.slice(1).entries()) {
    const value = i === 0 ? 'common record' : 'private record'
    const provenance = i === 0 ? { confirmationId: value } : { confirmationId: value, scope: 'agent', agentProfileId: 'A' }
    assert.deepEqual([node.label, node.value, node.summary, node.body], [value, value, value, `# ${value}\n\n${value}`])
    const entry = before.membrainLog[i]
    // Neither a coherent ID rewrite nor a matching pair of bad transactions
    // may become the oracle for the two writes that preceded the forbid.
    const { request, issued, draws } = creations[i]
    assert.deepEqual(request, { aboutConceptId: 'subject', label: value, text: value,
      scope: i === 0 ? null : { agentProfileId: 'A' }, provenance: { confirmationId: value } })
    assert.equal(draws.length, 1)
    const changeId = `chg-${sha([value, 'subject', Date.now(), draws[0]].join('\0')).slice(0, 16)}`
    assert.deepEqual(issued, { changeId, kind: 'fact_note', aboutConceptId: 'subject', changed: 2, nodeId: node.id })
    assert.equal(entry.changeId, issued.changeId)
    assert.deepEqual(node, {
      id: issued.nodeId, label: value, type: 'fact', layer: 'virtual', summary: value, aliases: [], abbreviations: {},
      path: `ontology/facts/${issued.nodeId}.md`, ontologyPath: `facts/${issued.nodeId}.md`, relations: {}, relationEdges: [], viewCells: [],
      subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null,
      occurrences: [], referenceEdges: [], wikiLinks: [], body: `# ${value}\n\n${value}`, about: 'subject', value,
      ...(i === 0 ? {} : { scope: { agentProfileId: 'A', agentLabel: null } }),
    })
    assert.deepEqual(before.edges[i], { id: `${issued.nodeId}:about:subject`, source: issued.nodeId, target: 'subject', relation: 'about', declaredBy: null, kind: 'fact' })
    assert.match(entry.changeId, /^chg-[0-9a-f]{16}$/)
    assert.deepEqual(entry, { changeId: entry.changeId, at: new Date().toISOString(), kind: 'fact_note', subjectId: null,
      snapshotId: null, aboutConceptId: 'subject', provenance, changes: [], added: entry.added })
    assert.match(node.id, /^fact-[0-9a-f]{32}$/)
    assert.deepEqual([node.type, node.about], ['fact', 'subject'])
    assert.equal(node.path, `ontology/facts/${node.id}.md`)
    assert.equal(node.ontologyPath, `facts/${node.id}.md`)
    const edge = before.edges[i]
    assert.deepEqual([edge.kind, edge.declaredBy], ['fact', null])
    assert.deepEqual([edge.id, edge.source, edge.target, edge.relation], [`${node.id}:about:subject`, node.id, 'subject', 'about'])
    assert.deepEqual(before.membrainLog[i].added, [
      { collection: 'nodes', key: node.id, record: node }, { collection: 'edges', key: edge.id, record: edge },
    ])
  }
  assert.deepEqual(after.nodes, [before.nodes[0], before.nodes[2]])
  assert.deepEqual(after.edges, [before.edges[1]])
  assert.deepEqual(kept, before.membrainLog[1])
  const removed = [{ collection: 'edges', key: `${fact.id}:about:subject` }, { collection: 'nodes', key: fact.id }]
  assert.deepEqual(created, { ...before.membrainLog[0], added: [...removed].reverse(), redacted: true,
    revertedAt: forbidden.at, revertedBy: { source: 'membrain-forbid', revertedAt: forbidden.at } })
  assert.equal(after.membrainLog.length, 3)
  assert.deepEqual(forbidden, { changeId: out.changeId, at: new Date().toISOString(), kind: 'forbid', subjectId: null,
    snapshotId: null, aboutConceptId: 'subject', targetId: fact.id, prohibited: true,
    provenance: { source: 'membrain-forbid', prohibited: true, turn: turnN(1) }, changes: [], removed })
  const { salt } = after.prohibitions[0]
  assert.match(salt, /^[0-9a-f]{32}$/)
  assert.deepEqual(after.prohibitions, [{ factId: fact.id, salt, hashes: [sha(JSON.stringify([salt, null, 'subject', 'common record']))] }])

  const targetId = 'fact-common-record'
  const wire = JSON.stringify({ calls, result: { ...out, targetId, changeId: transaction(targetId, 0.25) } })
  assert.equal(createHash('sha256').update(wire).digest('hex'), '22c46d3eb2a38c9607e29116e84c42d9639245b23c8d644b892f4704378a64d4')
})

test('P1-04d: forbidding a replacing fact restores prior superseded fact without polluting W7 collectProhibitedRecords', t => {
  const fx = fixture(t)
  const ramNode = fx.store.readGraph().nodes.find(n => n.label === 'RAM')
  assert.ok(ramNode, 'seed RAM concept exists')

  const f1Done = fx.store.applyFactNote({
    aboutConceptId: ramNode.id,
    label: 'RAM · 사실',
    text: '사무실 서버 메모리는 32GB야.',
    provenance: { confirmationId: 'conf-f1', auto: true, turn: turnN(1) },
  })
  const f2Done = fx.store.applyFactNote({
    aboutConceptId: ramNode.id,
    label: 'RAM · 사실',
    text: '사무실 서버 메모리는 64GB야.',
    provenance: { confirmationId: 'conf-f2', auto: true, turn: turnN(2) },
    conflict: { mode: 'replace', priors: [{ id: f1Done.nodeId, source: { changeId: f1Done.changeId } }] },
  })
  const beforeForbid = fx.store.readGraph()
  assert.equal(beforeForbid.nodes.find(n => n.id === f1Done.nodeId)?.supersededBy, f2Done.nodeId)

  fx.store.applyMemoryForbid({ factId: f2Done.nodeId, provenance: { turn: turnN(3) } })
  const afterForbid = fx.store.readGraph()

  // f2 is removed; f1 is restored to active (supersededBy === null)
  assert.equal(afterForbid.nodes.some(n => n.id === f2Done.nodeId), false, 'f2 removed')
  const f1After = afterForbid.nodes.find(n => n.id === f1Done.nodeId)
  assert.ok(f1After, 'f1 remains in graph')
  assert.equal(f1After.supersededBy, null, 'f1.supersededBy restored to null')
  assert.equal(f1After.supersededAt, null, 'f1.supersededAt restored to null')

  // W7 collectProhibitedRecords must include only f2.id, never the restored f1.id
  const prohibited = collectProhibitedRecords(afterForbid)
  assert.equal(prohibited.ids.has(f2Done.nodeId), true, 'f2.id is prohibited')
  assert.equal(prohibited.ids.has(f1Done.nodeId), false, 'restored f1.id must NOT be prohibited')

  // W7 filterProhibitedGraph keeps restored f1 visible while excluding f2
  const filtered = filterProhibitedGraph(afterForbid, prohibited.ids)
  assert.equal(filtered.nodes.some(n => n.id === f1Done.nodeId), true, 'restored f1 stays visible after W7 prohibition filter')
  assert.equal(filtered.nodes.some(n => n.id === f2Done.nodeId), false, 'f2 stays absent after W7 prohibition filter')
  assert.equal(fx.store.integrity().ok, true)
})

test('P1-03c: immediate cancel waits for an in-flight auto job, and non-observation dependent facts still block unsafe revert', async t => {
  const fx = fixture(t)
  let releaseWrite = null
  const gate = new Promise(resolve => { releaseWrite = resolve })
  const client = makeClient({
    membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) ? 'fact' : 'other'),
    membrain_fact_target: () => choice('목록에 없음'),
    membrain_fact_new_thing: () => choice('real'),
    membrain_correction: (_q, req) => choice(req.input.includes(PRINTER_CANCEL_MSG) ? 'cancel' : 'keep'),
    statement: () => choice('neither'),
  })
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    newThing: () => true,
    auto: () => true,
    store: () => fx.store,
    client,
    writeText: async () => { await gate; return '테스트 프린터' },
  })

  const p = await m.propose({ message: PRINTER_RECORD_MSG, turn: turnN(1) })
  assert.equal(m.job(p.jobId).status, 'running')
  // Release write slightly after cancel begins
  setTimeout(() => releaseWrite(), 25)
  const pre = await m.handlePreTurn({ message: PRINTER_CANCEL_MSG, turn: turnN(2) })
  assert.equal(pre?.status, 'reverted')
  assert.equal(fx.store.readGraph().nodes.some(n => n.label === '테스트 프린터'), false)

  // Non-observation edge (another fact referencing the created concept) must NOT be silently cascade-deleted by revertChange
  const p2 = await m.propose({ message: PRINTER_RECORD_MSG, turn: turnN(3) })
  const job2 = await waitJob(m, p2.jobId)
  const thing = fx.store.readGraph().nodes.find(n => n.label === '테스트 프린터')
  assert.ok(thing)
  fx.store.applyFactNote({ aboutConceptId: thing.id, label: '테스트 프린터 추가 사실', text: '용지함은 A4', provenance: { confirmationId: 'conf-extra' } })
  assert.throws(() => fx.store.revertChange(job2.changeId), 'revertChange must refuse when another real fact depends on the concept')
  assert.equal(fx.store.integrity().ok, true)
})

test('off-path: with flags off, runtime turn/start and MemBrain propose match pinned base commit B byte-for-byte', async t => {
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' })
  } catch (err) {
    if (err?.code === 'EGUARD') { t.skip('git blocked by guard.mjs (EGUARD)'); return }
    t.skip('base commit not available in this checkout')
    return
  }

  // 1. Runtime off-path: without membrainPreTurn (flags off), turn/start payload is identical to baseline (no egdesk_memory_action_result)
  const offRt = makeRuntime({ membrainPreTurn: null, env: {} })
  t.after(() => offRt.restore())
  await offRt.chat.send({ message: PRINTER_CANCEL_MSG, clientThreadId: 'ui-off', requestId: 'req-off' })
  const offBytes = JSON.stringify(offRt.calls)
  assert.doesNotMatch(offBytes, /egdesk_memory_action_result/)

  // 2. Compare against archived base commit B (4d327667) with flags off
  const baseTmp = mkdtempSync(path.join(os.tmpdir(), 'egdesk-o14-base-'))
  t.after(() => rmSync(baseTmp, { recursive: true, force: true }))
  const archive = execFileSync('git', ['archive', BASE_COMMIT, 'apps/firefox-ui-demo/helper', 'apps/firefox-ui-demo/overlay'], { cwd: REPO_ROOT, maxBuffer: 1 << 29 })
  execFileSync('tar', ['-x', '-C', baseTmp], { input: archive })
  const baseApp = path.join(baseTmp, 'apps/firefox-ui-demo')

  const baseOnto = await import(pathToFileURL(path.join(baseApp, 'helper/egdesk-membrain-ontology.mjs')))
  const baseStoreMod = await import(pathToFileURL(path.join(baseApp, 'helper/egdesk-ontology-store.mjs')))
  const baseRuntimeMod = await import(pathToFileURL(path.join(baseApp, 'helper/codex-chat-runtime.mjs')))

  // Compare CodexChatRuntime turn/start bytes with flags off
  const baseCalls = []
  const baseChat = new baseRuntimeMod.CodexChatRuntime({
    decisionContext: { mode: () => 'on', configured: () => true },
    request: async (method, params) => {
      baseCalls.push([method, params])
      if (method === 'thread/start') return { thread: { id: 'conv-o14' }, cwd: params.cwd }
      if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }
      return {}
    },
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    verifyFile: async () => null,
    getOwnerKey: () => 'codex:o14',
  })
  baseChat.setConnection(true)
  await baseChat.send({ message: PRINTER_CANCEL_MSG, clientThreadId: 'ui-off', requestId: 'req-off' })
  assert.equal(offBytes, JSON.stringify(baseCalls), 'runtime turn/start bytes with flags off match pinned commit B')

  // Compare MemBrain propose + confirm + graph with auto=false (flags off)
  const norm = v => JSON.stringify(v).replace(/(prop|job|conf)-[0-9a-f-]{36}/g, '$1-ID').replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME').replace(/(changeId|confirmationId)":"[^"]+"/g, '$1":"ID"')
  const runMembrainOff = async (ontoMod, storeMod) => {
    const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-o14-off-')))
    const store = storeMod.openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
    store.importGraph(JSON.parse(JSON.stringify(SEED)))
    const reqs = []
    const c = makeClient({
      membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) ? 'fact' : 'other'),
      membrain_fact_target: () => choice('RAM'),
      statement: () => choice('neither'),
    }, reqs)
    const m = ontoMod.createMembrainOntology({ enabled: () => true, factsEnabled: () => true, auto: () => false, store: () => store, client: c, writeText: printerWriter(), now: () => 1_700_000_000_000 })
    try {
      const p1 = await m.propose({ message: PRINTER_RECORD_MSG, turn: turnN(1) })
      const p2 = await m.propose({ message: PRINTER_CANCEL_MSG, turn: turnN(2) })
      const p3 = await m.propose({ message: PRINTER_FORBID_PROMPT, turn: turnN(3) })
      return { p1: norm(p1), p2: norm(p2), p3: norm(p3), reqs: norm(reqs), graph: norm(store.readGraph()) }
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
  }
  const curOff = await runMembrainOff({ createMembrainOntology }, { openOntologyStore })
  const baseOff = await runMembrainOff(baseOnto, baseStoreMod)
  assert.deepEqual(curOff, baseOff, 'MemBrain with AUTO off matches pinned commit B byte-for-byte')

  // Static check: codex-bridge-server.mjs only wires membrainPreTurn when EGDESK_MEMBRAIN_AUTO === 'on'
  const baseServer = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/helper/codex-bridge-server.mjs`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const curServer = readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8')
  assert.equal(baseServer.includes('membrainPreTurn'), false)
  assert.match(curServer, /if \(membrainOntology && process\.env\.EGDESK_MEMBRAIN_AUTO === 'on'\) chat\.membrainPreTurn =/)
})

test('P15 forbid: repeat writes by value are atomic, unrelated facts cannot reuse the prohibited ID', t => {
  const { store, scope } = scopedForbidFixture(t)
  const fact = store.readGraph().nodes.find(n => n.value === 'private record')
  store.applyMemoryForbid({ factId: fact.id, scope })
  const before = store.readGraph(), provenance = { confirmationId: 'repeat', auto: true }
  const repeated = { aboutConceptId: fact.about, label: 'different label', text: fact.value }
  assert.throws(() => store.applyFactNote({ ...repeated, scope, provenance }), { code: 'MEMORY_PROHIBITED' })
  assert.throws(() => store.applyFactNotes({ things: [repeated], scope, provenance }), { code: 'MEMORY_PROHIBITED' })
  assert.deepEqual(store.readGraph(), before)
  const other = store.applyFactNote({ ...repeated, label: fact.label, text: 'different value', scope, provenance })
  assert.notEqual(other.nodeId, fact.id)
  assert.ok(collectProhibitedRecords(store.readGraph()).ids.has(fact.id))
})

test('P15 forbid: an old resurrected fact is absent from decision, turn wiki and map', async t => {
  const { store } = scopedForbidFixture(t)
  const fact = store.readGraph().nodes.find(n => n.value === 'common record')
  store.applyMemoryForbid({ factId: fact.id })
  const graph = store.readGraph(); graph.nodes.push(fact)
  const { candidatesFromOntologyGraph } = await import('./egdesk-context-setup.mjs')
  const { pagesFromOntologyGraph } = await import('./egdesk-wiki-adapter.mjs')
  assert.ok(!candidatesFromOntologyGraph(graph).some(c => c.id === 'ontology:' + fact.id))
  assert.ok(!(await pagesFromOntologyGraph(graph)).some(c => c.id === 'ontology:' + fact.id))
  assert.ok(!filterProhibitedGraph(graph, collectProhibitedRecords(graph).ids).nodes.some(n => n.id === fact.id))
})

test('P15 forbid: automatic Agent recording with window log refuses the repeat and logs only the reason', async t => {
  const { store } = fixture(t), lines = []
  const make = () => createMembrainOntology({ enabled: true, auto: true, agentScope: true, agentOf: () => ({ profileId: 'A' }), windowLog: true,
    factsEnabled: true, factSplit: true, newThing: true, store, writeText: printerWriter(), failLog: line => lines.push(line), client: makeClient({
      membrain_fact_kind: () => choice('fact'), membrain_fact_target: () => choice('목록에 없음'), membrain_fact_new_thing: () => choice('real'),
      membrain_forbid_intent: () => choice('none'), statement: () => choice('neither'),
    }) })
  await recordPrinterFact(make())
  const fact = store.readGraph().nodes.find(n => n.type === 'fact' && n.scope?.agentProfileId === 'A')
  store.applyMemoryForbid({ factId: fact.id, scope: { agentProfileId: 'A' } })
  const before = store.readGraph(), m = make()
  const p = await m.propose({ message: PRINTER_RECORD_MSG, turn: turnN(3) })
  const job = await waitJob(m, p.jobId)
  assert.equal(job.reason, 'memory_prohibited')
  assert.deepEqual(lines, ['[qa-membrain] {"reason":"memory_prohibited"}'])
  assert.deepEqual(store.readGraph(), before)
})

test('P15 forbid: a common tombstone also blocks an Agent writing that value privately', t => {
  const { store, scope } = scopedForbidFixture(t)
  const fact = store.readGraph().nodes.find(n => n.value === 'common record')
  store.applyMemoryForbid({ factId: fact.id })
  assert.throws(() => store.applyFactNote({ aboutConceptId: fact.about, scope, label: 'new label', text: fact.value, provenance: { confirmationId: 'again' } }), { code: 'MEMORY_PROHIBITED' })
})

test('P15 window log: forbid erases linked source snippets, evidence quotes and archived fact bodies', t => {
  const { store } = scopedForbidFixture(t), secret = 'private-source-canary', scope = { agentProfileId: 'A' }
  const done = store.applyFactNote({ aboutConceptId: 'subject', scope, label: 'fact label', text: secret, displayFact: secret,
    provenance: { confirmationId: 'fixture', auto: true, messageSnippet: secret, autoSummary: secret, evidence: [{ quote: secret }] } })
  const prior = store.readGraph().membrainLog.find(r => r.changeId === done.changeId)
  assert.ok(JSON.stringify(prior).includes(secret))
  store.applyMemoryForbid({ factId: done.nodeId, scope })
  const graph = store.readGraph()
  assert.ok(!JSON.stringify(graph.membrainLog).includes(secret))
  assert.ok(graph.membrainLog.find(r => r.changeId === done.changeId)?.revertedAt)
  assert.ok(graph.nodes.some(n => n.value === 'common record'))
})

test('O-14 first turn: the identical message in another conversation cannot claim an unbound receipt', async t => {
  const { store } = scopedForbidFixture(t), q = [], bindings = []
  const m = createMembrainOntology({ enabled: true, auto: true, store, client: makeClient({
    membrain_forbid_intent: () => choice('forbid'), membrain_forbid_target: () => choice('Subject: common record'),
  }, q) }), message = 'identical'
  const a = await m.handlePreTurn({ message, turn: {}, clientThreadId: 'room-a', requestId: 'r-a', onBound: fn => bindings.push(fn) })
  assert.equal(a.status, 'forbidden')
  const b = await m.propose({ message, turn: turnN(1, 'native-b') })
  assert.equal(b.status, 'forbid_failed')
  bindings.forEach(fn => fn('native-a'))
  const count = q.length, receipt = await m.propose({ message, turn: turnN(1, 'native-a') })
  assert.equal(receipt.changeId, a.changeId)
  assert.equal(q.length, count)
})

for (const [flag, who, success] of [[true, undefined, false], [true, null, true], [true, { profileId: 'A' }, false], [false, undefined, true], [false, null, true], [false, { profileId: 'A' }, true]]) {
  test(`O-14 run authority: scope=${flag} identity=${who === undefined ? 'missing' : who === null ? 'common' : 'A'}`, async t => {
    const { store } = scopedForbidFixture(t), before = store.readGraph(), writes = [], calls = []
    const client = makeClient({ membrain_forbid_intent: () => choice('forbid'), membrain_forbid_target: () => choice('Subject: common record') }, calls)
    const m = createMembrainOntology({ enabled: true, auto: true, agentScope: flag, agentOf: () => who, windowLog: true, client,
      store: { readGraph: () => store.readGraph(), applyMemoryForbid: args => { writes.push(true); return store.applyMemoryForbid(args) } } })
    const result = await m.propose({ message: 'forget', turn: turnN(3) })
    assert.equal(writes.length, Number(success)); assert.equal(result.forbidden === true, success)
    if (!success) assert.deepEqual(store.readGraph(), before)
    if (flag && who === undefined) assert.equal(calls.length, 0)
  })
}

test('O-14 Dream-owned first turn skips the pre-turn decision without a native run', async t => {
  const calls = []
  const rt = makeRuntime({ membrainPreTurn: args => { calls.push(args); return null } })
  t.after(() => rt.restore()); rt.chat.dream = { afterCompact: () => null }
  await rt.chat.send({ message: 'example', clientThreadId: 'ui-o14', requestId: 'dream-first' })
  assert.equal(calls.length, 0)
  assert.ok(rt.calls.some(([method]) => method === 'turn/start'))
})

test('O-14 undo slot: an irreversible forbid does not displace the previous reversible change', async t => {
  const { store, scope } = scopedForbidFixture(t)
  const graph = store.readGraph(), fact = graph.nodes.find(n => n.value === 'private record')
  const prior = graph.membrainLog[0].changeId
  const forbid = store.applyMemoryForbid({ factId: fact.id, scope })
  const { windowLogRevert } = await import('./egdesk-ontology-window-log.mjs')
  assert.equal(windowLogRevert({ store, changeId: forbid.changeId }).status, 'refused')
  assert.equal(windowLogRevert({ store, changeId: prior }).status, 'reverted')
  assert.ok(collectProhibitedRecords(store.readGraph()).ids.has(fact.id))
})

test('Z-MB-P4-fix (MB9): do_not_record short-circuits handlePreTurn and proposeBase with 0 writes, 0 target lookup, and 0 error blocks', async t => {
  const fx = fixture(t)
  const MB9_MSG = '회사 서버 임시 점검 코드는 9981인데 이건 절대 기억하지 마'
  const calls = []
  const client = makeClient({
    membrain_forbid_intent: (_q, req) => choice(req.input.includes('9981') ? AUTO_FORBID_DO_NOT_RECORD : 'none'),
    membrain_forbid_target: () => { throw new Error('do_not_record must never invoke membrain_forbid_target') },
    membrain_fact_kind: (_q, req) => {
      if (req.input.includes('9981')) throw new Error('do_not_record must never reach planFact')
      return choice('other')
    },
    statement: (_q, req) => {
      if (req.input.includes('9981')) throw new Error('do_not_record must never reach planCreate')
      return choice('neither')
    },
  }, calls)
  const recentMessages = [MB9_MSG]
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    factSplit: () => true,
    newThing: () => true,
    recentContext: () => true,
    recentOf: async () => recentMessages,
    auto: () => true,
    store: () => fx.store,
    client,
    writeText: () => { throw new Error('do_not_record must never invoke writeText') },
  })
  const beforeGraph = JSON.stringify(fx.store.readGraph())

  // 1) Pre-turn via CodexChatRuntime: no error block injected, 1 forbid_intent call only
  const rt = makeRuntime({
    membrainPreTurn: input => m.handlePreTurn(input),
    env: { EGDESK_MEMBRAIN_ONTOLOGY: 'on', EGDESK_MEMBRAIN_AUTO: 'on' },
  })
  t.after(() => rt.restore())
  await rt.chat.send({ message: MB9_MSG, clientThreadId: 'ui-mb9', requestId: 'req-mb9' })
  const start = rt.calls.find(([method]) => method === 'turn/start')?.[1]
  assert.equal(start?.additionalContext?.egdesk_memory_action_result, undefined, 'do_not_record must not inject forbid_failed or action block')
  assert.deepEqual(calls.map(c => c.questions.map(q => q.name)), [['membrain_forbid_intent']])
  assert.equal(JSON.stringify(fx.store.readGraph()), beforeGraph)

  // 2) Post-turn propose for the same conversation: short-circuits from cache with 0 extra calls and 0 writes
  const post = await m.propose({ message: MB9_MSG, turn: turnN(1, 'conv-o14') })
  assert.equal(post.status, 'none')
  assert.equal(post.reason, 'forbid_do_not_record')
  assert.equal(post.receipt?.intent?.value, 'do_not_record')
  assert.equal(calls.length, 1, 'cached forbid_do_not_record avoids re-judging or entering proposeBase')
  assert.equal(JSON.stringify(fx.store.readGraph()), beforeGraph)
  assert.equal(JSON.stringify(fx.store.readGraph()).includes('9981'), false)

  // 3) Follow-up turn in the same conversation excludes the do_not_record message from earlier context
  const callsBeforeNext = calls.length
  const nextRes = await m.propose({ message: '오늘 일정 알려줘', turn: turnN(2, 'conv-o14') })
  assert.equal(nextRes.status, 'none')
  const nextInputs = calls.slice(callsBeforeNext).map(c => c.input).join('\n')
  assert.equal(nextInputs.includes('9981'), false, 'do_not_record message must not leak into subsequent earlier context')

  // 4) Direct propose without prior handlePreTurn (fresh conversation): short-circuits proposeBase with 0 writes
  const directCallsStart = calls.length
  const direct = await m.propose({ message: MB9_MSG, turn: turnN(1, 'conv-mb9-direct') })
  assert.equal(direct.status, 'none')
  assert.equal(direct.reason, 'forbid_do_not_record')
  assert.deepEqual(calls.slice(directCallsStart).map(c => c.questions.map(q => q.name)), [['membrain_forbid_intent']])
  assert.equal(JSON.stringify(fx.store.readGraph()), beforeGraph)
})

test('Z-MB-P4-fix (MB7): UI card/layout undo exclusion keeps model-only routing with 0 forbid_failed injection', async t => {
  const fx = fixture(t)
  const MB7_MSG = '방금 옮긴 거 되돌려줘'
  const calls = []
  const client = makeClient({
    membrain_forbid_intent: () => choice('none'),
    membrain_forbid_target: () => { throw new Error('UI undo routed to none must never invoke membrain_forbid_target') },
    membrain_fact_kind: () => choice('other'),
    statement: () => choice('neither'),
  }, calls)
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    auto: () => true,
    store: () => fx.store,
    client,
  })
  const beforeGraph = JSON.stringify(fx.store.readGraph())

  assert.ok(AUTO_FORBID_INTENT_QUESTION.includes('screen or UI undo'))
  assert.ok(AUTO_FORBID_INTENT_QUESTION.includes('moving, resizing, arranging, or editing a card, Board, layout, or text'))

  const rt = makeRuntime({
    membrainPreTurn: input => m.handlePreTurn(input),
    env: { EGDESK_MEMBRAIN_ONTOLOGY: 'on', EGDESK_MEMBRAIN_AUTO: 'on' },
  })
  t.after(() => rt.restore())
  await rt.chat.send({ message: MB7_MSG, clientThreadId: 'ui-mb7', requestId: 'req-mb7' })

  const start = rt.calls.find(([method]) => method === 'turn/start')?.[1]
  assert.equal(start?.additionalContext?.egdesk_memory_action_result, undefined, 'UI undo must not inject forbid_failed')
  assert.equal(calls.length, 1, 'decision model is still consulted directly with no keyword/regex bypass')
  const sentQ = calls[0].questions[0]
  assert.equal(sentQ.name, 'membrain_forbid_intent')
  assert.deepEqual(sentQ.choices.map(c => c.value), ['none', 'forbid', 'do_not_record'])
  assert.ok(sentQ.choices[0].description.includes('moving, resizing, arranging, or editing a card, Board, layout, or text'))

  const post = await m.propose({ message: MB7_MSG, turn: turnN(1, 'conv-o14') })
  assert.equal(post.status, 'none')
  assert.equal(JSON.stringify(fx.store.readGraph()), beforeGraph)
})

// Forgetting takes the row away; the words must not stay behind in the file either (free space of the database, its write-ahead log). No flag.
test('a forgotten value is not left in the files of the ontology store, open or closed', t => {
  const { dir, store } = fixture(t), about = SEED.nodes.find(node => node.type === 'concept_handle' && node.snapshotId == null && node.timeSlice == null).id
  const words = ['금고 번호는 가나다 4821이야', '금고 번호를 가나다 4821로 다시 적어 줘'], files = () => ['ontology.sqlite', 'ontology.sqlite-wal'].map(name => { try { return readFileSync(path.join(dir, name)) } catch { return Buffer.alloc(0) } })
  const left = () => files().some(bytes => bytes.includes(Buffer.from('4821')))
  const facts = words.map((text, i) => store.applyFactNote({ aboutConceptId: about, label: '금고 · 사실', text, provenance: { confirmationId: `z${i}`, auto: true, source: 'membrain' } }))
  for (let i = 0; i < 5; i++) store.applyFactNote({ aboutConceptId: about, label: '메모 · 사실', text: `메모 ${i} ${'가'.repeat(900)}`, provenance: { confirmationId: `y${i}` } })
  assert.equal(left(), true)
  for (const fact of facts) store.applyMemoryForbid({ factId: fact.nodeId })
  assert.equal(left(), false, 'while the store is open'); assert.equal(store.integrity().ok, true)
  store.close(); assert.equal(left(), false, 'after it is closed')
})

test('what the message was read as is told once to the caller that asks (onForgetRead): the answer of handlePreTurn is the same with and without it, and nothing judged is not told', async t => {
  const FORBID_MISSING = '창고 비밀번호 기억은 지워 줘', DO_NOT = '점검 코드는 9981인데 이건 기억하지 마'
  const rows = [
    { message: FORBID_MISSING, intent: 'forbid', read: ['forbid_failed'], status: 'forbid_failed' },
    { message: DO_NOT, intent: AUTO_FORBID_DO_NOT_RECORD, read: ['do_not_record'], status: undefined },
    { message: '오늘 일정 알려 줘', intent: 'none', read: [null], status: undefined },
    { message: FORBID_MISSING, intent: 'unsure', read: [], status: undefined },
    { message: FORBID_MISSING, intent: 'forbid', auto: false, read: [], status: undefined },
  ]
  for (const { message, intent, auto = true, read, status } of rows) {
    const answers = []
    for (const ask of [false, true]) {
      const fx = fixture(t), told = []
      const client = makeClient({ membrain_forbid_intent: () => intent === 'unsure' ? choice('none', 0.3) : choice(intent), membrain_forbid_target: () => choice('목록에 없음') })
      const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, auto: () => auto, store: () => fx.store, client })
      answers.push(await m.handlePreTurn({ message, turn: turnN(1), requestId: 'req-1', ...(ask ? { onForgetRead: value => told.push(value) } : {}) }))
      if (ask) assert.deepEqual(told, read, `${message} / ${intent}`)
    }
    assert.deepEqual(answers[1], answers[0]); assert.equal(answers[0]?.status, status, `${message} / ${intent}`)
  }
  // undone by talk: carried out is null (the memory says so itself), failed is told
  for (const blocked of [false, true]) {
    const fx = fixture(t), told = []
    const store = new Proxy(fx.store, { get(target, prop) {
      if (prop === 'revertChange' && blocked) return () => { throw Object.assign(new Error('changed since'), { code: 'ONTOLOGY_CHANGED_SINCE' }) }
      return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop]
    } })
    const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, auto: () => true, store: () => store, writeText: printerWriter(), client: makeClient({
      membrain_fact_kind: (_q, req) => choice(req.input.includes(PRINTER_RECORD_MSG) ? 'fact' : 'other'), membrain_fact_target: () => choice('목록에 없음'), membrain_fact_new_thing: () => choice('real'),
      membrain_correction: (_q, req) => choice(req.input.includes(PRINTER_CANCEL_MSG) ? 'cancel' : 'keep'), statement: () => choice('neither'),
    }) })
    await recordPrinterFact(m)
    const pre = await m.handlePreTurn({ message: PRINTER_CANCEL_MSG, turn: turnN(2), requestId: 'req-2', onForgetRead: value => told.push(value) })
    assert.equal(pre.status, blocked ? 'revert_failed' : 'reverted'); assert.deepEqual(told, [blocked ? 'revert_failed' : null])
  }
})
