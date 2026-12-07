import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import {
  collectDecisionCandidates,
  dmQuotedEventCandidates,
  DM_QUOTED_EVENT_FLAG,
  dmQuotedEventFlagOn,
} from './egdesk-decision-candidates.mjs'
import {
  DECISION_CONTEXT_KEY,
  QUOTED_EVENT_NO_REF,
  QUOTED_EVENT_UNKNOWN_REF,
  prepareTurnContext,
} from './egdesk-context-setup.mjs'

const ZO1_BASE_COMMIT = '4380730e1ed217af88d70af73a097f1d4735f06d'
const ZO1_CANDIDATE_COMMIT = process.env.EGDESK_ZO1_COMMIT || '4965eee0a0ca41fcd5d372bc7751f08005fd2320'
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))

const USAGE = Object.freeze({ inputTokens: 80, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 80 })
const choice = (value, confidence = 0.95, runnerUp = 0.03) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: runnerUp }],
})
const predicate = probability => ({ type: 'predicate', probability })

function decisionClientFor(answerFor) {
  const calls = []
  return {
    calls,
    client: {
      model: 'synthetic-decision',
      async decide(request) {
        calls.push(request)
        const answers = Object.create(null)
        for (const q of request.questions) answers[q.name] = answerFor(q, request)
        return { answers, model: 'synthetic-decision', usage: USAGE, latencyMs: 10 }
      },
    },
  }
}

test('High-5 fix: denied event and record titles/summaries/quotes never enter dmQuotedEventCandidates or model input', async () => {
  // Exact review repro: same DM is allowed, individual event and record mayRead are both false with distinct markers.
  const deniedEventMarker = 'SYNTH_DENIED_EVENT_TITLE_9182'
  const deniedEventQuote = 'SYNTH_DENIED_EVENT_QUOTE_9183'
  const deniedRecMarker = 'SYNTH_DENIED_RECORD_TITLE_9184'
  const deniedRecSummary = 'SYNTH_DENIED_RECORD_SUMMARY_9185'
  const childOfDeniedParent = 'SYNTH_CHILD_OF_DENIED_PARENT_9186'
  const allowedParentMarker = 'SYNTH_ALLOWED_PARENT_9187'
  const deniedChildMarker = 'SYNTH_DENIED_CHILD_9188'
  const allowedChildMarker = 'SYNTH_ALLOWED_CHILD_9189'
  const boolDeniedMarker = 'SYNTH_BOOL_FALSE_9190'
  const throwingDeniedMarker = 'SYNTH_THROW_MAYREAD_9191'

  const rawEvents = [
    {
      id: 'ev-both-denied', dmId: 'dm-alpha', title: deniedEventMarker, quote: deniedEventQuote,
      observedAt: '2026-11-10T09:00:00Z', mayRead: () => false,
    },
    {
      id: 'ev-parent-denied-child-allowed', dmId: 'dm-alpha', title: 'PARENT_DENIED_9192',
      observedAt: '2026-11-10T09:01:00Z', mayRead: () => false,
    },
    {
      id: 'ev-parent-allowed', dmId: 'dm-alpha', title: allowedParentMarker, quote: '허용된 보고',
      observedAt: '2026-11-10T09:02:00Z', mayRead: () => true,
    },
    {
      id: 'ev-bool-denied', dmId: 'dm-alpha', title: boolDeniedMarker,
      observedAt: '2026-11-10T09:03:00Z', mayRead: false,
    },
    {
      id: 'ev-throw-denied', dmId: 'dm-alpha', title: throwingDeniedMarker,
      observedAt: '2026-11-10T09:04:00Z', mayRead: () => { throw new Error('permission store failed') },
    },
  ]
  const rawRecords = [
    {
      id: 'rec-both-denied', dmId: 'dm-alpha', eventId: 'ev-both-denied', recordKind: 'execution',
      title: deniedRecMarker, summary: deniedRecSummary, at: '2026-11-10T08:50:00Z',
      mayRead: () => false, loadText: () => 'NEVER_LOAD_1',
    },
    {
      id: 'rec-child-of-denied-parent', dmId: 'dm-alpha', eventId: 'ev-parent-denied-child-allowed', recordKind: 'execution',
      title: childOfDeniedParent, summary: '자식 허용이어도 부모 거절이면 차단', at: '2026-11-10T08:51:00Z',
      mayRead: () => true, loadText: () => 'NEVER_LOAD_2',
    },
    {
      id: 'rec-denied-child', dmId: 'dm-alpha', eventId: 'ev-parent-allowed', recordKind: 'execution',
      title: deniedChildMarker, summary: '거절된 자식 기록', at: '2026-11-10T08:52:00Z',
      mayRead: () => false, loadText: () => 'NEVER_LOAD_3',
    },
    {
      id: 'rec-allowed-child', dmId: 'dm-alpha', eventId: 'ev-parent-allowed', recordKind: 'execution',
      title: allowedChildMarker, summary: '허용된 자식 기록', at: '2026-11-10T08:53:00Z',
      mayRead: () => true, loadText: () => 'ALLOWED_EXECUTION_BODY_9189',
    },
  ]

  // 1) Through dmQuotedEventCandidates + prepareTurnContext
  const collected = dmQuotedEventCandidates({ dmId: 'dm-alpha', allowed: () => true, events: rawEvents, records: rawRecords })
  assert.deepEqual(collected.events.map(e => e.id), ['ev-parent-allowed'])
  assert.deepEqual(collected.events[0].records.execution.map(r => r.id), ['rec-allowed-child'])
  const collectedJson = JSON.stringify(collected)
  for (const forbidden of [deniedEventMarker, deniedEventQuote, deniedRecMarker, deniedRecSummary, 'PARENT_DENIED_9192', childOfDeniedParent, deniedChildMarker, boolDeniedMarker, throwingDeniedMarker]) {
    assert.ok(!collectedJson.includes(forbidden), `collector must exclude denied marker ${forbidden}`)
  }

  const { client, calls } = decisionClientFor((q) => {
    if (q.name === 'answer_type') return choice('answer')
    if (q.name === 'time_intent') return choice('past')
    if (q.name === 'quoted_event_ref') return choice('E0')
    if (q.name === 'quoted_evidence_basis') return choice('execution')
    return predicate(0.95)
  })
  const out = await prepareTurnContext({
    message: '그때 실제로 실행된 기록 확인해줘',
    candidates: [],
    client,
    dmQuotedEvent: true,
    quotedEvents: collected,
  })
  assert.equal(calls.length, 1)
  const reqJson = JSON.stringify(calls[0])
  for (const forbidden of [deniedEventMarker, deniedEventQuote, deniedRecMarker, deniedRecSummary, 'PARENT_DENIED_9192', childOfDeniedParent, deniedChildMarker, boolDeniedMarker, throwingDeniedMarker]) {
    assert.ok(!reqJson.includes(forbidden), `model request must exclude denied marker ${forbidden}`)
  }
  assert.ok(reqJson.includes(allowedParentMarker))
  assert.ok(reqJson.includes(allowedChildMarker))
  assert.equal(out.quotedEvent.status, 'resolved')
  assert.match(out.extraContext[DECISION_CONTEXT_KEY], /ALLOWED_EXECUTION_BODY_9189/)

  // 2) Direct prepareTurnContext call bypassing dmQuotedEventCandidates (raw nested records) must enforce identical checks.
  const directRawQuoted = {
    dmId: 'dm-alpha',
    allowed: () => true,
    events: [
      {
        id: 'ev-direct-denied', dmId: 'dm-alpha', title: deniedEventMarker, quote: deniedEventQuote,
        observedAt: '2026-11-10T09:00:00Z', mayRead: () => false,
        records: {
          plan: [], report: [],
          execution: [{ id: 'r1', dmId: 'dm-alpha', eventId: 'ev-direct-denied', recordKind: 'execution', title: childOfDeniedParent, summary: deniedRecSummary, mayRead: () => true, loadText: () => 'NO' }],
        },
      },
      {
        id: 'ev-direct-parent-ok', dmId: 'dm-alpha', title: allowedParentMarker,
        observedAt: '2026-11-10T09:00:00Z', mayRead: () => true,
        records: {
          plan: [], report: [],
          execution: [{ id: 'r2', dmId: 'dm-alpha', eventId: 'ev-direct-parent-ok', recordKind: 'execution', title: deniedChildMarker, summary: deniedRecSummary, mayRead: () => false, loadText: () => 'NO' }],
        },
      },
    ],
  }
  const directSpy = decisionClientFor((q) => {
    if (q.name === 'answer_type') return choice('answer')
    if (q.name === 'time_intent') return choice('past')
    if (q.name === 'quoted_event_ref') return choice('E0')
    if (q.name === 'quoted_evidence_basis') return choice('execution')
    return predicate(0.95)
  })
  const directOut = await prepareTurnContext({
    message: '그때 실행됐어?',
    candidates: [],
    client: directSpy.client,
    dmQuotedEvent: true,
    quotedEvents: directRawQuoted,
  })
  const directReqJson = JSON.stringify(directSpy.calls[0])
  for (const forbidden of [deniedEventMarker, deniedEventQuote, childOfDeniedParent, deniedChildMarker, deniedRecSummary]) {
    assert.ok(!directReqJson.includes(forbidden), `direct prepareTurnContext must exclude denied marker ${forbidden}`)
  }
  assert.equal(directOut.quotedEvent.status, 'unconfirmed')
  assert.equal(directOut.quotedEvent.reason, 'no_execution_record')
})

test('High-5 fix: right-before-send check (beforeDispatch) and post-prepare mayDispatch block revoked parent/child permissions', async () => {
  let parentOk = true
  let childOk = true
  const parentTitle = 'PRE_SEND_PARENT_SECRET_7711'
  const childTitle = 'PRE_SEND_CHILD_SECRET_7722'
  const quotedEvents = dmQuotedEventCandidates({
    dmId: 'dm-alpha',
    allowed: () => true,
    events: [{ id: 'ev-live', dmId: 'dm-alpha', title: parentTitle, observedAt: '2026-11-10T09:00:00Z', mayRead: () => parentOk }],
    records: [{
      id: 'exec-live', dmId: 'dm-alpha', eventId: 'ev-live', recordKind: 'execution',
      title: childTitle, summary: 'SENSITIVE_EXEC_SUMMARY_7733', at: '2026-11-10T08:40:00Z',
      mayRead: () => childOk, loadText: () => 'EXEC_BODY_7744',
    }],
  })

  // Case A: child permission flips to false while getApiKey() awaits (right before HTTP send).
  const wireBodies = []
  const realClient = createDecisionClient({
    getApiKey: async () => {
      childOk = false
      return 'test-synthetic-key'
    },
    fetchImpl: async (_url, init) => {
      wireBodies.push(String(init?.body || ''))
      const parsed = JSON.parse(String(init?.body || '{}'))
      const answers = (parsed.questions || []).map(q => ({
        name: q.name,
        ...(q.name === 'answer_type' ? choice('answer')
          : q.name === 'time_intent' ? choice('past')
            : q.name === 'quoted_event_ref' ? choice('E0')
              : q.name === 'quoted_evidence_basis' ? choice('execution')
                : predicate(0.95)),
      }))
      return { ok: true, status: 200, async text() { return JSON.stringify({ answers, model: 'gpt-6-luna', usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 } }) } }
    },
  })
  const childRevokedOut = await prepareTurnContext({
    message: '그때 실행됐어?',
    candidates: [],
    client: realClient,
    dmQuotedEvent: true,
    quotedEvents,
  })
  assert.equal(wireBodies.length, 1)
  assert.ok(wireBodies[0].includes(parentTitle), 'still-permitted parent remains')
  assert.ok(!wireBodies[0].includes(childTitle), 'revoked child title must be stripped before HTTP send')
  assert.ok(!wireBodies[0].includes('SENSITIVE_EXEC_SUMMARY_7733'), 'revoked child summary must be stripped before HTTP send')
  assert.equal(childRevokedOut.quotedEvent.status, 'unconfirmed')

  // Case B: parent permission flips to false while getApiKey() awaits (child is still true) -> BOTH parent and child stripped.
  parentOk = true
  childOk = true
  const wireBodies2 = []
  const realClient2 = createDecisionClient({
    getApiKey: async () => {
      parentOk = false
      return 'test-synthetic-key'
    },
    fetchImpl: async (_url, init) => {
      wireBodies2.push(String(init?.body || ''))
      const parsed = JSON.parse(String(init?.body || '{}'))
      const answers = (parsed.questions || []).map(q => ({
        name: q.name,
        ...(q.name === 'answer_type' ? choice('answer')
          : q.name === 'time_intent' ? choice('past')
            : q.name === 'quoted_event_ref' ? choice(QUOTED_EVENT_UNKNOWN_REF)
              : q.name === 'quoted_evidence_basis' ? choice('execution')
                : predicate(0.95)),
      }))
      return { ok: true, status: 200, async text() { return JSON.stringify({ answers, model: 'gpt-6-luna', usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 } }) } }
    },
  })
  const parentRevokedOut = await prepareTurnContext({
    message: '그때 실행됐어?',
    candidates: [],
    client: realClient2,
    dmQuotedEvent: true,
    quotedEvents,
  })
  assert.equal(wireBodies2.length, 1)
  assert.ok(!wireBodies2[0].includes(parentTitle), 'revoked parent title must be stripped before HTTP send')
  assert.ok(!wireBodies2[0].includes(childTitle), 'child of revoked parent must be stripped before HTTP send')
  assert.equal(parentRevokedOut.quotedEvent.status, 'unconfirmed')

  // Case C: both allowed through decide(), then parent flips false before engine dispatch -> mayDispatch() returns false.
  parentOk = true
  childOk = true
  const { client: okClient } = decisionClientFor((q) => {
    if (q.name === 'answer_type') return choice('answer')
    if (q.name === 'time_intent') return choice('past')
    if (q.name === 'quoted_event_ref') return choice('E0')
    if (q.name === 'quoted_evidence_basis') return choice('execution')
    return predicate(0.95)
  })
  const readyOut = await prepareTurnContext({
    message: '그때 실행됐어?',
    candidates: [],
    client: okClient,
    dmQuotedEvent: true,
    quotedEvents,
  })
  assert.equal(readyOut.quotedEvent.status, 'resolved')
  assert.equal(readyOut.mayDispatch(), true)
  parentOk = false
  assert.equal(readyOut.mayDispatch(), false, 'revoking parent permission after prepare must block engine dispatch')
})

async function createRuntimeWorld(t, { dmQuotedEventFlag = false, withExecutionActivity = true, withSpeechConsent = true, extraCandidates = [], decisionResolver = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'egdesk-zo1-rt-'))
  chmodSync(dir, 0o700)
  const OWNER = 'codex:synthetic:zo1'
  const AGENT = 'sol'
  const DM = 'dm-zo1-alpha'
  const w = {
    dir,
    clock: Date.UTC(2026, 10, 10, 9, 0, 0),
    threads: 0,
    turnN: 0,
    turns: [],
    decisionCalls: [],
    collectCalls: [],
    events: [],
    mode: 'on',
    settingsGeneration: 0,
  }
  const captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => w.clock })
  const evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures, now: () => w.clock })
  const store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-zo1' })
  t.after(() => {
    try { store.close() } catch {}
    try { evidence.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  const profiles = {
    runProfile: (profileId, revision) => ({
      binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` },
      developerInstructions: `You are ${profileId}`,
      toolCeiling: null,
      model: null,
    }),
  }
  const chat = new CodexChatRuntime({
    now: () => w.clock,
    store,
    requireStore: true,
    getOwnerKey: () => OWNER,
    profiles,
    resolveProjectWorkspace: async () => null,
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `thread-${++w.threads}` }, cwd: '/work', model: 'synthetic' }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'turn/interrupt') return {}
      if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
      const turnId = `turn-${++w.turnN}`
      const packet = params.additionalContext?.[DECISION_CONTEXT_KEY]?.value || ''
      const replyText = w.turnN === 1 ? '안녕하세요.' : w.turnN === 2 ? '주간 사용량이 72%입니다' : '확인했습니다.'
      w.turns.push({ turnN: w.turnN, params, packet, replyText })
      const timing = { threadId: params.threadId, turnId }
      w._pending = new Promise(resolve => {
        setImmediate(async () => {
          try {
            const n = (m, p) => chat.handleNotification({ method: m, params: p })
            if (w.turnN === 2 && withExecutionActivity) {
              await n('item/started', { ...timing, item: { id: `cmd-${turnId}`, type: 'commandExecution', command: 'run-worker --mode=ultrafast', status: 'inProgress' } })
              await n('item/completed', { ...timing, item: { id: `cmd-${turnId}`, type: 'commandExecution', command: 'run-worker --mode=ultrafast', status: 'completed', exitCode: 0 } })
            }
            w.clock += 5000
            await n('item/started', { ...timing, item: { id: `a-${turnId}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
            await n('item/agentMessage/delta', { ...timing, itemId: `a-${turnId}`, delta: replyText })
            await n('item/completed', { ...timing, item: { id: `a-${turnId}`, type: 'agentMessage', phase: 'final_answer', text: replyText } })
            await n('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
          } finally { resolve() }
        })
      })
      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    },
    respond: () => {},
    emit: e => w.events.push(e),
    emitLegacy: () => {},
    verifyFile: async () => null,
    decisionContext: {
      mode: () => w.mode,
      settingsGeneration: () => w.settingsGeneration,
      configured: () => true,
      budgetMs: 5000,
      memoryEvidence: evidence,
      ...(dmQuotedEventFlag ? { dmQuotedEvent: () => true } : {}),
      client: {
        model: 'synthetic-decision',
        async decide(request) {
          w.decisionCalls.push(request)
          const answers = Object.create(null)
          for (const q of request.questions) {
            if (decisionResolver) {
              answers[q.name] = decisionResolver(q, request, w.decisionCalls.length)
            } else {
              answers[q.name] = q.type === 'choice'
                ? choice(q.name === 'answer_type' ? 'answer' : q.name === 'time_intent' ? 'past' : q.choices[0].value)
                : predicate(0.95)
            }
          }
          return { answers, model: 'synthetic-decision', usage: USAGE, latencyMs: 12 }
        },
      },
      collect: async ({ body, context, memoryEvidenceFor, speech, quotedEventSource }) => {
        w.collectCalls.push({ hasQuotedEventSource: Boolean(quotedEventSource), dmId: context.clientThreadId })
        const res = await collectDecisionCandidates({
          body,
          memoryEvidenceFor,
          speech,
          clientThreadId: context.clientThreadId,
          excludeMessageId: context.localMessageId,
          chatStore: store,
          ...(dmQuotedEventFlag ? { dmQuotedEvent: true, quotedEventSource } : {}),
        })
        if (extraCandidates.length) res.candidates.push(...extraCandidates)
        return res.candidates
      },
    },
  })
  chat.setConnection(true)
  const scope = { ownerKey: OWNER, agentId: AGENT, clientThreadId: DM }
  if (withSpeechConsent) evidence.enableSpeech(scope)
  return { w, chat, store, evidence, scope, DM, AGENT }
}

test('Z-O1 acceptance: real conversation path (CodexChatRuntime.send -> collectDecisionCandidates -> prepareTurnContext) wires O-9 behind EGDESK_DM_QUOTED_EVENT', async (t) => {
  // Static bridge wiring check: flag default off, registered in BRIDGE_COMPOSITION, and wired in codex-bridge-server.mjs.
  assert.equal(DM_QUOTED_EVENT_FLAG, 'EGDESK_DM_QUOTED_EVENT')
  assert.equal(dmQuotedEventFlagOn({}), false)
  assert.equal(dmQuotedEventFlagOn({ [DM_QUOTED_EVENT_FLAG]: 'off' }), false)
  assert.equal(dmQuotedEventFlagOn({ [DM_QUOTED_EVENT_FLAG]: 'on' }), true)
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(DM_QUOTED_EVENT_FLAG))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.keys.includes('dmQuotedEvent'))
  const bridgeSrc = readFileSync(path.join(HELPER_DIR, 'codex-bridge-server.mjs'), 'utf8')
  assert.match(bridgeSrc, /process\.env\.EGDESK_DM_QUOTED_EVENT === 'on' \? \{ dmQuotedEvent: \(\) => true \}/)
  assert.match(bridgeSrc, /process\.env\.EGDESK_DM_QUOTED_EVENT === 'on' \? \{ dmQuotedEvent: true, quotedEventSource \}/)

  // 1) Real consenting DM with prior report + real commandExecution activity: flag ON resolves historical execution and excludes present live list.
  const presentLive = {
    id: 'current-live-workers', kind: 'source', title: '현재 실행 중 작업자',
    summary: '현재 모드=standard', timeSlice: 'present', loadText: () => '현재 가동 중: mode=standard',
  }
  const withExec = await createRuntimeWorld(t, {
    dmQuotedEventFlag: true,
    withExecutionActivity: true,
    withSpeechConsent: true,
    extraCandidates: [presentLive],
    decisionResolver: (q, _req, callNo) => {
      if (q.name === 'answer_type') return choice('answer')
      if (q.name === 'time_intent') return choice(callNo < 3 ? 'present' : 'past')
      if (q.name === 'quoted_event_ref') {
        if (callNo < 3) return choice(QUOTED_EVENT_NO_REF)
        const reportChoice = q.choices.find(c => /72%/.test(c.description))
        return choice(reportChoice ? reportChoice.value : QUOTED_EVENT_UNKNOWN_REF)
      }
      if (q.name === 'quoted_evidence_basis') return choice(callNo < 3 ? 'not_applicable' : 'execution')
      if (q.name.startsWith('qev_')) return predicate(q.name.includes('_execution_') ? 0.96 : 0.1)
      return predicate(0.95)
    },
  })
  const first = await withExec.chat.send({
    clientThreadId: withExec.DM,
    profileId: withExec.AGENT,
    replyDestination: 'direct',
    requestId: 'req-1',
    message: '안녕',
  })
  await withExec.w._pending
  withExec.w.clock += 60_000
  await withExec.chat.send({
    clientThreadId: withExec.DM,
    conversationId: first.conversationId,
    profileId: withExec.AGENT,
    replyDestination: 'direct',
    requestId: 'req-2',
    message: '주간 사용량 확인해줘',
  })
  await withExec.w._pending
  withExec.w.clock += 60_000
  await withExec.chat.send({
    clientThreadId: withExec.DM,
    conversationId: first.conversationId,
    profileId: withExec.AGENT,
    replyDestination: 'direct',
    requestId: 'req-3',
    message: '주간 사용량이 72%입니다라고 했는데 그때 실제로 실행된 명령이 뭐야?',
  })
  await withExec.w._pending

  assert.equal(withExec.w.decisionCalls.length, 3)
  const turn3Req = withExec.w.decisionCalls[2]
  assert.ok(turn3Req.questions.some(q => q.name === 'quoted_event_ref'), 'decision request receives quoted_event_ref')
  assert.ok(turn3Req.questions.some(q => q.name === 'quoted_evidence_basis'), 'decision request receives quoted_evidence_basis')
  assert.ok(turn3Req.questions.some(q => /^qev_\d+_execution_\d+$/.test(q.name)), 'real run execution activity becomes a separated execution record question')
  assert.ok(turn3Req.questions.some(q => /^qev_\d+_report_\d+$/.test(q.name)), 'verified DM utterance becomes a separated report record question')
  const turn3Packet = withExec.w.turns[2].packet
  assert.match(turn3Packet, /Same-DM quoted-event grounding \(status=resolved/)
  assert.match(turn3Packet, /run-worker --mode=ultrafast/, 'real historical command execution is attached to engine context')
  assert.doesNotMatch(turn3Packet, /current-live-workers|현재 가동 중: mode=standard/, 'present live candidate is excluded for past quoted execution query')

  // 2) Real consenting DM where prior turn had ONLY a speech report (no execution record): returns unconfirmed with zero guessing/substitution.
  const reportOnly = await createRuntimeWorld(t, {
    dmQuotedEventFlag: true,
    withExecutionActivity: false,
    withSpeechConsent: true,
    extraCandidates: [presentLive],
    decisionResolver: (q, _req, callNo) => {
      if (q.name === 'answer_type') return choice('answer')
      if (q.name === 'time_intent') return choice(callNo < 3 ? 'present' : 'past')
      if (q.name === 'quoted_event_ref') {
        if (callNo < 3) return choice(QUOTED_EVENT_NO_REF)
        const reportChoice = q.choices.find(c => /72%/.test(c.description))
        return choice(reportChoice ? reportChoice.value : QUOTED_EVENT_UNKNOWN_REF)
      }
      if (q.name === 'quoted_evidence_basis') return choice(callNo < 3 ? 'not_applicable' : 'execution')
      return predicate(0.95)
    },
  })
  const roFirst = await reportOnly.chat.send({
    clientThreadId: reportOnly.DM,
    profileId: reportOnly.AGENT,
    replyDestination: 'direct',
    requestId: 'req-ro-1',
    message: '안녕',
  })
  await reportOnly.w._pending
  reportOnly.w.clock += 60_000
  await reportOnly.chat.send({
    clientThreadId: reportOnly.DM,
    conversationId: roFirst.conversationId,
    profileId: reportOnly.AGENT,
    replyDestination: 'direct',
    requestId: 'req-ro-2',
    message: '주간 사용량 알려줘',
  })
  await reportOnly.w._pending
  reportOnly.w.clock += 60_000
  await reportOnly.chat.send({
    clientThreadId: reportOnly.DM,
    conversationId: roFirst.conversationId,
    profileId: reportOnly.AGENT,
    replyDestination: 'direct',
    requestId: 'req-ro-3',
    message: '그때 실제로 ultrafast가 돌았어?',
  })
  await reportOnly.w._pending
  const roTurn3Packet = reportOnly.w.turns[2].packet
  assert.match(roTurn3Packet, /status=unconfirmed, reason=no_execution_record/)
  assert.doesNotMatch(roTurn3Packet, /현재 가동 중: mode=standard/)

  // 3) Unconsented DM (no speechGrant): fails closed with zero DM history in model input.
  const noConsent = await createRuntimeWorld(t, {
    dmQuotedEventFlag: true,
    withExecutionActivity: true,
    withSpeechConsent: false,
    decisionResolver: (q, _req, callNo) => {
      if (q.name === 'answer_type') return choice('answer')
      if (q.name === 'time_intent') return choice('past')
      if (q.name === 'quoted_event_ref') return choice(callNo < 3 ? QUOTED_EVENT_NO_REF : QUOTED_EVENT_UNKNOWN_REF)
      if (q.name === 'quoted_evidence_basis') return choice(callNo < 3 ? 'not_applicable' : 'execution')
      return predicate(0.95)
    },
  })
  const ncFirst = await noConsent.chat.send({
    clientThreadId: noConsent.DM,
    profileId: noConsent.AGENT,
    replyDestination: 'direct',
    requestId: 'req-nc-1',
    message: '안녕',
  })
  await noConsent.w._pending
  noConsent.w.clock += 60_000
  await noConsent.chat.send({
    clientThreadId: noConsent.DM,
    conversationId: ncFirst.conversationId,
    profileId: noConsent.AGENT,
    replyDestination: 'direct',
    requestId: 'req-nc-2',
    message: '주간 사용량 알려줘',
  })
  await noConsent.w._pending
  noConsent.w.clock += 60_000
  await noConsent.chat.send({
    clientThreadId: noConsent.DM,
    conversationId: ncFirst.conversationId,
    profileId: noConsent.AGENT,
    replyDestination: 'direct',
    requestId: 'req-nc-3',
    message: '그때 실제로 실행됐어?',
  })
  await noConsent.w._pending
  const ncReq3 = JSON.stringify(noConsent.w.decisionCalls[2])
  assert.doesNotMatch(ncReq3, /72%|run-worker --mode=ultrafast/, 'unconsented DM must never leak prior utterances or runs into model input')
  assert.match(noConsent.w.turns[2].packet, /status=unconfirmed, reason=dm_event_not_permitted/)

  // 4) Board turn: never exposes DM quoted-event candidates.
  const boardWorld = await createRuntimeWorld(t, {
    dmQuotedEventFlag: true,
    withExecutionActivity: true,
    withSpeechConsent: true,
    decisionResolver: (q) => {
      if (q.name === 'answer_type') return choice('answer')
      if (q.name === 'time_intent') return choice('past')
      if (q.name === 'quoted_event_ref') return choice(QUOTED_EVENT_UNKNOWN_REF)
      if (q.name === 'quoted_evidence_basis') return choice('execution')
      return predicate(0.95)
    },
  })
  const boardRes = await boardWorld.chat.prepareDecisionContext(
    { message: '그때 실행 기록?', boardId: 'board-1' },
    { clientThreadId: boardWorld.DM, channelKind: 'direct', localMessageId: 'm-1', localRunId: 'r-1' },
  )
  const boardReq = JSON.stringify(boardWorld.w.decisionCalls[0])
  assert.doesNotMatch(boardReq, /Same-DM original event candidates/)
  assert.equal(boardRes.result.quotedEvent.status, 'unconfirmed')
  assert.equal(boardRes.result.quotedEvent.reason, 'dm_event_not_permitted')
})

test('Z-O1 off-path git show pin: flag OFF matches base commit 4380730e1ed217af88d70af73a097f1d4735f06d byte-for-byte across real conversation path and leaves UI untouched', async (t) => {
  if (!ZO1_CANDIDATE_COMMIT) return t.skip('ZO1_CANDIDATE_COMMIT is pinned in stage-2 commit')
  assert.match(ZO1_BASE_COMMIT, /^[0-9a-f]{40}$/, 'base commit must be a fixed 40-char SHA')
  assert.match(ZO1_CANDIDATE_COMMIT, /^[0-9a-f]{40}$/, 'candidate commit must be a fixed 40-char SHA')
  assert.notEqual(ZO1_CANDIDATE_COMMIT, ZO1_BASE_COMMIT)

  const gitShow = (sha, rel) => execGitSyncCached(['show', `${sha}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
  const materialize = (sha, dir, roots) => {
    const seen = new Set()
    const copy = (rel) => {
      const norm = path.posix.normalize(rel)
      if (seen.has(norm)) return
      seen.add(norm)
      const src = gitShow(sha, norm)
      const dest = path.join(dir, norm)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, src, 'utf8')
      if (norm.endsWith('.mjs')) {
        const codeLines = src.replace(/\\\r?\n/g, '').split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n')
        for (const m of codeLines.matchAll(/\bfrom\s+['"](\.\.?\/[^'"\n]+\.mjs)['"]/g)) {
          copy(path.posix.join(path.posix.dirname(norm), m[1]))
        }
      }
    }
    for (const rel of roots) copy(rel)
  }

  const root = mkdtempSync(path.join(tmpdir(), 'zo1-off-pin-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  try {
    // Zero UI/overlay changes between base B and candidate commit.
    assert.equal(gitShow(ZO1_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(ZO1_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))
    assert.equal(gitShow(ZO1_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(ZO1_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))

    const baseDir = path.join(root, 'base')
    const candDir = path.join(root, 'cand')
    const roots = [
      'helper/codex-chat-runtime.mjs',
      'helper/egdesk-decision-candidates.mjs',
      'helper/egdesk-context-setup.mjs',
      'helper/egdesk-chat-store.mjs',
      'helper/egdesk-context-store.mjs',
      'helper/egdesk-memory-evidence.mjs',
    ]
    materialize(ZO1_BASE_COMMIT, baseDir, roots)
    materialize(ZO1_CANDIDATE_COMMIT, candDir, roots)

    const loadSnap = async (dir) => ({
      runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs')).href),
      cand: await import(pathToFileURL(path.join(dir, 'helper/egdesk-decision-candidates.mjs')).href),
      setup: await import(pathToFileURL(path.join(dir, 'helper/egdesk-context-setup.mjs')).href),
      chatStore: await import(pathToFileURL(path.join(dir, 'helper/egdesk-chat-store.mjs')).href),
      ctxStore: await import(pathToFileURL(path.join(dir, 'helper/egdesk-context-store.mjs')).href),
      memEv: await import(pathToFileURL(path.join(dir, 'helper/egdesk-memory-evidence.mjs')).href),
    })
    const baseMod = await loadSnap(baseDir)
    const candMod = await loadSnap(candDir)

    const runOffSnapshot = async (mod, envValue, tag) => {
      const prev = process.env[DM_QUOTED_EVENT_FLAG]
      if (envValue === undefined) delete process.env[DM_QUOTED_EVENT_FLAG]
      else process.env[DM_QUOTED_EVENT_FLAG] = envValue
      const runDir = path.join(root, `run-${tag}-${String(envValue)}`)
      mkdirSync(runDir, { recursive: true })
      const fixedNow = Date.UTC(2026, 10, 10, 9, 0, 0)
      let clock = fixedNow
      let threads = 0
      let turnN = 0
      const decisionReqs = []
      const turnPackets = []
      const collectArgs = []
      const captures = new mod.ctxStore.ImmutableContextStore({ dataDir: path.join(runDir, 'state'), allowedRoots: [runDir], now: () => clock })
      const evidence = new mod.memEv.MemoryEvidenceStore({ dataDir: path.join(runDir, 'state'), captures, now: () => clock })
      const store = mod.chatStore.openChatStore({ dataDir: path.join(runDir, 'chat'), ownerScope: 'synthetic-zo1-pin' })
      try {
        const OWNER = 'codex:synthetic:pin'
        const AGENT = 'sol'
        const DM = 'dm-pin-1'
        evidence.enableSpeech({ ownerKey: OWNER, agentId: AGENT, clientThreadId: DM })
        let pending = null
        const chat = new mod.runtime.CodexChatRuntime({
          now: () => clock,
          store,
          requireStore: true,
          getOwnerKey: () => OWNER,
          profiles: { runProfile: (id, rev) => ({ binding: { profileId: id, revision: rev ?? 1, hash: `h-${id}` }, developerInstructions: 'You are sol', toolCeiling: null, model: null }) },
          resolveProjectWorkspace: async () => null,
          request: async (method, params) => {
            if (method === 'thread/start') return { thread: { id: `t-${++threads}` }, cwd: '/work', model: 'synthetic' }
            if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
            if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
            if (method === 'config/read') return { config: { developer_instructions: null } }
            if (method !== 'turn/start') return {}
            const turnId = `turn-${++turnN}`
            turnPackets.push(params.additionalContext?.[mod.setup.DECISION_CONTEXT_KEY]?.value ?? null)
            const replyText = turnN === 1 ? '안녕하세요.' : turnN === 2 ? '주간 사용량이 72%입니다' : '확인했습니다.'
            const timing = { threadId: params.threadId, turnId }
            pending = new Promise(resolve => {
              setImmediate(async () => {
                try {
                  const n = (m, p) => chat.handleNotification({ method: m, params: p })
                  if (turnN === 2) {
                    await n('item/started', { ...timing, item: { id: `cmd-${turnId}`, type: 'commandExecution', command: 'run-worker --mode=ultrafast', status: 'inProgress' } })
                    await n('item/completed', { ...timing, item: { id: `cmd-${turnId}`, type: 'commandExecution', command: 'run-worker --mode=ultrafast', status: 'completed', exitCode: 0 } })
                  }
                  clock += 5000
                  await n('item/started', { ...timing, item: { id: `a-${turnId}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
                  await n('item/agentMessage/delta', { ...timing, itemId: `a-${turnId}`, delta: replyText })
                  await n('item/completed', { ...timing, item: { id: `a-${turnId}`, type: 'agentMessage', phase: 'final_answer', text: replyText } })
                  await n('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
                } finally { resolve() }
              })
            })
            return { turn: { id: turnId, status: 'inProgress', items: [] } }
          },
          respond: () => {},
          emit: () => {},
          emitLegacy: () => {},
          verifyFile: async () => null,
          decisionContext: {
            mode: () => 'on',
            settingsGeneration: () => 0,
            configured: () => true,
            budgetMs: 5000,
            memoryEvidence: evidence,
            client: {
              model: 'synthetic-decision',
              async decide(request) {
                const { signal: _sig, timeoutMs: _tm, beforeDispatch, ...stableReq } = request
                decisionReqs.push({ ...stableReq, hasBeforeDispatch: typeof beforeDispatch === 'function' })
                const answers = Object.create(null)
                for (const q of request.questions) {
                  answers[q.name] = q.type === 'choice'
                    ? choice(q.name === 'answer_type' ? 'answer' : q.name === 'time_intent' ? 'past' : q.choices[0].value)
                    : predicate(0.92)
                }
                return { answers, model: 'synthetic-decision', usage: USAGE, latencyMs: 10 }
              },
            },
            collect: async (args) => {
              collectArgs.push(Object.keys(args).sort())
              const res = await mod.cand.collectDecisionCandidates({
                body: args.body,
                memoryEvidenceFor: args.memoryEvidenceFor,
                speech: args.speech,
                clientThreadId: args.context.clientThreadId,
                excludeMessageId: args.context.localMessageId,
                chatStore: store,
              })
              return res.candidates
            },
          },
        })
        chat.setConnection(true)
        const r1 = await chat.send({
          clientThreadId: DM,
          profileId: AGENT,
          replyDestination: 'direct',
          requestId: 'pin-req-1',
          message: '안녕',
          selectedSources: [{ id: 'src-1', label: '현재 가동 목록', kind: 'document' }],
        })
        await pending
        clock += 60_000
        await chat.send({
          clientThreadId: DM,
          conversationId: r1.conversationId,
          profileId: AGENT,
          replyDestination: 'direct',
          requestId: 'pin-req-2',
          message: '주간 사용량 확인해줘',
          selectedSources: [{ id: 'src-1', label: '현재 가동 목록', kind: 'document' }],
        })
        await pending
        clock += 60_000
        await chat.send({
          clientThreadId: DM,
          conversationId: r1.conversationId,
          profileId: AGENT,
          replyDestination: 'direct',
          requestId: 'pin-req-3',
          message: '주간 사용량이 72%입니다라고 했는데 그때 혹시 ultrafast 쓴 건 아니겠지?',
          selectedSources: [{ id: 'src-1', label: '현재 가동 목록', kind: 'document' }],
        })
        await pending
        return Buffer.from(JSON.stringify({ collectArgs, decisionReqs, turnPackets }))
      } finally {
        try { store.close() } catch {}
        try { evidence.close() } catch {}
        if (prev === undefined) delete process.env[DM_QUOTED_EVENT_FLAG]
        else process.env[DM_QUOTED_EVENT_FLAG] = prev
      }
    }

    for (const flagVal of [undefined, 'off']) {
      const baseBytes = await runOffSnapshot(baseMod, flagVal, 'base')
      const candBytes = await runOffSnapshot(candMod, flagVal, 'cand')
      assert.equal(Buffer.compare(candBytes, baseBytes), 0, `flag=${String(flagVal)} must match pinned base commit ${ZO1_BASE_COMMIT} byte-for-byte`)
    }
  } catch (error) {
    if (error?.code === 'EGUARD') return t.skip('gate guard blocks git')
    throw error
  }
})
