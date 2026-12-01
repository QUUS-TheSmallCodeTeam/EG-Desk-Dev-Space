import test from 'node:test'
import assert from 'node:assert/strict'
import { buildScreenSummary, readScreenSummary, SCREEN_MAP_LIMITS as L } from '../overlay/resources/EGDeskScreenMap.sys.mjs'

const win = (id, extra = {}) => ({ id, kind: 'chat', title: id, rect: { x: 0, y: 0, width: 100, height: 100 }, z: 1, ...extra })
const ctl = (label, windowId, x, y) => ({ label, kind: 'button', windowId, rect: { x, y, width: 10, height: 10 } })

test('L178: buckets are focused/selected, other windows (front first), outside; each in screen order', () => {
  const raw = {
    windows: [win('back', { z: 1 }), win('front', { z: 5 }), win('sel', { z: 2, selected: true }), win('foc', { z: 3, focused: true })],
    controls: [ctl('bar', '', 0, 0), ctl('b2', 'back', 0, 5), ctl('f2', 'front', 0, 9), ctl('f1', 'front', 0, 1), ctl('s1', 'sel', 0, 3), ctl('c1', 'foc', 7, 3), ctl('c0', 'foc', 2, 3), ctl('rail', '', 0, 2)],
  }
  assert.deepEqual(buildScreenSummary(raw).controls.map(c => c.label), ['c0', 'c1', 's1', 'f1', 'f2', 'b2', 'bar', 'rail'])
})

test('L178: toolbar buttons that come first in DOM no longer push out a visible window button', () => {
  const controls = []
  for (let i = 0; i < 100; i++) controls.push(ctl(`tool${i}`, '', i, 0))
  controls.push(ctl('back-to-list', 'chat1', 5, 5))
  const out = buildScreenSummary({ windows: [win('chat1', { focused: true })], controls })
  assert.equal(out.controls.length, L.controls)
  assert.equal(out.controls[0].label, 'back-to-list')
  assert.equal(out.truncated, true)
})

test('L178: per-window quota, cap 80, leftover room is filled from skipped ones', () => {
  const mk = (id, n) => Array.from({ length: n }, (_, i) => ctl(`${id}-${i}`, id, i, i))
  const wins = [win('a', { focused: true }), win('b', { z: 2 }), win('c', { z: 3 })]
  const out = buildScreenSummary({ windows: wins, controls: [...mk('a', 50), ...mk('b', 50), ...mk('c', 50), ctl('bar', '', 0, 0)] })
  const count = id => out.controls.filter(c => c.windowId === id).length
  assert.equal(out.controls.length, 80)
  assert.equal(count('a'), 30); assert.equal(count('c'), 30); assert.equal(count('b'), 20)
  // nothing outside reaches room while windows overflow; small totals are not cut by the quota
  const small = buildScreenSummary({ windows: [win('a', { focused: true })], controls: [...mk('a', 45), ctl('bar', '', 0, 0)] })
  assert.equal(small.controls.length, 46); assert.equal(small.truncated, false)
  assert.equal(small.controls.at(-1).label, 'bar')
})

test('L178: reader collects past 2x cap so ordering sees window controls placed late in the DOM', () => {
  const node = (label, r, owner) => ({ hidden: false, getAttribute: n => n === 'aria-label' ? label : null, getBoundingClientRect: () => r, tagName: 'BUTTON', closest: () => owner })
  const owner = { id: 'w1' }
  const nodes = [...Array.from({ length: 200 }, (_, i) => node(`t${i}`, { left: i, top: 0, width: 5, height: 5, right: i + 5, bottom: 5 }, null)), node('late', { left: 3, top: 9, width: 5, height: 5, right: 8, bottom: 14 }, owner)]
  const win1 = { id: 'w1', hidden: false, dataset: {}, classList: { contains: () => true }, style: { zIndex: '1' }, getAttribute: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 50, height: 50, right: 50, bottom: 50 }), contains: () => false }
  const root = { querySelectorAll: sel => sel.includes('egd-desk-window') ? [win1] : sel.includes('button') ? nodes : [] }
  const out = readScreenSummary(root, { view: { innerWidth: 1000, innerHeight: 800 }, focusedId: 'w1' })
  assert.equal(out.controls[0].label, 'late')
  assert.equal(out.controls.length, 80)
})
