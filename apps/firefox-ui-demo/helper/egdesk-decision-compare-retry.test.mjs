// Round m (L175): retry and --rpm of the comparison frame; fake clients and fake clocks only, nothing is sent.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { computeMetrics, formatMetricsTable, formatScreenTable, metricsScreen, oracleClient, retryingClient, runComparison, runScreenEval } from './egdesk-decision-compare.mjs'
import { parseArgs } from '../scripts/egdesk-decision-compare.mjs'
import { SCREEN_NONE } from './egdesk-screen-context.mjs'

const graph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const limited = (extra = {}) => new DecisionError('rate_limited', 'Decision request failed (rate_limited)', { status: 429, retryable: true, ...extra })
const fakeClock = () => { const c = { t: 1_000_000, waits: [], now: () => c.t, sleep: async ms => { c.waits.push(ms); c.t += ms } }; return c }
const ok = { answers: {}, latencyMs: 1 }

test('retryingClient: a rate limit is waited out (5 s, 15 s) and the call then succeeds; a success first time waits for nothing', async () => {
  const clock = fakeClock(); let n = 0
  const inner = { async decide() { n++; if (n <= 2) throw limited(); return ok } }
  const client = retryingClient(inner, { now: clock.now, sleep: clock.sleep })
  assert.equal(await client.decide({}), ok)
  assert.deepEqual(clock.waits, [5000, 15000]); assert.equal(n, 3); assert.equal(client.retries, 2)
  const fine = retryingClient({ async decide() { return ok } }, { now: clock.now, sleep: clock.sleep })
  await fine.decide({}); assert.deepEqual(clock.waits, [5000, 15000]); assert.equal(fine.retries, 0)
})

test('retryingClient: Retry-After wins, 45 s is the third wait, then the failure is thrown as it came; other failures are not retried', async () => {
  const clock = fakeClock(); let n = 0
  const client = retryingClient({ async decide() { n++; throw limited(n === 1 ? { retryAfterMs: 7000 } : {}) } }, { now: clock.now, sleep: clock.sleep })
  await assert.rejects(client.decide({}), e => e.code === 'rate_limited')
  assert.deepEqual(clock.waits, [7000, 15000, 45000]); assert.equal(n, 4); assert.equal(client.lastFailureRateLimited, true)
  let m = 0
  const other = retryingClient({ async decide() { m++; throw new DecisionError('timeout', 'x') } }, { now: clock.now, sleep: clock.sleep })
  await assert.rejects(other.decide({}), e => e.code === 'timeout'); assert.equal(m, 1); assert.equal(other.lastFailureRateLimited, false)
})

test('retryingClient: rpm holds the sends (retries included) to N in any 60 s', async () => {
  const clock = fakeClock(); const sends = []
  const client = retryingClient({ async decide() { sends.push(clock.t); return ok } }, { rpm: 2, now: clock.now, sleep: clock.sleep })
  for (let i = 0; i < 5; i++) await client.decide({})
  assert.deepEqual(sends.map(t => (t - sends[0]) / 1000), [0, 0, 60, 60, 120])
  // without rpm nothing waits
  const free = fakeClock(); const open = retryingClient({ async decide() { return ok } }, { now: free.now, sleep: free.sleep })
  for (let i = 0; i < 5; i++) await open.decide({})
  assert.deepEqual(free.waits, [])
})

// a provider that is rate limited on every call whose sentence it recognises as `bad`
const flakyOracle = (isBad, { recoverAfter = Infinity } = {}) => { const inner = oracleClient(); const seen = new Map(); return { async decide(request) {
  const key = JSON.stringify(request); const n = (seen.get(key) ?? 0) + 1; seen.set(key, n)
  if (isBad(request) && n <= recoverAfter) throw limited()
  return inner.decide(request)
} } }

test('runComparison: a call that recovers on retry gives the same records as a run without failures', async () => {
  const clock = fakeClock()
  const base = await runComparison({ providers: [{ name: 'o', client: oracleClient() }], graph, only: ['S3'] })
  const retried = await runComparison({ providers: [{ name: 'o', client: flakyOracle(() => true, { recoverAfter: 1 }) }], graph, only: ['S3'], now: clock.now, sleep: clock.sleep })
  assert.deepEqual(retried.records, base.records)
  assert.ok(retried.retries > 0); assert.equal(retried.calls, base.calls)
  assert.ok(clock.waits.every(w => w === 5000))
  // no failure: the run has no extra field, so the output is the same bytes
  assert.equal(JSON.stringify(computeMetrics(base)), JSON.stringify(computeMetrics(await runComparison({ providers: [{ name: 'o', client: oracleClient() }], graph, only: ['S3'], rpm: 1000 }))))
  assert.equal('retries' in base, false)
})

test('runComparison: a call that fails after every retry is not_judged: counted apart, out of the right-answer denominators, shown in table and summary', async () => {
  const clock = fakeClock()
  const run = await runComparison({ providers: [{ name: 'down', client: flakyOracle(() => true) }, { name: 'o', client: oracleClient() }], graph, only: ['S3'], now: clock.now, sleep: clock.sleep })
  const down = run.records.filter(r => r.provider === 'down')
  assert.ok(down.length > 0 && down.every(r => r.error === 'rate_limited' && r.notJudged === true))
  assert.equal(run.records.filter(r => r.provider === 'o').some(r => r.notJudged), false)
  const m = computeMetrics(run)
  assert.equal(m.providers.down.notJudged, down.length); assert.equal(m.providers.down.correct.total, 0); assert.equal(m.providers.down.overBar.total, 0)
  assert.equal('notJudged' in m.providers.o, false); assert.ok(m.providers.o.correct.total > 0)
  const text = formatMetricsTable(m).join('\n')
  assert.match(text, /판정 못함 \(rate limit\)/); assert.match(text, /판정 못함 down \d+건, o 0건/)
  assert.doesNotMatch(formatMetricsTable(computeMetrics(await runComparison({ providers: [{ name: 'o', client: oracleClient() }], graph, only: ['S3'] }))).join('\n'), /판정 못함/)
})

test('runComparison: a non rate limit failure stays an ordinary error, not not_judged', async () => {
  const bad = { async decide() { throw new DecisionError('server_error', 'x') } }
  const run = await runComparison({ providers: [{ name: 'e', client: bad }], graph, only: ['S3'] })
  assert.ok(run.records.every(r => r.error && !r.notJudged)); assert.equal('notJudged' in computeMetrics(run).providers.e, false)
})

const SCREEN_MAP = { elements: [{ id: 'a.js:1', file: 'a.js', line: 1, kind: 'button', fn: 'renderA', fnChain: ['renderA'], testid: 'a-btn', calls: [], linked: false }], endpoints: [], modules: [], stores: [], tables: [], edges: [] }
const cases = [{ id: 'c1', text: 'case one', area: 'A', elements: ['a-btn'], code: [], data: [] }, { id: 'c2', text: 'case two', area: '', elements: [], code: [], data: [] }]
const noneClient = { async decide(request) {
  const answers = Object.create(null)
  for (const q of request.questions) { const v = q.choices.map(c => c.value).find(x => Object.values(SCREEN_NONE).includes(x)) ?? q.choices[0].value; answers[q.name] = { type: 'choice', choice: v, confidence: 0.95, probabilities: [{ value: v, probability: 0.95 }] } }
  return { answers, model: 'x', usage: {}, latencyMs: 1 }
} }

test('runScreenEval: retried to success; rate limited to the end is not_judged and left out of area hit and recall means', async () => {
  const clock = fakeClock()
  let n = 0
  const once = { async decide(r) { if (n++ === 0) throw limited(); return noneClient.decide(r) } }
  const a = await runScreenEval({ providers: [{ name: 'p', client: once }], cases, map: SCREEN_MAP, now: clock.now, sleep: clock.sleep })
  assert.ok(a.records.every(r => !r.notJudged)); assert.equal(a.retries, 1); assert.deepEqual(clock.waits, [5000])
  const down = { async decide(r) { if (JSON.stringify(r.input).includes('case one')) throw limited(); return noneClient.decide(r) } }
  const b = await runScreenEval({ providers: [{ name: 'p', client: down }], cases, map: SCREEN_MAP, now: clock.now, sleep: clock.sleep })
  const [r1, r2] = b.records
  assert.equal(r1.status, 'fallback'); assert.equal(r1.notJudged, true); assert.equal(r2.notJudged, undefined)
  const m = metricsScreen(b)
  assert.equal(m.p.notJudged, 1); assert.equal(m.p.cases, 2); assert.equal(m.p.answered, 1); assert.equal(m.p.areaHit.total, 1)
  const table = formatScreenTable(m).join('\n')
  assert.match(table, /not_judged 1/); assert.match(table, /판정 못함 p 1건/)
  assert.doesNotMatch(formatScreenTable(metricsScreen(await runScreenEval({ providers: [{ name: 'p', client: noneClient }], cases, map: SCREEN_MAP }))).join('\n'), /not_judged|판정 못함/)
})

test('CLI: --rpm is an integer >= 1 and absent by default', () => {
  assert.equal(parseArgs(['--dry']).rpm, undefined)
  assert.equal(parseArgs(['--rpm', '20']).rpm, 20)
  assert.throws(() => parseArgs(['--rpm', '0']), /--rpm/)
})
