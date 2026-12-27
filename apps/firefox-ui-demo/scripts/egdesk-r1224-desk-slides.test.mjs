// The Desk slides to a card that was opened out of sight. How long that takes is a matter of time, not of how many pictures a busy Mac manages to draw.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b) }

// steps: how long each picture takes; the last one goes on. Every glide starts at 0 and goes 500 px down and to half the zoom.
function slides(steps, { first = 0, glides = 1 } = {}) {
  let clock = 5000, next = null
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1 }, all = []
  const start = new Function('state', 'window', 'performance', 'apply', `const PAN_SMOOTHING = 0.24, ZOOM_SMOOTHING = 0.22, ZOOM_MIN = 0.01, ZOOM_MAX = 4;
    ${cut('    let frame = 0;\n    const animateToTargets = () => {', '    const setCanvasPanTarget = ')} return scheduleAnimate`)(
    state, { requestAnimationFrame: fn => { next = fn; return 1 }, cancelAnimationFrame() { next = null } }, { now: () => clock }, () => {})
  for (let g = 0; g < glides; g += 1) {
    Object.assign(state, { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: -500 }, zoom: 1, zoomTarget: 0.5 }); start(); clock += first
    const began = clock, seen = []
    for (let i = 0; next && i < 400; i += 1) { const fn = next; next = null; clock += steps[Math.min(i, steps.length - 1)]; fn(); seen.push([clock - began, state.pan.y, state.zoom]) }
    all.push(seen); clock += 60000
  }
  return glides === 1 ? all[0] : all
}
const near = (a, b) => Math.abs(a - b) < 1e-6

test('the Desk comes to rest as soon on a busy Mac as on a free one, by the same way', () => {
  const free = slides([16.7]), rest = free.at(-1)[0]
  assert.ok(rest > 300 && rest < 600, `${rest}ms`); assert.deepEqual(free.at(-1).slice(1), [-500, 0.5])
  for (const step of [33.4, 50.1, 100.2, 250.5]) {
    const busy = slides([16.7, step]), every = Math.round(step / 16.7)
    assert.ok(busy.at(-1)[0] <= rest + 2 * step, `${step}ms a picture: at rest after ${busy.at(-1)[0]}ms, not ${rest}ms`)
    busy.slice(0, -2).forEach(([, y, zoom], i) => { const same = free[i * every]; assert.ok(near(y, same[1]) && near(zoom, same[2]), `${step}ms a picture, picture ${i}: ${y} for ${same[1]}`) })
  }
})

test('nothing changes where pictures come in time, and a glide always begins at its beginning', () => {
  const places = seen => seen.map(([, y, zoom]) => [y, zoom]), free = places(slides([16.7]))
  for (const steps of [[8.3], [16], [17], [14, 20, 13, 21, 16]]) assert.deepEqual(places(slides(steps)), free, String(steps))
  const [one, two] = slides([16.7], { first: 900, glides: 2 }).map(places)
  assert.deepEqual(one, free, 'kept waiting for the first picture'); assert.deepEqual(two, free, 'a minute after the one before')
})
