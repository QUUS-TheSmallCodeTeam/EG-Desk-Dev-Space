import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DecisionError, decisionProviderFromEnv } from './egdesk-decision-client.mjs'
import { PROVIDER_SETTINGS, createFallbackDecisionClient, judgmentKindOf } from './egdesk-decision-provider-fallback.mjs'
import { planCreate } from './egdesk-membrain-create.mjs'
import { buildProviders, parseArgs } from '../scripts/egdesk-decision-compare.mjs'

// Round l (L110): create question rested while OpenAI answers; compare frame defaults; provider auto flag. Fake clients only.
const seedGraph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })

test('L110: the create judgment (statement, subject) is a rested kind; no other question name is read as create', () => {
  assert.equal(judgmentKindOf({ questions: [{ name: 'statement' }] }), 'membrain_create')
  assert.equal(judgmentKindOf({ questions: [{ name: 'statement' }, { name: 'subject' }] }), 'membrain_create')
  for (const name of ['plan', 'transition_kind', 'plan_part', 'replacement', 'pick', 'placement', 'where', 'next_step', 'answer_type', 'time_intent', 'terminal_state', 'statements', 'subject_x', 'my_statement'])
    assert.notEqual(judgmentKindOf({ questions: [{ name }] }), 'membrain_create', name)
  // no other source file names a question exactly `statement` or `subject`
  const dir = new URL('./', import.meta.url)
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.mjs') || file.endsWith('.test.mjs') || file === 'egdesk-membrain-create.mjs') continue
    assert.ok(!/Question\(\s*['"`](statement|subject)['"`]/.test(fs.readFileSync(new URL(file, dir), 'utf8')), file)
  }
})

test('L110: while OpenAI answers (Gemini limited), planCreate proposes nothing and OpenAI is never asked', async () => {
  const asked = []
  const main = { provider: 'gemini', hasKey: () => true, client: { model: 'g', decide: async () => { throw new DecisionError('rate_limited', 'x') } } }
  const other = { provider: 'openai', hasKey: () => true, client: { model: 'o', decide: async request => { asked.push(request); return { answers: {}, usage: USAGE, model: 'o' } } } }
  const client = createFallbackDecisionClient({ main, other })
  let outcome
  try { outcome = await planCreate({ graph: seedGraph, message: '우리 회사 서버는 지금 맥북 한 대로 돌려.', client }) } catch (error) { outcome = { thrown: error } }
  assert.equal(asked.length, 0, 'the rested judgment is not sent to OpenAI')
  assert.ok(outcome.thrown || outcome.status !== 'create', 'no create proposal')
  // control: Gemini answering still proposes
  const ok = createFallbackDecisionClient({ main: { provider: 'gemini', hasKey: () => true, client: { model: 'g', decide: async request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, choice(q.name === 'statement' ? 'present' : q.choices[0].value)])), usage: USAGE, model: 'g' }) } }, other })
  const done = await planCreate({ graph: seedGraph, message: '우리 회사 서버는 지금 맥북 한 대로 돌려.', client: ok })
  assert.equal(done.status, 'create')
})

test('L110: compare frame: no --thresholds uses each provider\'s PROVIDER_SETTINGS table; a file replaces it', async () => {
  const opts = parseArgs(['--providers', 'openai,gemini'])
  const keyEnv = { OPENAI_API_KEY: 'sk-' + 'a'.repeat(40), GEMINI_API_KEY: 'AIza' + 'b'.repeat(36) }
  const built = await buildProviders(opts, { env: keyEnv })
  const by = Object.fromEntries(built.providers.map(p => [p.name, p]))
  if (built.providers.length === 2) {
    assert.deepEqual({ ...by.openai.thresholds }, { ...PROVIDER_SETTINGS.openai.thresholds })
    assert.equal(by.openai.thresholds.transition, 0.9)
    assert.equal(by.gemini.thresholds.transition, 0.8)
  } else assert.fail(`providers built: ${built.providers.length}, skipped ${JSON.stringify(built.skipped)}`)
})

test('L110: provider auto flag: off = as before; explicit wins; on = gemini only while a key exists', () => {
  let probed = 0
  const probe = has => () => { probed++; return has }
  assert.equal(decisionProviderFromEnv({}, { hasGeminiKey: probe(true) }), 'openai'); assert.equal(probed, 0, 'off: no probe')
  assert.equal(decisionProviderFromEnv({ EGDESK_DECISION_PROVIDER_AUTO: 'off' }, { hasGeminiKey: probe(true) }), 'openai')
  assert.equal(decisionProviderFromEnv({ EGDESK_DECISION_PROVIDER: 'gemini' }), 'gemini')
  const on = { EGDESK_DECISION_PROVIDER_AUTO: 'on' }
  assert.equal(decisionProviderFromEnv(on, { hasGeminiKey: probe(true) }), 'gemini')
  assert.equal(decisionProviderFromEnv(on, { hasGeminiKey: probe(false) }), 'openai')
  assert.equal(decisionProviderFromEnv(on), 'openai')
  assert.equal(decisionProviderFromEnv(on, { hasGeminiKey: () => { throw new Error('x') } }), 'openai')
  probed = 0
  assert.equal(decisionProviderFromEnv({ ...on, EGDESK_DECISION_PROVIDER: 'openai' }, { hasGeminiKey: probe(true) }), 'openai'); assert.equal(probed, 0, 'explicit: no probe')
  assert.equal(decisionProviderFromEnv({ ...on, EGDESK_DECISION_PROVIDER: ' Gemini ' }, { hasGeminiKey: probe(false) }), 'gemini')
})

// Main merge (L110 + L112 + L114): the plan-time questions of a created plan and the fact memo are rested kinds too; the turn-context time_intent is not.
test('merge: plan-time questions are part of creating, fact questions are their own kind, time_intent is no MemBrain kind', () => {
  for (const name of ['time_presence', 'time_basis', 'time_unit', 'time_offset', 'time_month', 'time_part', 'time_day']) assert.equal(judgmentKindOf({ questions: [{ name }] }), 'membrain_create', name)
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_fact_kind' }] }), 'membrain_facts')
  for (const name of ['time_intent', 'time_presence_x', 'time']) assert.notEqual(judgmentKindOf({ questions: [{ name }] }), 'membrain_create', name)
})
