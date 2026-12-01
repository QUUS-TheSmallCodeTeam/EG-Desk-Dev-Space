import test from 'node:test'
import assert from 'node:assert/strict'
import { buildScreenSummary, readScreenSummary, screenMapEnabled, panelNameOf, SCREEN_MAP_LIMITS as L } from '../overlay/resources/EGDeskScreenMap.sys.mjs'

test('capability', () => {
  assert.equal(screenMapEnabled({ capabilities: { screenMap: true } }), true)
  assert.equal(screenMapEnabled({ capabilities: {} }), false)
  assert.equal(screenMapEnabled(null), false)
})
test('panel names', () => {
  for (const id of ['chat-engine-panel', 'procedure-panel', 'review-dialog', 'settings-account', 'chat-membrain-ontology']) assert.equal(panelNameOf(id), id)
  for (const id of ['chat-input', 'joint-card', 'settings-agent-create']) assert.equal(panelNameOf(id), null)
})
test('build: back-to-front order, selection, clamps, dedupe, panels', () => {
  const s = buildScreenSummary({ reason: 'turn', now: 7, viewport: { width: 1000.4, height: 700 }, activeBoard: 'B', windows: [
    { id: 'a', kind: 'chat', title: 'A', board: 'B', rect: { x: 1.4, y: 2, width: 300, height: 200 }, z: '5', selected: true },
    { id: 'b', kind: 'browser', title: 'B\nline', rect: { x: 0, y: 0, width: 5, height: 5 }, z: 2, focused: true },
  ], testids: [{ testid: 'chat-engine-panel', label: 'Engine' }, { testid: 'chat-engine-panel', label: 'Engine' }, { testid: 'x', label: '' }, { testid: '' }] })
  assert.deepEqual(s.windows.map(w => [w.id, w.order, w.z]), [['b', 0, 2], ['a', 1, 5]])
  assert.equal(s.windows[0].title, 'B line'); assert.equal(s.windows[0].focused, true); assert.equal(s.windows[1].selected, true)
  assert.equal(s.windows[1].board, 'B'); assert.equal(s.windows[1].rect.x, 1)
  assert.deepEqual(s.panels, ['chat-engine-panel']); assert.equal(s.testids.length, 2); assert.equal(s.truncated, false)
  assert.deepEqual(s.viewport, { width: 1000, height: 700 })
})
test('build: caps keep the topmost windows and mark truncated', () => {
  const windows = Array.from({ length: 200 }, (_, i) => ({ id: 'w' + i, title: 'x'.repeat(500), z: i, rect: {} }))
  const testids = Array.from({ length: 500 }, (_, i) => ({ testid: 'panel-' + i, label: 'l'.repeat(500) }))
  const s = buildScreenSummary({ windows, testids })
  assert.equal(s.windows.length, L.windows); assert.equal(s.windows.at(-1).id, 'w199'); assert.equal(s.windows[0].id, 'w140')
  assert.equal(s.testids.length, L.testids); assert.equal(s.panels.length, L.panels); assert.equal(s.testids[0].label.length, L.text)
  assert.equal(s.windows[0].title.length, L.text); assert.equal(s.truncated, true)
})
test('build: garbage in gives an empty summary, never throws', () => {
  for (const bad of [null, undefined, 5, 'x', { windows: 'no', testids: 7 }]) {
    const s = buildScreenSummary(bad); assert.deepEqual([s.windows, s.panels, s.testids], [[], [], []])
  }
})

// A small fake DOM: nodes carry rect, dataset, attributes, classes.
const node = ({ id = '', cls = [], testid, label, rect = { left: 10, top: 10, width: 100, height: 50 }, z, kind, hidden = false, display = 'block' } = {}) => ({
  id, hidden, dataset: { ...(testid ? { testid } : {}), ...(kind ? { deskWindowKind: kind } : {}) }, style: { zIndex: z }, _display: display,
  classList: { contains: c => cls.includes(c) }, getAttribute: n => n === 'aria-label' ? label ?? null : n === 'data-testid' ? testid ?? null : null,
  getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top }), contains: n => n === node.active,
})
const fakeRoot = (windows, tagged) => ({ querySelectorAll: sel => sel.includes('egd-desk-window') ? windows : tagged })
const view = { innerWidth: 800, innerHeight: 600, document: { activeElement: null }, getComputedStyle: n => ({ display: n._display, visibility: 'visible' }) }

test('read: skips hidden and off-screen, uses ctx for title/board/selection, flags focus', () => {
  const w1 = node({ id: 'v1', cls: ['egd-desk-window'], kind: 'browser', z: '3' })
  const w2 = node({ id: 'v2', cls: ['egd-chat-card'], z: '9' })
  const gone = node({ id: 'v3', cls: ['egd-desk-window'], display: 'none' })
  const far = node({ id: 'v4', cls: ['egd-desk-window'], rect: { left: 5000, top: 5000, width: 10, height: 10 } })
  const tag = [node({ testid: 'chat-input-panel', label: 'Chat' }), node({ testid: 'hid', hidden: true }), node({ testid: 'faraway', rect: { left: -900, top: 0, width: 5, height: 5 } }), node({ label: 'no testid' })]
  view.document.activeElement = {}; w2.contains = n => n === view.document.activeElement
  const s = readScreenSummary(fakeRoot([w1, w2, gone, far], tag), { view, reason: 'request', now: 11, activeBoard: 'Plan', selectedIds: ['v1'],
    titleOf: n => n.id === 'v1' ? 'Page' : 'Chat', boardOf: n => n.id === 'v1' ? 'Plan' : '' })
  assert.deepEqual(s.windows.map(w => w.id), ['v1', 'v2'])
  assert.equal(s.windows[0].kind, 'browser'); assert.equal(s.windows[1].kind, 'chat')
  assert.equal(s.windows[0].selected, true); assert.equal(s.windows[1].focused, true); assert.equal(s.windows[0].focused, false)
  assert.equal(s.windows[0].board, 'Plan'); assert.equal(s.windows[0].title, 'Page')
  assert.deepEqual(s.testids, [{ testid: 'chat-input-panel', label: 'Chat' }]); assert.deepEqual(s.panels, ['chat-input-panel'])
  assert.equal(s.reason, 'request'); assert.equal(s.capturedAt, new Date(11).toISOString()); assert.deepEqual(s.viewport, { width: 800, height: 600 })
})
test('read: looks at a bounded number of elements', () => {
  const many = Array.from({ length: 5000 }, (_, i) => node({ testid: 't' + i }))
  const s = readScreenSummary(fakeRoot([], many), { view })
  assert.equal(s.testids.length, L.testids)
})

test('L176: title is the title element only (no secure-connection text); capturedAt is ISO; flag-off path unchanged', () => {
  const w = node({ id: 'v9', cls: ['egd-desk-window'], kind: 'browser', z: '1' })
  const identityText = 'DuckDuckGo - 보호.보안 연결'
  const titleEl = { textContent: 'DuckDuckGo - 보호.' }
  w.querySelector = sel => { assert.ok(sel.includes('.egd-card-page-title')); return titleEl }
  w.textContent = identityText
  const s = readScreenSummary(fakeRoot([w], []), { view, reason: 'request', now: Date.UTC(2026, 11, 1, 2, 0, 0),
    titleOf: n => n.querySelector('.egd-desk-window-identity .egd-card-page-title, .egd-desk-window-identity strong')?.textContent || '' })
  assert.equal(s.windows[0].title, 'DuckDuckGo - 보호.'); assert.ok(!s.windows[0].title.includes('보안 연결'))
  assert.equal(s.capturedAt, '2026-12-01T02:00:00.000Z')
  assert.equal(buildScreenSummary({}).capturedAt, null)
})
