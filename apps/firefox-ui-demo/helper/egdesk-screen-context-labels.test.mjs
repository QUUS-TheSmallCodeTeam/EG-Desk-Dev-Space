import test from 'node:test'
import assert from 'node:assert/strict'
import { planScreenContext, screenContextEnabled, SCREEN_NONE, SCREEN_CONTEXT_LIMITS } from './egdesk-screen-context.mjs'
import { clampScreenSnapshot, createScreenSnapshotStore, SCREEN_SNAPSHOT_LIMITS } from './egdesk-screen-snapshot.mjs'
import { dryScreenEval, optionCounts, scoreScreenCase } from './egdesk-decision-compare.mjs'
import { readScreenSummary, SCREEN_MAP_LIMITS } from '../overlay/resources/EGDeskScreenMap.sys.mjs'

// L174, made-up material only: a small copy of the situation seen in a real window. A person asks why the "back to the chat list" button does not work.
const F = 'overlay/ui.js'
const el = (line, fn, extra = {}) => ({ id: `${F}:${line}`, file: F, line, kind: 'button', fn, fnChain: [fn], testid: null, ariaLabel: null, title: null, role: null, text: null, calls: [], linked: false, ...extra })
const MESSAGE = '대화 목록으로 돌아가는 버튼이 안 눌리는데 왜 그래?'
function buildMap({ noise = 80 } = {}) {
  const elements = [
    el(100, 'showCue', { text: '대화로 돌아가기' }),
    el(200, 'installZoom', { testid: 'canvas-view-return', class: 'zoom-return' }),
    el(300, 'mountHud', { fnChain: ['render', 'mountHud'], ariaLabel: '대화 목록으로', text: '대화 목록으로', handlers: [{ file: F, symbol: 'leaveForList', line: 900 }] }),
    el(310, 'mountHud', { fnChain: ['render', 'mountHud'], ariaLabel: '대화 목록으로', text: '대화 목록으로' }),
    el(320, 'mountHud', { fnChain: ['render', 'mountHud'], ariaLabel: '새 대화', text: '새 대화' }),
    el(330, 'mountHud', { fnChain: ['render', 'mountHud'], title: '닫기' }),
    el(340, 'mountHud', { fnChain: ['render', 'mountHud'], ariaLabel: '설정 열기' }),
  ]
  for (let i = 0; i < noise; i++) elements.push(el(1000 + i, `drawThing${i}`, { text: `항목 ${i}`, ariaLabel: i % 2 ? `필터 ${i}` : null }))
  return { elements, endpoints: [], modules: [], stores: [], tables: [], edges: [] }
}
const SNAP = {
  receivedAt: Date.now(),
  windows: [{ id: 'chat-1', kind: 'chat', title: '', focused: true }, { id: 'browser-1', kind: 'browser', title: '검색 결과' }],
  panels: ['chat-engine-panel'], testids: [{ testid: 'canvas-view-return', label: '' }],
  controls: [
    { label: '대화 목록으로', kind: 'button', windowId: 'chat-1', rect: { x: 40, y: 60, width: 80, height: 24 } },
    { label: '새 대화', kind: 'button', windowId: 'chat-1', rect: { x: 130, y: 60, width: 60, height: 24 } },
    { label: '뒤로', kind: 'button', windowId: 'browser-1', rect: { x: 500, y: 60, width: 30, height: 24 } },
  ],
}
const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }
function fake(script = {}) {
  const requests = []
  return { requests, async decide(request) {
    requests.push(request)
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
const choicesOf = (client, step, q = 0) => client.requests[step].questions[q].choices.map(c => c.value)

// ---- 1 snapshot: labelled controls without a testid ---------------------------------------------------------------------------------------------
const node = ({ label, title, tag = 'button', role, owner, rect = { left: 10, top: 10, width: 50, height: 20 }, display = 'block', hidden = false } = {}) => ({
  hidden, tagName: tag.toUpperCase(), _display: display, dataset: {},
  getAttribute: n => n === 'aria-label' ? label ?? null : n === 'title' ? title ?? null : n === 'role' ? role ?? null : null,
  closest: () => owner ?? null,
  getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top }),
})
const view = { innerWidth: 800, innerHeight: 600, document: { activeElement: null }, getComputedStyle: n => ({ display: n._display, visibility: 'visible' }) }
const rootOf = controls => ({ querySelectorAll: sel => (sel.includes('egd-desk-window') ? [] : sel.includes('data-testid') ? [] : controls) })

test('snapshot: labelled buttons, links and inputs are kept with their window id and place; hidden, off-screen and unlabelled ones are not', () => {
  const owner = { id: 'chat-1' }
  const s = readScreenSummary(rootOf([
    node({ label: '대화 목록으로', owner, rect: { left: 40.4, top: 60, width: 80, height: 24 } }),
    node({ title: '닫기', tag: 'a' }),
    node({ label: '검색', tag: 'input' }),
    node({ label: '메뉴', tag: 'div', role: 'button' }),
    node({ label: '숨김', hidden: true }),
    node({ label: '안 보임', display: 'none' }),
    node({ label: '화면 밖', rect: { left: 5000, top: 5000, width: 10, height: 10 } }),
    node({}),
    node({ label: '   ' }),
  ]), { view })
  assert.deepEqual(s.controls.map(c => c.label), ['대화 목록으로', '닫기', '검색', '메뉴'])
  assert.deepEqual(s.controls[0], { label: '대화 목록으로', kind: 'button', windowId: 'chat-1', rect: { x: 40, y: 60, width: 80, height: 24 } })
  assert.equal(s.controls[1].kind, 'a'); assert.equal(s.controls[3].kind, 'button'); assert.equal(s.controls[1].windowId, '')
})

test('snapshot: at most 80 controls, labels clipped, same label and place once, truncated flagged', () => {
  const many = Array.from({ length: 300 }, (_, i) => node({ label: `버튼 ${i}`.padEnd(400, 'x'), rect: { left: i % 700, top: 5, width: 5, height: 5 } }))
  const s = readScreenSummary(rootOf(many), { view })
  assert.equal(SCREEN_MAP_LIMITS.controls, 80)
  assert.equal(s.controls.length, 80); assert.equal(s.controls[0].label.length, SCREEN_MAP_LIMITS.text); assert.equal(s.truncated, true)
  const twice = readScreenSummary(rootOf([node({ label: 'A' }), node({ label: 'A' })]), { view })
  assert.equal(twice.controls.length, 1)
})

test('snapshot at the bridge: controls are clamped again; flag off keeps nothing and answers 404', () => {
  const big = { controls: Array.from({ length: 500 }, (_, i) => ({ label: 'L' + i, kind: 'button', windowId: 'w', rect: { x: 1, y: 2, width: 3, height: 4 } })).concat([{ label: '' }, null, 'x']) }
  const c = clampScreenSnapshot(big)
  assert.equal(c.controls.length, SCREEN_SNAPSHOT_LIMITS.controls); assert.equal(c.truncated, true)
  assert.deepEqual(clampScreenSnapshot({}).controls, [])
  const off = createScreenSnapshotStore({ enabled: () => false })
  assert.deepEqual(off.put(big), { ok: false, status: 404 }); assert.equal(off.get(), null)
  const on = createScreenSnapshotStore({ enabled: () => true, now: () => 5 })
  assert.equal(on.put(SNAP).ok, true); assert.equal(on.get().controls[0].label, '대화 목록으로')
})

// ---- 2 step 1: names a person would use, cap 40, order -------------------------------------------------------------------------------------------
test('step 1: visible windows and panels first by what they are, then screen areas named by their labels; no function names; at most 40; message-sharing areas first', async () => {
  const client = fake({ screen_area: [[SCREEN_NONE.area, 0.95]] })
  await planScreenContext({ message: MESSAGE, snapshot: SNAP, map: buildMap(), client })
  const names = choicesOf(client, 0)
  assert.equal(SCREEN_CONTEXT_LIMITS.areaOptions, 40)
  assert.equal(names.length, 40)
  assert.equal(names[0], SCREEN_NONE.area)
  assert.deepEqual(names.slice(1, 4), ['chat window (focused)', 'browser window "검색 결과"', 'panel "chat-engine-panel"'])
  const areas = names.slice(4)
  for (const n of areas) assert.ok(n.startsWith('screen area: "'), n)
  assert.ok(!names.some(n => /showCue|installZoom|mountHud|drawThing/.test(n)), 'no function name')
  // the area that holds the "back to the list" button comes before every area that shares no word with the message
  assert.match(areas[0], /"대화 목록으로"/)
  assert.ok(areas.length >= 2 && /대화/.test(areas[0]))
  assert.ok(areas[0].split(', ').length <= 3)
  // the labels of an area are at most 3
  for (const n of areas) assert.ok((n.match(/"/g) ?? []).length <= 6, n)
  // a snapshot-shown control marks its area
  assert.ok(areas.some(n => n.endsWith('(visible now)')))
})

test('step 1: fewer than the cap are all kept; many windows (30 at most) still leave room for areas up to the 40 cap', async () => {
  const small = fake({ screen_area: [[SCREEN_NONE.area, 0.95]] })
  await planScreenContext({ message: MESSAGE, snapshot: null, map: buildMap({ noise: 0 }), client: small })
  assert.equal(choicesOf(small, 0).length, 1 + 3) // none + showCue, installZoom, mountHud
  const wins = { ...SNAP, windows: Array.from({ length: 45 }, (_, i) => ({ id: 'w' + i, kind: 'browser', title: 'T' + i })), panels: [] }
  const client = fake({ screen_area: [[SCREEN_NONE.area, 0.95]] })
  await planScreenContext({ message: MESSAGE, snapshot: wins, map: buildMap(), client })
  const names = choicesOf(client, 0)
  assert.equal(names.length, 40)
  assert.equal(names.filter(n => / window/.test(n) && !n.startsWith('screen area')).length, SCREEN_CONTEXT_LIMITS.windows)
  assert.equal(names.filter(n => n.startsWith('screen area')).length, 40 - 1 - SCREEN_CONTEXT_LIMITS.windows)
})

// ---- 3 step 2: labels, linked to the snapshot's controls ------------------------------------------------------------------------------------------
test('the real situation in small: the right button is a step 2 candidate by its label, from the window and from the area', async () => {
  // path A: the person's window (the chat card) is picked
  const a = fake({ screen_area: [['chat window', 0.95]], element_0: [['대화 목록으로', 0.95]] })
  const outA = await planScreenContext({ message: MESSAGE, snapshot: SNAP, map: buildMap(), client: a })
  const el0 = choicesOf(a, 1)
  assert.equal(el0[0], SCREEN_NONE.element)
  assert.deepEqual(el0.slice(1, 4), ['대화 목록으로', '대화 목록으로 (2)', '새 대화']) // chat-1's controls, linked to the map; browser-1's "뒤로" has no map element and is left out
  assert.ok(!el0.some(n => /^뒤로/.test(n)))
  const descA = a.requests[1].questions[0].choices[1].description
  assert.match(descA, /overlay\/ui\.js:300 in mountHud/); assert.match(descA, /window chat-1 at 40,60/)
  assert.equal(outA.status, 'ready'); assert.equal(outA.picked.elements[0].label, '대화 목록으로')
  assert.match(outA.extraContext.egdesk_screen_context, /#0 대화 목록으로 \[overlay\/ui\.js:300 in mountHud\]: a control with this label is on the screen now/)
  // path B: the screen area is picked: the same elements, the visible-labelled first
  const b = fake({ screen_area: [['screen area: "대화 목록으로"', 0.95]], element_0: [['대화 목록으로', 0.95]] })
  const outB = await planScreenContext({ message: MESSAGE, snapshot: SNAP, map: buildMap(), client: b })
  assert.equal(choicesOf(b, 1)[1], '대화 목록으로')
  assert.equal(outB.picked.elements[0].id, `${F}:300`)
  assert.equal(outB.picked.area[0].root, 'mountHud')
  // the wrong candidates of the real run are not what the walk offers first: the function-named areas are gone from the choices
  assert.ok(!choicesOf(b, 0).some(n => /showChatReturnCue|installCanvasPanZoom|mountHud/.test(n)))
})

test('step 2: a window branch offers no more than 40, controls of the window before the testid elements; no snapshot controls: as before', async () => {
  const controls = Array.from({ length: 80 }, (_, i) => ({ label: `필터 ${2 * i + 1}`, kind: 'button', windowId: 'chat-1', rect: { x: i, y: 1, width: 5, height: 5 } }))
  const client = fake({ screen_area: [['chat window', 0.95]] })
  await planScreenContext({ message: MESSAGE, snapshot: { ...SNAP, controls }, map: buildMap(), client })
  const names = choicesOf(client, 1)
  assert.ok(names.length <= 41); assert.match(names[1], /^필터 /)
  const none = fake({ screen_area: [['chat window', 0.95]] })
  await planScreenContext({ message: MESSAGE, snapshot: { ...SNAP, controls: undefined }, map: buildMap(), client: none })
  assert.deepEqual(choicesOf(none, 1), [SCREEN_NONE.element, 'canvas-view-return']) // only the testid element the snapshot shows
})

// ---- 4 step counts ----------------------------------------------------------------------------------------------------------------------------------
test('step choice counts ride in the steps, the score and the dry output', async () => {
  const client = fake({ screen_area: [['chat window', 0.95]], element_0: [['대화 목록으로', 0.95]] })
  const out = await planScreenContext({ message: MESSAGE, snapshot: SNAP, map: buildMap(), client })
  const counts = optionCounts(out.steps)
  assert.equal(counts.area, 40); assert.ok(counts.element >= 4); assert.ok(counts.code_data === null || counts.code_data > 0)
  assert.equal(scoreScreenCase(out, { elements: ['대화 목록으로 button'] }).options.area, 40)
  const dry = await dryScreenEval({ cases: [{ id: 'c1', text: MESSAGE }], map: buildMap(), snapshot: SNAP })
  assert.equal(dry.byCase[0].options.area, 40)
  assert.deepEqual(optionCounts([]), { area: null, element: null, code_data: null })
})

// ---- 5 off: the same as before ------------------------------------------------------------------------------------------------------------------
test('flag off: nothing means anything without both flags', () => {
  assert.equal(screenContextEnabled({}), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on' }), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_MAP: 'on' }), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on', EGDESK_SCREEN_MAP: 'on' }), true)
})
