import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MEMORY_SHOW_QUESTION, MEMORY_SHOW_TALK_TEXT, SHOW_MAX_CONCEPTS, askMemoryShow, createMemoryShowTalk, memoryShowConcepts } from './egdesk-memory-show-talk.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { memoryShowEnabled, memoryShowRequest, createMemoryShowTalkController } from '../overlay/resources/EGDeskMemoryShowTalk.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { talkRequestsNote, TALK_NOTE_MEMSHOW, TALK_NOTE_HEAD, TALK_NOTE_TAIL, TALK_NOTE_SHOW } from './egdesk-talk-note.mjs'

// Flag EGDESK_MEMORY_SHOW_BY_TALK. Fake decision client, no real model; made-up graph.
const GRAPH = {
  nodes: [
    { id: 'company-server', label: '회사 서버', type: 'concept' },
    { id: 'tau-gears', label: 'Tau Gears', type: 'concept' },
    { id: 'f1', label: 'RAM', type: 'fact', about: 'company-server', value: '64GB 비밀값' },
    { id: 'n1', label: '메모', type: 'agent_note' },
    { id: 'company-server@present', label: '회사 서버 현재', type: 'concept', snapshotId: 'company-server@present' },
    { id: 'hidden', label: '자리 없음', type: 'concept' },
    { id: 'agent-rec', label: '배송 · Hana 전용', type: 'concept', scope: { agentProfileId: 'hana', agentLabel: 'Hana' } },
  ],
  occurrences: [{ refId: 'a', conceptId: 'company-server' }, { refId: 'b', conceptId: 'tau-gears' }, { refId: 'c', conceptId: 'agent-rec' }, { refId: 'd', conceptId: 'company-server', snapshotId: 'company-server@present' }],
}
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (answer, calls = []) => ({ decide: async req => { calls.push(req); return { answers: { memory_show_pick: choice(...(Array.isArray(answer) ? answer : [answer])) } } } })
const ask = (over = {}) => askMemoryShow({ message: '회사 서버 메모리 기억 보여줘', graph: GRAPH, client: fake('concept_1'), ...over })

test('question shape: one question, concept names by number (facts first, no snapshot, note, fact or unplaced node), message; no id or fact text', async () => {
  assert.deepEqual(memoryShowConcepts(GRAPH).map(c => c.id), ['company-server', 'tau-gears', 'agent-rec'])
  const calls = []
  const r = await ask({ client: fake('concept_2', calls) })
  assert.deepEqual([r.status, r.conceptId], ['show', 'tau-gears'])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['memory_show_pick'])
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['concept_1', 'concept_2', 'concept_3', 'none'])
  assert.equal(calls[0].input, 'Concepts:\n1. 회사 서버\n2. Tau Gears\n3. 배송 · Hana 전용\n\nMessage:\n회사 서버 메모리 기억 보여줘')
  const sent = JSON.stringify(calls[0])
  for (const hidden of ['company-server', 'tau-gears', '64GB 비밀값', 'hana']) assert.equal(sent.includes(hidden), false, `${hidden} stays on the device`)
})

test('at most 40 concepts, 80 characters each, ids once; a graph without occurrences lists every concept', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, label: `이름 ${i} ${'가'.repeat(100)}`, type: 'concept' }))
  const out = memoryShowConcepts({ nodes: [...nodes, nodes[0]] })
  assert.equal(out.length, SHOW_MAX_CONCEPTS); assert.equal(out[0].title.length, 80)
  assert.deepEqual(memoryShowConcepts(null), []); assert.deepEqual(memoryShowConcepts({ nodes: [{ id: '', label: 'x' }, { id: 'a', label: '  ' }] }), [])
  // a concept that has a fact comes before one that has none, even later in store order
  const first = memoryShowConcepts({ nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'f', type: 'fact', about: 'b', label: 'x' }] })
  assert.deepEqual(first.map(c => c.id), ['b', 'a'])
})

test('show / none / unsure / unlisted / failed: only a sure, listed pick shows; nothing to pick from asks nothing', async () => {
  assert.equal((await ask()).conceptId, 'company-server')
  for (const answer of ['none', 'concept_9']) { const r = await ask({ client: fake(answer) }); assert.equal(r.status, 'none', answer); assert.equal(r.conceptId, undefined) }
  const unsure = await ask({ client: fake(['concept_1', 0.5]) })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.conceptId, undefined)
  assert.equal((await ask({ client: { decide: async () => { throw new Error('down') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  const calls = []
  assert.equal((await ask({ graph: { nodes: [] }, client: fake('concept_1', calls) })).status, 'none'); assert.equal(calls.length, 0)
  assert.equal((await ask({ message: '  ', client: fake('concept_1', calls) })).status, 'none'); assert.equal(calls.length, 0)
})

test('once per turn; off asks nothing; the graph is read per request; a failing graph read or log changes nothing; no receipt sentence', async () => {
  const calls = [], rows = []
  const body = { message: '회사 서버 메모리 기억 보여줘', clientThreadId: 'room-1', turn: { runId: 'run-1', answerId: 'a-1' } }
  const off = createMemoryShowTalk({ enabled: () => false, client: fake('concept_1', calls), graph: async () => GRAPH })
  assert.deepEqual(await off.intent(body), { status: 'none', reason: 'off' }); assert.equal(calls.length, 0)
  const on = createMemoryShowTalk({ enabled: () => true, client: fake('concept_1', calls), graph: async () => GRAPH, log: r => rows.push(r) })
  assert.deepEqual(await on.intent(body), { status: 'show', conceptId: 'company-server', apply: true })
  assert.deepEqual(await on.intent(body), { status: 'show', conceptId: 'company-server', apply: false })
  assert.equal(calls.length, 1); assert.equal(rows.length, 1); assert.equal(rows[0].useCase, 'chat.memory_show')
  assert.equal((await on.intent({ ...body, turn: { runId: 'run-2' }, clientThreadId: '' })).status, 'none')
  assert.deepEqual(await createMemoryShowTalk({ enabled: () => true, client: fake('none'), graph: async () => GRAPH }).intent(body), { status: 'none' })
  const nograph = createMemoryShowTalk({ enabled: () => true, client: fake('concept_1', calls), graph: async () => { throw new Error('store') } })
  assert.deepEqual(await nograph.intent({ ...body, turn: { runId: 'run-3' } }), { status: 'none' }); assert.equal(calls.length, 1)
  const thrower = createMemoryShowTalk({ enabled: () => true, client: fake('concept_1'), graph: async () => GRAPH, log: () => { throw new Error('boom') } })
  assert.equal((await thrower.intent(body)).status, 'show')
  assert.equal(MEMORY_SHOW_TALK_TEXT.receipt, null)
  assert.match(readFileSync(new URL('./egdesk-memory-show-talk.mjs', import.meta.url), 'utf8'), /typeof log === 'function'\) \{ try \{ log\(receipt\) \} catch \{ \/\* log only \*\/ \} \}/)
})

test('screen module: capability, request is the message only (DM, finished run), controller applies a fresh answer only', async () => {
  assert.equal(memoryShowEnabled({ capabilities: { memoryShowByTalk: true } }), true); assert.equal(memoryShowEnabled({ capabilities: {} }), false)
  const thread = { messages: [{ role: 'user', text: '서버 기록 보여줘' }, { role: 'assistant', text: 'x' }] }
  const run = { status: 'completed', runId: 'r1', answerId: 'a1', conversationId: 'c1' }
  assert.deepEqual(memoryShowRequest({ run, thread, dm: true, clientThreadId: 'room' }), { message: '서버 기록 보여줘', clientThreadId: 'room', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  for (const bad of [{ run: { ...run, status: 'inProgress' } }, { dm: false }, { clientThreadId: '' }, { thread: { messages: [] } }]) assert.equal(memoryShowRequest({ run, thread, dm: true, clientThreadId: 'room', ...bad }), null)
  const applied = [], fetched = []
  const doFetch = async (url, init) => { fetched.push([url, init?.body]); return url.startsWith('chrome:') ? { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) } : { ok: true, json: async () => ({ status: 'show', conceptId: 'company-server', apply: applied.length === 0 }) } }
  const c = createMemoryShowTalkController({ fetch: doFetch, apply: x => applied.push(x) })
  assert.equal(c.due('room/r1'), false) // never watched: never due
  c.watch('room/r1'); assert.equal(c.due('room/r1'), true)
  await c.ensure('room/r1', memoryShowRequest({ run, thread, dm: true, clientThreadId: 'room' }))
  assert.deepEqual(applied, [{ conceptId: 'company-server' }]); assert.equal(c.due('room/r1'), false)
  assert.equal(fetched.filter(([url]) => url.endsWith('/ontology/memory-show-intent')).length, 1)
  assert.equal(JSON.parse(fetched.at(-1)[1]).message, '서버 기록 보여줘'); assert.equal('boards' in JSON.parse(fetched.at(-1)[1]), false)
  const failing = createMemoryShowTalkController({ fetch: async () => { throw new Error('down') }, apply: x => applied.push(x) })
  failing.watch('k'); await failing.ensure('k', { message: 'm' }); assert.equal(applied.length, 1)
})

test('egress registration: the closed facts are the message and concept names only; the note line and engine check list it', () => {
  const entry = EGRESS_SITES['egdesk-memory-show-talk.mjs']
  assert.ok(Array.isArray(entry) && entry.length === 2)
  assert.match(entry[0], /run_text/); assert.match(entry[1], /concept_names/); assert.match(entry[1], /never a fact/)
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMORY_SHOW_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_MEMSHOW, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMORY_SHOW_BY_TALK: 'on' }, boardRoom: true }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMORY_SHOW_BY_TALK: 'on' }, usable: false }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMORY_SHOW_BY_TALK: 'on', EGDESK_SHOW_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SHOW, TALK_NOTE_MEMSHOW, TALK_NOTE_TAIL].join('\n'))
  assert.doesNotMatch(TALK_NOTE_MEMSHOW, /will|done|\u2014/)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_MEMORY_SHOW_BY_TALK', \/\/ round p/)
})

test('wiring (static): flag read by the bridge, capability only while decisions are usable, route absent without the flag, log option passed', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.ok(bridge.includes("process.env.EGDESK_MEMORY_SHOW_BY_TALK === 'on'"))
  assert.ok(bridge.includes('...(memoryShowTalk && decisionUsable() ? { memoryShowByTalk: true } : {}),'))
  assert.ok(bridge.includes('createMemoryShowTalk({ ...qaTalkOpt, enabled: () => memoryShowOn() && decisionUsable(),'))
  const http = readFileSync(new URL('./egdesk-ontology-http.mjs', import.meta.url), 'utf8')
  assert.ok(http.includes("} else if (memoryShowTalk && req.method === 'POST' && url.pathname === '/ontology/memory-show-intent' && !url.search) {"))
})

test('Z-BB-MS-tune: question and choice descriptions explicitly exclude Desk flow-diagram/timeline layout (bidirectional mutual exclusion with memory-flow) while keeping model-only routing', async () => {
  const answerNoneAt = MEMORY_SHOW_QUESTION.indexOf('Answer none when')
  assert.ok(answerNoneAt >= 0, 'Answer none when clause present')
  const answerNoneClause = MEMORY_SHOW_QUESTION.slice(answerNoneAt)
  for (const exclusion of [
    'arranging or laying out a remembered thing on the Desk as a visual flow diagram or timeline',
    'a plain question that only wants an answer in words',
    'a request to remember, change or forget something',
    'showing a card or a Board',
  ]) {
    assert.ok(answerNoneClause.includes(exclusion), `MEMORY_SHOW_QUESTION Answer none clause excludes: ${exclusion}`)
  }

  // Bidirectional symmetry with sibling memory-flow route
  const flowSource = readFileSync(new URL('./egdesk-memory-flow-talk.mjs', import.meta.url), 'utf8')
  assert.ok(flowSource.includes('Just opening the memory map'), 'memory-flow excludes opening the memory map')

  const flowCalls = []
  const flowRes = await askMemoryShow({
    message: '회사 서버 기억을 흐름도로 정리해서 보여줘',
    graph: GRAPH,
    client: fake('none', flowCalls),
  })
  assert.equal(flowRes.status, 'none')
  assert.equal(flowRes.conceptId, undefined)
  assert.equal(flowCalls.length, 1, 'decision model is still asked directly with no keyword/regex short-circuit')
  const sentQuestion = flowCalls[0].questions[0]
  assert.equal(sentQuestion.instructions, MEMORY_SHOW_QUESTION)
  const conceptChoice = sentQuestion.choices.find(c => c.value === 'concept_1')
  const noneChoice = sentQuestion.choices.find(c => c.value === 'none')
  assert.ok(conceptChoice?.description.includes('not to arrange or lay it out on the Desk as a visual flow diagram or timeline'))
  assert.ok(noneChoice?.description.includes('arranging or laying out a remembered thing on the Desk as a visual flow diagram or timeline') || noneChoice?.description.includes('arrange or lay out a remembered thing on the Desk as a visual flow diagram or timeline'))

  // Genuine memory-show requests keep routing cleanly through the model
  for (const msg of ['회사 서버에 대해 기억하고 있는 거 보여줘', '회사 서버 기억 지도 열어줘']) {
    const calls = []
    const res = await askMemoryShow({ message: msg, graph: GRAPH, client: fake('concept_1', calls) })
    assert.equal(res.status, 'show')
    assert.equal(res.conceptId, 'company-server')
    assert.equal(calls.length, 1)
  }
})

test('Z-TALK-REL-B: 4s foreground timeout, aborted/non-function client guards, concept_ambiguous, prompt negations, and fallback retry', async () => {
  const calls = []
  const body = { message: '회사 서버 메모리 기억 보여줘', clientThreadId: 'room-rel', turn: { runId: 'run-timeout' } }
  const talk = createMemoryShowTalk({ enabled: () => true, client: fake('concept_1', calls), graph: async () => GRAPH })
  assert.deepEqual(await talk.intent(body), { status: 'show', conceptId: 'company-server', apply: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)

  // Non-function client.decide returns not_configured
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: 42 } }), { status: 'fallback', reason: 'not_configured' })

  // Pre-aborted and mid-call aborted signal returns aborted
  const preAbort = new AbortController()
  preAbort.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ client: fake('concept_1', abortCalls), signal: preAbort.signal }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)

  const midAbort = new AbortController()
  const midClient = { decide: async () => { midAbort.abort(); throw new Error('aborted') } }
  assert.deepEqual(await ask({ client: midClient, signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // Duplicate concept title under NFKC + lowercase blocked as concept_ambiguous
  const dupGraph = {
    nodes: [
      { id: 'api-1', label: 'ＡＰＩ', type: 'concept' },
      { id: 'api-2', label: 'api', type: 'concept' },
      { id: 'srv-1', label: '회사 서버', type: 'concept' },
    ],
  }
  const ambig = await ask({ graph: dupGraph, client: fake('concept_1') })
  assert.equal(ambig.status, 'none')
  assert.equal(ambig.reason, 'concept_ambiguous')
  assert.equal(ambig.conceptId, undefined)
  assert.equal(ambig.receipt?.useCase, 'chat.memory_show')
  const distinct = await ask({ graph: dupGraph, client: fake('concept_3') })
  assert.equal(distinct.status, 'show')
  assert.equal(distinct.conceptId, 'srv-1')

  // Prompt explicitly reinforces pure negation, contrastive negation, and quoted examples
  assert.match(MEMORY_SHOW_QUESTION, /contrastive negation/i)
  assert.match(MEMORY_SHOW_QUESTION, /pure negations/i)
  assert.match(MEMORY_SHOW_QUESTION, /quoted/i)
  const noneChoice = calls[0].questions[0].choices.find(c => c.value === 'none')
  assert.match(noneChoice.description, /pure negations/i)
  assert.match(noneChoice.description, /quoted/i)

  // Transient fallback and uncertain clear seen so same turn retries; accepted none stays cached
  let attempt = 0
  const flaky = {
    decide: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('timeout')
      if (attempt === 2) return { answers: { memory_show_pick: choice('concept_1', 0.5) } }
      return { answers: { memory_show_pick: choice('concept_1', 0.95) } }
    },
  }
  const retrying = createMemoryShowTalk({ enabled: () => true, client: flaky, graph: async () => GRAPH })
  const retryBody = { ...body, turn: { runId: 'run-retry' } }
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' })
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' })
  assert.deepEqual(await retrying.intent(retryBody), { status: 'show', conceptId: 'company-server', apply: true })
  assert.equal(attempt, 3)

  const noneCalls = []
  const cachedNone = createMemoryShowTalk({ enabled: () => true, client: fake('none', noneCalls), graph: async () => GRAPH })
  const noneBody = { ...body, turn: { runId: 'run-none-cache' } }
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none' })
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none', apply: false })
  assert.equal(noneCalls.length, 1)
})
