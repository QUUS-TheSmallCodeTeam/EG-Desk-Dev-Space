import test from 'node:test'
import assert from 'node:assert/strict'
import { screenAreaOptions, screenIndexOf, screenContextEnabled, SCREEN_CONTEXT_LIMITS, SCREEN_QUESTIONS } from './egdesk-screen-context.mjs'
import { areaReach } from '../scripts/egdesk-screen-area-reach.mjs'

// L211, made-up material only: an imaginary app with one big overlay file and a few small module files.
const el = (file, line, fn, extra = {}) => ({ id: `${file}:${line}`, file, line, kind: 'button', fn, fnChain: [fn], testid: null, ariaLabel: null, title: null, role: null, text: null, calls: [], linked: false, ...extra })
function buildMap() {
  const elements = []
  for (let i = 0; i < 60; i++) elements.push(el('overlay/big.js', 100 + i, `drawBig${i}`, { text: `큰 항목 ${i}`, testid: `big-${i}` }))
  elements.push(el('overlay/mod/Terminal.mjs', 10, 'createTerminalZone', { ariaLabel: '터미널' }))
  elements.push(el('overlay/mod/Rail.sys.mjs', 10, 'buildLeftRail', { ariaLabel: '왼쪽 레일' }))
  elements.push(el('overlay/mod/Keys.mjs', 10, 'bindKeys', { title: '단축키' }))
  return { elements, endpoints: [], modules: [], stores: [], tables: [], edges: [] }
}
const run = (message, limits = SCREEN_CONTEXT_LIMITS) => {
  const map = buildMap()
  return screenAreaOptions({ snapshot: null, index: screenIndexOf(map), limits, messageWords: message.toLowerCase().split(/\s+/) })
}

test('L211: one big file cannot crowd the area list: every file keeps a place', () => {
  const options = run('아무 말')
  assert.equal(options.length, SCREEN_CONTEXT_LIMITS.areaOptions)
  const files = new Set(options.filter(o => o.item?.type === 'area').map(o => o.item.area.file))
  assert.ok(files.has('overlay/mod/Terminal.mjs') && files.has('overlay/mod/Rail.sys.mjs') && files.has('overlay/mod/Keys.mjs'))
  assert.ok(options.filter(o => o.item?.type === 'area' && o.item.area.file === 'overlay/big.js').length <= SCREEN_CONTEXT_LIMITS.areaPerFile + (SCREEN_CONTEXT_LIMITS.areaOptions - 1 - 3 - SCREEN_CONTEXT_LIMITS.areaPerFile))
})

test('L211: the first pass caps a file; a short list is still filled with the rest of that file', () => {
  const tight = run('아무 말', { ...SCREEN_CONTEXT_LIMITS, areaOptions: 10, areaPerFile: 4 })
  assert.equal(tight.filter(o => o.item?.type === 'area' && o.item.area.file === 'overlay/big.js').length, 6) // 10 - none - 3 module areas
  const capped = run('아무 말', { ...SCREEN_CONTEXT_LIMITS, areaOptions: 40, areaPerFile: 5 })
  assert.equal(capped.filter(o => o.item?.type === 'area' && o.item.area.file === 'overlay/big.js').length, 40 - 1 - 3)
})

test('L211: a word of the message still puts its area first, and the option says the file and what draws it in plain words', () => {
  const options = run('터미널이 안 돼')
  const first = options[1]
  assert.equal(first.item.area.root, 'createTerminalZone')
  assert.match(first.description, /in overlay\/mod\/Terminal\.mjs, drawn by create terminal zone/)
  assert.ok(first.description.length <= 200)
})

test('L211: the area question tells the model that a look-and-behavior message points at an area', () => {
  assert.match(SCREEN_QUESTIONS.area, /looks or behaves/)
  assert.match(SCREEN_QUESTIONS.area, /choose the none option only when/)
})

test('L211: the offline measure counts cases whose expected file sits in an offered area', () => {
  const rows = areaReach({ cases: [{ id: 'a', text: '터미널', code: [{ file: 'x/overlay/mod/Terminal.mjs' }] }, { id: 'b', text: 'x', code: [{ file: 'docs/none.md' }] }, { id: 'c', text: 'x', code: [] }], map: buildMap() })
  assert.deepEqual(rows.map(r => r.reach), [true, false, null])
  assert.equal(rows[0].fileRecall, 1)
})

test('L211: the off path is untouched', () => {
  assert.equal(screenContextEnabled({}), false)
  assert.equal(screenContextEnabled({ EGDESK_SCREEN_CONTEXT: 'on' }), false)
})
