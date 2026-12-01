import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVIDER_SETTINGS, providerThresholds, calibrateAnswers, calibrationKnots, decisionOpenAiTableIsGemini } from './egdesk-decision-provider-fallback.mjs'

const on = { EGDESK_DECISION_OPENAI_TABLE: 'gemini' }
const answers = { q: { type: 'predicate', probability: 0.7 }, c: { type: 'choice', confidence: 0.86, probabilities: [{ probability: 0.86 }, { probability: 0.7 }] } }

test('off (none, off, other values): identical to today', () => {
  for (const env of [{}, { EGDESK_DECISION_OPENAI_TABLE: 'off' }, { EGDESK_DECISION_OPENAI_TABLE: 'on' }, { EGDESK_DECISION_OPENAI_TABLE: 'GEMINI' }]) {
    assert.equal(decisionOpenAiTableIsGemini(env), false)
    assert.equal(providerThresholds('openai', env), PROVIDER_SETTINGS.openai.thresholds)
    assert.equal(providerThresholds('gemini', env), PROVIDER_SETTINGS.gemini.thresholds)
  }
  assert.equal(providerThresholds('openai'), PROVIDER_SETTINGS.openai.thresholds)
})
test('on: openai table is the gemini table incl. margin, gemini unchanged, rest list unchanged', () => {
  assert.equal(providerThresholds('openai', on), PROVIDER_SETTINGS.gemini.thresholds)
  assert.equal(providerThresholds('openai', on).margin, PROVIDER_SETTINGS.gemini.thresholds.margin)
  assert.equal(providerThresholds('gemini', on), PROVIDER_SETTINGS.gemini.thresholds)
  assert.ok(PROVIDER_SETTINGS.openai.rest.length > 0)
  assert.notEqual(PROVIDER_SETTINGS.openai.thresholds.margin, PROVIDER_SETTINGS.gemini.thresholds.margin)
})
test('process.env read at call time; calibration follows the flag', () => {
  const before = process.env.EGDESK_DECISION_OPENAI_TABLE
  try {
    delete process.env.EGDESK_DECISION_OPENAI_TABLE
    const offOut = calibrateAnswers('openai', answers)
    assert.notEqual(offOut.q.probability, 0.7)
    process.env.EGDESK_DECISION_OPENAI_TABLE = 'gemini'
    const onOut = calibrateAnswers('openai', answers)
    assert.equal(onOut.q.probability, 0.7)
    assert.equal(onOut.c.confidence, 0.86)
    assert.deepEqual(calibrationKnots('openai').map(k => k[0]), calibrationKnots('gemini').map(k => k[0]))
    assert.equal(calibrateAnswers('gemini', answers).q.probability, 0.7)
  } finally { if (before === undefined) delete process.env.EGDESK_DECISION_OPENAI_TABLE; else process.env.EGDESK_DECISION_OPENAI_TABLE = before }
})
