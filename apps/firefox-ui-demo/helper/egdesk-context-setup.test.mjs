import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { collectDecisionCandidates, dmQuotedEventCandidates } from './egdesk-decision-candidates.mjs'
import { DECISION_CONTEXT_KEY, DM_QUOTED_EVENT_FLAG, QUOTED_EVENT_NO_REF, QUOTED_EVENT_RECORD_KINDS, QUOTED_EVENT_UNKNOWN_REF,
  candidatesFromOntologyGraph, decisionContextActivity, dmQuotedEventFlagOn, judgeBranchSave, planBranchContext,
  planTimelineTransition, prepareTurnContext } from './egdesk-context-setup.mjs'

const USAGE = Object.freeze({ inputTokens: 100, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 100 })
const choice = (value, confidence = 0.9, runnerUp = 0.05) => ({ type: 'choice', choice: value, confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: runnerUp }] })
const predicate = probability => ({ type: 'predicate', probability })

function fakeClient(answerFor) {
  const calls = []
  return {
    calls,
    client: {
      async decide(request) {
        calls.push(request)
        const answers = Object.create(null)
        for (const question of request.questions) answers[question.name] = answerFor(question, request, calls.length)
        return { answers, model: 'gpt-6-luna', usage: USAGE, latencyMs: 120 }
      },
    },
  }
}
// Catalog lines are '#i | kind | time=… | title | summary'.
const catalogTitles = request => request.input[1].content[0].text.split('\n').slice(1).map(line => line.split(' | ')[3])

const CANDIDATES = [
  { id: 'code-v1', kind: 'source', title: '결제 모듈 v1 코드', summary: '동기 처리', timeSlice: 'present', status: 'observed', sourceRef: 'src/pay/v1',
    loadText: async () => 'v1 full text' },
  { id: 'design-v2', kind: 'document', title: 'v2 설계안', summary: '비동기 전환 계획', timeSlice: 'planned', status: 'planned', sourceRef: 'ideas/v2.md' },
  { id: 'incident', kind: 'document', title: '3월 장애 기록', summary: '타임아웃', timeSlice: 'past' },
  { id: 'unrelated', kind: 'board', title: '마케팅 일정', summary: '광고', timeSlice: 'present' },
  { id: 'pinned', kind: 'board', title: '보드 목표', summary: '결제 안정화', timeSlice: 'present', mandatory: true },
]
const RELEVANCE = { '결제 모듈 v1 코드': 0.95, 'v2 설계안': 0.7, '3월 장애 기록': 0.6, '마케팅 일정': 0.1, '보드 목표': 0.05 }
function contextAnswers(timeIntent = 'present', overrides = {}) {
  return (question, request) => {
    if (question.name === 'answer_type') return choice('answer')
    if (question.name === 'time_intent') return choice(timeIntent)
    const title = catalogTitles(request)[Number(question.name.slice(4))]
    return Object.hasOwn(overrides, title) ? overrides[title] : predicate(RELEVANCE[title])
  }
}

test('one request picks the items, tags their time and keeps planned items out of a present-tense answer', async () => {
  const { client, calls } = fakeClient(contextAnswers('present'))
  const message = '결제 모듈 v1 코드 지금 어떻게 돼 있어?'
  const result = await prepareTurnContext({ message, candidates: CANDIDATES, client, cacheScope: 'thread-1' })
  assert.equal(result.status, 'ready')
  assert.equal(result.answerType, 'answer')
  assert.equal(result.timeIntent, 'present')
  // mandatory, then mentioned, then scored; v2 (planned, 0.7) stays below the strict 0.8 bar.
  assert.deepEqual(result.selected.map(item => [item.id, item.reason]), [['pinned', 'mandatory'], ['code-v1', 'mentioned'], ['incident', 'scored']])
  const packet = result.extraContext[DECISION_CONTEXT_KEY]
  assert.match(packet, /Never state a planned or hypothetical item as a current fact/)
  assert.match(packet, /\[item id=code-v1 kind=source time=present status=observed source=src\/pay\/v1\]\nv1 full text/)
  assert.match(packet, /\[item id=incident kind=document time=past\]\n타임아웃/)
  assert.doesNotMatch(packet, /design-v2|마케팅/)
  assert.equal(calls.length, 1)
  const request = calls[0]
  assert.equal(request.questions.length, 2 + CANDIDATES.length)
  assert.equal(request.input[1].content[0].prompt_cache_breakpoint.mode, 'explicit')
  assert.equal(request.input[2].content, `Message:\n${message}`)
  assert.ok(request.promptCacheKey.startsWith('egd-thread-1-') && request.promptCacheKey.length <= 64)
  assert.equal(result.receipt.outcome, 'ready')
  assert.deepEqual(result.receipt.unknown, [])
  assert.deepEqual(result.receipt.usage, USAGE)
})

test('a question about plans attaches the planned item at the normal bar', async () => {
  const { client } = fakeClient(contextAnswers('planned'))
  const result = await prepareTurnContext({ message: '다음 버전 계획은?', candidates: CANDIDATES, client })
  assert.ok(result.selected.some(item => item.id === 'design-v2' && item.timeSlice === 'planned'))
  assert.match(result.extraContext[DECISION_CONTEXT_KEY], /\[item id=design-v2 kind=document time=planned status=planned source=ideas\/v2.md\]/)
})

test('a refused relevance question is unknown, not irrelevant, and is reported', async () => {
  const { client } = fakeClient(contextAnswers('present', { '3월 장애 기록': { type: 'refusal' } }))
  const result = await prepareTurnContext({ message: '장애 원인 알려줘', candidates: CANDIDATES, client })
  assert.ok(!result.selected.some(item => item.id === 'incident'))
  assert.deepEqual(result.receipt.unknown, ['incident'])
})

test('decision failures fall back to the turn as it runs today', async () => {
  const failing = { async decide() { throw new DecisionError('no_credit', 'Decision request failed (no_credit)') } }
  const result = await prepareTurnContext({ message: '질문', candidates: CANDIDATES, client: failing })
  assert.equal(result.status, 'fallback')
  assert.equal(result.reason, 'no_credit')
  assert.deepEqual(result.extraContext, {})
  assert.equal((await prepareTurnContext({ message: '질문', candidates: CANDIDATES, client: null })).status, 'skipped')
  assert.equal((await prepareTurnContext({ message: '질문', candidates: [], client: failing })).reason, 'no_candidates')
  assert.equal((await prepareTurnContext({ message: '  ', candidates: CANDIDATES, client: failing })).reason, 'no_message')
})

test('text budgets truncate long items and a failing loader falls back to the summary', async () => {
  const long = 'ㄱ'.repeat(500)
  const candidates = [
    { id: 'long', title: '긴 문서', summary: '요약', timeSlice: 'present', loadText: () => long },
    { id: 'broken', title: '깨진 문서', summary: '깨진 요약', timeSlice: 'present', loadText: () => { throw new Error('read failed') } },
  ]
  const { client } = fakeClient((question) => (question.type === 'choice' ? choice(question.choices[0].value) : predicate(0.9)))
  const result = await prepareTurnContext({ message: '문서', candidates, client, itemChars: 100, maxChars: 10000 })
  const packet = result.extraContext[DECISION_CONTEXT_KEY]
  assert.match(packet, /\[…truncated\]/)
  assert.match(packet, /\[item id=broken kind=document time=present\]\n깨진 요약/)
  assert.deepEqual(result.receipt.selected.map(item => item.textSource), ['full-truncated', 'summary-after-error'])
})

test('more candidates than questions keep the forced ones', async () => {
  const many = Array.from({ length: 500 }, (_, index) => ({ id: `doc-${index}`, title: `문서 ${index}`, timeSlice: 'present' }))
  many.push({ id: 'must', title: '필수 자료', mandatory: true })
  const { client, calls } = fakeClient((question) => (question.type === 'choice' ? choice(question.choices[0].value) : predicate(0.1)))
  const result = await prepareTurnContext({ message: '아무 질문', candidates: many, client })
  assert.equal(calls[0].questions.length, 400)
  assert.equal(result.receipt.trimmed, 103)
  assert.deepEqual(result.selected.map(item => item.id), ['must'])
})

test('a what-if branch picks its base, then only facts that belong to it', async () => {
  const bases = [
    { id: 'now', kind: 'timeline', title: '현재 스냅샷', summary: '팀 4명, 진행률 60%', timeSlice: 'present', branchId: 'snap-now' },
    { id: 'plan-a', kind: 'timeline', title: '3월 출시 계획', timeSlice: 'planned', branchId: 'plan-a' },
  ]
  const facts = [
    { id: 'team', title: '팀 4명', timeSlice: 'present' },
    { id: 'progress', title: '진행률 60%', timeSlice: 'present' },
    { id: 'plan-a-qa', title: 'QA 2주', timeSlice: 'planned', branchId: 'plan-a' },
    { id: 'other-branch', title: '다른 가정', timeSlice: 'hypothetical', branchId: 'b2' },
  ]
  const { client, calls } = fakeClient((question) => {
    if (question.name === 'branch_base') return choice('[현재] 현재 스냅샷')
    return predicate({ fact_0: 0.9, fact_1: 0.8 }[question.name] ?? 0.1)
  })
  const message = '다음 달에 인력 2명 늘리면 출시 일정 어떻게 바뀌어?'
  const result = await planBranchContext({ message, bases, facts, client })
  assert.equal(result.status, 'ready')
  assert.equal(result.base.id, 'now')
  assert.deepEqual(result.facts.map(item => item.id), ['team', 'progress'])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].questions.length, 2) // the plan-a and other-branch facts are not eligible on the current base
  const packet = result.extraContext[DECISION_CONTEXT_KEY]
  assert.match(packet, /\[base\]\n\[item id=now kind=timeline time=present\]/)
  assert.ok(packet.endsWith(`[hypothetical assumption, the person's words]\n${message}`))
  const unsure = fakeClient(() => choice('[현재] 현재 스냅샷', 0.5, 0.4))
  const uncertain = await planBranchContext({ message, bases, facts, client: unsure.client })
  assert.equal(uncertain.status, 'uncertain')
  assert.equal(unsure.calls.length, 1)
})

test('a finished plan becomes a proposal the person confirms; a changed plan needs words', async () => {
  const openItems = [
    { id: 'v2', title: 'v2 배포안', timeSlice: 'planned', summary: '비동기 결제' },
    { id: 'live', title: '운영 중 v1', timeSlice: 'present' },
  ]
  const run = async (plan, kind, confidence = 0.95) => {
    const { client, calls } = fakeClient((question) => (question.name === 'plan' ? choice(plan, confidence, 0.02) : choice(kind, confidence, 0.02)))
    const result = await planTimelineTransition({ message: 'v2 배포 끝났어. 헬스체크도 통과했어.', openItems, client })
    return { result, calls }
  }
  const done = await run('v2 배포안', 'completed')
  assert.equal(done.result.status, 'proposal')
  assert.deepEqual(done.result.proposal, { itemId: 'v2', title: 'v2 배포안', from: 'planned', to: 'present', demoteCurrentTo: 'past' })
  assert.match(done.result.confirmText, /"v2 배포안"을\(를\) 현재 상태로 올릴까요/)
  assert.equal(done.calls[0].questions[0].choices.length, 2) // 'no listed plan' + the one planned item
  assert.equal((await run('v2 배포안', 'cancelled')).result.proposal.to, 'past')
  assert.equal((await run('v2 배포안', 'changed')).result.status, 'needs_reasoning')
  assert.equal((await run('no listed plan', 'completed')).result.status, 'none')
  assert.equal((await run('v2 배포안', 'completed', 0.6)).result.status, 'uncertain')
})

test('an exact top tie in transition kind does not produce a timeline proposal', async () => {
  const { client } = fakeClient(question => question.name === 'plan'
    ? { type: 'choice', choice: 'v2 배포안', confidence: 0.95,
      probabilities: [{ value: 'v2 배포안', probability: 0.95 }, { value: 'no listed plan', probability: 0.05 }] }
    : { type: 'choice', choice: 'completed', confidence: 0.95,
      probabilities: [{ value: 'completed', probability: 0.5 }, { value: 'cancelled', probability: 0.5 }] })
  const result = await planTimelineTransition({ message: 'v2 배포 상태가 바뀌었어.',
    openItems: [{ id: 'v2', title: 'v2 배포안', timeSlice: 'planned' }], client })
  assert.equal(result.status, 'uncertain')
  assert.equal(result.receipt.plan.state, 'accepted')
  assert.deepEqual(result.receipt.kind, { value: 'completed', confidence: 0.95, state: 'uncertain' })
  assert.equal(result.proposal, undefined)
})

test('branch save offer and activity row', async () => {
  const { client } = fakeClient(() => predicate(0.8))
  assert.deepEqual(await judgeBranchSave({ message: 'm', answerText: 'a', client }), { status: 'ready', offer: true, probability: 0.8, usage: USAGE })
  const row = decisionContextActivity({ answerId: 'answer-1', latencyMs: 123.4, model: 'gpt-6-luna',
    selected: [{ id: 'code-v1', title: '결제 모듈 v1 코드', timeSlice: 'present', sourceRef: 'src/pay/v1' }, { id: 'v2', title: 'v2 설계안', timeSlice: 'planned' }] })
  assert.equal(row.kind, 'decisionContext')
  assert.equal(row.status, 'completed')
  assert.equal(row.title, '컨텍스트 세팅 · 자료 2개')
  assert.deepEqual(row.detail, { items: [{ id: 'code-v1', time: '현재', title: '결제 모듈 v1 코드', source: 'src/pay/v1' }, { id: 'v2', time: '계획', title: 'v2 설계안' }],
    latencyMs: 123, model: 'gpt-6-luna' })
  assert.deepEqual(row.sourceRefs, [])
  assert.match(row.id, /^decision-context-[0-9a-f]{24}$/)
})

test('the bundled ontology graph maps to timeline and document candidates', async () => {
  const graph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  const candidates = candidatesFromOntologyGraph(graph)
  assert.equal(candidates.length, graph.snapshots.length + graph.nodes.length)
  const snapshots = candidates.filter(candidate => candidate.id.startsWith('ontology-snapshot:'))
  assert.deepEqual(snapshots.map(item => item.timeSlice).sort(), graph.snapshots.map(item => ({ future: 'planned', present: 'present' }[item.timeSlice])).sort())
  const withBody = candidates.find(candidate => typeof candidate.loadText === 'function')
  assert.ok(withBody && withBody.loadText().length > 0)
  const { client } = fakeClient((question) => (question.type === 'choice' ? choice(question.choices[0].value) : predicate(0.1)))
  const result = await prepareTurnContext({ message: '온톨로지 구조', candidates, client })
  assert.ok(['ready', 'empty'].includes(result.status))
})

const speechStub = (message, allowed = () => true) => ({ allowed, modeActive: () => true,
  segments: [{ start: 0, end: message.length }] })
const lowSpeech = (name, request) => (/^speech_/.test(name) ? { type: 'choice', choice: 'plan', confidence: 0.16,
  probabilities: [{ value: 'plan', probability: 0.16 }, { value: 'assertion', probability: 0.15 }] } : null)

test('speech trace: an unconfirmed label is withheld; the internal receipt (not the user-visible row) keeps label count and recall verdict, with no text', async () => {
  const message = '내일 살펴볼 예정이야.'
  const { client } = fakeClient((q, r) => lowSpeech(q.name, r) || (q.name === 'rel_recall' ? predicate(0.16) : q.name === 'answer_type' ? choice('answer') : q.name === 'time_intent' ? choice('not_time_specific') : predicate(0.9)))
  const out = await prepareTurnContext({ message, candidates: [...CANDIDATES.slice(0, 1), { id: 'conversation:recent', kind: 'conversation', title: 'recent', timeSlice: 'unknown', mayRead: () => true, loadText: () => '{}' }],
    client, askedAt: Date.UTC(2026, 10, 23, 3), speech: speechStub(message) })
  assert.deepEqual(out.speechInterpretations, [])
  assert.deepEqual(out.receipt.speech, { segments: 1, axes: 3, accepted: 0, anchor: '2026-11-23T03:00:00.000Z', recall: { state: 'no', probability: 0.16 } })
  const row = decisionContextActivity({ answerId: 'a', selected: out.selected, dropped: out.receipt.dropped })
  assert.doesNotMatch(JSON.stringify(row), /발언|speech/, 'speech labels are Agent-internal, never in the user-visible row')
  assert.ok(!JSON.stringify(row).includes('살펴볼'))
})

test('items beyond the limit are reported as dropped by id, never silently', async () => {
  const { client } = fakeClient((q, r) => q.name === 'answer_type' ? choice('answer') : q.name === 'time_intent' ? choice('not_time_specific') : predicate(0.9))
  const out = await prepareTurnContext({ message: '정리해 줘', candidates: CANDIDATES, client, maxItems: 2 })
  assert.equal(out.selected.length, 2)
  assert.ok(out.receipt.dropped.length >= 1 && out.receipt.dropped.every(d => d.reason === 'over_item_limit' && typeof d.id === 'string'))
  assert.match(decisionContextActivity({ answerId: 'a', selected: out.selected, dropped: out.receipt.dropped }).title, /못 붙인 자료/)
})

test('a discarded topic batch keeps a typed-name item but none of the model-scored items', async () => {
  const message = '보드 목표 기준으로 정리해 줘'
  const topic = { plan: { questions: [{ type: 'predicate', name: 'topic_need_0', instructions: 'x' }], input: [], resolve: () => null },
    allowed: () => true, authorizeDispatch: () => true }
  const { client } = fakeClient(q => (q.name === 'answer_type' ? choice('answer') : q.name === 'time_intent' ? choice('not_time_specific') : predicate(0.95)))
  const out = await prepareTurnContext({ message, candidates: CANDIDATES.slice(0, 5), client, topic })
  assert.equal(out.privateTopicBatch, true)
  assert.deepEqual(out.selected.map(s => s.id).sort(), ['pinned'])
})

test('speech design flag: predicates replace the axis questions end to end; default stays the axes; calibration rows carry numbers only', async () => {
  const message = '내일 내가 표지를 살펴볼 예정이야.'
  const decisive = yes => (q) => (q.name === 'answer_type' ? choice('answer') : q.name === 'time_intent' ? choice('not_time_specific')
    : q.name.startsWith('speechp_') ? predicate(yes.includes(q.name.replace(/^speechp_|_0$/g, '')) ? 1 : 0) : predicate(0.02))
  const run = async design => {
    const f = fakeClient(decisive(['plan', 'after', 'anchor_stated']))
    const out = await prepareTurnContext({ message, candidates: CANDIDATES.slice(0, 1), client: f.client, askedAt: Date.UTC(2026, 10, 23, 3),
      speech: { ...speechStub(message), ...(design ? { design } : {}) } })
    return { out, names: f.calls[0].questions.map(q => q.name) }
  }
  const flagged = await run('predicates')
  assert.equal(flagged.names.filter(n => n.startsWith('speechp_')).length, 12)
  assert.equal(flagged.names.filter(n => n.startsWith('speech_')).length, 0)
  assert.deepEqual(flagged.out.speechInterpretations, [{ start: 0, end: message.length, source: 'unspecified', form: 'plan', time: 'future_anchored' }])
  assert.match(flagged.out.extraContext.egdesk_decision_context, /"form":"plan","time":"future_anchored"/)
  const rows = flagged.out.calibration.judgments.filter(j => j.q === 'speech_predicate')
  assert.equal(rows.length, 12)
  assert.deepEqual(rows.find(j => j.pred === 'plan'), { q: 'speech_predicate', would: 'accept', p: 1, threshold: 0.8, minMargin: 0.2, pred: 'plan', seg: 0 })
  const current = await run(undefined)
  assert.equal(current.names.filter(n => n.startsWith('speech_')).length, 3)
  assert.equal(current.names.filter(n => n.startsWith('speechp_')).length, 0)
})

test('speech design flag: isolated predicate design quotes only its own sentence in every question and installs labels per span', async () => {
  const message = '하린이 상자를 옮겼다고 들었어. 내일 내가 표지를 살펴볼 예정이야.'
  const segments = [{ start: 0, end: 18 }, { start: 19, end: message.length }]
  const f = fakeClient(q => {
    const m = q.name.match(/^speechp_(\w+)_(\d)$/)
    if (!m) return q.name === 'answer_type' ? choice('answer') : q.name === 'time_intent' ? choice('not_time_specific') : predicate(0.02)
    const yes = m[2] === '0' ? ['relay', 'before'] : ['plan', 'after', 'anchor_stated']
    return predicate(yes.includes(m[1]) ? 1 : 0)
  })
  const out = await prepareTurnContext({ message, candidates: CANDIDATES.slice(0, 1), client: f.client, askedAt: Date.UTC(2026, 10, 23, 3),
    speech: { allowed: () => true, modeActive: () => true, segments, design: 'predicates-isolated' } })
  const qs = f.calls[0].questions.filter(q => q.name.startsWith('speechp_'))
  assert.equal(qs.length, 24)
  assert.ok(qs.filter(q => q.name.endsWith('_0')).every(q => q.instructions.includes(JSON.stringify(message.slice(0, 18))) && !q.instructions.includes('표지')))
  assert.ok(qs.filter(q => q.name.endsWith('_1')).every(q => q.instructions.includes(JSON.stringify(message.slice(19))) && !q.instructions.includes('하린')))
  assert.deepEqual(out.speechInterpretations.map(x => [x.source, x.form, x.time]), [['attributed_report', 'assertion', 'past_unspecified'], ['unspecified', 'plan', 'future_anchored']])
  assert.equal(out.calibration.judgments.filter(j => j.q === 'speech_predicate').length, 24)
})

const O9_BASE_COMMIT = '4d3276677a715ec509ee598322fa62fe970f6c32'
const O9_CANDIDATE_COMMIT = process.env.EGDESK_O9_QUOTED_EVENT_COMMIT || '70a2a11c92669b0281ef55970f3bdd087ad1fb84'
const O9_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function quotedEventDecisionClient({ ref = 'E0', basis = 'execution', timeIntent = 'past', recordPredicates = {}, generalRel = 0.95, refConfidence = 0.94, refRunnerUp = 0.03 } = {}) {
  return fakeClient((q) => {
    if (q.name === 'answer_type') return choice('answer')
    if (q.name === 'time_intent') return choice(timeIntent)
    if (q.name === 'quoted_event_ref') return choice(ref, refConfidence, refRunnerUp)
    if (q.name === 'quoted_evidence_basis') return choice(basis)
    if (q.name.startsWith('qev_')) {
      const p = Object.hasOwn(recordPredicates, q.name) ? recordPredicates[q.name] : 0.95
      return predicate(p)
    }
    return predicate(generalRel)
  })
}

test('O-9 acceptance 1: flipping only the past execution record flips chosen evidence; flipping only the current list leaves chosen evidence byte-invariant', async () => {
  const message = '주간 사용량이 72%입니다라고 했는데 그때 혹시 ultrafast 쓴 건 아니겠지?'
  const runCase = async ({ pastMode, currentMode }) => {
    const quotedEventSource = {
      allowed: () => true,
      listEvents: (dmId) => [{
        id: 'ev-72pct', dmId, title: '주간 사용량 72% 보고', quote: '주간 사용량이 72%입니다',
        observedAt: '2026-11-10T09:00:00Z', sourceRef: `dm:${dmId}/msg:101`,
      }],
      listRecords: (dmId) => [
        { id: 'plan-1', dmId, eventId: 'ev-72pct', recordKind: 'plan', title: '예정 실행 계획', summary: '다음 실행은 standard 예정', loadText: () => '계획 기록: standard 예정' },
        { id: 'rep-1', dmId, eventId: 'ev-72pct', recordKind: 'report', title: '72% 사용량 보고', summary: '주간 사용량이 72%입니다', loadText: () => '보고 원문: 주간 사용량이 72%입니다' },
        { id: 'exec-1', dmId, eventId: 'ev-72pct', recordKind: 'execution', title: '당시 실제 실행 기록', at: '2026-11-10T08:15:00Z',
          summary: `적용 모드=${pastMode}`, loadText: () => `실행 ID=run-42, 실제 적용 모드=${pastMode}` },
      ],
    }
    const collected = await collectDecisionCandidates({
      body: { message }, clientThreadId: 'dm-alpha', dmQuotedEvent: true, quotedEventSource,
    })
    const currentCandidates = [
      { id: 'current-workers', kind: 'source', title: '현재 실행 중 작업자 목록', summary: `현재 가동 모드=${currentMode}`,
        timeSlice: 'present', loadText: () => `현재 실행 중 작업자: mode=${currentMode}` },
      ...collected.candidates,
    ]
    const { client, calls } = quotedEventDecisionClient({
      ref: 'E0', basis: 'execution', timeIntent: 'past',
      recordPredicates: { qev_0_execution_0: 0.96, qev_0_report_0: 0.88, qev_0_plan_0: 0.12 },
      generalRel: 0.97, // even when the current live list gets a high relevance score, it must not replace past execution evidence
    })
    const out = await prepareTurnContext({
      message, candidates: currentCandidates, client, dmQuotedEvent: true, quotedEvents: collected.quotedEvents,
    })
    return { out, calls }
  }

  const pastFastCurrStd = await runCase({ pastMode: 'ultrafast', currentMode: 'standard' })
  const pastFastCurrFast = await runCase({ pastMode: 'ultrafast', currentMode: 'ultrafast' })
  const pastStdCurrStd = await runCase({ pastMode: 'standard', currentMode: 'standard' })

  assert.equal(pastFastCurrStd.out.quotedEvent.status, 'resolved')
  assert.equal(pastFastCurrStd.out.quotedEvent.reason, 'execution_record_selected')
  assert.equal(pastFastCurrStd.out.quotedEvent.substitutedCurrentState, false)
  assert.equal(pastFastCurrStd.out.quotedEvent.evidence.execution.length, 1)
  assert.match(pastFastCurrStd.out.quotedEvent.evidence.execution[0].text, /ultrafast/)
  assert.equal(pastFastCurrStd.out.quotedEvent.evidence.plan.length, 0)
  assert.equal(pastFastCurrStd.out.quotedEvent.evidence.report.length, 1)
  assert.ok(!pastFastCurrStd.out.selected.some(item => item.id === 'current-workers'))
  assert.ok(pastFastCurrStd.out.receipt.dropped.some(d => d.id === 'current-workers' && d.reason === 'present_excluded_for_quoted_event'))

  // Flipping ONLY the current live list keeps selected evidence and engine input byte-for-byte identical.
  assert.deepEqual(pastFastCurrFast.out.selected, pastFastCurrStd.out.selected)
  assert.deepEqual(pastFastCurrFast.out.quotedEvent, pastFastCurrStd.out.quotedEvent)
  assert.equal(pastFastCurrFast.out.extraContext[DECISION_CONTEXT_KEY], pastFastCurrStd.out.extraContext[DECISION_CONTEXT_KEY])

  // Flipping ONLY the past execution record flips selected evidence and engine input.
  assert.notEqual(pastStdCurrStd.out.extraContext[DECISION_CONTEXT_KEY], pastFastCurrStd.out.extraContext[DECISION_CONTEXT_KEY])
  assert.match(pastStdCurrStd.out.quotedEvent.evidence.execution[0].text, /standard/)
  assert.doesNotMatch(pastStdCurrStd.out.extraContext[DECISION_CONTEXT_KEY], /ultrafast/)

  // Cross-time comparison ('compare_with_present') explicitly preserves both historical execution and present state separately.
  const compareClient = quotedEventDecisionClient({ ref: 'E0', basis: 'compare_with_present', timeIntent: 'cross_time', generalRel: 0.95 })
  const compareEvents = dmQuotedEventCandidates({
    dmId: 'dm-alpha', allowed: true,
    events: [{ id: 'ev-72pct', dmId: 'dm-alpha', title: '주간 사용량 72% 보고', observedAt: '2026-11-10T09:00:00Z' }],
    records: [{ id: 'exec-1', dmId: 'dm-alpha', eventId: 'ev-72pct', recordKind: 'execution', title: '당시 실행', at: '2026-11-10T08:15:00Z', summary: '적용 모드=ultrafast' }],
  })
  const compareOut = await prepareTurnContext({
    message: '그때랑 지금 모드가 달라?',
    candidates: [{ id: 'current-workers', kind: 'source', title: '현재 작업자', summary: '현재 모드=standard', timeSlice: 'present' }],
    client: compareClient.client, dmQuotedEvent: true, quotedEvents: compareEvents,
  })
  assert.equal(compareOut.quotedEvent.status, 'resolved')
  assert.equal(compareOut.quotedEvent.reason, 'compare_with_present_resolved')
  assert.ok(compareOut.selected.some(item => item.id === 'dm-event:ev-72pct:execution:exec-1'))
  assert.ok(compareOut.selected.some(item => item.id === 'current-workers'))
  assert.match(compareOut.extraContext[DECISION_CONTEXT_KEY], /Compare the historical event execution records separately from present state/)

  // Baseline contrast (flag off): current-workers enters the packet, so flipping the current list changes the packet (existing failure).
  const runBaselineOff = async (currentMode) => {
    const { client } = quotedEventDecisionClient({ generalRel: 0.97 })
    return prepareTurnContext({
      message,
      candidates: [{ id: 'current-workers', kind: 'source', title: '현재 실행 중 작업자 목록', summary: `현재 가동 모드=${currentMode}`, timeSlice: 'present', loadText: () => `현재 실행 중 작업자: mode=${currentMode}` }],
      client,
    })
  }
  const baseCurrStd = await runBaselineOff('standard')
  const baseCurrFast = await runBaselineOff('ultrafast')
  assert.notEqual(baseCurrStd.extraContext[DECISION_CONTEXT_KEY], baseCurrFast.extraContext[DECISION_CONTEXT_KEY], 'baseline without O-9 lets current list changes leak into past query context')

  // Normal non-quoted turn ('no_quoted_event') keeps present candidates available without blocking ordinary turns.
  const normalOut = await prepareTurnContext({
    message: '지금 실행 중인 작업자 목록 보여줘',
    candidates: [{ id: 'current-workers', kind: 'source', title: '현재 작업자', summary: '현재 모드=standard', timeSlice: 'present' }],
    client: quotedEventDecisionClient({ ref: QUOTED_EVENT_NO_REF, basis: 'not_applicable', timeIntent: 'present', generalRel: 0.95 }).client,
    dmQuotedEvent: true, quotedEvents: compareEvents,
  })
  assert.equal(normalOut.quotedEvent.status, 'not_applicable')
  assert.ok(normalOut.selected.some(item => item.id === 'current-workers'))
})

test('O-9 acceptance 2: plan / report / execution are separated; missing execution returns unconfirmed with zero guessing or current-state substitution', async () => {
  const message = '그때 보고했던 작업, 실제로 ultrafast로 돌아갔어?'
  const currentLive = [{ id: 'current-workers', kind: 'source', title: '현재 가동 목록', summary: '현재 모드=ultrafast', timeSlice: 'present', loadText: () => '현재 모드: ultrafast' }]

  // Event has plan + report + a post-report execution (started AFTER observedAt) + a current-state record -> 0 valid execution records.
  const quotedEvents = dmQuotedEventCandidates({
    dmId: 'dm-alpha', allowed: () => true,
    events: [{ id: 'ev-1', dmId: 'dm-alpha', title: '주간 사용량 72% 보고', quote: '주간 사용량이 72%입니다', observedAt: '2026-11-10T09:00:00Z' }],
    records: [
      { id: 'plan-1', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'plan', title: '희망 모드 계획', summary: 'ultrafast로 실행 예정' },
      { id: 'rep-1', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'report', title: '전언 보고', summary: '누군가 ultrafast를 썼다고 들음' },
      { id: 'exec-after', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'execution', title: '보고 이후 시작 실행', at: '2026-11-10T09:30:00Z', summary: 'ultrafast' },
      { id: 'exec-live', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'execution', title: '현재 가동 스냅샷', timeSlice: 'present', summary: 'ultrafast' },
      { id: 'other-kind', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'live_status', title: '무허가 종류', summary: 'ultrafast' },
    ],
  })
  assert.deepEqual(QUOTED_EVENT_RECORD_KINDS, ['plan', 'report', 'execution'])
  assert.equal(quotedEvents.events[0].records.plan.length, 1)
  assert.equal(quotedEvents.events[0].records.report.length, 1)
  assert.equal(quotedEvents.events[0].records.execution.length, 0, 'post-report execution, current state and unknown kinds are excluded')

  const { client } = quotedEventDecisionClient({ ref: 'E0', basis: 'execution', generalRel: 0.99 })
  const out = await prepareTurnContext({ message, candidates: currentLive, client, dmQuotedEvent: true, quotedEvents })
  assert.equal(out.quotedEvent.status, 'unconfirmed')
  assert.equal(out.quotedEvent.reason, 'no_execution_record')
  assert.equal(out.quotedEvent.hasPlanRecords, true)
  assert.equal(out.quotedEvent.hasReportRecords, true)
  assert.equal(out.quotedEvent.hasExecutionRecords, false)
  assert.equal(out.quotedEvent.evidence.execution.length, 0)
  assert.equal(out.quotedEvent.evidence.plan.length, 1)
  assert.equal(out.quotedEvent.evidence.report.length, 1)
  assert.equal(out.quotedEvent.substitutedCurrentState, false)
  assert.ok(!out.selected.some(item => item.id === 'current-workers'))
  assert.match(out.extraContext[DECISION_CONTEXT_KEY], /status=unconfirmed, reason=no_execution_record/)
  assert.match(out.extraContext[DECISION_CONTEXT_KEY], /Plan records and report\/quoted-speech records do NOT prove actual execution/)
  assert.doesNotMatch(out.extraContext[DECISION_CONTEXT_KEY], /현재 가동 목록/)

  // When the Decision Model asks for 'plan' basis or 'report' basis, those separated buckets resolve independently.
  const planOut = await prepareTurnContext({ message: '그때 계획이 뭐였어?', candidates: currentLive,
    client: quotedEventDecisionClient({ ref: 'E0', basis: 'plan', recordPredicates: { qev_0_plan_0: 0.95, qev_0_report_0: 0.1 } }).client, dmQuotedEvent: true, quotedEvents })
  assert.equal(planOut.quotedEvent.status, 'resolved')
  assert.equal(planOut.quotedEvent.reason, 'plan_record_selected')
  assert.equal(planOut.quotedEvent.evidence.plan.length, 1)
  assert.equal(planOut.quotedEvent.evidence.report.length, 0)

  const reportOut = await prepareTurnContext({ message: '그때 뭐라고 보고됐어?', candidates: currentLive,
    client: quotedEventDecisionClient({ ref: 'E0', basis: 'report', recordPredicates: { qev_0_plan_0: 0.1, qev_0_report_0: 0.95 } }).client, dmQuotedEvent: true, quotedEvents })
  assert.equal(reportOut.quotedEvent.status, 'resolved')
  assert.equal(reportOut.quotedEvent.reason, 'report_record_selected')
  assert.equal(reportOut.quotedEvent.evidence.report.length, 1)

  // When an execution record exists but the Decision Model declines to select it, code must NOT override the model.
  const withExec = dmQuotedEventCandidates({
    dmId: 'dm-alpha', allowed: true,
    events: [{ id: 'ev-1', dmId: 'dm-alpha', title: '보고', observedAt: '2026-11-10T09:00:00Z' }],
    records: [{ id: 'exec-1', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'execution', title: '실행', at: '2026-11-10T08:00:00Z', summary: 'standard' }],
  })
  const declinedOut = await prepareTurnContext({ message, candidates: currentLive,
    client: quotedEventDecisionClient({ ref: 'E0', basis: 'execution', recordPredicates: { qev_0_execution_0: 0.15 } }).client, dmQuotedEvent: true, quotedEvents: withExec })
  assert.equal(declinedOut.quotedEvent.status, 'unconfirmed')
  assert.equal(declinedOut.quotedEvent.reason, 'no_selected_execution_record')
  assert.equal(declinedOut.quotedEvent.substitutedCurrentState, false)

  // Unknown anchor event (no matching event in this DM) -> unconfirmed, zero current-state substitution.
  const noAnchorOut = await prepareTurnContext({ message, candidates: currentLive,
    client: quotedEventDecisionClient({ ref: QUOTED_EVENT_UNKNOWN_REF, basis: 'execution' }).client, dmQuotedEvent: true, quotedEvents: withExec })
  assert.equal(noAnchorOut.quotedEvent.status, 'unconfirmed')
  assert.equal(noAnchorOut.quotedEvent.reason, 'no_anchor_event')
  assert.ok(!noAnchorOut.selected.some(item => item.id === 'current-workers'))
  assert.match(noAnchorOut.extraContext[DECISION_CONTEXT_KEY], /status=unconfirmed, reason=no_anchor_event/)

  // Mid-flight permission revocation fails closed.
  let permitted = true
  const revocable = dmQuotedEventCandidates({
    dmId: 'dm-alpha', allowed: () => permitted,
    events: [{ id: 'ev-1', dmId: 'dm-alpha', title: '보고', observedAt: '2026-11-10T09:00:00Z' }],
    records: [{ id: 'exec-1', dmId: 'dm-alpha', eventId: 'ev-1', recordKind: 'execution', title: '실행', at: '2026-11-10T08:00:00Z', summary: 'ultrafast' }],
  })
  const revokingClient = {
    async decide(req) {
      permitted = false
      return quotedEventDecisionClient({ ref: 'E0', basis: 'execution' }).client.decide(req)
    },
  }
  const revokedOut = await prepareTurnContext({ message, candidates: currentLive, client: revokingClient, dmQuotedEvent: true, quotedEvents: revocable })
  assert.equal(revokedOut.quotedEvent.status, 'unconfirmed')
  assert.equal(revokedOut.quotedEvent.reason, 'permission_revoked')
  assert.equal(revokedOut.selected.length, 0)
  assert.doesNotMatch(revokedOut.extraContext[DECISION_CONTEXT_KEY], /ultrafast/)
})

test('O-9 acceptance 3: foreign DM data is never auto-searched or mixed in; unpermitted DM and Board fail closed', async () => {
  const queriedDmIds = []
  let globalSearchCalled = false
  const quotedEventSource = {
    allowed: () => true,
    searchAllRooms: () => { globalSearchCalled = true; throw new Error('cross-room search forbidden') },
    listEvents: (dmId) => {
      queriedDmIds.push(`events:${dmId}`)
      return [
        { id: 'ev-same', dmId: 'dm-alpha', title: '같은 방 보고', observedAt: '2026-11-10T09:00:00Z' },
        { id: 'ev-foreign', dmId: 'dm-beta', title: '다른 방 비밀 보고', observedAt: '2026-11-10T09:00:00Z' },
      ]
    },
    listRecords: (dmId) => {
      queriedDmIds.push(`records:${dmId}`)
      return [
        { id: 'rep-same', dmId: 'dm-alpha', eventId: 'ev-same', recordKind: 'report', title: '같은 방 보고문', summary: '72% 보고' },
        { id: 'exec-foreign-ev', dmId: 'dm-beta', eventId: 'ev-foreign', recordKind: 'execution', title: '다른 방 실행', at: '2026-11-10T08:00:00Z', summary: 'FOREIGN_SECRET_MODE' },
        { id: 'exec-foreign-collision', dmId: 'dm-beta', eventId: 'ev-same', recordKind: 'execution', title: '같은 eventId 사칭 타방 실행', at: '2026-11-10T08:00:00Z', summary: 'FOREIGN_COLLISION_SECRET' },
        { id: 'exec-untagged', eventId: 'ev-same', recordKind: 'execution', title: 'dmId 없는 실행', at: '2026-11-10T08:00:00Z', summary: 'UNTAGGED_SECRET' },
      ]
    },
  }

  const collected = await collectDecisionCandidates({
    body: { message: '그때 실행 기록 확인해줘' }, clientThreadId: 'dm-alpha', dmQuotedEvent: true, quotedEventSource,
  })
  assert.equal(globalSearchCalled, false)
  assert.deepEqual(queriedDmIds, ['events:dm-alpha', 'records:dm-alpha'])
  assert.deepEqual(collected.quotedEvents.events.map(e => e.id), ['ev-same'])
  assert.equal(collected.quotedEvents.events[0].records.execution.length, 0)

  const { client, calls } = quotedEventDecisionClient({ ref: 'E0', basis: 'execution' })
  const out = await prepareTurnContext({
    message: '그때 실행 기록 확인해줘', candidates: collected.candidates, client, dmQuotedEvent: true, quotedEvents: collected.quotedEvents,
  })
  const reqText = JSON.stringify(calls[0])
  assert.doesNotMatch(reqText, /dm-beta|다른 방 비밀 보고|FOREIGN_SECRET_MODE|FOREIGN_COLLISION_SECRET|UNTAGGED_SECRET/)
  assert.equal(out.quotedEvent.status, 'unconfirmed')
  assert.equal(out.quotedEvent.reason, 'no_execution_record')
  assert.doesNotMatch(out.extraContext[DECISION_CONTEXT_KEY], /FOREIGN_SECRET_MODE|FOREIGN_COLLISION_SECRET|UNTAGGED_SECRET/)

  // Board chat and unpermitted DM must never query or expose DM quoted-event records.
  let deniedReadCount = 0
  const spySource = {
    allowed: () => true,
    listEvents: () => { deniedReadCount++; return [] },
    listRecords: () => { deniedReadCount++; return [] },
  }
  const boardCollected = await collectDecisionCandidates({
    body: { message: '질문', boardId: 'board-1' }, clientThreadId: 'dm-alpha', dmQuotedEvent: true, quotedEventSource: spySource,
  })
  assert.equal(deniedReadCount, 0)
  assert.deepEqual(boardCollected.quotedEvents.events, [])

  const deniedCollected = await collectDecisionCandidates({
    body: { message: '질문' }, clientThreadId: 'dm-alpha', dmQuotedEvent: true,
    quotedEventSource: { allowed: () => false, listEvents: () => { deniedReadCount++; return [] }, listRecords: () => { deniedReadCount++; return [] } },
  })
  assert.equal(deniedReadCount, 0)
  assert.deepEqual(deniedCollected.quotedEvents.events, [])
})

test('O-9 acceptance 4: provisional flag is default off, registered in BRIDGE_COMPOSITION, and off-path questions and engine input are byte-identical to pinned base commit via git show', async (t) => {
  assert.equal(DM_QUOTED_EVENT_FLAG, 'EGDESK_DM_QUOTED_EVENT')
  assert.equal(dmQuotedEventFlagOn({}), false)
  assert.equal(dmQuotedEventFlagOn({ [DM_QUOTED_EVENT_FLAG]: 'off' }), false)
  assert.equal(dmQuotedEventFlagOn({ [DM_QUOTED_EVENT_FLAG]: 'on' }), true)
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(DM_QUOTED_EVENT_FLAG), 'provisional flag must be registered in BRIDGE_COMPOSITION')

  if (!O9_CANDIDATE_COMMIT) return t.skip('set EGDESK_O9_QUOTED_EVENT_COMMIT or pin implementation commit SHA')
  assert.match(O9_BASE_COMMIT, /^[0-9a-f]{40}$/, 'base commit must be a fixed 40-char SHA, never HEAD or branch')
  assert.match(O9_CANDIDATE_COMMIT, /^[0-9a-f]{40}$/, 'candidate commit must be a fixed 40-char SHA, never HEAD or branch')
  assert.notEqual(O9_CANDIDATE_COMMIT, O9_BASE_COMMIT)

  const gitShow = (sha, rel) => execGitSyncCached(['show', `${sha}:apps/firefox-ui-demo/${rel}`], { cwd: O9_REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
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
        for (const m of codeLines.matchAll(/\bfrom\s*['"](\.[^'"\n]+\.mjs)['"]/g)) copy(path.posix.join(path.posix.dirname(norm), m[1]))
      }
    }
    for (const rel of roots) copy(rel)
  }

  const root = mkdtempSync(path.join(tmpdir(), 'o9-off-byte-'))
  try {
    const baseDir = path.join(root, 'base')
    const candDir = path.join(root, 'cand')
    const roots = ['helper/egdesk-context-setup.mjs', 'helper/egdesk-decision-candidates.mjs']
    try {
      materialize(O9_BASE_COMMIT, baseDir, roots)
      materialize(O9_CANDIDATE_COMMIT, candDir, roots)
    } catch (error) {
      if (error?.code === 'EGUARD') return t.skip('gate guard blocks git')
      throw error
    }

    const baseSetup = await import(pathToFileURL(path.join(baseDir, 'helper/egdesk-context-setup.mjs')).href)
    const candSetup = await import(pathToFileURL(path.join(candDir, 'helper/egdesk-context-setup.mjs')).href)
    const baseCand = await import(pathToFileURL(path.join(baseDir, 'helper/egdesk-decision-candidates.mjs')).href)
    const candCand = await import(pathToFileURL(path.join(candDir, 'helper/egdesk-decision-candidates.mjs')).href)

    const runOffProbe = async (setupMod, candMod, envOverride) => {
      const prev = process.env[DM_QUOTED_EVENT_FLAG]
      if (envOverride === undefined) delete process.env[DM_QUOTED_EVENT_FLAG]
      else process.env[DM_QUOTED_EVENT_FLAG] = envOverride
      try {
        const message = '주간 사용량이 72%입니다라고 했는데 그때 혹시 ultrafast 쓴 건 아니겠지?'
        const collected = await candMod.collectDecisionCandidates({
          body: { message, selectedSources: [{ id: 'src-1', label: '현재 가동 목록', kind: 'document' }] },
          clientThreadId: 'dm-alpha',
          ontologyStore: { readGraph: async () => ({ nodes: [{ id: 'n1', label: '결제 서버', summary: '운영 중', timeSlice: 'present', body: '현재 standard 모드' }], snapshots: [], edges: [] }) },
        })
        const { client, calls } = fakeClient((q) => {
          if (q.name === 'answer_type') return choice('answer')
          if (q.name === 'time_intent') return choice('past')
          return predicate(0.92)
        })
        const prepared = await setupMod.prepareTurnContext({
          message, candidates: collected.candidates, client, cacheScope: 'dm-alpha',
          ...(setupMod.dmQuotedEventFlagOn ? { dmQuotedEvent: setupMod.dmQuotedEventFlagOn(process.env) } : {}),
        })
        const stripFn = list => list.map(({ loadText, mayRead, noteSent, ...rest }) => rest)
        return Buffer.from(JSON.stringify({
          collected: { candidates: stripFn(collected.candidates), sources: collected.sources },
          requests: calls,
          prepared: {
            status: prepared.status, answerType: prepared.answerType, timeIntent: prepared.timeIntent,
            selected: prepared.selected, extraContext: prepared.extraContext,
            receipt: { ...prepared.receipt, latencyMs: 0 },
          },
        }))
      } finally {
        if (prev === undefined) delete process.env[DM_QUOTED_EVENT_FLAG]
        else process.env[DM_QUOTED_EVENT_FLAG] = prev
      }
    }

    for (const flagVal of [undefined, 'off']) {
      const baseBytes = await runOffProbe(baseSetup, baseCand, flagVal)
      const candBytes = await runOffProbe(candSetup, candCand, flagVal)
      assert.equal(Buffer.compare(candBytes, baseBytes), 0, `flag=${String(flagVal)} must match pinned base commit ${O9_BASE_COMMIT} byte-for-byte`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
