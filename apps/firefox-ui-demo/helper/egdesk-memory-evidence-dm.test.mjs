import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import {
  MEMORY_EVIDENCE_FOLLOWUP_OPTIONS,
  MEMORY_EVIDENCE_FOLLOWUP_QUESTION,
  MemoryEvidenceStore,
  askMemoryEvidenceFollowup,
  memoryEvidenceFollowupInput,
} from './egdesk-memory-evidence.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'

const OWNER = 'codex:synthetic:followup-qa'
const AGENT = 'sol'
const DM = 'dm-followup'
const profiles = {
  runProfile: (profileId, revision) => ({
    binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` },
    developerInstructions: `You are ${profileId}`,
    toolCeiling: null,
    model: null,
  }),
}

function choiceAnswer(choice, confidence = 0.94, runnerUp = 0.06) {
  const other = choice === 'none' ? 'prior_answer_evidence' : 'none'
  return {
    answers: {
      memory_evidence_followup: {
        type: 'choice',
        choice,
        confidence,
        probabilities: [
          { value: choice, probability: confidence },
          { value: other, probability: runnerUp },
        ],
      },
    },
    usage: { inputTokens: 42 },
  }
}

test('MEMORY_EVIDENCE_FOLLOWUP_OPTIONS places none first as safe default and builds one choice question', async () => {
  assert.deepEqual(
    MEMORY_EVIDENCE_FOLLOWUP_OPTIONS.map(o => o.value),
    ['none', 'prior_answer_evidence'],
  )
  assert.ok(MEMORY_EVIDENCE_FOLLOWUP_QUESTION.includes('prior_answer_evidence'))
  assert.ok(MEMORY_EVIDENCE_FOLLOWUP_QUESTION.includes('none'))

  const seen = []
  const controller = new AbortController()
  const client = {
    async decide(request) {
      seen.push(request)
      return choiceAnswer('prior_answer_evidence', 0.96, 0.04)
    },
  }
  const out = await askMemoryEvidenceFollowup({
    message: '  그 숫자 어디서 나왔어?  ',
    client,
    timeoutMs: 900,
    signal: controller.signal,
  })
  assert.equal(out.status, 'prior_answer_evidence')
  assert.equal(out.receipt?.useCase, 'memory_evidence.followup')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].input, memoryEvidenceFollowupInput('그 숫자 어디서 나왔어?'))
  assert.equal(seen[0].timeoutMs, 900)
  assert.equal(seen[0].signal, controller.signal)
  assert.equal(seen[0].questions.length, 1)
  assert.equal(seen[0].questions[0].type, 'choice')
  assert.equal(seen[0].questions[0].name, 'memory_evidence_followup')
  assert.deepEqual(seen[0].questions[0].choices.map(c => c.value), ['none', 'prior_answer_evidence'])
})

test('askMemoryEvidenceFollowup handles none, uncertain, unconfigured, aborted, failed, and invalid inputs safely', async () => {
  assert.deepEqual(await askMemoryEvidenceFollowup({ message: '왜?', client: null }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await askMemoryEvidenceFollowup({ message: '왜?', client: {} }), { status: 'fallback', reason: 'not_configured' })

  let calls = 0
  const countingClient = {
    async decide() {
      calls++
      return choiceAnswer('none', 0.95, 0.05)
    },
  }
  const aborted = new AbortController()
  aborted.abort()
  assert.deepEqual(
    await askMemoryEvidenceFollowup({ message: '왜?', client: countingClient, signal: aborted.signal }),
    { status: 'fallback', reason: 'aborted' },
  )
  assert.deepEqual(await askMemoryEvidenceFollowup({ message: '   ', client: countingClient }), { status: 'none', reason: 'invalid_input' })
  assert.deepEqual(await askMemoryEvidenceFollowup({ message: 'x'.repeat(4001), client: countingClient }), { status: 'none', reason: 'invalid_input' })
  assert.equal(calls, 0)

  const noneOut = await askMemoryEvidenceFollowup({ message: '점심 뭐 먹을까?', client: countingClient })
  assert.equal(noneOut.status, 'none')
  assert.equal(noneOut.receipt?.value, 'none')

  const lowConf = await askMemoryEvidenceFollowup({
    message: '왜?',
    client: { async decide() { return choiceAnswer('prior_answer_evidence', 0.6, 0.4) } },
  })
  assert.equal(lowConf.status, 'uncertain')

  const smallMargin = await askMemoryEvidenceFollowup({
    message: '왜?',
    client: { async decide() { return choiceAnswer('prior_answer_evidence', 0.8, 0.7) } },
  })
  assert.equal(smallMargin.status, 'uncertain')

  const unreachable = await askMemoryEvidenceFollowup({
    message: '왜?',
    client: { async decide() { throw new Error('provider down') } },
  })
  assert.deepEqual(unreachable, { status: 'fallback', reason: 'unreachable' })
})

async function createRuntimeHarness(t, { followupAnswer } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-memev-dm-'))
  await chmod(dir, 0o700)
  const state = {
    dir,
    clock: 1_000_000,
    requestN: 0,
    threads: 0,
    turnN: 0,
    convId: null,
    turns: [],
    followupRequests: [],
    allRequests: [],
    followupAnswer: followupAnswer ?? (() => choiceAnswer('none', 0.95, 0.05)),
    clientEnabled: true,
    decisionMode: 'on',
    pendingTurn: null,
  }
  const captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => state.clock })
  const evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures, now: () => state.clock })
  const store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-followup' })
  const decisionClient = {
    model: 'synthetic-decision',
    async decide(request) {
      state.allRequests.push(request)
      if (request.questions?.some(q => q.name === 'memory_evidence_followup')) {
        state.followupRequests.push(request)
        return state.followupAnswer(request)
      }
      const answers = {}
      for (const q of request.questions) {
        if (q.type === 'choice') {
          const val = q.name === 'time_intent' ? 'present' : 'answer'
          answers[q.name] = { type: 'choice', choice: val, confidence: 0.95, probabilities: [{ value: val, probability: 0.95 }] }
        } else {
          answers[q.name] = { type: 'predicate', probability: 0.02 }
        }
      }
      return { answers, model: 'synthetic-decision', usage: { inputTokens: 10 }, latencyMs: 1 }
    },
  }
  const chat = new CodexChatRuntime({
    now: () => state.clock,
    store,
    requireStore: true,
    getOwnerKey: () => OWNER,
    profiles,
    resolveProjectWorkspace: async () => null,
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `thread-${++state.threads}` }, cwd: '/work', model: 'synthetic' }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
      const id = `turn-${++state.turnN}`
      const packet = params.additionalContext?.egdesk_decision_context?.value || ''
      state.turns.push({ params, packet })
      const timing = { threadId: params.threadId, turnId: id }
      state.pendingTurn = new Promise(resolve => {
        setImmediate(async () => {
          try {
            const n = (m, p) => chat.handleNotification({ method: m, params: p })
            await n('item/started', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
            await n('item/completed', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: packet ? '근거 포함 답변' : '일반 답변' } })
            await n('turn/completed', { threadId: params.threadId, turn: { id, status: 'completed', items: [] } })
          } finally {
            resolve()
          }
        })
      })
      return { turn: { id, status: 'inProgress', items: [] } }
    },
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    verifyFile: async () => null,
    decisionContext: {
      mode: () => state.decisionMode,
      settingsGeneration: () => 0,
      configured: () => true,
      budgetMs: 5000,
      memoryEvidence: evidence,
      get client() {
        return state.clientEnabled ? decisionClient : null
      },
      collect: async ({ body, context, memoryEvidenceFor, speech }) => (
        await collectDecisionCandidates({
          body,
          clientThreadId: context.clientThreadId,
          excludeMessageId: context.localMessageId,
          chatStore: store,
          memoryEvidenceFor,
          speech,
        })
      ).candidates,
    },
  })
  chat.setConnection(true)

  const scope = { ownerKey: OWNER, agentId: AGENT, clientThreadId: DM }
  const bindRow = async ({ label, terms, qty }) => {
    const cap = async (name, lines) => {
      const m = await captures.capture(OWNER, DM, {
        id: `${name}-${qty}`,
        kind: 'browser',
        label: name,
        sourceRef: { viewId: 'v', resourceId: `${name}-${qty}`, url: `https://example.invalid/${name}-${qty}` },
        capturedAt: 10,
        captureScope: { type: 'dom-range', locator: '#x' },
        content: { mime: 'text/plain', text: lines.join('\n'), truncated: false },
      })
      return { sourceId: m.sourceId, revision: m.revision, startLine: 2, endLine: 2 }
    }
    const ledger = await cap('ledger.jsonl', ['header', `LEDGER item=A qty=${qty} at=09:00`])
    const count = await cap('count.jsonl', ['header', `COUNT item=A qty=${qty} at=09:00`])
    return evidence.bind(scope, {
      discovery: { label, terms },
      ledger,
      sources: [{ ...count, relation: 'counted' }],
    })
  }

  const assistantCount = () => {
    try { return store.listMessages(DM).messages.filter(m => m.role === 'assistant').length }
    catch { return 0 }
  }
  const ask = async message => {
    const before = state.turns.length
    const prevAssistant = assistantCount()
    state.pendingTurn = null
    const res = await chat.send({
      message,
      clientThreadId: DM,
      requestId: `req-${++state.requestN}`,
      ...(state.convId ? { conversationId: state.convId } : {}),
      profileId: AGENT,
      replyDestination: 'direct',
    })
    state.convId ||= res.conversationId
    if (state.pendingTurn) await state.pendingTurn
    for (let i = 0; i < 400 && !(state.turns.length > before && assistantCount() > prevAssistant); i++) {
      await new Promise(r => setImmediate(r))
    }
    await new Promise(r => setImmediate(r))
    return state.turns.at(-1)
  }

  t.after(async () => {
    try { store.close() } catch {}
    try { evidence.close() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  return { state, chat, store, evidence, scope, bindRow, ask }
}

test('integration: prior answer evidence + model accepts prior_answer_evidence returns prior evidence (any language, no regex)', async t => {
  const h = await createRuntimeHarness(t, {
    followupAnswer: () => choiceAnswer('prior_answer_evidence', 0.96, 0.04),
  })
  await h.bindRow({ label: 'A창고 재고', terms: ['재고', '몇 개'], qty: 42 })

  // Turn 1: no prior answer -> 0 followup model calls; store.find matches discovery term '재고'
  const t1 = await h.ask('지금 재고 알려줘')
  assert.match(t1.packet, /COUNT item=A qty=42/)
  assert.equal(h.state.followupRequests.length, 0, 'no prior answer -> 0 followup model calls')

  // Turn 2: English follow-up with no discovery terms -> prior answer has evidence, model accepts prior_answer_evidence
  const t2 = await h.ask('What is the basis for that?')
  assert.match(t2.packet, /COUNT item=A qty=42/)
  assert.equal(h.state.followupRequests.length, 1)
  assert.equal(h.state.followupRequests[0].input, 'Message:\nWhat is the basis for that?')
  assert.doesNotMatch(JSON.stringify(h.state.followupRequests[0]), /A창고 재고|memrow:|COUNT item=A/)
})

test('integration: prior answer evidence + model returns none or uncertain or error falls back to store.find without regex', async t => {
  const h = await createRuntimeHarness(t)
  await h.bindRow({ label: 'A창고 재고', terms: ['재고'], qty: 30 })
  await h.bindRow({ label: 'B창고 출고', terms: ['출고'], qty: 77 })

  // Turn 1: binds A창고 재고 (qty=30) to turn 1
  const t1 = await h.ask('재고 알려줘')
  assert.match(t1.packet, /qty=30/)
  assert.equal(h.state.followupRequests.length, 0)

  // Turn 2: model returns 'none' -> falls back to store.find, which matches B창고 출고 (qty=77)
  h.state.followupAnswer = () => choiceAnswer('none', 0.95, 0.05)
  const t2 = await h.ask('출고 내역 알려줘')
  assert.equal(h.state.followupRequests.length, 1)
  assert.match(t2.packet, /qty=77/)
  assert.doesNotMatch(t2.packet, /qty=30/)

  // Turn 3: model returns uncertain even for '왜?' -> no regex fallback, falls back to store.find -> no pinned evidence
  h.state.followupAnswer = () => choiceAnswer('prior_answer_evidence', 0.55, 0.45)
  const t3 = await h.ask('왜?')
  assert.equal(h.state.followupRequests.length, 2)
  assert.doesNotMatch(t3.packet, /qty=77|qty=30/)

  // Turn 4: prior turn (t3) had NO memory evidence -> 0 followup model calls
  const before = h.state.followupRequests.length
  const t4 = await h.ask('재고 다시 알려줘')
  assert.equal(h.state.followupRequests.length, before, 'prior turn had no memory evidence -> 0 followup calls')
  assert.match(t4.packet, /qty=30/)

  // Turn 5: model throws on '왜?' -> safe fallback to store.find -> no pinned evidence (0 regex fallback)
  h.state.followupAnswer = () => { throw new Error('decision service unavailable') }
  const t5 = await h.ask('왜?')
  assert.equal(h.state.followupRequests.length, before + 1)
  assert.doesNotMatch(t5.packet, /qty=30|qty=77/)
})

test('integration: directEvidenceReader.discover falls back to store.find when client is missing and skips model when prior evidence is absent', async t => {
  const h = await createRuntimeHarness(t)
  await h.bindRow({ label: 'A창고 재고', terms: ['재고'], qty: 55 })

  const t1 = await h.ask('재고 확인해 줘')
  assert.match(t1.packet, /qty=55/)

  // Unconfigured client (!client) with prior evidence: safely falls back to store.find without throwing
  h.state.clientEnabled = false
  const reader = h.chat.directEvidenceReader(
    {},
    {
      stateless: false,
      channelKind: 'direct',
      localConversationId: h.store.getConversation(DM).localConversationId,
      clientThreadId: DM,
      localMessageId: null,
      localRunId: 'synthetic-next-run',
      engine: { id: 'codex' },
      route: { engineProfileId: null },
      profileRun: { binding: { profileId: AGENT } },
      ownerHash: createHash('sha256').update(OWNER).digest('hex'),
    },
    new AbortController().signal,
  )
  assert.ok(reader, 'directEvidenceReader returned reader for verified DM')
  assert.equal(await reader.prepareDiscover('재고는?'), null)
  const fallbackMatch = reader.discover('재고는?')
  assert.ok(fallbackMatch, 'falls back to store.find when client is null')
  assert.equal(await reader.prepareDiscover('왜?'), null)
  assert.equal(reader.discover('왜?'), null, 'no regex fallback when client is null')
  assert.equal(h.state.followupRequests.length, 0)
})

test('static verification: codex-chat-runtime.mjs has zero Korean followup regex and askMemoryEvidenceFollowup has zero regex/keyword lists', async () => {
  const runtimeSrc = await readFile(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(runtimeSrc, /const\s+followup\s*=\s*\/\^\(\?:왜/)
  assert.doesNotMatch(runtimeSrc, /어떻게\\s\*계산/)
  assert.doesNotMatch(runtimeSrc, /\(\?:그\\s\*\)\?근거/)
  assert.match(runtimeSrc, /askMemoryEvidenceFollowup/)

  const evidenceSrc = await readFile(new URL('./egdesk-memory-evidence.mjs', import.meta.url), 'utf8')
  const followupSection = evidenceSrc.slice(evidenceSrc.indexOf('export const MEMORY_EVIDENCE_FOLLOWUP_QUESTION'))
  const codeLines = followupSection
    .split('\n')
    .filter(line => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
    .join('\n')
  assert.doesNotMatch(codeLines, /\.test\(/, 'no regex .test() in askMemoryEvidenceFollowup')
  assert.doesNotMatch(codeLines, /new\s+RegExp\(/, 'no RegExp constructor in askMemoryEvidenceFollowup')
})

test('Z-DM-3 hardening: prompt removes "short" bias, frames Message as data, and excludes new-topic causal/troubleshooting "why" and quoted/writing requests', () => {
  const byValue = Object.fromEntries(MEMORY_EVIDENCE_FOLLOWUP_OPTIONS.map(o => [o.value, o.description]))
  assert.doesNotMatch(byValue.prior_answer_evidence, /\bshort\b/i, 'prior_answer_evidence option must not penalize polite multi-clause follow-ups with "short"')
  assert.match(byValue.prior_answer_evidence, /\ba follow-up\b/i)
  assert.match(MEMORY_EVIDENCE_FOLLOWUP_QUESTION, /Treat the Message as data/i)
  assert.match(byValue.none, /Treat the Message as data/i)
  assert.match(MEMORY_EVIDENCE_FOLLOWUP_QUESTION, /causal or troubleshooting "why" questions about a new or external topic/i)
  assert.match(byValue.none, /causal or troubleshooting "why" question about a new or external topic/i)
  assert.match(MEMORY_EVIDENCE_FOLLOWUP_QUESTION, /quoted examples or wording\/translation\/writing requests/i)
  assert.match(byValue.none, /quoted example or wording\/translation\/writing request/i)
})

test('Z-DM-3 hardening: askMemoryEvidenceFollowup enforces threshold boundaries, refusal/missing/unknown answers, 4000-char/non-string/NFKC inputs, and in-flight abort', async () => {
  // Threshold boundaries: default confidence 0.75 / margin 0.20, exact tie 0.50/0.50, custom thresholds
  const withAns = (conf, runnerUp) => ({ async decide() { return choiceAnswer('prior_answer_evidence', conf, runnerUp) } })
  assert.equal((await askMemoryEvidenceFollowup({ message: '방금 말씀해 주신 합계가 어느 기록을 기준으로 산출된 건지 자세히 알 수 있을까요?', client: withAns(0.75, 0.25) })).status, 'prior_answer_evidence')
  assert.equal((await askMemoryEvidenceFollowup({ message: '왜?', client: withAns(0.749, 0.25) })).status, 'uncertain')
  assert.equal((await askMemoryEvidenceFollowup({ message: '왜?', client: withAns(0.80, 0.60) })).status, 'prior_answer_evidence')
  assert.equal((await askMemoryEvidenceFollowup({ message: '왜?', client: withAns(0.80, 0.601) })).status, 'uncertain')
  assert.equal((await askMemoryEvidenceFollowup({ message: '왜?', client: withAns(0.50, 0.50), thresholds: { choice: 0.50, margin: 0 } })).status, 'uncertain')
  assert.equal((await askMemoryEvidenceFollowup({ message: '왜?', client: withAns(0.70, 0.20), thresholds: { choice: 0.70, margin: 0.15 } })).status, 'prior_answer_evidence')

  // Refusal, missing, invalid answer shapes -> uncertain; unknown accepted value -> none
  for (const answers of [
    { memory_evidence_followup: { type: 'refusal' } },
    {},
    null,
    { memory_evidence_followup: { type: 'predicate', probability: 0.99 } },
  ]) {
    const out = await askMemoryEvidenceFollowup({ message: '왜?', client: { async decide() { return { answers } } } })
    assert.equal(out.status, 'uncertain')
  }
  const unknownVal = await askMemoryEvidenceFollowup({
    message: '왜?',
    client: {
      async decide() {
        return {
          answers: {
            memory_evidence_followup: {
              type: 'choice',
              choice: 'unexpected_value',
              confidence: 0.99,
              probabilities: [{ value: 'unexpected_value', probability: 0.99 }, { value: 'none', probability: 0.01 }],
            },
          },
        }
      },
    },
  })
  assert.equal(unknownVal.status, 'none')

  // Exact 4000 chars allowed vs 4001 rejected; non-string rejected with 0 calls; NFKC normalized
  const sentInputs = []
  const recordClient = {
    async decide(req) {
      sentInputs.push(req.input)
      return choiceAnswer('none', 0.95, 0.05)
    },
  }
  for (const bad of [null, undefined, 123, {}]) {
    assert.deepEqual(await askMemoryEvidenceFollowup({ message: bad, client: recordClient }), { status: 'none', reason: 'invalid_input' })
  }
  assert.equal(sentInputs.length, 0)
  assert.deepEqual(await askMemoryEvidenceFollowup({ message: 'a'.repeat(4001), client: recordClient }), { status: 'none', reason: 'invalid_input' })
  assert.equal(sentInputs.length, 0)
  assert.equal((await askMemoryEvidenceFollowup({ message: 'a'.repeat(4000), client: recordClient })).status, 'none')
  assert.equal(sentInputs.length, 1)
  assert.equal((await askMemoryEvidenceFollowup({ message: '　Ｗｈｙ？　', client: recordClient })).status, 'none')
  assert.equal(sentInputs[1], 'Message:\nWhy?')

  // In-flight abort returns aborted fallback rather than unreachable
  const ac = new AbortController()
  const abortingClient = {
    async decide() {
      ac.abort()
      throw new Error('aborted during request')
    },
  }
  assert.deepEqual(
    await askMemoryEvidenceFollowup({ message: '왜?', client: abortingClient, signal: ac.signal }),
    { status: 'fallback', reason: 'aborted' },
  )
})

test('Z-DM-3 hardening integration: mode off/advisory, expired deadline (remainingMs <= 0), and explicit selectedSources make zero followup calls', async t => {
  const h = await createRuntimeHarness(t, {
    followupAnswer: () => choiceAnswer('prior_answer_evidence', 0.96, 0.04),
  })
  await h.bindRow({ label: 'A창고 재고', terms: ['재고'], qty: 66 })
  const t1 = await h.ask('재고 알려줘')
  assert.match(t1.packet, /qty=66/)
  assert.equal(h.state.followupRequests.length, 0)

  const makeContext = () => ({
    stateless: false,
    channelKind: 'direct',
    localConversationId: h.store.getConversation(DM).localConversationId,
    clientThreadId: DM,
    localMessageId: null,
    localRunId: 'synthetic-offpath-run',
    engine: { id: 'codex' },
    route: { engineProfileId: null },
    profileRun: { binding: { profileId: AGENT } },
    ownerHash: createHash('sha256').update(OWNER).digest('hex'),
  })

  // mode off / advisory -> 0 followup requests
  for (const mode of ['off', 'advisory']) {
    h.state.decisionMode = mode
    const reader = h.chat.directEvidenceReader({}, makeContext(), new AbortController().signal)
    assert.equal(await reader.prepareDiscover('왜?'), null)
  }
  h.state.decisionMode = 'on'

  // Expired deadline (remainingMs <= 0) -> 0 followup requests
  const expiredReader = h.chat.directEvidenceReader({}, makeContext(), new AbortController().signal, { deadline: performance.now() - 10 })
  assert.equal(await expiredReader.prepareDiscover('왜?'), null)

  // Explicit selectedSources present -> 0 followup requests
  const selectedReader = h.chat.directEvidenceReader({ selectedSources: ['src-1'] }, makeContext(), new AbortController().signal)
  assert.equal(await selectedReader.prepareDiscover('왜?'), null)

  assert.equal(h.state.followupRequests.length, 0)
})
