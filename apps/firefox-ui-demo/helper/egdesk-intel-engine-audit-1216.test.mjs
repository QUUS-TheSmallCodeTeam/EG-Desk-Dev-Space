// 임시 이름(승인 대기): Round 2026-12-16 Context, Ontology Lifecycle & Engine Helpers audit regression suite.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { ContextRuntime, MAX_SPILLS_PER_RUN } from './egdesk-context-runtime.mjs'
import { openOntologyDraftLifecycleStore } from './egdesk-ontology-draft-lifecycle.mjs'
import {
  answerFacts,
  dateIn,
  dateMatches,
  enumerateSkeleton,
  factAnchors,
  runSkeletonFlow,
  trimCopular,
  versionOf,
} from './egdesk-briefing-skeleton.mjs'
import {
  assertNoSecrets,
  computeMetrics,
  metricsScreen,
  optionCounts,
  permuteRequest,
  retryingClient,
  runScreenEval,
  scoreScreenCase,
} from './egdesk-decision-compare.mjs'
import { createAntigravityLiveBrowserObserver } from './antigravity-live-browser-observer.mjs'
import {
  excerptOf,
  resolveSourceRoot,
  screenAreaOptions,
  screenContextPacket,
  screenIndexOf,
} from './egdesk-screen-context.mjs'
import {
  attentionOf,
  messageEvidence,
  pointerPrompt,
  runContext,
  waitSummary,
  wherePhrase,
  withoutRepeats,
  writerPrompt,
} from './egdesk-conversation-flow.mjs'
import {
  speechSplitQuestions,
  splitLabels,
} from './egdesk-speech-grounding.mjs'
import {
  createAntigravitySingleToolRpcWrapper,
  createCodexSingleToolController,
} from './egdesk-engine-single-mcp.mjs'
import {
  createSystemResourceMonitor,
  parseLinuxDefaultInterface,
  parseLinuxNetworkCounters,
  parseMacDefaultInterface,
  parseMacNetworkCounters,
  parseWindowsNetworkCounters,
} from './system-resource-monitor.mjs'

function makePrivateDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ============================================================================
// 1. egdesk-context-runtime.mjs
// ============================================================================

test('D1.1 context-runtime: readOutput & listOutputVersions work with getAuthority-only runtime and enforce Claude conversation scope', async () => {
  const outputs = [
    { id: 'out-1', outputKey: 'k1', version: 1, conversationId: 'conv-a', createdAt: 10 },
    { id: 'out-2', outputKey: 'k1', version: 1, conversationId: 'conv-b', createdAt: 20 },
  ]
  const store = {
    async readOutput(_owner, id) {
      const output = outputs.find(o => o.id === id)
      return { output, markdown: '# ok' }
    },
    async listOutputs(_owner, predicate) {
      return outputs.filter(predicate)
    },
  }
  const rtCodex = new ContextRuntime({
    store,
    getAuthority: () => ({ engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }),
  })
  const read = await rtCodex.readOutput('out-1')
  assert.equal(read.output.id, 'out-1')
  const listed = await rtCodex.listOutputVersions({ conversationId: 'conv-a' })
  assert.equal(listed.outputs.length, 1)

  const rtClaude = new ContextRuntime({
    store,
    getAuthority: () => ({ engineId: 'claude', engineProfileId: 'p1', ownerKey: 'acct-c', epoch: 2, conversationId: 'conv-a' }),
  })
  await assert.rejects(rtClaude.readOutput('out-2'), { code: 'CONTEXT_THREAD_MISMATCH' })
  await assert.rejects(rtClaude.listOutputVersions({ conversationId: 'conv-b' }), { code: 'CONTEXT_THREAD_MISMATCH' })
  const own = await rtClaude.readOutput('out-1')
  assert.equal(own.output.id, 'out-1')
})

test('D1.2 context-runtime: concurrent spillToolOutput calls cannot bypass MAX_SPILLS_PER_RUN', async () => {
  let seq = 0
  const store = {
    async captureToolOutput(_owner, _run, _payload, { assertActive }) {
      assertActive()
      await new Promise(resolve => setTimeout(resolve, 10))
      const id = `spill-${++seq}`
      return { sourceId: id, kind: 'tool-output', lines: 5 }
    },
    async bindToolOutput() {
      await new Promise(resolve => setTimeout(resolve, 10))
    },
  }
  const auth = { engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }
  const rt = new ContextRuntime({ store, getAuthority: () => auth })
  const run = { conversationId: 'c1', runId: 'r1', answerId: 'a1', clientThreadId: 't1', status: 'inProgress', engineId: 'codex' }
  rt.bindings.set(rt.bindingKey(run), {
    conversationId: 'c1',
    runId: 'r1',
    answerId: 'a1',
    clientThreadId: 't1',
    authority: auth,
    ownerKey: 'acct-1',
    capabilities: { read: true },
    readerConfiguration: {},
    sourceIds: [],
    captures: [],
    spills: [],
    controllers: new Set(),
  })

  const totalAttempts = MAX_SPILLS_PER_RUN + 4
  const settled = await Promise.allSettled(
    Array.from({ length: totalAttempts }, (_, i) => rt.spillToolOutput(run, { text: `body-${i}`, tool: 'egdesk_test' })),
  )
  const ok = settled.filter(r => r.status === 'fulfilled')
  const rejected = settled.filter(r => r.status === 'rejected')
  assert.equal(ok.length, MAX_SPILLS_PER_RUN)
  assert.equal(rejected.length, 4)
  assert.ok(rejected.every(r => r.reason?.code === 'SPILL_LIMIT'))
  assert.equal(rt.bindings.get(rt.bindingKey(run)).spills.length, MAX_SPILLS_PER_RUN)
})

test('D1.3 context-runtime: prepare rejects non-object body and non-object contextCapabilities with INVALID_CONTEXT', async () => {
  const rt = new ContextRuntime({
    store: {},
    getAuthority: () => ({ engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }),
  })
  await assert.rejects(rt.prepare(null), { code: 'INVALID_CONTEXT' })
  await assert.rejects(rt.prepare({ contextCapabilities: [] }), { code: 'INVALID_CONTEXT' })
  await assert.rejects(rt.prepare({ contextCapabilities: 123 }), { code: 'INVALID_CONTEXT' })
})

test('D1.4 context-runtime: briefingTarget rejects array target and primitive/extra-key/non-integer range', async () => {
  const auth = { engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }
  const rt = new ContextRuntime({
    store: {
      async getCapture(_o, id) { return { sourceId: id, hash: 'h1', sourceRef: {} } },
      async readBlob() { return Buffer.from('line1\nline2\n') },
      async inspect() { return {} },
    },
    getAuthority: () => auth,
  })
  const binding = { ownerKey: 'acct-1', sourceIds: ['s1'], captures: [] }
  const run = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
  await assert.rejects(rt.briefingTarget(run, binding, [], () => {}), { code: 'INVALID_BRIEFING_TARGET' })
  await assert.rejects(rt.briefingTarget(run, binding, { sourceId: 's1', range: 123 }, () => {}), { code: 'INVALID_BRIEFING_TARGET' })
  await assert.rejects(rt.briefingTarget(run, binding, { sourceId: 's1', range: { startLine: 1, endLine: 2, packetId: 'inject' } }, () => {}), { code: 'INVALID_BRIEFING_TARGET' })
  await assert.rejects(rt.briefingTarget(run, binding, { sourceId: 's1', range: { startLine: 1.5, endLine: 2 } }, () => {}), { code: 'INVALID_BRIEFING_TARGET' })
  const valid = await rt.briefingTarget(run, binding, { sourceId: 's1', range: { startLine: 1, endLine: 2 } }, () => {})
  assert.equal(valid.sourceId, 's1')
})

test('D1.5 context-runtime: noteSourceEvent matches normalized paths & Korean NFC/NFD; reset(codex) preserves orphaned Claude entries', () => {
  const rt = new ContextRuntime({
    store: {},
    getAuthority: () => ({ engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }),
  })
  rt.noteRoot({ rootId: 'r1', absolutePath: '/tmp/egdesk-root' })
  const nfcRel = '보고서/요약.md'.normalize('NFC')
  const nfdRel = '보고서/요약.md'.normalize('NFD')
  rt.trackPending('acct-1', [
    { sourceId: 'src-loc', kind: 'file', sourceRef: { location: { rootId: 'r1', relativePath: nfcRel } } },
    { sourceId: 'src-path', kind: 'file', sourceRef: { path: `/tmp/egdesk-root/./${nfcRel}` } },
  ])
  const staleCount = rt.noteSourceEvent({
    topic: 'file.changed',
    payload: { rootId: 'r1', relativePath: nfdRel },
  })
  assert.equal(staleCount, 2)

  const claudeOwner = 'egdesk-context:claude:["prof-c","acct-1"]'
  rt.pendingSources.set('claude-src', { ownerKey: claudeOwner, entry: { sourceId: 'claude-src', kind: 'file', state: 'active' } })
  rt.reset({ engineId: 'codex' })
  assert.equal(rt.pendingSources.has('claude-src'), true)
  assert.equal(rt.pendingSources.has('src-loc'), false)
})

// ============================================================================
// 2. egdesk-ontology-draft-lifecycle.mjs
// ============================================================================

test('D2.1 ontology-draft-lifecycle: canonicalJson preserves own "__proto__" key losslessly', (t) => {
  const dir = makePrivateDir(t, 'egd-ont-proto-')
  const store = openOntologyDraftLifecycleStore({ dbPath: path.join(dir, 'lifecycle.sqlite') })
  t.after(() => store.close())

  const changesWithProto = JSON.parse('{"__proto__":{"role":"kept"},"alpha":1}')
  const draft = store.createDraft({
    draftId: 'draft-proto-1',
    targetId: 'concept:alpha',
    statement: 'Test proto key preservation',
    changeKind: 'update_concept',
    changes: changesWithProto,
    evidenceRefs: ['ev:1'],
  })
  assert.equal(Object.hasOwn(draft.changes, '__proto__'), true)
  assert.deepEqual(draft.changes['__proto__'], { role: 'kept' })
  assert.equal(draft.changes.alpha, 1)
})

test('D2.2 ontology-draft-lifecycle: canonicalJson rejects sparse array carrying extra non-index property', (t) => {
  const dir = makePrivateDir(t, 'egd-ont-sparse-')
  const store = openOntologyDraftLifecycleStore({ dbPath: path.join(dir, 'lifecycle.sqlite') })
  t.after(() => store.close())

  const sparseWithExtra = new Array(1)
  sparseWithExtra.extra = 'hide-hole'
  assert.throws(
    () => store.createDraft({
      draftId: 'draft-sparse-1',
      targetId: 'concept:beta',
      statement: 'Sparse test',
      changes: { arr: sparseWithExtra },
      evidenceRefs: ['ev:1'],
    }),
    { code: 'ONTOLOGY_DRAFT_INVALID_INPUT' },
  )
})

test('D2.4 ontology-draft-lifecycle: updateDraft, validateDraft, and promoteDraft symmetrically reject implicit promote/activate flags', (t) => {
  const dir = makePrivateDir(t, 'egd-ont-flags-')
  const store = openOntologyDraftLifecycleStore({ dbPath: path.join(dir, 'lifecycle.sqlite') })
  t.after(() => store.close())

  store.createDraft({
    draftId: 'draft-flag-1',
    targetId: 'concept:gamma',
    statement: 'Flag symmetry test',
    evidenceRefs: ['ev:1'],
  })
  assert.throws(() => store.updateDraft({ draftId: 'draft-flag-1', activateScope: 'scope:a' }), { code: 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED' })
  assert.throws(() => store.validateDraft({ draftId: 'draft-flag-1', autoPromote: true }), { code: 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED' })
  assert.throws(() => store.validateDraft({ draftId: 'draft-flag-1', autoActivate: true }), { code: 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED' })
  assert.throws(() => store.validateDraft({ draftId: 'draft-flag-1', activateScope: 'scope:a' }), { code: 'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED' })
  assert.equal(store.validateDraft({ draftId: 'draft-flag-1' }).ok, true)
  assert.throws(() => store.promoteDraft({ draftId: 'draft-flag-1', activateScope: 'scope:a' }), { code: 'ONTOLOGY_DRAFT_SEPARATE_ACTIVATION_REQUIRED' })
})

// ============================================================================
// 3. egdesk-briefing-skeleton.mjs
// ============================================================================

test('D3.1 briefing-skeleton: answerFacts handles pathological unclosed brackets in O(N) without ReDoS', { timeout: 5000 }, () => {
  const payload1 = '['.repeat(28_000)
  const payload2 = '[a]('.repeat(18_000)
  const start = performance.now()
  const r1 = answerFacts(payload1)
  const r2 = answerFacts(payload2)
  const elapsed = performance.now() - start
  assert.ok(elapsed < 150, `Expected linear O(N) runtime (<150ms), got ${elapsed.toFixed(1)}ms`)
  assert.ok(Array.isArray(r1.facts))
  assert.ok(Array.isArray(r2.facts))
  const normal = answerFacts('- [항목 A](/abs/path/a.md): 11월 6일 v1 확정\n- [항목 B](/abs/path/b.md): 11월 9일 v2 확정')
  assert.deepEqual(normal.facts, ['항목 A: 11월 6일 v1 확정', '항목 B: 11월 9일 v2 확정'])
})

test('D3.2 briefing-skeleton: withJudgedVersions compares numeric alias indices (M10 > M2, not lexicographic)', () => {
  const materials = Array.from({ length: 10 }, (_, i) => ({
    title: `항목 ${i + 1}`,
    text: `내용 ${i + 1}`,
    at: '2026-11-10',
  }))
  const scene = enumerateSkeleton({ materials, versionPairs: [['M2', 'M10']] })
  const m2 = scene.materials.find(m => m.alias === 'M2')
  const m10 = scene.materials.find(m => m.alias === 'M10')
  assert.ok(m10.links.some(l => l.type === 'supersedes' && l.to === 'M2'), 'M10 must supersede M2')
  assert.equal(m2.links.some(l => l.type === 'supersedes' && l.to === 'M10'), false, 'M2 must not supersede M10')
})

test('D3.3 briefing-skeleton: coverage without answer preserves exact material alias when an earlier material has empty text', async () => {
  const materials = [
    { id: 'm1', title: '빈 메모', text: '', at: '2026-11-01', status: 'done' },
    { id: 'm2', title: '가격 결정', text: '최종 금액은 500만원으로 확정됨.', at: '2026-11-02', status: 'done', links: [{ type: 'follows_from', to: 'm1' }] },
    { id: 'm3', title: '일정 결정', text: '배포일은 11월 15일로 확정됨.', at: '2026-11-03', status: 'done', links: [{ type: 'follows_from', to: 'm2' }] },
  ]
  const judge = {
    async prepare(dto) { return { status: 'prepared', ticket: dto, preview: {} } },
    async cancel() {},
    async run(dto) {
      const answers = {}
      for (const q of dto.questions) {
        if (q.kind === 'several') answers.several = 0.95
        else if (q.kind === 'one_sentence') answers.one_sentence = 0.05
        else if (q.kind === 'about') answers[`about_${q.material}`] = 0.95
        else if (q.kind === 'happened') answers[`happened_${q.material}`] = 0.95
        else if (q.kind === 'fact') answers[`fact_${q.material}`] = 0.95
        else if (q.kind === 'slot') answers[`slot_${q.part}_r${q.row}${q.side ? `_${q.side}` : ''}`] = 0.95
        else if (q.kind === 'step') answers[`step_${q.part}`] = 0.95
        else if (q.kind === 'onboard') answers[`onboard_${q.fact}`] = 0.95
        else if (q.kind === 'stated') answers[`stated_${q.fact}`] = 0.95
      }
      return { status: 'ok', answers }
    },
  }
  const fill = async ({ guide }) => ({
    title: '일정과 가격 정리',
    items: Object.fromEntries(guide.items.map(item => [item.id, {
      text: '확정된 가격과 일정을 순서대로 보여줍니다.',
      slots: {
        title: '진행 순서',
        lines: item.materials.map(a => ({ label: a === 'M1' ? '2026-11-01' : a === 'M2' ? '2026-11-02' : '2026-11-03', text: '확정 내용 정리', from: a })),
      },
    }])),
  })
  const res = await runSkeletonFlow({ request: '진행 내용 정리해줘', answer: '', materials, judge, fill })
  assert.equal(res.status, 'presented')
  assert.equal(res.coverage.facts.length, 2)
  assert.deepEqual(res.coverage.facts[0].cites, ['M2'])
  assert.deepEqual(res.coverage.facts[1].cites, ['M3'])
})

test('D3.4 briefing-skeleton: Korean NFD inputs work in versionOf, dateIn, dateMatches, trimCopular, factAnchors', () => {
  assert.deepEqual(versionOf('견적서 2차'.normalize('NFD')), { base: '견적서', n: 2 })
  assert.deepEqual(versionOf('견적서 버전 3'.normalize('NFD')), { base: '견적서', n: 3 })
  assert.deepEqual(dateIn('11월 6일'.normalize('NFD')), { month: 11, day: 6 })
  assert.equal(dateMatches({ month: 11, day: 6 }, { at: null, text: '11월 6일 확정'.normalize('NFD') }), true)
  assert.equal(trimCopular('11월 6일 v1 발송 순서이고'.normalize('NFD')), '11월 6일 v1 발송 순서')
  const anchors = factAnchors('11월 6일 2차 총 300원'.normalize('NFD'))
  assert.deepEqual(anchors.dates, [{ month: 11, day: 6 }])
  assert.deepEqual(anchors.versions, [2])
  assert.deepEqual(anchors.amounts, ['300'])
})

// ============================================================================
// 4. egdesk-decision-compare.mjs
// ============================================================================

test('D4.1 decision-compare: prototype-key safety in permuteRequest, optionCounts, computeMetrics, metricsScreen', () => {
  const sampleReq = { questions: [{ type: 'choice', choices: [{ value: 'a' }, { value: 'b' }] }] }
  assert.throws(() => permuteRequest(sampleReq, 'toString'), RangeError)
  assert.throws(() => permuteRequest(sampleReq, 'constructor'), RangeError)

  const counts = optionCounts([{ step: 'toString', options: 9 }, { step: 'area', options: 4 }])
  assert.equal(counts.area, 4)
  assert.equal(Object.hasOwn(counts, 'toString'), false)

  const metrics = computeMetrics({
    providers: [{ name: 'p1', thresholds: {} }],
    records: [
      { provider: 'p1', scenario: 's1', task: 'fact', variant: 'orig', error: 'toString', correct: null, confident: false, latencies: [10], calls: 1 },
      { provider: 'p1', scenario: 's2', task: 'fact', variant: 'orig', error: '__proto__', correct: null, confident: false, latencies: [10], calls: 1 },
    ],
    calls: 2,
    maxCalls: 10,
    capped: false,
    variants: ['orig'],
  })
  assert.equal(metrics.providers.p1.errorCodes.toString, 1)
  assert.equal(Object.getOwnPropertyDescriptor(metrics.providers.p1.errorCodes, '__proto__')?.value, 1)

  const screenMetrics = metricsScreen({
    providers: [{ name: 'p1' }],
    records: [{
      provider: 'p1',
      status: 'toString',
      error: null,
      score: { areaHit: false, areaFile: false, elements: { recall: null, precision: null }, files: { recall: null, precision: null }, tables: { recall: null, precision: null }, steps: 1, ms: 10 },
    }],
  })
  assert.equal(screenMetrics.p1.status.toString, 1)
})

test('D4.2 decision-compare: retryingClient rejects zero, negative, and NaN rpm', () => {
  assert.throws(() => retryingClient({ decide: async () => ({}) }, { rpm: 0 }), RangeError)
  assert.throws(() => retryingClient({ decide: async () => ({}) }, { rpm: -5 }), RangeError)
  assert.throws(() => retryingClient({ decide: async () => ({}) }, { rpm: NaN }), RangeError)
})

test('D4.3 decision-compare: runScreenEval resets lastFailureRateLimited between cases', async () => {
  let calls = 0
  const map = { elements: [{ id: 'e1', file: 'a.mjs', fn: 'draw', line: 1, ariaLabel: '확인' }] }
  const evalOut = await runScreenEval({
    providers: [{
      name: 'p1',
      client: {
        async decide() {
          calls++
          if (calls === 1) throw Object.assign(new Error('429'), { code: 'rate_limited', status: 429 })
          throw new Error('plain network failure')
        },
      },
    }],
    cases: [
      { id: 'c1', text: '첫 번째 확인 버튼' },
      { id: 'c2', text: '두 번째 확인 버튼' },
    ],
    map,
    budgetMs: 1000,
    retryWaits: [],
    clock: (() => { let t = 0; return () => (calls === 1 ? (t += 10000) : 0) })(),
  })
  assert.equal(evalOut.records[0].notJudged, true)
  // Case 2 fails by budget before calling provider.guarded.decide -> must NOT inherit Case 1's rate limit
  assert.equal(evalOut.records[1].notJudged, undefined)
})

test('D4.4 decision-compare: scoreScreenCase does not falsely match empty cleaned window/panel name', () => {
  const scored = scoreScreenCase(
    { picked: { area: [{ type: 'panel', label: 'panel' }], elements: [], code: [], data: [] }, steps: [] },
    { elements: ['설정 버튼'] },
  )
  assert.equal(scored.areaHit, false)
})

test('D4.5 decision-compare: assertNoSecrets handles undefined & detects JSON-escaped secrets', () => {
  assert.equal(assertNoSecrets(undefined, ['sk-secret-123456']), '')
  assert.throws(() => assertNoSecrets({ token: 'sk-"quoted"-12345' }, ['sk-"quoted"-12345']), /credential/)
})

// ============================================================================
// 5. antigravity-live-browser-observer.mjs
// ============================================================================

function makeObserverHarness() {
  const cancelled = []
  const unbound = []
  let resolveObserve
  const browserTransport = {
    hasClient: () => true,
    bindRun() {},
    unbindRun(id) { unbound.push(id) },
  }
  const browserToolService = {
    prepare: ({ selectedSources }) => ({ selectedSources }),
    bind: async (_run, sel) => ({
      cards: sel.selectedSources.map(s => ({
        cardId: s.sourceRef.viewId,
        privateBrowsing: s.sourceRef.viewId === 'c-priv',
        ui: {},
      })),
    }),
    cancelRun: async run => { cancelled.push(run.runId) },
    dispatch: () => new Promise(resolve => { resolveObserve = resolve }),
  }
  const makeSrc = (id, viewId, uri, threadId = 'ct-1') => ({
    id,
    kind: 'browser',
    title: 'Page',
    selectedByUser: true,
    browserToolPermission: 'observe',
    sourceRef: { viewId, uri },
    browserToolIdentity: { privateBrowsingId: 0, browserIdentity: { privateBrowsingId: 0 } },
    browserToolSelection: { token: `tok-${id}`, threadId },
  })
  const observer = createAntigravityLiveBrowserObserver({ browserTransport, browserToolService })
  return { observer, makeSrc, cancelled, unbound, getResolveObserve: () => resolveObserve }
}

test('D5.3 antigravity-live-browser-observer: duplicate viewId selection (opaque + non-opaque) is rejected', async () => {
  const { observer, makeSrc } = makeObserverHarness()
  assert.throws(
    () => observer.prepareTurn({
      clientThreadId: 'ct-1',
      selectedSources: [
        makeSrc('s1', 'card-dup', 'https://accounts.google.com/signin'),
        makeSrc('s2', 'card-dup', 'https://example.com/public'),
      ],
    }),
    { code: 'INVALID_BROWSER_SELECTION' },
  )
  await observer.dispose()
})

test('D5.4 antigravity-live-browser-observer: boundCard top-level privateBrowsing is not masked by truthy boundCard.ui', async () => {
  const { observer, makeSrc } = makeObserverHarness()
  const prepPriv = observer.prepareTurn({
    clientThreadId: 'ct-priv',
    selectedSources: [makeSrc('sp', 'c-priv', 'https://example.com/ok', 'ct-priv')],
  })
  const handlePriv = await observer.bindTurn(prepPriv, { threadId: 'th-priv' })
  assert.equal(observer.listLiveCards({ threadId: 'th-priv' })[0].opaque, true)
  await handlePriv.release()
  await observer.dispose()
})

test('D5.1 & D5.2 antigravity-live-browser-observer: setThreadId releases prior binding & post-release observe returns null', async () => {
  const { observer, makeSrc, cancelled, unbound, getResolveObserve } = makeObserverHarness()
  const p1 = observer.prepareTurn({ clientThreadId: 'ct-a', selectedSources: [makeSrc('sa', 'card-a', 'https://example.com/a', 'ct-a')] })
  const p2 = observer.prepareTurn({ clientThreadId: 'ct-b', selectedSources: [makeSrc('sb', 'card-b', 'https://example.com/b', 'ct-b')] })
  const h1 = await observer.bindTurn(p1, { threadId: 'th-shared' })
  const h2 = await observer.bindTurn(p2, { threadId: 'th-other' })
  assert.equal(observer.activeBindings(), 2)
  h2.setThreadId('th-shared')
  assert.equal(observer.activeBindings(), 1)
  assert.ok(cancelled.includes(h1.liveRunId))

  const inflight = observer.observeLiveCard('card-b', { threadId: 'th-shared' })
  await new Promise(resolve => setImmediate(resolve))
  await h2.release()
  getResolveObserve()({ snapshot: { url: 'https://example.com/b', title: 'Leaked', text: ['SECRET TEXT'] } })
  const obs = await inflight
  assert.equal(obs, null)
  assert.equal(observer.stats().observed, 0)
  assert.ok(unbound.includes(h2.liveRunId))
  await observer.dispose()
})

// ============================================================================
// 7. egdesk-screen-context.mjs
// ============================================================================

test('D7.1 screen-context: excerptOf blocks symlink escape outside source.root & resolveSourceRoot blocks null byte', (t) => {
  const base = makePrivateDir(t, 'egd-screen-audit-')
  const root = path.join(base, 'repo')
  fs.mkdirSync(root, { recursive: true })
  const outside = path.join(base, 'secret.txt')
  fs.writeFileSync(outside, 'function leak() {\n  return "TOP_SECRET_OUTSIDE_ROOT"\n}\n')
  const inside = path.join(root, 'inside.mjs')
  fs.writeFileSync(inside, 'function safeFn() {\n  return 1\n}\n')
  fs.symlinkSync(outside, path.join(root, 'escape.mjs'))

  assert.deepEqual(excerptOf({ file: 'escape.mjs', symbol: 'leak', line: 1, kind: 'draws' }, { source: { root } }), { reason: 'location' })
  const okEx = excerptOf({ file: 'inside.mjs', symbol: 'safeFn', line: 1, kind: 'draws' }, { source: { root } })
  assert.ok(Array.isArray(okEx.lines) && okEx.lines.length >= 2)
  assert.equal(resolveSourceRoot({ root: { rel: 'sub\0evil' } }, '/tmp/map.json'), null)
})

test('D7.2 & D7.3 screen-context: null edges/handlers/missing columns safe & Korean NFD/NFC label matching works', () => {
  const map = {
    elements: [{ id: 'e1', file: 'ui.mjs', fn: 'render', line: 10, ariaLabel: '설정', handlers: [null, { file: 'ui.mjs', symbol: 'onClick', line: 20 }] }],
    edges: [null],
  }
  const index = screenIndexOf(map)
  const packet = screenContextPacket({
    chosen: {
      area: [{ type: 'area', label: 'screen area: "설정"', area: [...index.areas.values()][0] }],
      elements: [{ el: map.elements[0], probability: 0.9 }],
      code: [],
      data: [{ kind: 'table', id: 'db#items', label: 'table items', table: 'items', module: 'store.mjs' }],
    },
    snapshot: { controls: [{ label: '설정'.normalize('NFD') }], windows: [], panels: [] },
    db: { stores: [{ name: 'main', kind: 'store', tables: [{ name: 'items', rows: 3 }] }] },
    index,
  })
  assert.match(packet, /onClick/)
  assert.match(packet, /a control with this label is on the screen now/)
  const opts = screenAreaOptions({
    snapshot: { controls: [{ label: '설정'.normalize('NFD') }] },
    index,
    limits: { windows: 5, panels: 5, areas: 10, areaOptions: 10, areaPerFile: 5, areaLabels: 3 },
    messageWords: ['설정'.normalize('NFD')],
  })
  assert.ok(opts.some(o => o.value.includes('(visible now)')))
})

// ============================================================================
// 8. egdesk-conversation-flow.mjs
// ============================================================================

test('D8.1 & D8.3 conversation-flow: prototype-key safety and NaN/Infinity seconds in prompts', () => {
  assert.equal(wherePhrase({ where: 'toString', distance: 'constructor' }), 'elsewhere on the desk')
  const ev = messageEvidence({ kind: 'pointer', attention: { kind: 'toString', where: 'constructor', distance: 'valueOf' } })
  assert.doesNotMatch(ev[0].text, /native code|function/)
  const pp = pointerPrompt({ kind: 'toString', where: 'constructor' })
  assert.doesNotMatch(pp, /native code|function/)
  const rc = runContext({
    run: { activities: [{ kind: 'commandExecution', status: 'inProgress', detail: {} }] },
    heartbeatFacts: {
      sinceUserMs: NaN,
      sinceEngineMs: Infinity,
      stepsDone: 0,
      internalMs: 5000,
      sources: { engine_commands: { terminal: 'running', runningMs: 3000, terminalState: 'toString' } },
    },
    flow: { sent: [{ kind: 'toString', at: 1000, text: 'hello' }] },
    facts: {},
    userText: 'hi',
  })
  assert.doesNotMatch(rc.text, /native code|function|NaN|Infinity/)
  const wpWait = writerPrompt('explain_wait', { waits: [{ what: 'toString', seconds: 10 }, { what: 'command_running', seconds: 8 }] })
  assert.doesNotMatch(wpWait, /NaN|Infinity|native code|undefined/)
  assert.match(wpWait, /0 seconds/)
  const wpStalled = writerPrompt('stalled', {})
  assert.doesNotMatch(wpStalled, /NaN|Infinity/)
})

test('D8.2 conversation-flow: waitSummary & attentionOf tolerate null source rows', () => {
  assert.deepEqual(waitSummary({ sources: { broken: null, ok: { waitingOn: 'command_running', waitingOnMs: 2000 } } }), [{ what: 'command_running', seconds: 2 }])
  assert.equal(attentionOf({ sources: { broken: null } }), null)
})

test('D8.4 conversation-flow: withoutRepeats handles Korean NFC/NFD equivalence and non-array intermediates', () => {
  const nfc = '잠시만 기다려 주세요 지금 확인하고 있습니다.'
  const nfd = nfc.normalize('NFD')
  assert.equal(withoutRepeats(`${nfd} 최종 결과는 완료입니다.`, [nfc]), '최종 결과는 완료입니다.')
  assert.equal(withoutRepeats('결과입니다.', null), '결과입니다.')
})

// ============================================================================
// 9. egdesk-speech-grounding.mjs
// ============================================================================

test('D9.1 speech-grounding: splitTable ignores prototype-key wording values', () => {
  const spans = [{ start: 0, end: 10 }]
  const qs = speechSplitQuestions(spans, '테스트 문장입니다.', { wording: { own: 'toString', other: 'constructor' } })
  assert.ok(qs.length > 0)
})

test('D9.2 speech-grounding: splitLabels handles null/undefined safely', () => {
  assert.deepEqual(splitLabels(null), { source: 'unknown', time: 'unknown' })
  assert.deepEqual(splitLabels(undefined), { source: 'unknown', time: 'unknown' })
})

// ============================================================================
// 10. egdesk-engine-single-mcp.mjs
// ============================================================================

test('D10.1 & D10.3 engine-single-mcp: guidance marks failed card read unavailable & tolerates null tools/cards', async () => {
  const wrapper = createAntigravitySingleToolRpcWrapper({ port: 39999, fetchImpl: async () => { throw new Error('offline') }, readFile: () => '' })
  const failingInner = async (rpc) => {
    if (rpc.method === 'tools/list') {
      return { jsonrpc: '2.0', id: rpc.id, result: { tools: [null, { name: 'egdesk_list_cards', description: 'list', inputSchema: { type: 'object', properties: {} } }] } }
    }
    if (rpc.method === 'tools/call' && rpc.params?.name === 'egdesk_list_cards') {
      return { jsonrpc: '2.0', id: rpc.id, result: { isError: true, content: [{ type: 'text', text: '{"error":"unavailable"}' }] } }
    }
    return { jsonrpc: '2.0', id: rpc.id, result: {} }
  }
  const guideErr = await wrapper.rpcWrapper(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    { boardId: 'board-a' },
    'nonce-err',
    failingInner,
  )
  const guideErrBody = JSON.parse(guideErr.result.content[0].text)
  assert.equal(guideErrBody.context.visibleCardsRead, false)
  assert.equal(guideErrBody.context.selectedCardsRead, false)
})

test('D10.2 engine-single-mcp: direct calls (sessionNonce=null) isolate distinct board scopes', async () => {
  const wrapper = createAntigravitySingleToolRpcWrapper({ port: 39999, fetchImpl: async () => { throw new Error('offline') }, readFile: () => '' })
  const seenBoards = []
  const scopedInner = async (rpc, ctx) => {
    if (rpc.method === 'tools/list') {
      return { jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'egdesk_list_cards', description: 'list', inputSchema: { type: 'object', properties: {} } }] } }
    }
    seenBoards.push(ctx?.boardId)
    return { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ cards: [null, { cardId: `card-${ctx.boardId}`, type: 'memo', title: ctx.boardId }] }) }] } }
  }
  const gA = await wrapper.rpcWrapper({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: {} } }, { boardId: 'board-a' }, null, scopedInner)
  const gB = await wrapper.rpcWrapper({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk', arguments: {} } }, { boardId: 'board-b' }, null, scopedInner)
  assert.equal(JSON.parse(gA.result.content[0].text).context.board.id, 'board-a')
  assert.equal(JSON.parse(gB.result.content[0].text).context.board.id, 'board-b')
  assert.deepEqual(seenBoards, ['board-a', 'board-b'])
})

test('D10.4 engine-single-mcp: Codex single-tool controller drops response after unbindThread', async () => {
  let resolveGuidance
  const responses = []
  const delivered = []
  const ctrl = createCodexSingleToolController({
    respond: (...args) => { responses.push(args) },
    getGuidanceContext: () => new Promise(resolve => { resolveGuidance = resolve }),
  })
  ctrl.bindThread('th-1', [{ type: 'function', name: 'egdesk_list_context', description: 'list', inputSchema: { type: 'object', properties: {} } }])
  const handled = ctrl.interceptServerRequest(
    { id: 10, method: 'item/tool/call', params: { threadId: 'th-1', tool: 'egdesk', arguments: {} } },
    undefined,
    msg => delivered.push(msg),
  )
  assert.equal(handled, true)
  ctrl.unbindThread('th-1')
  resolveGuidance({ bridgeOrigin: 'http://127.0.0.1:0', reachable: false, status: 'unavailable', unavailable: [] })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(responses.length, 0)
  assert.equal(delivered.length, 0)
})

// ============================================================================
// 11. system-resource-monitor.mjs
// ============================================================================

test('D11.1 system-resource-monitor: Windows empty/null/boolean Metric does not coerce to 0 and hijack default route', () => {
  const winOut = JSON.stringify({
    routes: [
      { InterfaceAlias: 'BrokenEmpty', Metric: '' },
      { InterfaceAlias: 'BrokenNull', Metric: null },
      { InterfaceAlias: 'BrokenBool', Metric: false },
      { InterfaceAlias: 'RealWiFi', Metric: '25' },
    ],
    stats: [
      { Name: 'BrokenEmpty', ReceivedBytes: '999', SentBytes: '999' },
      { Name: 'BrokenNull', ReceivedBytes: '999', SentBytes: '999' },
      { Name: 'BrokenBool', ReceivedBytes: '999', SentBytes: '999' },
      { Name: 'RealWiFi', ReceivedBytes: '100', SentBytes: '200' },
    ],
  })
  assert.deepEqual(parseWindowsNetworkCounters(winOut), { interface: 'RealWiFi', rxBytes: 100n, txBytes: 200n })
})

test('D11.2 system-resource-monitor: interface parsers reject non-string Symbol and leading-hyphen option injection', () => {
  assert.equal(parseMacDefaultInterface(Symbol('bad')), null)
  assert.equal(parseMacDefaultInterface(null), null)
  assert.equal(parseMacDefaultInterface('  interface: -I\n'), null)
  assert.equal(parseMacNetworkCounters('-I 1500 <Link#1> 1 0 100 1 0 200 0', '-I'), null)
  assert.equal(parseLinuxDefaultInterface('-bad 00000000 00000000 0001 0 0 1 00000000'), null)
  assert.equal(parseLinuxNetworkCounters('-bad: 100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0', '-bad'), null)
})

test('D11.3 & D11.4 system-resource-monitor: invalid now() epoch (>8.64e15) and non-finite monotonicNow do not throw or hang', { timeout: 5000 }, async () => {
  const monitor = createSystemResourceMonitor({
    profilePath: '/not-opened-in-test',
    platform: 'darwin',
    minIntervalMs: 0,
    diskTimeoutMs: 500,
    now: () => 9e15,
    monotonicNow: () => NaN,
    readCpus: () => [],
    readTotalMemory: () => 1000,
    readFreeMemory: () => 500,
    readDisk: async () => ({ bsize: 1n, blocks: 100n, bfree: 50n }),
    readNetwork: async () => ({ interface: 'en0', rxBytes: 100n, txBytes: 200n }),
    readDiskIo: async () => null,
  })
  const sample = await monitor.sample()
  assert.equal(sample.disk.status, 'ok')
  assert.ok(!Number.isNaN(Date.parse(sample.sampledAt)))
  assert.ok(!Number.isNaN(Date.parse(sample.disk.sampledAt)))
  assert.equal(sample.network.status, 'unavailable')
  monitor.close()
})
