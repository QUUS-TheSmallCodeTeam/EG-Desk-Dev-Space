import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COMPARE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { computeMetrics, dryRun, estimateCalls, expandCombos, expandThresholds, formatMetricsTable, oracleClient, parseThresholdOption, runComparison } from './egdesk-decision-compare.mjs'
import { main, parseArgs } from '../scripts/egdesk-decision-compare.mjs'

const graph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
// an oracle whose every answer is held at 0.75: a bar of 0.9 rests, a bar of 0.7 answers
const softOracle = (level, log = []) => { const inner = oracleClient(COMPARE_SCENARIOS, { log }); return { async decide(request) {
  const out = await inner.decide(request)
  const answers = Object.create(null)
  for (const [name, a] of Object.entries(out.answers)) {
    if (a.type === 'predicate') answers[name] = { ...a, probability: a.probability > 0.5 ? level : 1 - level }
    else if (a.type === 'choice') { const rest = (1 - level) / Math.max(1, a.probabilities.length - 1); answers[name] = { ...a, confidence: level, probabilities: a.probabilities.map((row, i) => ({ ...row, probability: i === 0 ? level : rest })) } }
    else answers[name] = a
  }
  return { ...out, answers }
} } }

test('option parsing: --threshold values per provider, repeats merge, bad shapes are usage errors', () => {
  assert.deepEqual([...parseThresholdOption(['openai=0.9,0.8,0.7']).entries()], [['openai', [0.9, 0.8, 0.7]]])
  assert.deepEqual(parseThresholdOption(['openai=0.9', 'openai=0.9,0.8', 'gemini=1']).get('openai'), [0.9, 0.8])
  assert.deepEqual(parseArgs(['--threshold', 'openai=0.8']).thresholdMap.get('openai'), [0.8])
  assert.equal(parseArgs([]).thresholdMap, null)
  for (const bad of ['openai', 'openai=', 'openai=abc', 'openai=1.5', 'openai=-0.1']) assert.throws(() => parseThresholdOption([bad]), RangeError)
  assert.throws(() => parseArgs(['--threshold']), /needs a value/)
  assert.throws(() => parseArgs(['--threshold', 'openai=2']), /0 to 1/)
})

test('columns: named provider@value, every probability bar overridden, margin kept; combos compose', () => {
  const base = [{ name: 'openai', client: {}, thresholds: { transition: 0.9, margin: 0.25 } }, { name: 'gemini', client: {} }]
  const cols = expandThresholds(base, parseThresholdOption(['openai=0.9,0.8']))
  assert.deepEqual(cols.map(c => c.name), ['openai@0.90', 'openai@0.80', 'gemini'])
  assert.equal(cols[1].thresholds.margin, 0.25)
  for (const key of ['relevant', 'relevantStrict', 'choice', 'done', 'pageState', 'transition', 'saveBranch']) assert.equal(cols[1].thresholds[key], 0.8)
  assert.equal(cols[2].thresholdOverride, undefined)
  assert.equal(expandThresholds(base, null), base)
  assert.deepEqual(expandCombos(cols.slice(0, 2), { combos: ['default', 'q'] }).map(c => c.name), ['openai@0.90', 'openai@0.90-q', 'openai@0.80', 'openai@0.80-q'])
})

test('the overridden bar decides: held answers rest at 0.90 and answer at 0.70; summary lines are computed; columns share one call per request', async () => {
  const log = []
  const client = softOracle(0.75, log)
  const providers = expandThresholds([{ name: 'openai', client }], parseThresholdOption(['openai=0.9,0.7']))
  const only = ['S1', 'S3']
  const run = await runComparison({ providers, graph, only, variants: ['orig', 'rev'] })
  const m = computeMetrics(run)
  const hi = m.providers['openai@0.90'].thresholdSummary, lo = m.providers['openai@0.70'].thresholdSummary
  assert.equal(hi.answered.hit, 0); assert.equal(hi.wrongSuggestions, 0)
  assert.ok(lo.answered.rate > 0.9)
  assert.equal(lo.rightOfAnswered.hit, lo.rightOfAnswered.total)
  // the 0.70 column re-used the answers of the 0.90 column: calls equal a single column's calls
  const single = await runComparison({ providers: [{ name: 'openai', client: softOracle(0.75) }], graph, only, variants: ['orig', 'rev'] })
  assert.ok(run.calls <= single.calls + 6, `${run.calls} vs ${single.calls}`)
  assert.ok(m.providers['openai@0.70'].calls <= m.providers['openai@0.90'].calls)
  const text = formatMetricsTable(m).join('\n')
  assert.match(text, /기준값별 요약/); assert.match(text, /openai@0\.90: 답한 비율 0% \(0\/\d+\); 답한 것 중 맞은 비율 -; 틀린 제안 0건/)
  assert.match(text, /openai@0\.70: 답한 비율 \d+% .*틀린 제안 0건/)
})

test('wrong suggestions: an answered, wrong, non-"none" record counts', () => {
  const run = { providers: [{ name: 'x@0.80', thresholds: {}, thresholdOverride: 0.8 }], variants: ['orig'], calls: 0, maxCalls: 1, capped: false, records: [
    { scenario: 'a', task: 'transition', variant: 'orig', provider: 'x@0.80', outcome: 'o', decision: 'proposal:present', correct: false, confident: true, error: null, latencies: [], calls: 1 },
    { scenario: 'b', task: 'transition', variant: 'orig', provider: 'x@0.80', outcome: 'o', decision: 'none', correct: false, confident: true, error: null, latencies: [], calls: 1 },
    { scenario: 'c', task: 'transition', variant: 'orig', provider: 'x@0.80', outcome: 'o', decision: 'proposal:present', correct: true, confident: true, error: null, latencies: [], calls: 1 },
    { scenario: 'd', task: 'transition', variant: 'orig', provider: 'x@0.80', outcome: 'o', decision: 'uncertain', correct: false, confident: false, error: null, latencies: [], calls: 1 },
  ] }
  const t = computeMetrics(run).providers['x@0.80'].thresholdSummary
  assert.deepEqual([t.answered.hit, t.answered.total, t.rightOfAnswered.hit, t.rightOfAnswered.total, t.wrongSuggestions], [3, 4, 1, 3, 1])
})

test('--dry: expected calls count the providers once, the worst case every column', async () => {
  const one = estimateCalls({ providers: 1 }), three = estimateCalls({ providers: 1, columns: 3 })
  assert.equal(three.total.expected, one.total.expected); assert.equal(three.total.max, one.total.max * 3)
  const out = []
  assert.equal(await main(['--dry', '--providers', 'openai', '--threshold', 'openai=0.9,0.8,0.7'], { env: {}, print: l => out.push(l), printError: () => {} }), 0)
  assert.match(out.join('\n'), new RegExp(`expected ${one.total.expected} calls, worst case ${one.total.max * 3}`))
  assert.equal((await dryRun({ graph, thresholdColumns: 3 })).estimate.total.max, one.total.max * 3)
})

test('without --threshold the output is the old one: no summary, no new keys', async () => {
  const run = await runComparison({ providers: [{ name: 'a', client: oracleClient() }, { name: 'b', client: oracleClient() }], graph, only: ['S1'] })
  const m = computeMetrics(run)
  assert.ok(!JSON.stringify(m).includes('thresholdSummary')); assert.ok(!JSON.stringify(run).includes('thresholdOverride'))
  assert.ok(!formatMetricsTable(m).join('\n').includes('기준값별'))
})

test('L155: a provider name as value gives that provider table (margin included); numbers and no-option stay as before', async () => {
  const { providerThresholds } = await import('./egdesk-decision-provider-fallback.mjs')
  assert.deepEqual([...parseThresholdOption(['openai=gemini,openai,0.8']).get('openai')], ['gemini', 'openai', 0.8])
  assert.deepEqual(parseThresholdOption(['openai=gemini,gemini']).get('openai'), ['gemini'])
  assert.throws(() => parseThresholdOption(['openai=nobody']), /provider name/)
  const base = [{ name: 'openai', client: {}, thresholds: providerThresholds('openai') }]
  const cols = expandThresholds(base, parseThresholdOption(['openai=gemini,openai,0.8']))
  assert.deepEqual(cols.map(c => c.name), ['openai@gemini', 'openai@openai', 'openai@0.80'])
  assert.deepEqual(cols[0].thresholds, providerThresholds('gemini')); assert.equal(cols[0].thresholds.margin, 0.2)
  assert.deepEqual(cols[1].thresholds, providerThresholds('openai'))
  assert.equal(cols[2].thresholds.margin, providerThresholds('openai').margin); assert.equal(cols[2].thresholds.transition, 0.8)
  assert.ok(cols.every(c => c.shareAnswers === true && c.thresholdOverride !== undefined))
  assert.equal(expandThresholds(base, null), base)
  assert.equal(parseArgs([]).thresholdMap, null)
  assert.deepEqual(expandCombos(cols.slice(0, 1), { combos: ['default', 'q'] }).map(c => c.name), ['openai@gemini', 'openai@gemini-q'])
  const run = await runComparison({ providers: cols.slice(0, 2).map(c => ({ ...c, client: softOracle(0.75) })), graph, only: ['S1'], variants: ['orig'] })
  const m = computeMetrics(run)
  assert.ok(m.providers['openai@gemini'].thresholdSummary); assert.ok(m.providers['openai@openai'].thresholdSummary)
  assert.match(formatMetricsTable(m).join('\n'), /openai@gemini: 답한 비율/)
})
