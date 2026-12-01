import test from 'node:test'
import assert from 'node:assert/strict'
import { extractElements, buildScreenMap } from './egdesk-screen-map.mjs'

// invented code, one pattern per test
const run = text => extractElements('overlay/fake-ui.mjs', text, { actionElements: true }).elements

test('multi-line el() props fill id, title, text of the one element (no new element)', () => {
  const els = run([
    'function drawBar() {',
    "  const quit = el('button', {",
    "    id: 'fx-quit-view', type: 'button', title: '보기 종료',",
    '    onclick: () => closeView(),',
    "  }, '종료')",
    '  return quit',
    '}',
  ].join('\n'))
  assert.equal(els.length, 1)
  assert.equal(els[0].kind, 'button')
  assert.equal(els[0].domId, 'fx-quit-view')
  assert.equal(els[0].title, '보기 종료')
  assert.equal(els[0].fn, 'drawBar')
  const off = extractElements('overlay/fake-ui.mjs', "function a() {\n  el('button', {\n    id: 'x', title: 'y' })\n}").elements
  assert.equal(off[0].domId ?? null, null) // flag off: as before
})

test('object spec handed to a builder: kind spec, area = enclosing function', () => {
  const els = run([
    'function buildTools() {',
    '  addControl({',
    "    id: 'fx-zoom-reset', type: 'button', label: '배율 초기화',",
    '    run: () => resetZoom(),',
    '  })',
    '}',
  ].join('\n'))
  assert.equal(els.length, 1)
  assert.equal(els[0].kind, 'spec')
  assert.equal(els[0].specType, 'button')
  assert.equal(els[0].domId, 'fx-zoom-reset')
  assert.equal(els[0].text, '배율 초기화')
  assert.deepEqual(els[0].fnChain, ['buildTools'])
})

test('declarative array table: one table-row per row, area = table constant when top level', () => {
  const els = run([
    'export const FAKE_BUTTONS = Object.freeze([',
    "  { id: 'fx-a', label: '가짜 A', kind: 'menu' },",
    "  { id: 'fx-b', label: '가짜 B', kind: 'menu' },",
    "  { name: 'plain', value: 1 },",
    '])',
  ].join('\n'))
  assert.deepEqual(els.map(e => e.kind), ['table-row', 'table-row'])
  assert.deepEqual(els.map(e => e.domId), ['fx-a', 'fx-b'])
  assert.deepEqual(els[0].fnChain, ['FAKE_BUTTONS'])
  const noId = run("function f() {\n  const rows = [\n    { label: '삭제', action: 'remove' },\n  ]\n}")
  assert.equal(noId[0].kind, 'table-row')
  assert.equal(noId[0].text, '삭제')
})

test('key listeners with key tests become key elements; blocks and key-less handlers do not', () => {
  const els = run([
    'function installFakeShortcut() {',
    '  const onKey = ev => {',
    "    if (ev.metaKey && ev.code === 'KeyQ') closeAll()",
    '  }',
    "  document.addEventListener('keydown', onKey, true)",
    "  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') hide() })",
    "  document.addEventListener('keydown', ev => { log(ev) })",
    '}',
  ].join('\n'))
  const keys = els.filter(e => e.kind === 'key')
  assert.equal(keys.length, 2)
  assert.match(keys[0].text, /keydown.*KeyQ/)
  assert.match(keys[1].text, /Escape/)
  assert.ok(keys.every(e => e.fn === 'installFakeShortcut'))
})

test('key table rows and non-key tables', () => {
  const els = run([
    'const FAKE_SHORTCUTS = {',
    '  Escape: closePanel,',
    "  'Cmd+K': openPalette,",
    '}',
    'const portBindings = {',
    '  port: readPort,',
    '}',
  ].join('\n'))
  const rows = els.filter(e => e.kind === 'key-table')
  assert.deepEqual(rows.map(e => e.text), ['FAKE_SHORTCUTS Escape', 'FAKE_SHORTCUTS Cmd+K'])
  assert.deepEqual(rows[0].fnChain, ['FAKE_SHORTCUTS'])
})

test('wheel listener and routing function are route elements in the area of the drawing function', () => {
  const els = run([
    'function mountFakeCard() {',
    '  const routeWheelToStage = (ev) => {',
    '    stage.scrollBy(ev.deltaX, ev.deltaY)',
    '  }',
    "  body.addEventListener('wheel', routeWheelToStage, { passive: false })",
    '}',
    'function helper() { return 1 }',
  ].join('\n'))
  const routes = els.filter(e => e.kind === 'route')
  assert.equal(routes.length, 2)
  assert.deepEqual(routes.map(e => e.line), [2, 5])
  assert.ok(routes.every(e => e.fnChain.at(-1) === 'mountFakeCard'))
})

test('buildScreenMap: flag off leaves the map as before; on adds the kinds and a summary', () => {
  const root = new URL('./fixtures/screen-map', import.meta.url).pathname
  const off = buildScreenMap({ root })
  const on = buildScreenMap({ root, actionElements: true })
  assert.equal(off.summary.actionElements, undefined)
  assert.ok(on.elements.length >= off.elements.length)
  for (const e of off.elements) assert.ok(on.elements.find(x => x.id === e.id && x.kind === e.kind), e.id)
})
