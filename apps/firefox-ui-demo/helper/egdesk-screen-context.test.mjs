import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { SCREEN_CONTEXT_KEY, SCREEN_NONE, codeAndDataFor, loadScreenMapFile, planScreenContext, screenContextEnabled } from './egdesk-screen-context.mjs'

// Made-up fixed material only: a tiny map, a snapshot and a database description of an imaginary app.
const el = (id, line, fn, testid, extra = {}) => ({ id, file: 'overlay/panel.js', line, kind: 'button', fn, fnChain: [fn], testid, ariaLabel: null, title: null, role: '', text: null, calls: [], linked: false, ...extra })
const MAP = {
  elements: [
    el('overlay/panel.js:10', 10, 'renderPanel', 'jobs-run-btn', { text: 'Run' }),
    el('overlay/panel.js:20', 20, 'renderPanel', 'jobs-stop-btn', { text: 'Stop' }),
    el('overlay/panel.js:30', 30, 'renderPanel', null, { class: 'jobs-row' }),
    el('overlay/card.js:5', 5, 'renderCard', 'card-body', { file: 'overlay/card.js' }),
  ],
  endpoints: [{ id: 'GET /jobs @helper/jobs-http.mjs', method: 'GET', path: '/jobs', file: 'helper/jobs-http.mjs', line: 7, handler: 'listJobs' }],
  modules: [{ id: 'helper/jobs-http.mjs', file: 'helper/jobs-http.mjs', imports: [] }],
  stores: [{ id: 'helper/jobs-store.mjs', file: 'helper/jobs-store.mjs' }],
  tables: [{ id: 'helper/jobs-store.mjs#jobs', name: 'jobs', store: 'helper/jobs-store.mjs' }],
  edges: [
    { from: 'overlay/panel.js:10', to: 'GET /jobs @helper/jobs-http.mjs', type: 'calls', via: 'function', callLine: 11, literal: '/jobs' },
    { from: 'GET /jobs @helper/jobs-http.mjs', to: 'helper/jobs-http.mjs', type: 'served-by' },
    { from: 'helper/jobs-http.mjs', to: 'helper/jobs-store.mjs', type: 'uses-store' },
    { from: 'helper/jobs-store.mjs', to: 'helper/jobs-store.mjs#jobs', type: 'has-table' },
  ],
}
const SNAPSHOT = { receivedAt: Date.now(), windows: [{ id: 'w1', kind: 'chat', title: 'Jobs', focused: true }], panels: ['jobs-panel'], testids: [{ testid: 'jobs-run-btn', label: 'Run' }] }
const DB = { stores: [{ name: 'chat/c.sqlite', kind: 'chat', tables: [{ name: 'jobs', columns: [{ name: 'id', type: 'TEXT', primaryKey: true }, { name: 'status', type: 'TEXT' }], rows: 7, recent: [{ id: 'j7', status: 'x' }, { id: 'j6', status: 'y' }] }] }] }
const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }

// script: question name -> [[label substring, probability], ...]; the rest of the options share what is left.
function fake(script, { onCall = () => {} } = {}) {
  const requests = []
  return { requests, async decide(request) {
    requests.push(request); onCall(request)
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      const want = script[q.name] ?? [[values[0], 0.95]]
      const rows = want.map(([sub, p]) => ({ value: values.find(v => v.includes(sub)), probability: p })).filter(r => r.value)
      const rest = values.filter(v => !rows.some(r => r.value === v))
      const left = Math.max(0, 1 - rows.reduce((a, r) => a + r.probability, 0))
      const all = [...rows, ...rest.map(v => ({ value: v, probability: left / Math.max(1, rest.length) }))].sort((a, b) => b.probability - a.probability)
      answers[q.name] = { type: 'choice', choice: all[0].value, confidence: all[0].probability, probabilities: all.slice(0, 5) }
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
}
const walk = (client, extra = {}) => planScreenContext({ message: 'why does the Run button do nothing', snapshot: SNAPSHOT, map: MAP, db: DB, client, ...extra })

test('three steps: area, element, then code and data; one request per step; the packet holds state, code lines and table facts', async () => {
  const client = fake({ screen_area: [['screen area: renderPanel', 0.95]], element_0: [['jobs-run-btn', 0.95]], code_0: [['jobs-http.mjs#listJobs', 0.95]], data_0: [['table helper/jobs-store.mjs#jobs', 0.95]] })
  const out = await walk(client)
  assert.equal(out.status, 'ready')
  assert.deepEqual(out.steps.map(s => s.step), ['area', 'element', 'code_data'])
  assert.equal(client.requests.length, 3)
  assert.deepEqual(client.requests[0].questions.map(q => q.name), ['screen_area'])
  // each step carries a "none" exit
  for (const r of client.requests) for (const q of r.questions) assert.ok(q.choices.some(c => Object.values(SCREEN_NONE).includes(c.value)), q.name)
  // step 2 offers only that area's elements (not renderCard's)
  assert.ok(!client.requests[1].questions[0].choices.some(c => c.value.includes('card-body')))
  const packet = out.extraContext[SCREEN_CONTEXT_KEY]
  assert.match(packet, /jobs-run-btn.*its testid is on the screen now/)
  assert.match(packet, /helper\/jobs-http\.mjs#listJobs \(line 7\)/)
  assert.match(packet, /table jobs \(store chat\/c\.sqlite\): 7 rows; columns id\* TEXT, status TEXT; latest ids j7, j6/)
  assert.match(packet, /possibly related/)
  assert.equal(out.picked.elements[0].testid, 'jobs-run-btn')
  assert.equal(out.receipt.stepCount, 3)
  assert.ok(Number.isFinite(out.elapsedMs))
  // no database row value is sent to the model
  assert.ok(!JSON.stringify(client.requests).includes('j7'))
})

test('split answer: the top two branches go down together, still one request per step', async () => {
  const client = fake({ screen_area: [['screen area: renderPanel', 0.45], ['screen area: renderCard', 0.4]], element_0: [['jobs-run-btn', 0.9]], element_1: [['card-body', 0.9]] })
  const out = await walk(client)
  assert.equal(out.status, 'ready')
  assert.equal(out.picked.area.length, 2)
  assert.equal(client.requests[1].questions.length, 2) // both branches asked in one request
  assert.equal(out.steps.length >= 2, true)
  assert.deepEqual(out.picked.elements.map(e => e.testid).sort(), ['card-body', 'jobs-run-btn'])
  assert.ok(out.picked.elements.length <= 2)
})

test('an unsure element answer keeps the top two elements of the branch (at most 2 in all)', async () => {
  const client = fake({ screen_area: [['screen area: renderPanel', 0.95]], element_0: [['jobs-run-btn', 0.45], ['jobs-stop-btn', 0.4]] })
  const out = await walk(client)
  assert.deepEqual(out.picked.elements.map(e => e.testid).sort(), ['jobs-run-btn', 'jobs-stop-btn'])
})

test('exit "not about the screen": the walk stops after step 1 and nothing is attached', async () => {
  const client = fake({ screen_area: [[SCREEN_NONE.area, 0.95]] })
  const out = await planScreenContext({ message: 'what is the weather', snapshot: SNAPSHOT, map: MAP, db: DB, client })
  assert.equal(out.status, 'none')
  assert.equal(client.requests.length, 1)
  assert.deepEqual(out.extraContext, {})
  // an unsure answer that leads with the exit also stops there
  const unsure = fake({ screen_area: [[SCREEN_NONE.area, 0.5], ['screen area: renderPanel', 0.45]] })
  assert.equal((await walk(unsure)).status, 'none')
})

test('exit "none of these elements": the area is still reported, no element, code or data', async () => {
  const client = fake({ screen_area: [['screen area: renderPanel', 0.95]], element_0: [[SCREEN_NONE.element, 0.95]] })
  const out = await walk(client)
  assert.equal(out.status, 'ready')
  assert.equal(client.requests.length, 2)
  assert.deepEqual(out.picked.elements, [])
  const packet = out.extraContext[SCREEN_CONTEXT_KEY]
  assert.match(packet, /\[screen part\]/); assert.doesNotMatch(packet, /\[element and its state now\]|\[code|\[data/)
})

test('budget: the walk stops where the budget ends and uses what it picked', async () => {
  let now = 0
  const clock = () => now
  const client = fake({ screen_area: [['screen area: renderPanel', 0.95]], element_0: [['jobs-run-btn', 0.95]] }, { onCall: () => { now += 900 } })
  const out = await walk(client, { budgetMs: 1500, clock })
  assert.equal(out.stopped, 'budget')
  assert.deepEqual(out.steps.map(s => s.step), ['area', 'element']) // the third request would start after 1,800 ms
  assert.equal(client.requests.length, 2)
  assert.equal(out.status, 'ready')
  assert.match(out.extraContext[SCREEN_CONTEXT_KEY], /jobs-run-btn/)
  assert.doesNotMatch(out.extraContext[SCREEN_CONTEXT_KEY], /\[code/)
  assert.equal(out.receipt.stopped, 'budget')
  // each request is told the time that is left, not more
  assert.ok(client.requests[1].timeoutMs <= 600)
  // a budget that is gone before the first request asks nothing
  now = 0
  const none = fake({})
  const gone = await walk(none, { budgetMs: 1, clock: () => (now += 5) })
  assert.equal(none.requests.length, 0); assert.equal(gone.status, 'fallback'); assert.equal(gone.reason, 'budget')
})

test('a failing client is a fallback, never a throw', async () => {
  const { DecisionError } = await import('./egdesk-decision-client.mjs')
  const out = await walk({ async decide() { throw new DecisionError('unreachable', 'x') } })
  assert.equal(out.status, 'fallback'); assert.deepEqual(out.extraContext, {})
  assert.equal((await planScreenContext({ message: 'x', map: MAP })).status, 'skipped')
  assert.equal((await planScreenContext({ message: 'x', map: { elements: [] }, client: fake({}) })).reason, 'no_map')
})

test('candidates for code and data come from the map edges; caps hold', () => {
  const { code, data } = codeAndDataFor(MAP.elements[0], { callsByElement: new Map([['overlay/panel.js:10', MAP.edges.slice(0, 1)]]), endpointsById: new Map([[MAP.endpoints[0].id, MAP.endpoints[0]]]), servedBy: new Map([[MAP.endpoints[0].id, 'helper/jobs-http.mjs']]), storesByModule: new Map([['helper/jobs-http.mjs', ['helper/jobs-store.mjs']]]), tablesByStore: new Map([['helper/jobs-store.mjs', ['helper/jobs-store.mjs#jobs']]]) })
  assert.deepEqual(code.map(c => `${c.file}#${c.symbol}`), ['overlay/panel.js#renderPanel', 'helper/jobs-http.mjs#listJobs'])
  assert.deepEqual(data.map(d => d.kind), ['endpoint', 'store', 'table'])
  const many = { ...MAP, elements: Array.from({ length: 300 }, (_, i) => el(`f:${i}`, i, `fn${i}`, `t-${i}`)) }
  return planScreenContext({ message: 'x', snapshot: null, map: many, client: fake({}) }).then(out => {
    const area = out.steps[0].options; assert.ok(area <= 255)
  })
})

test('flag: on only with EGDESK_SCREEN_CONTEXT and EGDESK_SCREEN_MAP both on; the map file is read once per change', () => {
  assert.equal(screenContextEnabled({}), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on' }), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_MAP: 'on' }), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on', EGDESK_SCREEN_MAP: 'on' }), true)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l171-')); const file = path.join(dir, 'map.json')
  fs.writeFileSync(file, JSON.stringify(MAP))
  let reads = 0
  const read = (f, enc) => { reads++; return fs.readFileSync(f, enc) }
  assert.equal(loadScreenMapFile(file, { read })?.elements.length, 4); loadScreenMapFile(file, { read })
  assert.equal(reads, 1)
  assert.equal(loadScreenMapFile(path.join(dir, 'none.json')), null); assert.equal(loadScreenMapFile(''), null)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('egress: the call site is registered and sends no row values', () => {
  const sites = EGRESS_SITES['egdesk-screen-context.mjs']
  assert.ok(sites.some(s => s.startsWith('run_text')) && sites.some(s => /no row values/.test(s)))
})

// ---- the runtime ---------------------------------------------------------------------------------------------------------------------------
function rig({ screen = true, script } = {}) {
  const client = fake(script ?? { screen_area: [['screen area: renderPanel', 0.95]], element_0: [['jobs-run-btn', 0.95]], code_0: [['jobs-http.mjs#listJobs', 0.95]], data_0: [['table', 0.95]] })
  const setup = { client, mode: () => 'on', configured: () => true, budgetMs: 2000, collect: async () => [],
    ...(screen ? { screenContext: { enabled: () => true, map: () => MAP, snapshot: () => SNAPSHOT, db: () => DB } } : {}) }
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, decisionContext: setup })
  return { chat, client }
}

test('runtime, flag on: the turn gets the packet beside its own context, inside one deadline', async () => {
  const { chat, client } = rig()
  const out = await chat.prepareDecisionContext({ message: 'why does the Run button do nothing' }, { clientThreadId: 't1' })
  assert.match(out.result.extraContext[SCREEN_CONTEXT_KEY], /jobs-run-btn/)
  assert.equal(out.result.screen.stepCount, 3)
  assert.equal(client.requests.filter(r => r.questions.some(q => q.name === 'screen_area')).length, 1)
})

test('runtime, flag off: no screen request, and the result is the one without the key', async () => {
  const off = rig({ screen: false })
  const a = await off.chat.prepareDecisionContext({ message: 'why does the Run button do nothing' }, { clientThreadId: 't1' })
  assert.equal(off.client.requests.length, 0)
  assert.ok(!('screen' in a.result)); assert.ok(!(SCREEN_CONTEXT_KEY in (a.result.extraContext || {})))
  const wired = rig({ script: { screen_area: [[SCREEN_NONE.area, 0.95]] } })
  const b = await wired.chat.prepareDecisionContext({ message: 'hello there' }, { clientThreadId: 't1' })
  assert.deepEqual(b.result.extraContext || {}, a.result.extraContext || {}) // exit "none": the context is as without it
  // advisory mode never attaches and never asks
  const advisory = rig(); advisory.chat.decisionContext.mode = () => 'advisory'
  await advisory.chat.prepareDecisionContext({ message: 'x y z' }, { clientThreadId: 't1' })
  assert.equal(advisory.client.requests.filter(r => r.questions.some(q => q.name === 'screen_area')).length, 0)
})
