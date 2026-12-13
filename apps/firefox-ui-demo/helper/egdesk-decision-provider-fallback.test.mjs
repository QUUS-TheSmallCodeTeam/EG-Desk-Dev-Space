import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DecisionError, createDecisionClient } from './egdesk-decision-client.mjs'
import { classifyGeminiFailure } from './egdesk-decision-gemini.mjs'
import { DEFAULT_DECISION_THRESHOLDS, readChoice, readPredicate } from './egdesk-decision-questions.mjs'
import { createDecisionCallLog, recordDecisionCalls } from './egdesk-decision-call-log.mjs'
import { openCalibrationLog } from './egdesk-decision-calibration-log.mjs'
import { openDecisionCredentialStore } from './egdesk-decision-credential.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import {
  PROVIDER_SETTINGS, calibrateAnswers, calibrationKnots, createFallbackDecisionClient, decisionFallbackEnabled, judgmentKindOf, nextKstMidnight, providerRuns,
  providerThresholds, stampCalibrationProvider,
} from './egdesk-decision-provider-fallback.mjs'

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const predicateReq = (name = 'q', extra = {}) => ({ input: 'x', questions: [{ type: 'predicate', name, instructions: 'x' }], ...extra })
const err = (code, extra = {}) => new DecisionError(code, `failed (${code})`, extra)
// A fake provider client: `script` is a list of answers (a function, a DecisionError to throw, or an answers object) used in order, then the last repeats.
function fake(provider, script) {
  const calls = []
  return { provider, calls, model: `m-${provider}`, endpoint: `https://${provider}.example/decisions`, verifyKey: async () => ({ status: 'verified' }),
    async decide(request) {
      calls.push(request)
      const step = script[Math.min(calls.length - 1, script.length - 1)]
      const v = typeof step === 'function' ? step(request) : step
      if (v instanceof Error) throw v
      return { answers: v, model: `m-${provider}`, usage: USAGE, latencyMs: 1 }
    } }
}
const pred = p => Object.freeze({ q: Object.freeze({ type: 'predicate', probability: p }) })
const choiceAnswer = (conf, second, top = conf) => Object.freeze({ c: Object.freeze({ type: 'choice', choice: 'a', confidence: conf, probabilities: Object.freeze([{ value: 'a', probability: top }, { value: 'b', probability: second }]) }) })
function build(mainScript, otherScript, { otherKey = true, now = () => 1_795_000_000_000 } = {}) {
  const main = fake('gemini', mainScript), other = fake('openai', otherScript)
  const client = createFallbackDecisionClient({ main: { provider: 'gemini', client: main, hasKey: () => true }, other: { provider: 'openai', client: other, hasKey: () => otherKey }, now })
  return { main, other, client }
}
const gate = answers => readChoice(answers, 'c', { minConfidence: DEFAULT_DECISION_THRESHOLDS.choice, minMargin: DEFAULT_DECISION_THRESHOLDS.margin }).state

test('main provider answers: nothing is changed and the other provider is not asked', async () => {
  const { main, other, client } = build([pred(0.9)], [pred(0.1)])
  const out = await client.decide(predicateReq())
  assert.equal(out.provider, 'gemini'); assert.equal(out.fellBackFrom, undefined)
  assert.equal(out.answers.q.probability, 0.9)
  assert.equal(main.calls.length, 1); assert.equal(other.calls.length, 0)
  assert.equal(client.provider, 'gemini'); assert.equal(client.model, 'm-gemini')
})

test('a per-minute limit asks the same question of the other provider once; the next call tries the main provider again', async () => {
  const { main, other, client } = build([err('rate_limited', { retryable: true }), pred(0.9)], [pred(0.95)])
  const request = predicateReq('q', { timeoutMs: 700 })
  const out = await client.decide(request)
  assert.equal(out.provider, 'openai'); assert.equal(out.fellBackFrom, 'rate_limited')
  assert.equal(other.calls.length, 1); assert.strictEqual(other.calls[0], request)
  assert.equal((await client.decide(predicateReq())).provider, 'gemini')
  assert.equal(main.calls.length, 2); assert.equal(other.calls.length, 1)
  assert.equal(client.fallback.status().pinned, false)
})

test('a daily or spend limit skips the main provider for the day (until 00:00 KST, or the time the response named)', async () => {
  let t = Date.UTC(2026, 11, 1, 5, 0, 0) // 14:00 KST on 12-01
  const { main, other, client } = build([err('spend_limit_reached'), pred(0.9)], [pred(0.95)], { now: () => t })
  assert.equal((await client.decide(predicateReq())).provider, 'openai')
  assert.equal(client.fallback.status().pinned, true); assert.equal(client.fallback.status().pinnedCode, 'spend_limit_reached')
  assert.equal(client.fallback.status().pinnedUntil, Date.UTC(2026, 11, 1, 15, 0, 0)) // 00:00 KST on 12-02
  for (let i = 0; i < 3; i++) assert.equal((await client.decide(predicateReq())).provider, 'openai')
  assert.equal(main.calls.length, 1, 'no main provider call while pinned'); assert.equal(other.calls.length, 4)
  t = Date.UTC(2026, 11, 1, 15, 0, 1)
  assert.equal((await client.decide(predicateReq())).provider, 'gemini'); assert.equal(client.fallback.status().pinned, false)
  assert.equal(nextKstMidnight(Date.UTC(2026, 11, 1, 14, 59, 59)), Date.UTC(2026, 11, 1, 15, 0, 0))
  // the response's own time wins when it is later
  t = Date.UTC(2026, 11, 1, 5, 0, 0)
  const later = build([err('spend_limit_reached', { retryAfterMs: 20 * 3600 * 1000 })], [pred(0.9)], { now: () => t })
  await later.client.decide(predicateReq()); assert.equal(later.client.fallback.status().pinnedUntil, t + 20 * 3600 * 1000)
})

test('Gemini day-limit responses keep the named retry delay as a number only', () => {
  const body = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'secret text', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProject' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3600s' }] } }
  assert.deepEqual(classifyGeminiFailure(429, body), { code: 'spend_limit_reached', retryable: false, apiCode: 'resource_exhausted', retryAfterMs: 3_600_000 })
  const plain = { error: { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'PerDay' }] }] } }
  assert.equal('retryAfterMs' in classifyGeminiFailure(429, plain), false)
  assert.equal(classifyGeminiFailure(429, { error: { status: 'RESOURCE_EXHAUSTED' } }).code, 'rate_limited')
  assert.equal(new DecisionError('rate_limited', 'x').retryAfterMs, undefined)
})

test('connection errors, time-outs, outages and a bad key fall back; our own bad request, a refused transfer, the local budget and a cancel do not', async () => {
  for (const code of ['unreachable', 'timeout', 'server_error', 'invalid_key', 'not_configured', 'model_unavailable', 'no_credit']) {
    const { other, client } = build([err(code)], [pred(0.95)])
    const out = await client.decide(predicateReq()); assert.equal(out.provider, 'openai', code); assert.equal(out.fellBackFrom, code); assert.equal(other.calls.length, 1)
  }
  for (const code of ['invalid_request', 'evidence_unavailable', 'budget_exceeded', 'aborted', 'bad_response']) {
    const { other, client } = build([err(code)], [pred(0.95)])
    await assert.rejects(client.decide(predicateReq()), e => e.code === code && e.provider === 'gemini'); assert.equal(other.calls.length, 0, code)
  }
  await assert.rejects(build([new TypeError('x')], [pred(0.9)]).client.decide(predicateReq()), TypeError)
})

test('no key for the other provider: the main provider\'s error is thrown (the caller goes on without decision context); a pinned day likewise', async () => {
  const { main, other, client } = build([err('rate_limited')], [pred(0.9)], { otherKey: false })
  await assert.rejects(client.decide(predicateReq()), e => e.code === 'rate_limited' && e.provider === 'gemini')
  assert.equal(other.calls.length, 0); assert.equal(main.calls.length, 1)
  const day = build([err('spend_limit_reached')], [pred(0.9)], { otherKey: false })
  await assert.rejects(day.client.decide(predicateReq()), e => e.code === 'spend_limit_reached')
  await assert.rejects(day.client.decide(predicateReq()), e => e.code === 'spend_limit_reached') // pinned: no second main call
  assert.equal(day.main.calls.length, 1); assert.equal(day.other.calls.length, 0)
  // both fail: the other provider's error, named as such
  const both = build([err('rate_limited')], [err('unreachable')])
  await assert.rejects(both.client.decide(predicateReq()), e => e.code === 'unreachable' && e.provider === 'openai')
})

test('the fallback answer is judged with the fallback provider\'s own settings: the same probability passes on Gemini and misses on OpenAI', async () => {
  const cases = [
    // [what, answers, passes on Gemini, passes on OpenAI]
    ['choice 0.80 margin 0.5', choiceAnswer(0.80, 0.30), true, false],
    ['choice 0.90 margin 0.5', choiceAnswer(0.90, 0.05), true, true],
    ['choice 0.86 margin 0.22 (thin for OpenAI, 0.25)', choiceAnswer(0.86, 0.64), true, false],
    ['choice 0.86 margin 0.30', choiceAnswer(0.86, 0.56), true, true],
    ['choice 0.76 margin 0.5', choiceAnswer(0.76, 0.2), true, false],
    ['choice 0.84 margin 0.5 (just under 0.85)', choiceAnswer(0.84, 0.1), true, false],
  ]
  for (const [what, answers, onGemini, onOpenAI] of cases) {
    assert.equal(gate(answers) === 'accepted', onGemini, `Gemini: ${what}`)
    assert.equal(gate(calibrateAnswers('openai', answers)) === 'accepted', onOpenAI, `OpenAI: ${what}`)
    const { client } = build([err('rate_limited')], [answers])
    assert.equal(gate((await client.decide({ input: 'x', questions: [{ type: 'choice', name: 'c', instructions: 'x', choices: [{ value: 'a' }, { value: 'b' }] }] })).answers) === 'accepted', onOpenAI, `through the client: ${what}`)
  }
  // every threshold of the table: the shared bar on the re-expressed answer is the provider's own bar
  const own = providerThresholds('openai')
  for (const key of Object.keys(DEFAULT_DECISION_THRESHOLDS).filter(k => k !== 'margin')) {
    const bar = own[key], shared = DEFAULT_DECISION_THRESHOLDS[key]
    const at = calibrateAnswers('openai', pred(bar)).q.probability, below = calibrateAnswers('openai', pred(bar - 0.011)).q.probability
    assert.ok(at >= shared - 1e-9, `${key}: at the OpenAI bar the shared bar is met`); assert.ok(below < shared, `${key}: just under the OpenAI bar the shared bar is missed`)
  }
  assert.equal(readPredicate(calibrateAnswers('openai', pred(0.85)), 'q', DEFAULT_DECISION_THRESHOLDS.transition).state, 'no', 'transition 0.85 passes the Gemini 0.80 bar but not OpenAI 0.90')
  assert.equal(readPredicate(pred(0.85), 'q', DEFAULT_DECISION_THRESHOLDS.transition).state, 'yes')
  assert.equal(readPredicate(calibrateAnswers('openai', pred(0.93)), 'q', DEFAULT_DECISION_THRESHOLDS.transition).state, 'yes')
  // unknowns stay unknown; Gemini's settings are today's table
  const unknown = Object.freeze({ a: Object.freeze({ type: 'refusal' }), b: Object.freeze({ type: 'missing' }) })
  assert.deepEqual({ ...calibrateAnswers('openai', unknown) }, { ...unknown })
  assert.equal(PROVIDER_SETTINGS.gemini.thresholds, DEFAULT_DECISION_THRESHOLDS); assert.deepEqual(PROVIDER_SETTINGS.gemini.rest, [])
  assert.deepEqual(calibrationKnots('gemini').map(([x, y]) => x === y), calibrationKnots('gemini').map(() => true), 'Gemini answers are never re-expressed')
})

test('each provider\'s table is whole, in range, and its map is monotone (a higher raw probability never reads lower)', () => {
  for (const provider of ['gemini', 'openai']) {
    const t = providerThresholds(provider)
    assert.deepEqual(Object.keys(t).sort(), Object.keys(DEFAULT_DECISION_THRESHOLDS).sort(), `${provider} has every key`)
    for (const v of Object.values(t)) assert.ok(v > 0 && v < 1)
    const knots = calibrationKnots(provider)
    for (let i = 1; i < knots.length; i++) assert.ok(knots[i][1] >= knots[i - 1][1] && knots[i][0] > knots[i - 1][0], `${provider} knot ${i}`)
  }
  const o = providerThresholds('openai')
  assert.ok(o.choice >= 0.85 && o.transition >= 0.85 && o.margin >= 0.25)
  for (const k of Object.keys(o)) assert.ok(o[k] >= DEFAULT_DECISION_THRESHOLDS[k], `${k}: OpenAI is not looser than Gemini`)
})

test('while OpenAI answers, MemBrain plan-change, structure and create judgments are rested', async () => {
  assert.equal(judgmentKindOf({ questions: [{ name: 'plan' }, { name: 'transition_kind' }] }), 'membrain_plan')
  assert.equal(judgmentKindOf({ questions: [{ name: 'plan_part' }] }), 'membrain_structure')
  assert.equal(judgmentKindOf({ questions: [{ name: 'replacement' }] }), 'membrain_structure')
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_create_target' }] }), 'membrain_create')
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_fact_conflict' }, { name: 'membrain_fact_conflict_target' }] }), 'membrain_facts')
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_fact_conflict_target' }] }), 'membrain_facts')
  assert.equal(judgmentKindOf(predicateReq('sup_1')), null)
  assert.equal(providerRuns('gemini', 'membrain_plan'), true); assert.equal(providerRuns('openai', 'membrain_plan'), false); assert.equal(providerRuns('openai', null), true)
  const { other, client } = build([err('rate_limited')], [pred(0.99)])
  await assert.rejects(client.decide({ input: 'x', questions: [{ type: 'choice', name: 'plan', instructions: 'x', choices: [{ value: 'a' }, { value: 'b' }] }] }), e => e.code === 'model_unavailable' && e.provider === 'openai')
  assert.equal(other.calls.length, 0, 'nothing was sent to the rested provider')
  assert.equal((await client.decide(predicateReq('sup_1'))).provider, 'openai', 'other judgments still run on OpenAI')
})

test('MemBrain proposes nothing while the fallback is answering (before the plan call and when it fails over during the turn)', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-fallback-membrain-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const USE = USAGE
  const mk = (fallbackActive) => {
    const calls = []
    const client = { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
      for (const q of request.questions) answers[q.name] = { type: 'choice', choice: q.name === 'plan' ? '회사 서버 · 미래' : 'completed', confidence: 0.95, probabilities: [{ value: q.name === 'plan' ? '회사 서버 · 미래' : 'completed', probability: 0.95 }, { value: '__other', probability: 0.02 }] }
      return { answers, model: 'fake', usage: USE, latencyMs: 1 } } }
    return { client, m: createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => null, ...(fallbackActive ? { fallbackActive } : {}) }) }
  }
  const MSG = '회사 서버를 서버 랙으로 옮겼어'
  const idle = mk(() => true)
  assert.deepEqual(await idle.m.propose({ message: MSG, turn: { conversationId: 'c', runId: 'r', answerId: 'a' } }), { status: 'skipped', reason: 'provider_fallback' })
  assert.equal(idle.client.calls.length, 0, 'no decision call at all')
  let active = false
  const mid = mk(() => active)
  const original = mid.client.decide; mid.client.decide = async r => { const out = await original(r); active = true; return out }
  assert.deepEqual(await mid.m.propose({ message: MSG, turn: { conversationId: 'c', runId: 'r2', answerId: 'a' } }), { status: 'skipped', reason: 'provider_fallback' })
  // not active: proposes as before; no option given: proposes as before
  const normal = await mk(() => false).m.propose({ message: MSG, turn: { conversationId: 'c', runId: 'r3', answerId: 'a' } })
  const plain = await mk(null).m.propose({ message: MSG, turn: { conversationId: 'c', runId: 'r4', answerId: 'a' } })
  assert.equal(normal.status, 'proposal'); assert.equal(plain.status, 'proposal')
  assert.equal(normal.confirmText, plain.confirmText)
})

test('the fallback state: degraded while pinned or just after the other provider answered', async () => {
  let t = Date.UTC(2026, 11, 1, 5, 0, 0)
  const a = build([err('rate_limited'), pred(0.9)], [pred(0.9)], { now: () => t })
  assert.equal(a.client.fallback.degraded(), false)
  await a.client.decide(predicateReq()); assert.equal(a.client.fallback.degraded(), true); assert.equal(a.client.fallback.lastProvider(), 'openai')
  t += 61_000; assert.equal(a.client.fallback.degraded(), false)
  const b = build([err('no_credit')], [pred(0.9)], { now: () => t })
  await b.client.decide(predicateReq()); t += 3 * 3600 * 1000; assert.equal(b.client.fallback.degraded(), true, 'pinned for the day')
})

test('the provider that answered is recorded in the call log (rows and activity detail) and the calibration log, as closed words', async t => {
  let clock = 1000
  const log = createDecisionCallLog({ now: () => clock })
  const { client } = build([err('rate_limited'), pred(0.9), err('invalid_key')], [pred(0.95), err('timeout')])
  const wrapped = recordDecisionCalls(client, log)
  await log.scope('req-1', async () => {
    await wrapped.decide(predicateReq('sup_1')) // main fails, other answers
    await wrapped.decide(predicateReq('sup_2')) // main answers
    await assert.rejects(wrapped.decide(predicateReq('sup_3'))) // main bad key, other times out
  })
  const calls = log.callsFor('req-1')
  assert.deepEqual(calls.map(c => c.provider), ['openai', 'gemini', 'openai'])
  assert.deepEqual(calls.map(c => c.outcome), ['ok', 'ok', 'timeout'])
  assert.ok(calls.every(c => ['gemini', 'openai'].includes(c.provider)))
  // calibration log: stamped with the latest provider, whitelisted
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-fallback-cal-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'settings'), { recursive: true, mode: 0o700 })
  const cal = openCalibrationLog({ dataDir: path.join(dir, 'settings'), log: () => {} })
  const stamped = stampCalibrationProvider(cal, () => client.fallback.lastProvider())
  const { client: c2 } = build([err('rate_limited')], [pred(0.95)])
  await c2.decide(predicateReq())
  const stamped2 = stampCalibrationProvider(cal, () => c2.fallback.lastProvider())
  stamped2.record({ feature: 'turn_context', mode: 'advisory', judgments: [{ q: 'relevance', would: 'attach', p: 0.7, threshold: 0.5 }] })
  cal.record({ feature: 'turn_context', mode: 'advisory', judgments: [{ q: 'relevance', would: 'attach', p: 0.7, threshold: 0.5 }], provider: 'not a provider' })
  const entries = cal.entries()
  assert.equal(entries[0].provider, 'openai'); assert.equal('provider' in entries[1], false)
  void stamped
})

test('flag off: no provider words anywhere and the plain client is unchanged', async t => {
  assert.equal(decisionFallbackEnabled({}), false); assert.equal(decisionFallbackEnabled({ EGDESK_DECISION_FALLBACK: 'yes' }), false); assert.equal(decisionFallbackEnabled({ EGDESK_DECISION_FALLBACK: 'on' }), true)
  // a plain client's result has no provider; its call-log row has the old shape exactly
  const plain = fake('gemini', [pred(0.9)])
  const log = createDecisionCallLog({ now: () => 5 })
  await log.scope('r', () => recordDecisionCalls(plain, log).decide(predicateReq('sup_1')))
  assert.deepEqual(log.callsFor('r')[0], { kind: 'check', startMs: 0, endMs: 0, inputTokens: 1, cachedTokens: 0, outcome: 'ok' })
  const failing = fake('gemini', [err('timeout')])
  await log.scope('r2', () => assert.rejects(recordDecisionCalls(failing, log).decide(predicateReq('sup_1'))))
  assert.equal('provider' in log.callsFor('r2')[0], false)
  // calibration entries without a provider keep their old shape
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-fallback-off-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 's'), { recursive: true, mode: 0o700 })
  const cal = openCalibrationLog({ dataDir: path.join(dir, 's'), log: () => {} })
  cal.record({ feature: 'turn_context', mode: 'advisory', judgments: [{ q: 'relevance', would: 'attach', p: 0.7, threshold: 0.5 }] })
  assert.equal(Object.keys(cal.entries()[0]).includes('provider'), false)
  // the bridge keeps the plain path when the flag is off
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /const decisionClientBase = !decisionFallbackOn \? decisionMainClient : createFallbackDecisionClient/)
  assert.match(bridge, /decisionFallbackOn \? stampCalibrationProvider\(decisionCalibrationLogBase[^)]*\)[^:]*: decisionCalibrationLogBase/)
  assert.match(bridge, /\.\.\.\(decisionFallbackOn \? \{ fallbackActive:/)
  // L121: the other store is opened for the settings screen too (flag EGDESK_DECISION_PROVIDER_UI); it is handed on as decisionOtherCredentials only with the fallback flag
  assert.match(bridge, /decisionOtherCredentials = decisionFallbackOn \? decisionOtherStore : null/)
  // the flag is on the real-engine check's do-not-reproduce list
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_DECISION_FALLBACK'/)
})

test('both provider keys are read at once from their own files, and a key value never reaches an error, a log row or an answer', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-fallback-keys-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dataDir = path.join(dir, 'settings')
  const GKEY = 'AIza-FAKE-GEMINI-KEY-0123456789abcdef', OKEY = 'sk-proj-FAKE-OPENAI-KEY-0123456789abcdef'
  const g = openDecisionCredentialStore({ dataDir, provider: 'gemini', log: () => {} }), o = openDecisionCredentialStore({ dataDir, provider: 'openai', log: () => {} })
  assert.equal(g.save(GKEY), true); assert.equal(o.save(OKEY), true)
  const g2 = openDecisionCredentialStore({ dataDir, provider: 'gemini', log: () => {} }), o2 = openDecisionCredentialStore({ dataDir, provider: 'openai', log: () => {} })
  assert.equal(g2.getApiKey(), GKEY); assert.equal(o2.getApiKey(), OKEY)
  // two real clients on fake fetches: Gemini returns a per-minute limit, OpenAI answers
  const seen = []
  const geminiFetch = async (url, init) => { seen.push([url, Object.keys(init.headers)]); return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `quota for ${GKEY}` } }), { status: 429 }) }
  const openaiFetch = async (url, init) => { seen.push([url, Object.keys(init.headers)]); return new Response(JSON.stringify({ model: 'gpt-6-luna', answers: [{ name: 'c', type: 'choice', choice: 'a', confidence: 0.8, probabilities: [{ value: 'a', probability: 0.8 }, { value: 'b', probability: 0.3 }] }], usage: { input_tokens: 5, total_tokens: 6 } }), { status: 200 }) }
  const mainClient = createDecisionClient({ provider: 'gemini', getApiKey: () => g2.getApiKey(), fetchImpl: geminiFetch })
  const otherClient = createDecisionClient({ provider: 'openai', getApiKey: () => o2.getApiKey(), fetchImpl: openaiFetch })
  const client = createFallbackDecisionClient({ main: { provider: 'gemini', client: mainClient, hasKey: () => g2.getApiKey() !== null }, other: { provider: 'openai', client: otherClient, hasKey: () => o2.getApiKey() !== null } })
  const log = createDecisionCallLog({ now: () => 1 }), cal = openCalibrationLog({ dataDir, log: () => {} })
  const request = { input: 'x', questions: [{ type: 'choice', name: 'c', instructions: 'x', choices: [{ value: 'a' }, { value: 'b' }] }] }
  const out = await log.scope('r', () => recordDecisionCalls(client, log).decide(request))
  assert.equal(out.provider, 'openai'); assert.match(seen[0][0], /generativelanguage/); assert.match(seen[1][0], /api\.openai\.com/)
  assert.ok(seen[0][1].includes('x-goog-api-key') && seen[1][1].includes('authorization'))
  assert.equal(gate(out.answers), 'uncertain', 'OpenAI choice 0.80 is below its 0.85 bar (judged through the real clients)')
  stampCalibrationProvider(cal, () => client.fallback.lastProvider()).record({ feature: 'turn_context', mode: 'advisory', judgments: [{ q: 'relevance', would: 'attach', p: 0.7, threshold: 0.5 }] })
  const rendered = JSON.stringify([out, log.callsFor('r'), cal.entries(), client.fallback.status()])
  assert.equal(rendered.includes(GKEY) || rendered.includes(OKEY), false)
  const failed = await createFallbackDecisionClient({ main: { provider: 'gemini', client: mainClient, hasKey: () => true }, other: { provider: 'openai', client: otherClient, hasKey: () => false } }).decide(request).catch(e => e)
  assert.equal(failed.code, 'rate_limited'); assert.equal(JSON.stringify([failed.message, failed.apiCode, failed.provider]).includes(GKEY), false)
})

test('strict Gemini-only mode: EGDESK_DECISION_FALLBACK=off disables OpenAI fallback completely', () => {
  assert.equal(decisionFallbackEnabled({ EGDESK_DECISION_PROVIDER: 'gemini', EGDESK_DECISION_FALLBACK: 'off' }), false)
  assert.equal(decisionFallbackEnabled({ EGDESK_DECISION_PROVIDER: 'gemini' }), false)
})
