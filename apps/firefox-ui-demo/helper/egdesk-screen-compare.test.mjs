import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dryScreenEval, formatScreenTable, metricsScreen, runScreenEval, scoreScreenCase } from './egdesk-decision-compare.mjs'
import { main, parseArgs } from '../scripts/egdesk-decision-compare.mjs'
import { SCREEN_NONE } from './egdesk-screen-context.mjs'

// Made-up fixed material (no real evaluation case is stored in the repository).
const el = (id, line, fn, testid) => ({ id, file: 'overlay/panel.js', line, kind: 'button', fn, fnChain: [fn], testid, calls: [], linked: false })
const MAP = {
  elements: [el('overlay/panel.js:10', 10, 'renderPanel', 'jobs-run-btn'), el('overlay/panel.js:20', 20, 'renderPanel', 'jobs-stop-btn'), el('overlay/card.js:5', 5, 'renderCard', 'card-body')],
  endpoints: [{ id: 'GET /jobs @helper/jobs-http.mjs', method: 'GET', path: '/jobs', file: 'helper/jobs-http.mjs', line: 7, handler: 'listJobs' }],
  modules: [], stores: [], tables: [],
  edges: [
    { from: 'overlay/panel.js:10', to: 'GET /jobs @helper/jobs-http.mjs', type: 'calls' }, { from: 'GET /jobs @helper/jobs-http.mjs', to: 'helper/jobs-http.mjs', type: 'served-by' },
    { from: 'helper/jobs-http.mjs', to: 'helper/jobs-store.mjs', type: 'uses-store' }, { from: 'helper/jobs-store.mjs', to: 'helper/jobs-store.mjs#jobs', type: 'has-table' }],
}
const CASES = [
  { id: 'c1', text: 'the Run button does nothing', area: 'A', elements: ['Run button (#jobs-run-btn)'], code: [{ file: 'apps/x/overlay/panel.js', symbol: 'renderPanel' }, { file: 'apps/x/helper/jobs-http.mjs', symbol: 'listJobs' }], data: [{ endpoint: '/jobs', module: 'jobs-store', table: 'jobs' }], needsRuntime: false },
  { id: 'c2', text: 'what time is it', area: '', elements: [], code: [], data: [], needsRuntime: false },
]
const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }
// answers each step by what the case expects; counts the requests
function oracle() {
  const seen = []
  return { seen, async decide(request) {
    seen.push(request)
    const text = JSON.stringify(request.input)
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.type === 'predicate') { answers[q.name] = { type: 'predicate', probability: text.includes('Run button') && ['jobs-http.mjs#listJobs', 'renderPanel', 'table helper/jobs-store.mjs#jobs'].some(k => q.instructions.includes(k)) ? 0.95 : 0.05 }; continue }
      const values = q.choices.map(c => c.value)
      const want = !text.includes('Run button') ? values.find(v => Object.values(SCREEN_NONE).includes(v))
        : ['jobs-http.mjs#listJobs', 'table helper/jobs-store.mjs#jobs', 'jobs-run-btn', 'renderPanel'].map(k => values.find(v => v.includes(k))).find(Boolean) ?? values[0]
      answers[q.name] = { type: 'choice', choice: want, confidence: 0.95, probabilities: [{ value: want, probability: 0.95 }, ...values.filter(v => v !== want).slice(0, 2).map(v => ({ value: v, probability: 0.02 }))] }
    }
    return { answers, model: 'oracle', usage: USAGE, latencyMs: 1 }
  } }
}

test('scoreScreenCase: area hit, recall and precision of elements, files and tables', async () => {
  const client = oracle()
  const run = await runScreenEval({ providers: [{ name: 'fake', client }], cases: CASES, map: MAP })
  const [a, b] = run.records
  assert.equal(a.score.areaHit, true)
  assert.deepEqual(a.score.elements, { recall: 1, precision: 1, expected: 1, picked: 1 })
  assert.deepEqual(a.score.files, { recall: 1, precision: 1, expected: 2, picked: 2 }) // L179: step 3 asks yes/no per candidate, so both expected files are picked (before: one choice per element, recall 0.5)
  assert.equal(a.score.areaFile, true); assert.deepEqual(a.score.elementCode, { recall: 0.5, precision: 1 }) // the element's own file and function (panel.js renderPanel) is one of the 2 expected code entries
  assert.deepEqual(a.score.tables, { recall: 1, precision: 1, expected: 1, picked: 1 })
  assert.equal(a.score.steps, 3)
  assert.equal(b.score.areaFile, true); assert.equal(b.status, 'none'); assert.equal(b.score.areaHit, true); assert.equal(b.score.steps, 1) // expects nothing, picked nothing
  assert.equal(run.calls, 4)
  const metrics = metricsScreen(run)
  assert.equal(metrics.fake.areaHit.hit, 2); assert.equal(metrics.fake.steps, 2)
  assert.equal(metrics.fake.areaFile.hit, 2); assert.deepEqual(metrics.fake.elementCode, { recall: 0.5, precision: 1 })
  assert.match(formatScreenTable(metrics)[0], /area hit \| area file hit \| elem R\/P \| elem code R\/P \|/)
  assert.match(formatScreenTable(metrics)[1], /^fake \| 2 \(answered 2\) \| 2\/2 \| 2\/2 \| 1\/1 \| 0\.5\/1 \| 1\/1 \| 1\/1 \| 2 \|/)
})

test('scoreScreenCase on made-up picks: partial recall, wrong precision, null denominators', () => {
  const result = { picked: { area: [{ label: 'screen area: renderCard' }], elements: [{ testid: 'card-body', label: 'card-body' }, { testid: 'jobs-run-btn', label: 'jobs-run-btn' }],
    code: [{ file: 'overlay/card.js', symbol: 'renderCard' }], data: [] }, steps: [{}, {}], elapsedMs: 40 }
  const s = scoreScreenCase(result, { elements: ['Run button (#jobs-run-btn)', 'Stop (#jobs-stop-btn)'], code: [{ file: 'overlay/panel.js', symbol: 'renderPanel' }], data: [{ table: 'jobs' }] })
  assert.equal(s.areaHit, true) // a picked element is named by the expected texts
  assert.deepEqual([s.elements.recall, s.elements.precision], [0.5, 0.5])
  assert.deepEqual([s.files.recall, s.files.precision], [0, 0])
  assert.deepEqual([s.tables.recall, s.tables.precision], [0, null])
  assert.equal(s.ms, 40)
  assert.equal(scoreScreenCase({ picked: null, steps: [] }, { elements: ['x'] }).areaHit, false)
})

test('L179 scoreScreenCase new columns on made-up picks', () => {
  const result = { picked: { area: [{ label: 'screen area: x', files: ['overlay/card.js'] }], elements: [{ id: 'overlay/card.js:5', testid: null, label: 'zz', file: 'overlay/card.js', fn: 'renderCard', fnChain: ['renderCard'] }, { id: 'overlay/other.js:1', label: 'q', file: 'overlay/other.js', fn: 'renderPanel', fnChain: [] }], code: [], data: [] }, steps: [] }
  const s = scoreScreenCase(result, { elements: ['n'], code: [{ file: 'apps/x/overlay/card.js', symbol: 'renderCard(opts)' }, { file: 'overlay/panel.js', symbol: 'renderPanel' }], data: [] })
  assert.equal(s.areaFile, true) // area elements sit in an expected file (path suffix)
  assert.deepEqual(s.elementCode, { recall: 0.5, precision: 0.5 }) // same file and function counts; a function name alone in another file does not
  assert.equal(scoreScreenCase({ picked: { area: [{ label: 'a', files: ['z.js'] }], elements: [], code: [], data: [] }, steps: [] }, { elements: ['n'], code: [{ file: 'a.js', symbol: 'f' }] }).areaFile, false)
})

test('runScreenEval keeps the call cap: a case that could pass it is skipped, not sent', async () => {
  const client = oracle()
  const run = await runScreenEval({ providers: [{ name: 'fake', client }], cases: CASES, map: MAP, maxCalls: 4 })
  assert.equal(run.records.length, 1); assert.deepEqual(run.skippedCases, ['c2']); assert.equal(run.capped, true)
  await assert.rejects(runScreenEval({ providers: [], cases: CASES, map: MAP }), TypeError)
})

test('dry: requests are built per step and nothing is sent', async () => {
  const dry = await dryScreenEval({ cases: CASES, map: MAP })
  assert.equal(dry.cases, 2); assert.equal(dry.byCase[0].requests, 3); assert.deepEqual(dry.byCase[0].steps, ['area', 'element', 'code_data'])
  assert.equal(dry.estimate.max, 6)
})

test('CLI: --live-screen --dry and a real run with a fake provider module; usage errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l171c-'))
  const w = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f }
  const evalFile = w('eval.jsonl', CASES.map(c => JSON.stringify(c)).join('\n') + '\n'), mapFile = w('map.json', JSON.stringify(MAP))
  const out = []; const err = []
  const io = { print: l => out.push(l), printError: l => err.push(l) }
  assert.equal(await main(['--live-screen', '--dry', '--screen-eval', evalFile, '--screen-map', mapFile, '--out', path.join(dir, 'dry.json')], io), 0)
  assert.match(out[0], /^dry: nothing was sent\. 2 cases, 6 requests built/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'dry.json'), 'utf8')).requests, 6)
  assert.equal(await main(['--live-screen', '--dry'], io), 2); assert.match(err.at(-1), /needs --screen-eval/)
  assert.equal(await main(['--live-screen', '--dry', '--screen-eval', path.join(dir, 'no'), '--screen-map', mapFile], io), 2)
  // a real run through a provider module (a fake client; no key, no network)
  const mod = w('prov.mjs', `export function createCompareProvider() { return { name: 'fake', client: { async decide(request) { const answers = Object.create(null); for (const q of request.questions) { const v = q.choices.map(c => c.value); const pick = ['listJobs', 'table ', 'jobs-run-btn', 'renderPanel'].map(k => v.find(x => x.includes(k))).find(Boolean) ?? v[0]; answers[q.name] = { type: 'choice', choice: pick, confidence: 0.95, probabilities: [{ value: pick, probability: 0.95 }] } } return { answers, model: 'f', usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0 }, latencyMs: 1 } } } } }`)
  out.length = 0
  assert.equal(await main(['--live-screen', '--providers', 'none', '--provider-module', mod, '--only', 'c1', '--screen-eval', evalFile, '--screen-map', mapFile], io), 0)
  assert.match(out[1], /^fake \| 1 \(answered 1\) \| 1\/1 \|/)
  assert.equal(parseArgs(['--live-screen', '--screen-eval', 'a', '--screen-map', 'b', '--snapshot', 's', '--db', 'd']).liveScreen, true)
  fs.rmSync(dir, { recursive: true, force: true })
})
