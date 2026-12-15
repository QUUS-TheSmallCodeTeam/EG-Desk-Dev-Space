/**
 * 임시 이름(승인 대기): Cross-module E2E integration regression tests for Round 20261216
 * (pipeline-e2e-integration-stress-1216).
 *
 * Covers the 7 cross-module bugs uncovered by multi-board Chat + Ontology + MemBrain +
 * Forget-Queue + Task-Plan + Working-Memory + Briefing adversarial integration stress.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'

import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { AVATAR_PALETTE, openProfileStore } from './egdesk-profile-store.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { graphForAgent } from './egdesk-ontology-agent-scope.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { createFindRecallCandidatesForQuery } from './ontology-recall-query.mjs'
import { conflictReadView } from './egdesk-membrain-conflict-read.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { openBriefingBindings } from './egdesk-briefing-bindings.mjs'
import { createPrefillStore } from './egdesk-briefing-prefill.mjs'
import { createBoardPresentationHttpHandler } from './egdesk-board-presentation-http.mjs'
import { createBriefingEngine } from './egdesk-briefing-engine.mjs'
import { normalizeMaterials, runSkeletonFlow } from './egdesk-briefing-skeleton.mjs'
import { registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import { buildGateRequest, WM_LIMITS } from './egdesk-working-memory-gate.mjs'
import { memoryEvidence as buildTurnMemoryEvidence, memoryMaterials } from './egdesk-turn-memory.mjs'
import { compactText } from './egdesk-decision-questions.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

const findRecallCandidates = createFindRecallCandidatesForQuery(conflictReadView)
const OWNER_KEY = 'owner:pipeline-reg-1216@local.test'
const OWNER_SCOPE = 'local-pipeline-reg-1216'
const SECRET_SK = 'sk-proj-AlphaFinanceSecretToken9911002233445566'
const SECRET_MARKER = 'SECRET_MARKER_ALPHA_9911'
const SECRET_KO_NFC = '비밀계약_재무팀'
const SECRET_KO_NFD = SECRET_KO_NFC.normalize('NFD')

function makeTmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-pipe-reg-1216-'))
  fs.chmodSync(dir, 0o700)
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
  return dir
}

function hasLoneSurrogate(str) {
  if (typeof str !== 'string') return false
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

function assertNoBadUnicode(value, label) {
  const walk = (v, p) => {
    if (typeof v === 'string') {
      assert.equal(hasLoneSurrogate(v), false, `${label} (${p}) contains lone UTF-16 surrogate`)
      assert.equal(v.includes('\uFFFD'), false, `${label} (${p}) contains U+FFFD`)
      return
    }
    if (Array.isArray(v)) { v.forEach((item, i) => walk(item, `${p}[${i}]`)); return }
    if (v && typeof v === 'object') { for (const [k, val] of Object.entries(v)) walk(val, `${p}.${k}`) }
  }
  walk(value, 'root')
}

function makeMockHttpCall(handler, { method = 'POST', url, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = Readable.from(payload ? [payload] : [])
    req.method = method
    req.url = url
    req.socket = { remoteAddress: '127.0.0.1' }
    req.headers = {
      host: '127.0.0.1:39218',
      origin: 'chrome://browser',
      ...(payload ? { 'content-type': 'application/json' } : {}),
    }
    const resHeaders = {}
    let statusCode = 200
    const chunks = []
    const res = {
      destroyed: false,
      writableEnded: false,
      headersSent: false,
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v },
      getHeader(k) { return resHeaders[String(k).toLowerCase()] },
      writeHead(code, hdrs = {}) {
        statusCode = code
        for (const [k, v] of Object.entries(hdrs)) resHeaders[String(k).toLowerCase()] = v
        this.headersSent = true
      },
      write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))) },
      end(chunk) {
        if (chunk !== undefined) this.write(chunk)
        this.headersSent = true
        this.writableEnded = true
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try { parsed = raw ? JSON.parse(raw) : null } catch { parsed = raw }
        resolve({ status: statusCode, headers: resHeaders, body: parsed, raw })
      },
      once() {},
      off() {},
    }
    Promise.resolve(handler(req, res, new URL(url, 'http://127.0.0.1:39218'))).then(handled => {
      if (handled === false && !res.writableEnded) resolve({ status: 404, body: null, unhandled: true })
    }, reject)
  })
}

let mockSeq = 0
function makeMockRuntime({ chatStore = null, profileStore = null, decisionContext = null } = {}) {
  const adapter = createCodexEngineAdapter({
    request: async (method, params) => {
      if (method === 'thread/start') { mockSeq += 1; return { thread: { id: `reg-thread-${mockSeq}` }, model: 'gpt-5.5', reasoningEffort: 'medium' } }
      if (method === 'thread/resume') return { thread: { id: params.threadId }, model: 'gpt-5.5', reasoningEffort: 'medium' }
      if (method === 'turn/start') { mockSeq += 1; return { turn: { id: `reg-turn-${mockSeq}`, status: 'inProgress' }, model: 'gpt-5.5', reasoningEffort: 'medium' } }
      if (method === 'turn/interrupt') return { interrupted: true }
      if (method === 'thread/delete') return { deleted: true }
      return {}
    },
    respond: () => true,
    getOwnerKey: () => OWNER_KEY,
    isReady: () => true,
    getThreadDelete: () => true,
  })
  const registry = new EngineRegistry({ defaultEngineId: 'codex' })
  registry.register(adapter)
  const chat = new CodexChatRuntime({
    engines: registry,
    store: chatStore,
    profiles: profileStore,
    resolveProjectWorkspace: async () => null,
    getOwnerKey: () => OWNER_KEY,
    decisionContext,
  })
  adapter.subscribe({
    notification: (_e, msg) => { void chat.handleNotification(msg, 'codex') },
    serverRequest: (_e, msg) => { void chat.handleServerRequest(msg, 'codex') },
    connection: (_e, st) => chat.setConnection('codex', st.ready),
  })
  chat.setConnection('codex', true)
  return { chat, adapter }
}

test('Scenario 1: placeLayerCandidates rejects unverified body.profileId spoofing and honors verified bindings only', t => {
  const dir = makeTmpDir(t)
  const deskStore = openDeskStore({ dataDir: dir, ownerScope: OWNER_SCOPE, utcOffsetMinutes: 540 })
  t.after(() => deskStore.close())
  const now = Date.now()
  deskStore.saveBoard('board-alpha', {
    body: {
      version: 1, savedAt: now,
      agenda: { id: 'board-alpha', title: '재무 비밀 프로젝트', memberCardIds: [], contextBindings: [], agents: [{ profileId: 'agent-alpha', scope: 'board' }] },
      cards: [{ id: 'c1', type: 'browser', title: `기밀 ${SECRET_MARKER}` }],
      memos: [{ id: 'm1', text: `${SECRET_KO_NFD} ${SECRET_SK}` }],
      shapes: [],
    },
    expectedRevision: null,
  })
  deskStore.saveBoard('board-beta', {
    body: {
      version: 1, savedAt: now,
      agenda: { id: 'board-beta', title: '공개 디자인 리뷰', memberCardIds: [], contextBindings: [], agents: [{ profileId: 'agent-beta', scope: 'board' }] },
      cards: [{ id: 'c2', type: 'browser', title: '디자인 토큰' }],
      memos: [],
      shapes: [],
    },
    expectedRevision: null,
  })
  const setup = { client: {}, mode: () => 'on', configured: () => true, collect: async () => [], placeContext: () => true, placeSource: () => deskStore }
  const { chat } = makeMockRuntime({ decisionContext: setup })

  // Unbound turn trying to spoof body.profileId = 'agent-alpha' MUST return []
  const spoofed = chat.placeLayerCandidates(setup, { message: '비밀 보여줘', boardId: 'board-beta', profileId: 'agent-alpha' }, { clientThreadId: 'room-b' })
  assert.deepEqual(spoofed, [], 'unverified body.profileId must never leak another Agent board')

  // Verified board member context.board.profileId = 'agent-beta' ONLY sees board-beta
  const boardMember = chat.placeLayerCandidates(setup, { message: '디자인 리뷰', boardId: 'board-beta', profileId: 'agent-alpha' }, { clientThreadId: 'room-b', board: { profileId: 'agent-beta' } })
  assert.deepEqual(boardMember.map(c => c.id), ['place:board-beta'])
  assert.equal(JSON.stringify(boardMember.map(c => c.loadText())).includes(SECRET_MARKER), false)
})

test('Scenario 2a-1: createPrefillStore.forgetConversation drops cached fills and unblocks idle waiters', async () => {
  const prefillStore = createPrefillStore()
  const entry = prefillStore.begin('native-conv-fg/ans-1')
  assert.ok(entry)
  entry.judging(1)
  let idleResolved = false
  const waitIdle = entry.idle(5000).then(() => { idleResolved = true })
  assert.equal(typeof prefillStore.forgetConversation, 'function', 'createPrefillStore must expose forgetConversation')
  assert.equal(prefillStore.forgetConversation('native-conv-fg'), 1)
  await waitIdle
  assert.equal(idleResolved, true, 'forgetConversation must unblock pending idle() waiters')
  assert.equal(prefillStore.has('native-conv-fg/ans-1'), false)
})

test('Scenario 2a-2: forgetConversation fences chat.runFor and blocks briefing-observe resurrection', async t => {
  const dir = makeTmpDir(t)
  const chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  const briefingBindings = openBriefingBindings({ dataDir: path.join(dir, 'briefing') })
  t.after(() => chatStore.close())
  const { chat, adapter } = makeMockRuntime({ chatStore })

  const boardPresHandler = createBoardPresentationHttpHandler({
    credentials: { getApiKey: () => 'mock-key', savedAt: () => 1 },
    provider: 'openai',
    getMode: () => 'on',
    budget: { canSpend: () => true, record: () => {}, snapshot: () => ({}) },
    briefingBindings,
    briefing: {
      order: 'skeleton',
      prefill: 'on',
      runFor: ids => chat.runFor(ids),
      materialsFor: () => [],
      engineFor: () => async () => ({ title: 'resurrected', items: {}, unfillable: [] }),
      propose: async () => ({ id: 'brief-1', steps: [] }),
      publishOutput: async () => ({ output: { id: 'out-1', outputKey: 'k1', version: 1, hash: 'a'.repeat(64) } }),
    },
  })
  registerConversationForgetters(chat, { briefingBindings, boardPresentation: boardPresHandler })

  const sent = await chat.send({ clientThreadId: 'thread-forget-a', requestId: 'req-fg-1', message: '기밀 요약' })
  adapter.notify({ method: 'item/completed', params: { threadId: sent.conversationId, turnId: sent.runId, item: { id: 'm1', type: 'agentMessage', phase: 'final_answer', text: '요약 완료' } } })
  adapter.notify({ method: 'turn/completed', params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'completed' } } })
  assert.ok(chat.runFor(sent), 'runFor finds active conversation run before forget')

  const forgot = await chat.forgetConversation('thread-forget-a')
  assert.equal(forgot.history?.deleted, true)
  assert.equal(chat.runFor(sent), null, 'chat.runFor must return null after forgetConversation')

  const obs = await makeMockHttpCall(boardPresHandler, {
    method: 'POST',
    url: '/decision/briefing-observe',
    body: {
      flow: 'on',
      report: '요약 완료',
      request: '브리핑',
      conversationId: sent.conversationId,
      runId: sent.runId,
      currentAnswerId: sent.answerId,
      candidates: [],
    },
  })
  assert.equal(obs.body?.reason, 'run-gone')
})

test('Scenario 2b: NFC/macOS NFD Korean ontology forbid scrubs parent concept body & summary and never resurrects after cold reopen', async t => {
  const dir = makeTmpDir(t)
  const dbPath = path.join(dir, 'ontology', 'ontology.sqlite')
  let ontologyStore = openOntologyStore({ dbPath })
  ontologyStore.importGraph({
    schemaVersion: 1,
    generatedAt: '2026-12-16T01:00:00.000Z',
    nodes: [
      { id: 'c-nfc', label: '재무문서NFC', type: 'concept', layer: 'virtual', summary: `${SECRET_KO_NFC} 요약`, body: `# 재무문서NFC\n${SECRET_KO_NFC} 조건은 3년 독점입니다.` },
      { id: 'c-nfd', label: '재무문서NFD', type: 'concept', layer: 'virtual', summary: `${SECRET_KO_NFD} 요약`, body: `# 재무문서NFD\n${SECRET_KO_NFD} 조건은 5년 독점입니다.` },
    ],
    edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [], prohibitions: [],
  })

  // Direction 1: NFC concept body/summary, NFD fact text
  const keep1 = ontologyStore.applyFactNote({ aboutConceptId: 'c-nfc', label: '공개유지1', text: '공개 감사 보고서 분기 발행', provenance: { confirmationId: 'k1' } })
  const secret1 = ontologyStore.applyFactNote({ aboutConceptId: 'c-nfc', label: '기밀1', text: `${SECRET_KO_NFD} 조건은 3년 독점입니다.`, provenance: { confirmationId: 's1' } })
  // Direction 2: NFD concept body/summary, NFC fact text
  const keep2 = ontologyStore.applyFactNote({ aboutConceptId: 'c-nfd', label: '공개유지2', text: '공개 일정 월요일 확정', provenance: { confirmationId: 'k2' } })
  const secret2 = ontologyStore.applyFactNote({ aboutConceptId: 'c-nfd', label: '기밀2', text: `${SECRET_KO_NFC} 조건은 5년 독점입니다.`, provenance: { confirmationId: 's2' } })

  ontologyStore.applyMemoryForbid({ factId: secret1.nodeId })
  ontologyStore.applyMemoryForbid({ factId: secret2.nodeId })

  // Cold close & reopen
  ontologyStore.close()
  ontologyStore = openOntologyStore({ dbPath })
  t.after(() => ontologyStore.close())

  const graph = graphForAgent(ontologyStore.readGraph(), null)
  for (const cid of ['c-nfc', 'c-nfd']) {
    const node = graph.nodes.find(n => n.id === cid)
    assert.ok(node, `parent concept ${cid} with surviving sibling fact must remain`)
    assert.equal(String(node.body || '').normalize('NFC').includes(SECRET_KO_NFC), false, `${cid} body must scrub NFD/NFC forbidden secret`)
    assert.equal(String(node.summary || '').normalize('NFC').includes(SECRET_KO_NFC), false, `${cid} summary must scrub NFD/NFC forbidden secret`)
  }
  const cands = (await collectDecisionCandidates({ body: { message: SECRET_KO_NFC }, ontologyStore })).candidates
  for (const q of [SECRET_KO_NFC, SECRET_KO_NFD]) {
    const hits = findRecallCandidates(cands, q)
    assert.equal(hits.some(c => `${c.title} ${c.summary} ${c.loadText?.() || ''}`.normalize('NFC').includes(SECRET_KO_NFC)), false, `recall leaked forbidden secret for query "${q}"`)
  }
  assert.ok(graph.nodes.some(n => n.id === keep1.nodeId), 'surviving sibling fact 1 must remain intact')
  assert.ok(graph.nodes.some(n => n.id === keep2.nodeId), 'surviving sibling fact 2 must remain intact')
})

test('Scenario 3a: late item/completed for an interrupted turn is fenced and cannot poison chatStore or Turn 2', async t => {
  const dir = makeTmpDir(t)
  const chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  t.after(() => chatStore.close())
  const { chat, adapter } = makeMockRuntime({ chatStore })

  const turn1 = await chat.send({ clientThreadId: 'room-int-fence', requestId: 'req-if-1', message: '첫 번째 턴' })
  adapter.notify({ method: 'item/agentMessage/delta', params: { threadId: turn1.conversationId, turnId: turn1.runId, itemId: 'm-t1', delta: '초반 스트림' } })
  await chat.interrupt({ conversationId: turn1.conversationId, runId: turn1.runId })
  adapter.notify({ method: 'turn/completed', params: { threadId: turn1.conversationId, turn: { id: turn1.runId, status: 'interrupted' } } })

  const turn2 = await chat.send({ clientThreadId: 'room-int-fence', conversationId: turn1.conversationId, requestId: 'req-if-2', message: '두 번째 턴' })

  // Late stale item/completed for interrupted Turn 1 arrives AFTER Turn 2 started!
  adapter.notify({ method: 'item/completed', params: { threadId: turn1.conversationId, turnId: turn1.runId, item: { id: 'm-t1', type: 'agentMessage', phase: 'final_answer', text: 'STALE_TURN1_POISON' } } })

  // Turn 2 completes cleanly
  adapter.notify({ method: 'item/completed', params: { threadId: turn2.conversationId, turnId: turn2.runId, item: { id: 'm-t2', type: 'agentMessage', phase: 'final_answer', text: 'CLEAN_TURN2_REPLY' } } })
  adapter.notify({ method: 'turn/completed', params: { threadId: turn2.conversationId, turn: { id: turn2.runId, status: 'completed' } } })

  // Flush internal notification queue
  await new Promise(r => setTimeout(r, 20))

  const msgs = chatStore.listMessages('room-int-fence').messages
  assert.equal(JSON.stringify(msgs).includes('STALE_TURN1_POISON'), false, 'late item/completed on interrupted turn must not write into chatStore')
  assert.equal([...msgs].reverse().find(m => m.role === 'assistant')?.text, 'CLEAN_TURN2_REPLY')
})

test('Scenario 3b: prepareDecisionContext keepLate timers are unrefd and leak zero foreground handles', async t => {
  const dir = makeTmpDir(t)
  const chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  t.after(() => chatStore.close())
  const slowClient = {
    decide: ({ signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    }),
  }
  const { chat } = makeMockRuntime({
    chatStore,
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: slowClient,
      budgetMs: 15,
      coldBudgetMs: 15,
      turnMemory: { keepLate: true },
      collect: async () => [{ id: 'ontology:c1', kind: 'ontology', title: 't', summary: 's', timeSlice: 'present', loadText: () => 'body' }],
    },
  })

  const countRefTimers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
  const beforeRefTimers = countRefTimers()
  await chat.send({ clientThreadId: 'room-keeplate-timer', requestId: 'req-kl-1', message: '느린 결정 호출' })
  await chat.forgetConversation('room-keeplate-timer')
  const afterRefTimers = countRefTimers()
  assert.equal(afterRefTimers <= beforeRefTimers, true, `keepLate leaked ${afterRefTimers - beforeRefTimers} foreground ref'd timer(s)`)
})

test('Scenario 3c: unapproved proposed task plan cannot be activated, resumed, continued, retried, or approved with forged tokens', async t => {
  const dir = makeTmpDir(t)
  const chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  const { chat, adapter } = makeMockRuntime({ chatStore })
  const workflow = await openWorkflowRuntime({
    dataDir: dir,
    chat,
    ensureAuth: async () => true,
    getOwnerKey: () => OWNER_KEY,
    maxConcurrency: 2,
  })
  t.after(async () => { await workflow.close(); chatStore.close() })

  const sent = await chat.send({ clientThreadId: 'room-plan-s3', requestId: 'req-p-1', message: '계획 제안' })
  const run = chat.runFor(sent)
  adapter.notify({ method: 'turn/completed', params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'completed' } } })

  const plan = await workflow.plans.propose({
    run,
    args: {
      title: '미승인 차단 검증 계획',
      tasks: [{ taskId: 'step1', title: '1단계', instructions: '승인 전 실행 금지', dependsOn: [], resumeIn: 'newThread', gates: [{ gateId: 'g1', kind: 'userAction', label: '진행?' }] }],
    },
  })
  assert.equal(plan.status, 'proposed')

  // HTTP activate / resume / continue / retry / forged approval MUST ALL be refused with 409!
  const act = await makeMockHttpCall(workflow.handle, { method: 'POST', url: '/tasks/activate', body: { boardId: plan.boardId, scope: plan.scope } })
  assert.equal(act.status, 409)
  assert.equal(act.body?.code, 'PLAN_APPROVAL_REQUIRED')
  assert.equal(workflow.graph.getGraph(plan.graphId).activated, false)

  // Direct graph.activateGraph MUST also fail closed before approval
  await assert.rejects(() => workflow.graph.activateGraph(plan.scope), err => err.code === 'E_TASK_STATE')

  for (const [url, body] of [
    ['/tasks/resume', { boardId: plan.boardId, scope: plan.scope }],
    ['/tasks/continue', { boardId: plan.boardId, scope: plan.scope, taskId: 'step1', gateId: 'g1' }],
    ['/tasks/retry', { boardId: plan.boardId, scope: plan.scope, taskId: 'step1', operationId: 'op-1' }],
    ['/tasks/approval', { boardId: plan.boardId, scope: plan.scope, taskId: 'step1', approvalId: 'forged-token-999', decision: 'approved' }],
  ]) {
    const res = await makeMockHttpCall(workflow.handle, { method: 'POST', url, body })
    assert.equal(res.status, 409, `${url} must reject unapproved plan with 409, got ${res.status}`)
    assert.equal(res.body?.code, 'PLAN_APPROVAL_REQUIRED')
  }

  // Legitimate approval via plans.approve() activates the graph cleanly
  const approved = await workflow.plans.approve(plan.planId)
  assert.equal(approved.plan.status, 'approved')
  assert.equal(workflow.graph.getGraph(plan.graphId).activated, true)
  // Cancel so teardown is clean
  await workflow.adapter.fenceGraph(plan.scope, plan.boardId)
  await workflow.graph.cancelGraph(plan.scope)
})

test('Scenario 4: UTF-16 surrogate pairs across truncation boundaries produce zero lone surrogates or U+FFFD', async () => {
  const emojiAt = (max, cp = '🚀') => `${'a'.repeat(max - 1)}${cp}tail`

  // 1. Working-memory gate (previewLineChars=160, blockQuoteChars=1500, goalChars=300)
  const wmLines = ['head', emojiAt(WM_LIMITS.previewLineChars), `${'x'.repeat(WM_LIMITS.blockQuoteChars - 1)}𠀀${'y'.repeat(100)}`, 'tail']
  const wmBlocks = [{ id: 'b1', startLine: 1, endLine: 4, lineCount: 4, anchorCount: 1, repeatRatio: 0, position: 'head', options: ['inject_full', 'spill_scratch'] }]
  assertNoBadUnicode(buildGateRequest({ lines: wmLines, blocks: wmBlocks, kind: 'terminal', goal: emojiAt(WM_LIMITS.goalChars), design: 'predicates' }).request, 'wm-predicates')
  assertNoBadUnicode(buildGateRequest({ lines: wmLines, blocks: wmBlocks, kind: 'terminal', goal: emojiAt(WM_LIMITS.goalChars), design: 'choice' }).request, 'wm-choice')

  // 2. Decision questions compactText
  assertNoBadUnicode(compactText(emojiAt(10), 11), 'compactText-11')
  assertNoBadUnicode(compactText(emojiAt(10, '𠀀'), 11), 'compactText-cjk-ext-b')

  // 3. Turn memory (memoryMaterials & memoryEvidence)
  const fakeWiki = {
    pages: new Map([['ontology:s4', {
      id: 'ontology:s4',
      title: emojiAt(160),
      body: emojiAt(400),
      time: { slice: 'present', at: '2026-12-16' },
      provenance: { kind: 'user', by: null, basis: null },
      status: 'unknown',
      statusReadings: [],
    }]]),
    links: () => [],
  }
  const fakeResult = { memory: { status: 'ready', delivered: { 'ontology:s4': 'r1' }, picks: [] }, held: [] }
  assertNoBadUnicode(memoryMaterials(fakeResult, fakeWiki, { excerptChars: 400 }), 'memoryMaterials')
  assertNoBadUnicode(buildTurnMemoryEvidence(fakeResult, fakeWiki, { chars: 400 }), 'memoryEvidence')

  // 4. Briefing skeleton & Briefing engine
  assertNoBadUnicode(normalizeMaterials([{ alias: 'M1', title: emojiAt(80), excerpt: emojiAt(400), time: { slice: 'present', at: '2026-12-16' }, status: 'plan', links: [], held: false }]), 'skeleton-normalizeMaterials')
  const engine = createBriefingEngine({
    runText: async prompt => { assertNoBadUnicode(prompt, 'briefing-engine-prompt'); return emojiAt(120) },
    report: emojiAt(60),
    limits: { reportMax: 60, componentMax: 120 },
  })
  assertNoBadUnicode(await engine({ kind: 'briefing_component', part: 'P1', title: emojiAt(80), summary: emojiAt(100) }), 'briefing-engine-component')

  const flow = await runSkeletonFlow({
    request: emojiAt(400),
    answer: `${'가'.repeat(7999)}🚀후속`,
    materials: [{ alias: 'M1', title: emojiAt(80), excerpt: '2026-12-16 배포 12건', time: { slice: 'present', at: '2026-12-16' }, status: 'done', links: [], held: false }],
    candidates: [],
    egress: { allows: () => true },
    judge: { prepare: async d => d, run: async d => ({ status: 'decided', answers: Object.fromEntries((d.questions || []).map(q => [q.name, 0.9])) }), cancel: async () => {} },
    fill: async req => { assertNoBadUnicode(req, 'skeleton-fill-req'); return { title: emojiAt(80), items: {}, unfillable: [] } },
    observeOnly: false,
    allow: async () => true,
  })
  assertNoBadUnicode(flow, 'skeleton-flow')
})

test('Scenario 5: full multi-store cold reopen preserves parity and passes SQLite PRAGMA integrity_check on all DBs', async t => {
  const dir = makeTmpDir(t)
  let chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  let deskStore = openDeskStore({ dataDir: dir, ownerScope: OWNER_SCOPE, utcOffsetMinutes: 540 })
  let profileStore = openProfileStore({ dataDir: dir, ownerHash: OWNER_SCOPE })
  let ontologyStore = openOntologyStore({ dbPath: path.join(dir, 'ontology', 'ontology.sqlite') })
  const contextStore = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir] })
  let memoryEvidence = new MemoryEvidenceStore({ dataDir: dir, captures: contextStore })
  let fragmentLedger = openMemoryFragmentLedger({ dbPath: path.join(dir, 'fragments', 'ledger.sqlite') })
  let agentWiki = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'agent-main' })
  let bindings = openBriefingBindings({ dataDir: path.join(dir, 'briefing') })
  const { chat } = makeMockRuntime({ chatStore, profileStore })
  let workflow = await openWorkflowRuntime({ dataDir: dir, chat, ensureAuth: async () => true, getOwnerKey: () => OWNER_KEY })

  const d = profileStore.createDraft({
    name: '검증에이전트', avatar: { kind: 'emoji', value: '🧪', color: AVATAR_PALETTE[0] }, role: '검증',
    personality: { tone: 'concise', traits: ['정확'], speechNotes: '간결하게' }, expertise: ['검증'], instructions: '정확히 답한다.',
    toolPreferences: ['files.read'], model: { engine: 'codex', modelId: 'gpt-5.5', effort: 'medium' },
  })
  const prof = profileStore.activate(d.id, d.revision, null)
  deskStore.saveBoard('b-verify', { body: { version: 1, savedAt: Date.now(), agenda: { id: 'b-verify', title: '검증보드', memberCardIds: [], contextBindings: [], agents: [{ profileId: prof.id, scope: 'board' }] }, cards: [], shapes: [] }, expectedRevision: null })
  ontologyStore.importGraph({ schemaVersion: 1, generatedAt: '2026-12-16T01:00:00.000Z', nodes: [{ id: 'c-v', label: '검증', type: 'concept', layer: 'virtual', summary: '검증', body: '# 검증' }], edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [], prohibitions: [] })
  chatStore.createConversation({ clientThreadId: 't-verify', title: '검증대화', createdAt: Date.now() })
  chatStore.appendMessage({ clientThreadId: 't-verify', eventKey: 'ev-1', ts: Date.now(), localMessageId: 'lm-1', message: { id: 'lm-1', role: 'user', text: '안녕', status: 'complete' } })
  fragmentLedger.writeFragment({ scopeId: 'board:b-verify', idempotencyKey: 'f-1', kind: 'fact', title: '검증', content: '유지 확인', sourceRef: { id: 'board:b-verify', kind: 'board' }, consent: { granted: true, grantedAt: '2026-12-16T01:00:00.000Z', scope: 'board:b-verify', scopeId: 'board:b-verify' } })
  agentWiki.putPage({ agentId: 'agent-verify', id: 'page/v1', title: '검증 위키', body: '본문 유지' })
  bindings.set('33333333-3333-4333-8333-333333333333', { keys: ['c'.repeat(32)], trait: 'single', component: 'result_text', outputKey: 'k-v', conversationId: 'conv-v', version: 1, hash: 'c'.repeat(64) })

  await workflow.close()
  chatStore.close(); deskStore.close(); profileStore.close(); ontologyStore.close()
  memoryEvidence.close(); fragmentLedger.close(); agentWiki.close()

  // Verify PRAGMA integrity_check === 'ok' on every SQLite DB
  const dbs = []
  const walk = p => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.sqlite')) dbs.push(full)
    }
  }
  walk(dir)
  assert.ok(dbs.length >= 6, `expected >= 6 SQLite DBs, found ${dbs.length}`)
  for (const file of dbs) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const res = db.prepare('PRAGMA integrity_check').all()
      assert.equal(res.length, 1, `integrity_check row count mismatch on ${file}`)
      assert.equal(res[0].integrity_check, 'ok', `integrity_check failed on ${file}`)
    } finally { db.close() }
  }

  // Cold reopen parity
  chatStore = openChatStore({ dataDir: dir, ownerScope: OWNER_SCOPE })
  deskStore = openDeskStore({ dataDir: dir, ownerScope: OWNER_SCOPE, utcOffsetMinutes: 540 })
  profileStore = openProfileStore({ dataDir: dir, ownerHash: OWNER_SCOPE })
  ontologyStore = openOntologyStore({ dbPath: path.join(dir, 'ontology', 'ontology.sqlite') })
  fragmentLedger = openMemoryFragmentLedger({ dbPath: path.join(dir, 'fragments', 'ledger.sqlite') })
  agentWiki = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'agent-main' })
  bindings = openBriefingBindings({ dataDir: path.join(dir, 'briefing') })
  t.after(() => {
    chatStore.close(); deskStore.close(); profileStore.close(); ontologyStore.close()
    fragmentLedger.close(); agentWiki.close()
  })

  assert.equal(chatStore.listMessages('t-verify').messages.length, 1)
  assert.deepEqual(deskStore.listBoards().boards.map(b => b.boardId), ['b-verify'])
  assert.equal(profileStore.list().profiles.length, 1)
  assert.equal(ontologyStore.readGraph().nodes.length, 1)
  assert.equal(fragmentLedger.listActiveFragments({ scopeId: 'board:b-verify' }).length, 1)
  assert.equal(agentWiki.listIndex({ agentId: 'agent-verify' }).count, 1)
  assert.equal(bindings.has('33333333-3333-4333-8333-333333333333'), true)
})
