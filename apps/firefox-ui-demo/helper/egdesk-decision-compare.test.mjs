import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DecisionError } from './egdesk-decision-client.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { COMPARE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { COMPARE_VARIANTS, assertCompareProvider, assertNoSecrets, buildGroups, computeMetrics, dryRun, estimateCalls, formatMetricsTable,
  graphStates, latencySummary, oracleClient, parseVariants, permuteRequest, runComparison } from './egdesk-decision-compare.mjs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { buildProviders, main, parseArgs, readProviderKey } from '../scripts/egdesk-decision-compare.mjs'

const graph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const choiceQ = { type: 'choice', name: 'c', instructions: 'x', choices: ['a', 'b', 'c', 'd'].map(value => ({ value, description: `d-${value}` })) }
const predQ = { type: 'predicate', name: 'p', instructions: 'x' }

// a client that always takes the first listed option (order sensitive), with a fixed latency
const positional = (latencyMs = 100) => ({ async decide(request) {
  const answers = Object.create(null)
  for (const q of request.questions) answers[q.name] = q.type === 'choice'
    ? { type: 'choice', choice: q.choices[0].value, confidence: 0.9, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i ? 0.01 : 0.9 })) }
    : { type: 'predicate', probability: 0.9 }
  return { answers, latencyMs }
} })

test('variants: reversed and rotated orders keep the same options, only choice questions change, unknown or a single variant is refused', () => {
  const request = { input: 'm', questions: [choiceQ, predQ] }
  const values = v => permuteRequest(request, v).questions[0].choices.map(c => c.value)
  assert.deepEqual(values('orig'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(values('rev'), ['d', 'c', 'b', 'a'])
  assert.deepEqual(values('rot'), ['c', 'd', 'a', 'b'])
  assert.deepEqual(permuteRequest(request, 'rev').questions[0].choices.map(c => c.description), ['d-d', 'd-c', 'd-b', 'd-a'], 'descriptions travel with their option')
  assert.equal(permuteRequest(request, 'rev').questions[1], predQ)
  assert.deepEqual(request.questions[0].choices.map(c => c.value), ['a', 'b', 'c', 'd'], 'the original request is not mutated')
  assert.throws(() => permuteRequest(request, 'nope'), RangeError)
  assert.deepEqual(parseVariants(), ['orig', 'rev', 'rot'])
  assert.throws(() => parseVariants('orig'), /at least 2/)
  assert.throws(() => parseVariants('orig,orig'), /at least 2/)
  assert.throws(() => parseVariants('orig,zig'), /unknown order variant/)
  assert.deepEqual(Object.keys(COMPARE_VARIANTS), ['orig', 'rev', 'rot'])
})

test('requests: the real question builders are called, and each variant really sends the options in another order', async () => {
  const dry = await dryRun({ graph, only: ['S2', 'S1'] })
  const s2 = dry.byGroup.filter(g => g.scenario === 'S2')
  assert.deepEqual(s2.map(g => g.requests), [3, 3, 3], 'S2: transition + the two structure questions, as the app asks')
  assert.notDeepEqual(s2[0].firstChoices[0], s2[1].firstChoices[0])
  assert.equal(dry.byGroup.filter(g => g.task === 'context').every(g => g.questions[0] === 50), true, 'the context question holds answer_type, time_intent and one predicate per candidate')
  // S6 is asked on the graph after S3: the old present is a past snapshot, the carried-out plan is present, no plan is open
  const states = graphStates(graph)
  const titles = state => candidatesFromOntologyGraph(states[state]).filter(c => c.id.startsWith('ontology-snapshot:')).map(c => `${c.title}/${c.timeSlice}`)
  assert.deepEqual(titles('seed'), ['회사 서버 · 미래/planned', '회사 서버 · 현재/present'])
  assert.deepEqual(titles('afterS3'), ['회사 서버 · 현재/present', '회사 서버 · 과거/past'])
  assert.ok(states.afterS2.nodes.some(n => n.id === 'nas') && graph.nodes.every(n => n.id !== 'nas'), 'the seed itself is untouched')
})

test('metrics: oracle vs order-sensitive client: agreement, order invariance, over-the-bar, answer table, latency', async () => {
  const run = await runComparison({ providers: [{ name: 'oracle', client: oracleClient(COMPARE_SCENARIOS, { latencyMs: () => 40 }) }, { name: 'first', client: positional(100) }], graph })
  const m = computeMetrics(run)
  assert.equal(m.providers.oracle.correct.rate, 1)
  assert.equal(m.providers.oracle.orderInvariant.rate, 1)
  assert.equal(m.providers.oracle.overBar.rate, 1)
  assert.deepEqual(m.providers.oracle.latencyMs, { n: 36, p50: 40, p90: 40 })
  assert.equal(m.providers.first.orderInvariant.rate, 0, 'taking the first option follows the order, so every sentence changes its answer')
  assert.ok(m.providers.first.correct.rate < 0.5)
  const pair = m.agreement.pairs['oracle~first']
  assert.ok(pair.total > 0 && pair.hit < pair.total)
  assert.equal(m.agreement.all.total, pair.total)
  assert.equal(m.agreement.allOrigOrderOnly.total, buildGroups({}).length / 3 /* cells both providers reached; the order-sensitive one never opens S2's structure chain */)
  const lines = formatMetricsTable(m)
  assert.match(lines[0], /oracle/); assert.ok(lines.some(l => l.includes('순서 불변 비율')))
  assert.ok(lines.some(l => l.startsWith('같은 답 oracle~first')))
  // two clients that agree: same-answer rate 1
  const same = computeMetrics(await runComparison({ providers: [{ name: 'a', client: oracleClient() }, { name: 'b', client: oracleClient() }], graph }))
  assert.equal(same.agreement.pairs['a~b'].rate, 1)
})

test('latency percentiles: nearest rank, ignores non-numbers', () => {
  assert.deepEqual(latencySummary([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, null, NaN]), { n: 10, p50: 50, p90: 90 })
  assert.deepEqual(latencySummary([]), { n: 0, p50: null, p90: null })
})

test('answer table: a client that answers like another table scores wrong on exactly the changed sentence', async () => {
  const altered = COMPARE_SCENARIOS.map(s => (s.id === 'S3' ? { ...s, expect: { transition: { status: ['proposal'], itemId: s.expect.transition.itemId, to: 'past', cancelled: true } } } : s))
  const m = computeMetrics(await runComparison({ providers: [{ name: 'other', client: oracleClient(altered) }], graph }))
  assert.equal(m.providers.other.correct.total - m.providers.other.correct.hit, 3, 'S3 in three orders; every other sentence matches')
})

test('thresholds: the provider\'s own bar decides "over the bar"; today\'s values when it has none', async () => {
  const lowConfidence = { async decide(request) {
    const out = await oracleClient().decide(request)
    for (const a of Object.values(out.answers)) if (a.type === 'choice') { a.confidence = 0.6; a.probabilities = a.probabilities.map(p => ({ ...p, probability: p.value === a.choice ? 0.6 : 0.4 / Math.max(1, a.probabilities.length - 1) })) }
    return out
  } }
  const m = computeMetrics(await runComparison({ providers: [{ name: 'strict', client: lowConfidence }, { name: 'loose', client: lowConfidence, thresholds: { transition: 0.5, choice: 0.5, margin: 0.1 } }], graph, only: ['S3'] }))
  assert.equal(m.providers.strict.overBar.rate, 0)
  assert.equal(m.providers.loose.overBar.rate, 1)
  assert.equal(m.providers.strict.thresholds.transition, 0.8)
  assert.equal(m.providers.loose.thresholds.transition, 0.5)
})

test('errors are counted by closed code and left out of agreement and invariance', async () => {
  let n = 0
  const flaky = { async decide(request) { n += 1; if (n % 2) throw new DecisionError('rate_limited', 'x', { retryable: true }); return oracleClient().decide(request) } }
  const m = computeMetrics(await runComparison({ providers: [{ name: 'flaky', client: flaky }, { name: 'ok', client: oracleClient() }], graph, only: ['S5a'], retryWaits: [] })) // L175: retries off here, the error counting is what is pinned
  assert.ok(m.providers.flaky.errors > 0 && m.providers.flaky.errorCodes.rate_limited === m.providers.flaky.errors)
  assert.equal(m.providers.ok.errors, 0)
  assert.equal(m.providers.flaky.correct.total, m.providers.flaky.records - m.providers.flaky.errors)
})

test('cap and dry: a cap stops groups before they would pass it; dry builds requests and sends nothing', async () => {
  const sent = []
  const spy = { async decide(r) { sent.push(r); return oracleClient().decide(r) } }
  const capped = await runComparison({ providers: [{ name: 'a', client: spy }, { name: 'b', client: spy }], graph, maxCalls: 10 })
  assert.ok(capped.calls <= 10 && sent.length === capped.calls)
  assert.equal(capped.capped, true); assert.ok(capped.skippedGroups.length > 0)
  const ran = new Set(capped.records.map(r => `${r.scenario}|${r.task}|${r.variant}`))
  for (const key of ran) assert.equal(capped.records.filter(r => `${r.scenario}|${r.task}|${r.variant}` === key && r.task !== 'structure').length, 2, 'both providers answered every group that ran')
  // a hard guard: even if the model asks for the change chain beyond the estimate, the client refuses past the cap
  const greedy = { async decide(r) { const o = await oracleClient().decide(r); for (const a of Object.values(o.answers)) if (a.type === 'choice' && a.choice === 'none') { a.choice = 'changed'; a.probabilities[0].value = 'changed' } return o } }
  const hard = await runComparison({ providers: [{ name: 'g', client: greedy }], graph, maxCalls: 3, only: ['S5a'], variants: ['orig', 'rev'] })
  assert.ok(hard.calls <= 3)
  assert.equal(estimateCalls({ providers: 2 }).total.expected, 72)
  assert.equal(estimateCalls({ providers: 2 }).total.max, 156)
  const before = sent.length
  const dry = await dryRun({ graph, providerNames: ['a', 'b'] })
  assert.equal(sent.length, before); assert.equal(dry.dry, true); assert.equal(dry.requestsBuiltPerProvider, dry.estimate.perProvider.expected)
})

test('provider slot: a new provider is any { name, client.decide }; bad shapes are refused', async () => {
  const liquid = assertCompareProvider({ name: 'liquid-d1_3-ultra', client: oracleClient() })
  const m = computeMetrics(await runComparison({ providers: [liquid, { name: 'second', client: oracleClient() }], graph, only: ['S4'] }))
  assert.equal(m.agreement.pairs['liquid-d1_3-ultra~second'].rate, 1)
  assert.throws(() => assertCompareProvider({ name: 'Bad Name', client: oracleClient() }), TypeError)
  assert.throws(() => assertCompareProvider({ name: 'x', client: {} }), TypeError)
  await assert.rejects(runComparison({ providers: [], graph }), TypeError)
})

test('egress: the tool is registered as a development tool with run_text and memory_page, and the app imports none of it', () => {
  const sites = EGRESS_SITES['egdesk-decision-compare.mjs']
  assert.ok(sites.some(s => s.startsWith('run_text')) && sites.some(s => s.startsWith('memory_page')) && sites.every(s => /development tool/.test(s)))
  const dir = path.dirname(new URL(import.meta.url).pathname)
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && !/\.test\.|egdesk-decision-compare/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /(?:from|import\()\s*['"]\.\/egdesk-decision-compare/, `${f} must not import the comparison tool`)
  }
  const tool = fs.readFileSync(path.join(dir, 'egdesk-decision-compare.mjs'), 'utf8')
  assert.doesNotMatch(tool, /OPENAI_API_KEY|process\.env/, 'keys are read by the CLI only')
})

// ---- keys never show ---------------------------------------------------------------------------------------------------------------------------
const SECRET_A = 'sk-test-AAAAAAAAAAAAAAAAAAAAAAAAAAAA', SECRET_B = 'AIzaTestBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const firstChoiceFetch = calls => async (url, init) => {
  const body = JSON.parse(init.body)
  const isGemini = /generativelanguage/.test(url)
  calls.push({ url, auth: isGemini ? init.headers['x-goog-api-key'] : init.headers.authorization })
  if (isGemini && calls.filter(c => /generativelanguage/.test(c.url)).length === 2) return { ok: false, status: 429, text: async () => JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: `quota for key ${SECRET_B}` } }) }
  const text = JSON.stringify(isGemini
    ? { answers: Object.fromEntries(Object.entries(body.questions).map(([k, q]) => [k, q.type === 'noul' ? { type: 'noul', noul: 0.1 } : { type: 'choice', choice: Object.keys(q.criteria)[0], confidence: 0.9, probabilities: { [Object.keys(q.criteria)[0]]: 0.9 } }])) }
    : { model: 'fake', answers: body.questions.map(q => (q.type === 'predicate' ? { name: q.name, type: 'predicate', probability: 0.1 }
      : { name: q.name, type: 'choice', choice: q.choices[0].value, confidence: 0.9, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i ? 0.01 : 0.9 })) })) })
  return { ok: true, status: 200, text: async () => text }
}

test('keys: found by env, key file or data dir; the CLI prints and writes the result without any key value, even in an error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-compare-test-'))
  try {
    fs.writeFileSync(path.join(dir, 'egdesk-decision-credential.json'), JSON.stringify({ version: 1, provider: 'openai', apiKey: SECRET_A, savedAt: 1 }))
    fs.writeFileSync(path.join(dir, 'gem.env'), `GEMINI_API_KEY=${SECRET_B}\n`)
    assert.deepEqual(readProviderKey('openai', { dataDir: dir }), { key: SECRET_A, source: 'data dir credential file' })
    assert.deepEqual(readProviderKey('gemini', { keyFiles: { gemini: path.join(dir, 'gem.env') } }), { key: SECRET_B, source: 'key file' })
    assert.equal(readProviderKey('gemini', { env: { GEMINI_API_KEY: SECRET_B } }).source, 'env GEMINI_API_KEY')
    assert.equal(readProviderKey('gemini', { env: {} }), null)
    const calls = [], out = [], err = []
    const outFile = path.join(dir, 'result.json')
    const code = await main(['--data-dir', dir, '--key-file', `gemini=${path.join(dir, 'gem.env')}`, '--only', 'S5a,S4', '--variants', 'orig,rev', '--out', outFile],
      { env: {}, fetchImpl: firstChoiceFetch(calls), print: l => out.push(l), printError: l => err.push(l) })
    assert.equal(code, 0)
    assert.ok(calls.length > 0 && calls.some(c => c.auth === SECRET_B) && calls.some(c => c.auth === `Bearer ${SECRET_A}`), 'the keys did go out as headers')
    const everything = [out.join('\n'), err.join('\n'), fs.readFileSync(outFile, 'utf8')].join('\n')
    assert.equal(everything.includes(SECRET_A) || everything.includes(SECRET_B), false)
    assert.match(out.join('\n'), /같은 답 openai~gemini/)
    // L175: the one rate-limited call of the fake is waited out (5 s) and sent again: the run records the retry, not an error
    assert.equal(JSON.parse(fs.readFileSync(outFile, 'utf8')).run.retries, 1, 'the rate-limited call was sent again')
    assert.throws(() => assertNoSecrets({ x: `a ${SECRET_A} b` }, [SECRET_A]), /credential value/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('CLI: dry sends nothing and needs no key; no key is exit 3 without any request; call cap and options; extra provider module', async () => {
  const calls = [], out = [], err = []
  const io = { env: {}, fetchImpl: firstChoiceFetch(calls), print: l => out.push(l), printError: l => err.push(l) }
  assert.equal(await main(['--dry'], io), 0)
  assert.equal(calls.length, 0); assert.match(out.join('\n'), /nothing was sent/); assert.match(out.join('\n'), /expected 72 calls, worst case 156; cap 200/)
  assert.equal(await main([], io), 3); assert.equal(calls.length, 0)
  assert.equal(await main(['--max-calls', '0'], io), 2)
  assert.equal(await main(['--variants', 'orig'], io), 2)
  assert.equal(await main(['--nope'], io), 2)
  assert.equal(parseArgs(['--max-calls', '50']).maxCalls, 50); assert.equal(parseArgs([]).maxCalls, 200)
  // a capped real run (fake fetch) stops with exit 4 and never passes the cap
  const run = await main(['--max-calls', '6', '--only', 'S3,S4'], { ...io, env: { OPENAI_API_KEY: SECRET_A, GEMINI_API_KEY: SECRET_B }, readFile: undefined })
  assert.equal(run, 4); assert.ok(calls.length <= 6)
  // an extra provider arrives through a module and is compared like the built-in ones
  const mod = { createCompareProvider: ({ readKey }) => ({ name: 'liquid', client: oracleClient(), seen: readKey('gemini') }) }
  const providers = await buildProviders({ ...parseArgs(['--providers', 'x', '--provider-module', 'm.mjs']) }, { env: {}, importModule: async () => mod })
  assert.deepEqual(providers.providers.map(p => p.name), ['liquid']); assert.equal(providers.skipped[0].name, 'x')
  const none = await buildProviders({ ...parseArgs(['--providers', 'x', '--provider-module', 'm.mjs']) }, { env: {}, importModule: async () => ({ createCompareProvider: () => null }) })
  assert.equal(none.providers.length, 0)
})
