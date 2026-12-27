// A sleeping Browser card shows a still frame. Taken far away, that frame must be retaken once the card is large again.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as Sleep from '../overlay/resources/EGDeskCardSleep.sys.mjs'

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const entrySource = surface.slice(surface.indexOf('  function cardSleepEntry(card) {'), surface.indexOf('  function cardSleepExcluded(card) {'))
const flush = () => new Promise(resolve => setImmediate(resolve))
const VP = { width: 1440, height: 900 }
const FULL_W = 598, FULL_H = 332 // the page of a 600x400 card at 100%: small enough that it stays asleep

// The real card entry of the surface around a stand-in <browser>; only Firefox itself is replaced.
function desk({ dpr = 1 } = {}) {
  const shots = [], draws = [], timers = []
  const place = { left: 130, top: 180 }
  const state = { zoom: 1 }
  const parent = { appendChild(node) { node.parentNode = this } }
  let gate = null, broken = false
  const browser = {
    docShellIsActive: true, renderLayers: true, clientWidth: 1440, clientHeight: 799, offsetLeft: 0, offsetTop: 0, offsetWidth: 1440, offsetHeight: 799,
    parentNode: parent,
    ownerDocument: { createElementNS: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, remove() { this.removed = true },
      getContext() { return { drawImage: bitmap => draws.push(bitmap.width) } } }) },
    getBoundingClientRect() {
      const width = FULL_W * state.zoom, height = FULL_H * state.zoom
      return { left: place.left, top: place.top, right: place.left + width, bottom: place.top + height, width, height }
    },
    browsingContext: { currentWindowGlobal: { async drawSnapshot(_rect, scale) {
      shots.push(scale)
      if (gate) await gate
      if (broken) throw new Error('not painted')
      return { width: Math.round(1440 * scale), height: Math.round(799 * scale), close() { this.closed = true } }
    } } },
  }
  const CardSleep = { ...Sleep, wakeBrowserWithFrame: b => Sleep.wakeBrowserWithFrame(b, { setTimer: fn => timers.push(fn) }) }
  const makeEntry = vm.runInNewContext(`(${entrySource.trim()})`, { state, CardSleep, cardSleepFrames: new Map(), window: { devicePixelRatio: dpr } })
  const entry = makeEntry({ id: 'web', _xulBrowser: browser })
  let now = 1000, excluded = false
  const sleeper = Sleep.createCardSleeper({ cards: () => [{ ...entry, excluded: () => excluded }], viewport: () => VP, now: () => now })
  const wait = async ms => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { now += Sleep.TICK_MS; sleeper.tick(); await flush() } }
  return { browser, state, place, shots, draws, timers, sleeper, wait,
    exclude: value => { excluded = value }, hold: promise => { gate = promise }, breakCapture: value => { broken = value } }
}

test('far away and back to 100%: the still frame is retaken at the present size and the page stays asleep', async () => {
  const d = desk()
  d.state.zoom = 0.36
  await d.wait(3000)
  assert.equal(d.sleeper.isAsleep('web'), true)
  assert.equal(d.browser._egdSleepFrame.width, 216, 'the page is 215.28 px wide on screen: 215 px of picture, and its last column again under the rest')
  d.state.zoom = 1
  await d.wait(1500)
  assert.equal(d.browser._egdSleepFrame.width, FULL_W, 'one frame px per screen px')
  assert.equal(d.sleeper.isAsleep('web'), true, 'sharp without giving up the saving')
  assert.equal(d.browser.docShellIsActive, false)
  await d.wait(10000)
  assert.equal(d.shots.length, 2, 'one capture to sleep, one at rest, nothing afterwards')
})

test('from 11%, and on a 2x screen, the frame reaches the screen resolution', async () => {
  const d = desk({ dpr: 2 })
  d.state.zoom = 0.11
  await d.wait(3000)
  d.state.zoom = 1
  await d.wait(1500)
  assert.equal(d.browser._egdSleepFrame.width, FULL_W * 2)
})

test('nothing is captured while the zoom is moving, nor for a zoom that went smaller', async () => {
  const d = desk()
  d.state.zoom = 0.36
  await d.wait(3000)
  for (let z = 0.4; z < 1; z += 0.05) { d.state.zoom = z; await d.wait(Sleep.TICK_MS) }
  assert.equal(d.shots.length, 1, 'only the capture that put it to sleep')
  d.state.zoom = 1; await d.wait(1500)
  assert.equal(d.shots.length, 2)
  d.state.zoom = 0.5; await d.wait(3000)
  assert.equal(d.shots.length, 2, 'the sharper frame is already enough')
})

test('a card outside the screen is left alone until it comes into view', async () => {
  const d = desk()
  d.state.zoom = 0.36
  await d.wait(3000)
  d.state.zoom = 1; d.place.top = 2000
  await d.wait(5000)
  assert.equal(d.shots.length, 1)
  d.place.top = 700
  await d.wait(1500)
  assert.equal(d.browser._egdSleepFrame.width, FULL_W)
})

test('a page that cannot be captured yet is tried again', async () => {
  const d = desk()
  d.state.zoom = 0.36
  await d.wait(3000)
  d.breakCapture(true); d.state.zoom = 1
  await d.wait(3000)
  assert.equal(d.browser._egdSleepFrame.width, 216, 'the old frame stays, never a blank')
  d.breakCapture(false)
  await d.wait(4000)
  assert.equal(d.browser._egdSleepFrame.width, FULL_W)
})

test('waking while the frame is being retaken still removes it from over the live page', async () => {
  const d = desk()
  d.state.zoom = 0.36
  await d.wait(3000)
  let release; d.hold(new Promise(resolve => { release = resolve }))
  d.state.zoom = 1
  await d.wait(1500)
  assert.equal(d.shots.length, 2, 'the retake has begun')
  d.exclude(true); await d.wait(Sleep.TICK_MS)
  assert.equal(d.browser.docShellIsActive, true)
  const canvas = d.browser._egdSleepFrame
  release(); await flush()
  d.timers.forEach(fn => fn())
  assert.equal(canvas.removed, true)
  assert.equal(d.browser._egdSleepFrame, null)
})
