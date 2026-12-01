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
      if (q.type === 'predicate') { // L179: script key 'code_0' / 'data_0' lists [substring of the question, probability]; any other candidate gets 0.05
        const rows = script[q.name.replace(/_\d+$/, '')] ?? []
        const hit = rows.find(([sub]) => q.instructions.includes(sub))
        answers[q.name] = { type: 'predicate', probability: hit ? hit[1] : 0.05 }
        continue
      }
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
  const client = fake({ screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.95]], code_0: [['jobs-http.mjs#listJobs', 0.95]], data_0: [['table helper/jobs-store.mjs#jobs', 0.95]] })
  const out = await walk(client)
  assert.equal(out.status, 'ready')
  assert.deepEqual(out.steps.map(s => s.step), ['area', 'element', 'code_data'])
  assert.equal(client.requests.length, 3)
  assert.deepEqual(client.requests[0].questions.map(q => q.name), ['screen_area'])
  // each step carries a "none" exit
  for (const r of client.requests) for (const q of r.questions.filter(q => q.type === 'choice')) assert.ok(q.choices.some(c => Object.values(SCREEN_NONE).includes(c.value)), q.name)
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
  const client = fake({ screen_area: [['screen area: "Run"', 0.45], ['screen area: "card-body"', 0.4]], element_0: [['Run', 0.9]], element_1: [['card-body', 0.9]] })
  const out = await walk(client)
  assert.equal(out.status, 'ready')
  assert.equal(out.picked.area.length, 2)
  assert.equal(client.requests[1].questions.length, 2) // both branches asked in one request
  assert.equal(out.steps.length >= 2, true)
  assert.deepEqual(out.picked.elements.map(e => e.testid).sort(), ['card-body', 'jobs-run-btn'])
  assert.ok(out.picked.elements.length <= 2)
})

test('an unsure element answer keeps the top two elements of the branch (at most 2 in all)', async () => {
  const client = fake({ screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.45], ['Stop', 0.4]] })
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
  const unsure = fake({ screen_area: [[SCREEN_NONE.area, 0.5], ['screen area: "Run"', 0.45]] })
  assert.equal((await walk(unsure)).status, 'none')
})

test('exit "none of these elements": the area is still reported, no element, code or data', async () => {
  const client = fake({ screen_area: [['screen area: "Run"', 0.95]], element_0: [[SCREEN_NONE.element, 0.95]] })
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
  const client = fake({ screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.95]] }, { onCall: () => { now += 900 } })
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
  const client = fake(script ?? { screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.95]], code_0: [['jobs-http.mjs#listJobs', 0.95]], data_0: [['table', 0.95]] })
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

// ---- L173: source excerpts in the packet ---------------------------------------------------------------------------------------------------
import { createHash } from 'node:crypto'
import { excerptOf, findFunctionSpan, resolveSourceRoot, SCREEN_EXCERPT_NOTES } from './egdesk-screen-context.mjs'

const sha = text => createHash('sha1').update(text).digest('hex')
const PANEL_SRC = ['// panel', 'function renderPanel(doc) {', "  const run = doc.createElement('button')", "  run.setAttribute('data-testid', 'jobs-run-btn')", '  run.onclick = onRunClick',
  "  const apiKey = 'sk-test-abcdefghijklmnopqrstuvwx'", '  return run', '}', '', 'function onRunClick(ev) {', "  fetch('/jobs')", '  MARKER_HANDLER_BODY()', '}', ''].join('\n')
const HTTP_SRC = ['export function listJobs(req, res) {', '  MARKER_ENDPOINT_BODY()', '  return []', '}', ''].join('\n')
function sourceTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l173-'))
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  return dir
}
const mapWith = (files, patch = {}) => ({
  ...MAP, root: { rel: '.' }, sources: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, { sha1: sha(t) }])),
  elements: MAP.elements.map((e, i) => (i === 0 ? { ...e, handlers: [{ file: 'overlay/panel.js', symbol: 'onRunClick', line: 10 }] } : e)),
  endpoints: [{ ...MAP.endpoints[0], file: 'helper/jobs-http.mjs', line: 1 }], ...patch,
})
const PICK = { screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.95]], code_0: [['jobs-http.mjs#listJobs', 0.95]], data_0: [['table helper/jobs-store.mjs#jobs', 0.95]] }
const FILES = { 'overlay/panel.js': PANEL_SRC, 'helper/jobs-http.mjs': HTTP_SRC }

test('L173 excerpt: the picked function and the element handler carry numbered source (masked); data lines stay', async () => {
  const dir = sourceTree(FILES)
  try {
    const out = await walk(fake(PICK), { map: mapWith(FILES), source: { root: dir } })
    const packet = out.extraContext[SCREEN_CONTEXT_KEY]
    assert.match(packet, /- helper\/jobs-http\.mjs#listJobs \(line 1\) for #0\n {2}1\| export function listJobs\(req, res\) \{\n {2}2\| {3}MARKER_ENDPOINT_BODY\(\)/)
    assert.match(packet, /- overlay\/panel\.js#onRunClick \(line 10\) for #0: event handler of the element\n {2}10\| function onRunClick/)
    assert.match(packet, /11\| {3}fetch\('\/jobs'\)\n {2}12\| {3}MARKER_HANDLER_BODY\(\)/)
    assert.match(packet, /\[data, possibly related\]\n- table jobs/); assert.match(packet, /latest ids j7, j6/)
    // the element's own draws-line is not a picked code line here; a picked draws-line would show renderPanel with its masked key
    const draws = await walk(fake({ ...PICK, code_0: [['panel.js#renderPanel', 0.95]] }), { map: mapWith(FILES), source: { root: dir } })
    const dp = draws.extraContext[SCREEN_CONTEXT_KEY]
    assert.match(dp, /2\| function renderPanel\(doc\) \{/); assert.doesNotMatch(dp, /sk-test-abcdefgh/); assert.match(dp, /apiKey = \[masked\]/)
    assert.deepEqual(out.picked.code.map(c => `${c.file}#${c.symbol}`), ['helper/jobs-http.mjs#listJobs']) // picked is names only
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('L173 excerpt caps: 60 lines per function, per-excerpt chars, and the whole packet; data lines survive the cut', async () => {
  const body = Array.from({ length: 150 }, (_, i) => `  step${i}()`)
  const big = ['export function listJobs(req, res) {', ...body, '}', ''].join('\n')
  const files = { 'overlay/panel.js': PANEL_SRC, 'helper/jobs-http.mjs': big }
  const dir = sourceTree(files)
  try {
    const out = await walk(fake(PICK), { map: mapWith(files), source: { root: dir }, limits: { excerptChars: 100000 } })
    const packet = out.extraContext[SCREEN_CONTEXT_KEY]
    assert.match(packet, /60\| {3}step58\(\)/); assert.doesNotMatch(packet, /step59\(\)/); assert.match(packet, /92 more lines of the function not shown/)
    assert.ok(packet.length <= 6000)
    const tight = await walk(fake(PICK), { map: mapWith(files), source: { root: dir }, limits: { packetChars: 1500, excerptChars: 100000 } })
    const t = tight.extraContext[SCREEN_CONTEXT_KEY]
    assert.ok(t.length <= 1500, `packet ${t.length}`)
    assert.match(t, /cut to fit the packet|no room left/); assert.match(t, /\[data, possibly related\]/); assert.match(t, /latest ids j7, j6/)
    const one = excerptOf({ file: 'helper/jobs-http.mjs', symbol: 'listJobs', line: 1, kind: 'endpoint' }, { map: mapWith(files), source: { root: dir } })
    assert.equal(one.shown, 60); assert.equal(one.total, 152)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('L173 the decision requests carry names only: no source text, no row value', async () => {
  const dir = sourceTree(FILES)
  try {
    const client = fake(PICK)
    await walk(client, { map: mapWith(FILES), source: { root: dir } })
    assert.equal(client.requests.length, 3)
    const wire = JSON.stringify(client.requests)
    for (const needle of ['MARKER_ENDPOINT_BODY', 'MARKER_HANDLER_BODY', 'sk-test-abcdef', "fetch('/jobs')", 'createElement']) assert.ok(!wire.includes(needle), needle)
    // and the requests are the same bytes as without a source
    const plain = fake(PICK); await walk(plain, { map: mapWith(FILES) })
    assert.equal(wire, JSON.stringify(plain.requests))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('L173 location only: missing file, missing root, changed file (fingerprint) or moved function', async () => {
  const dir = sourceTree({ 'overlay/panel.js': PANEL_SRC }) // helper/jobs-http.mjs is missing
  try {
    const out = await walk(fake(PICK), { map: mapWith(FILES), source: { root: dir } })
    const packet = out.extraContext[SCREEN_CONTEXT_KEY]
    assert.match(packet, new RegExp(`- helper/jobs-http\\.mjs#listJobs \\(line 1\\) for #0\\n {2}\\(${SCREEN_EXCERPT_NOTES.locationOnly}\\)`))
    assert.match(packet, /MARKER_HANDLER_BODY/) // the file that exists still shows
    // the file changed after the map was made: fingerprint differs
    fs.writeFileSync(path.join(dir, 'overlay/panel.js'), `// one line more\n${PANEL_SRC}`)
    const changed = await walk(fake(PICK), { map: mapWith(FILES), source: { root: dir } })
    const cp = changed.extraContext[SCREEN_CONTEXT_KEY]
    assert.match(cp, /onRunClick \(line 10\) for #0: event handler of the element\n {2}\(source not shown: the file changed/); assert.doesNotMatch(cp, /MARKER_HANDLER_BODY/)
    // an old map without fingerprints: a handler no longer at its recorded line is not quoted
    const noPrint = mapWith(FILES); delete noPrint.sources
    const old = await walk(fake(PICK), { map: noPrint, source: { root: dir } })
    assert.doesNotMatch(old.extraContext[SCREEN_CONTEXT_KEY], /MARKER_HANDLER_BODY/); assert.match(old.extraContext[SCREEN_CONTEXT_KEY], /MARKER_ENDPOINT_BODY|location only/)
    // the function is gone from the file (same fingerprint list absent): not found -> changed
    assert.deepEqual(findFunctionSpan(['const a = 1'], 'listJobs', 1), null)
    assert.equal(excerptOf({ file: '../etc/passwd', symbol: 'x', line: 1, kind: 'draws' }, { map: MAP, source: { root: dir } }).reason, 'location')
    assert.equal(excerptOf({ file: '/etc/passwd', symbol: 'x', line: 1, kind: 'draws' }, { map: MAP, source: { root: dir } }).reason, 'location')
    // no root at all: exactly the packet as before L173 (no handler lines either without handlers in the map)
    const noRoot = await walk(fake(PICK))
    assert.doesNotMatch(noRoot.extraContext[SCREEN_CONTEXT_KEY], /source not shown|\d+\| /)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('L173 off: no source given is the packet of L171 byte for byte; resolveSourceRoot never takes an absolute or parent-relative map root', async () => {
  const a = await walk(fake(PICK)); const b = await walk(fake(PICK), { source: null })
  assert.equal(a.extraContext[SCREEN_CONTEXT_KEY], b.extraContext[SCREEN_CONTEXT_KEY])
  assert.equal(resolveSourceRoot({ root: { rel: 'apps/x' } }, '/m/map.json', { EGDESK_SCREEN_MAP_ROOT: '/repo' }), path.resolve('/repo', 'apps/x'))
  assert.equal(resolveSourceRoot({ root: { rel: 'apps/x' } }, '/m/map.json', {}), path.resolve('/m', 'apps/x'))
  assert.equal(resolveSourceRoot({ root: { rel: '/abs' } }, '/m/map.json', {}), null)
  assert.equal(resolveSourceRoot({ root: { rel: '../up' } }, '/m/map.json', {}), null)
  assert.equal(resolveSourceRoot({}, '/m/map.json', {}), null)
})

test('L173 runtime: sourceRoot of the setup reaches the packet; without it the packet has no excerpt', async () => {
  const dir = sourceTree(FILES)
  try {
    const mk = sourceRoot => {
      const client = fake(PICK)
      const setup = { client, mode: () => 'on', configured: () => true, budgetMs: 2000, collect: async () => [], screenContext: { enabled: () => true, map: () => mapWith(FILES), snapshot: () => SNAPSHOT, db: () => DB, ...(sourceRoot ? { sourceRoot: () => dir } : {}) } }
      return new CodexChatRuntime({ request: async () => ({}), respond() {}, decisionContext: setup })
    }
    const withRoot = await mk(true).prepareDecisionContext({ message: 'why does the Run button do nothing' }, { clientThreadId: 't1' })
    assert.match(withRoot.result.extraContext[SCREEN_CONTEXT_KEY], /MARKER_ENDPOINT_BODY/)
    const without = await mk(false).prepareDecisionContext({ message: 'why does the Run button do nothing' }, { clientThreadId: 't1' })
    assert.doesNotMatch(without.result.extraContext[SCREEN_CONTEXT_KEY], /MARKER_/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// ---- L179: step 3 asks one yes/no question per candidate ---------------------------------------------------------------------------------------
const manyMap = () => {
  const m = JSON.parse(JSON.stringify(MAP))
  m.elements[0].fnChain = ['a1', 'a2', 'a3', 'a4', 'renderPanel']
  for (let i = 0; i < 6; i++) { m.endpoints.push({ id: `GET /x${i} @helper/e${i}.mjs`, method: 'GET', path: `/x${i}`, file: `helper/e${i}.mjs`, line: 3, handler: `h${i}` }); m.edges.push({ from: 'overlay/panel.js:10', to: `GET /x${i} @helper/e${i}.mjs`, type: 'calls', via: 'function', callLine: 11, literal: `/x${i}` }) }
  return m
}
const PICK_ELEMENT = { screen_area: [['screen area: "Run"', 0.95]], element_0: [['Run', 0.95]] }
test('L179 step 3: several yes answers pick several code locations and data; still 3 requests', async () => {
  const client = fake({ ...PICK_ELEMENT, code_0: [['jobs-http.mjs#listJobs', 0.9], ['panel.js#renderPanel', 0.8]], data_0: [['table helper/jobs-store.mjs#jobs', 0.9], ['endpoint GET /jobs', 0.7]] })
  const out = await walk(client)
  assert.equal(client.requests.length, 3)
  const q3 = client.requests[2].questions
  assert.ok(q3.length > 2 && q3.every(q => q.type === 'predicate'))
  assert.deepEqual(out.picked.code.map(c => c.symbol).sort(), ['listJobs', 'renderPanel'])
  assert.deepEqual(out.picked.data.map(d => d.kind).sort(), ['endpoint', 'table'])
  const packet = out.extraContext[SCREEN_CONTEXT_KEY]
  assert.match(packet, /panel\.js#renderPanel/); assert.match(packet, /jobs-http\.mjs#listJobs/)
})
test('L179 step 3: below the relevant bar or unanswered is not picked; at most 6 code and 4 data candidates are asked', async () => {
  const client = fake({ ...PICK_ELEMENT, code_0: [['helper/e0.mjs#h0', 0.49], ['helper/e1.mjs#h1', 0.5]] })
  const out = await walk(client, { map: manyMap() })
  const names = client.requests[2].questions.map(q => q.name)
  assert.equal(names.filter(n => n.startsWith('code_0_')).length, 6)
  assert.ok(names.filter(n => n.startsWith('data_0_')).length <= 4)
  assert.equal(client.requests.length, 3)
  assert.deepEqual(out.picked.code.map(c => c.symbol), ['h1']) // 0.49 is under the relevant bar 0.5, 0.5 meets it
  // the drawing functions are at most 3 of the 6 so the endpoints behind the element stay in
  const asked = client.requests[2].questions.filter(q => q.name.startsWith('code_0_')).map(q => q.instructions)
  assert.ok(asked.filter(t => t.includes('draws this element')).length <= 3)
  assert.ok(asked.some(t => t.includes('helper/e0.mjs#h0')))
  // a client answering nothing for step 3 picks nothing and does not throw
  const none = await walk({ async decide(r) { if (r.questions[0].type === 'predicate') return { answers: Object.create(null), model: 'f', usage: USAGE, latencyMs: 1 }; return fake(PICK_ELEMENT).decide(r) } })
  assert.equal(none.status, 'ready'); assert.deepEqual(none.picked.code, []); assert.deepEqual(none.picked.data, [])
})
test('L179 step 3 asks the same number of requests as before for one element, with only names in the question text', async () => {
  const client = fake(PICK_ELEMENT)
  await walk(client)
  assert.equal(client.requests.length, 3)
  assert.ok(!JSON.stringify(client.requests).includes('j7'))
})
test('L179 off: without either flag no request is made', async () => {
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on' }), false)
  assert.equal(screenContextEnabled({}), false)
})
