import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Sleep from '../overlay/resources/EGDeskCardSleep.sys.mjs'

const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const VP = { width: 1440, height: 900 }
const rectAt = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height })

function harness(initial) {
  let t = 1000
  const cards = new Map()
  const add = (id, rect, excluded = false) => {
    const c = { id, r: rect, ex: excluded, awake: true, log: [] }
    c.entry = { id, rect: () => c.r, excluded: () => c.ex, setAwake: (a) => { c.awake = a; c.log.push(a) } }
    cards.set(id, c); return c
  }
  for (const [id, r] of Object.entries(initial)) add(id, r)
  const sleeper = Sleep.createCardSleeper({ cards: () => [...cards.values()].map(c => c.entry), viewport: () => VP, now: () => t })
  const advance = (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick() } }
  return { cards, add, sleeper, advance }
}

test('an off-screen card sleeps after the delay; a visible large card does not', () => {
  const h = harness({ off: rectAt(3000, 100, 1200, 800), big: rectAt(100, 50, 1000, 700) })
  h.advance(1500)
  assert.equal(h.cards.get('off').awake, true, 'not before the delay')
  h.advance(1000)
  assert.equal(h.cards.get('off').awake, false)
  assert.equal(h.cards.get('big').awake, true)
})

test('a small card (38% zoom thumbnail) sleeps; coming back large wakes it after the short delay', () => {
  const h = harness({ s: rectAt(100, 100, 547, 342) })
  h.advance(2500)
  assert.equal(h.cards.get('s').awake, false)
  h.cards.get('s').r = rectAt(0, 0, 1200, 800)
  h.advance(Sleep.TICK_MS)
  assert.equal(h.cards.get('s').awake, false, 'wake delay')
  h.advance(500)
  assert.equal(h.cards.get('s').awake, true)
})

test('a sleeping card given another size gets one new picture, after the size has come to rest and the card is in view', async () => {
  let t = 1000, r = rectAt(100, 100, 430, 232), size = '800x430'
  const pictures = [], stale = []
  const card = { id: 'c', rect: () => r, size: () => size, excluded: () => false, setAwake: () => {},
    prepareSleep: async () => { pictures.push(size); return { framed: true } },
    refreshFrame: async () => { if (size !== pictures.at(-1)) stale.push(size); return { framed: true } } }
  const sleeper = Sleep.createCardSleeper({ cards: () => [card], viewport: () => VP, now: () => t })
  const advance = async (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick(); await flush() } }
  await advance(3000)
  assert.deepEqual(pictures, ['800x430'])
  for (let h = 440; h <= 600; h += 20) { size = `800x${h}`; r = rectAt(100, 100, 430, h * 0.54); await advance(Sleep.TICK_MS) }
  assert.equal(sleeper.isAsleep('c'), true, 'nothing while the size still changes')
  await advance(Sleep.TICK_MS)
  assert.equal(sleeper.isAsleep('c'), false, 'at rest: the page wakes, to be laid out at the new size')
  await advance(6000)
  assert.equal(sleeper.isAsleep('c'), true)
  assert.deepEqual(pictures, ['800x430', '800x600'], 'one new picture')
  r = rectAt(3000, 100, 430, 232); size = '800x430'; await advance(6000)
  assert.equal(pictures.length, 2, 'out of view it waits')
  r = rectAt(100, 100, 430, 232); await advance(6000)
  assert.deepEqual(pictures.slice(2), ['800x430'], 'in view again: once')
  r = rectAt(100, 100, 344, 186); await advance(6000)
  assert.equal(pictures.length, 3, 'the zoom does not change the size of the page')
  assert.deepEqual(stale, [], 'no picture of the old shape meanwhile')
})

function sizedCards(count, sizeOf) {
  let t = 1000
  const cards = Array.from({ length: count }, (_, i) => {
    const c = { id: `c${i}`, size: '800x430', asleep: false, ex: false, pictures: 0, wakes: 0, r: rectAt(100, 100, 300, 200) }
    c.entry = { id: c.id, rect: () => c.r, size: () => (sizeOf ? sizeOf(c) : c.size), excluded: () => c.ex,
      setAwake: (awake) => { c.asleep = !awake; if (awake) c.wakes += 1 }, prepareSleep: async () => { c.pictures += 1; return { framed: true } } }
    return c
  })
  const sleeper = Sleep.createCardSleeper({ cards: () => cards.map(c => c.entry), viewport: () => VP, now: () => t })
  const advance = async (ms, each) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick(); await flush(); each?.() } }
  return { cards, advance }
}

test('twelve sleeping cards given another size at once wake a few at a time, each once; one that stays awake holds nobody up', async () => {
  const { cards, advance } = sizedCards(12)
  await advance(3000)
  assert.ok(cards.every(c => c.asleep))
  for (const c of cards) c.size = '800x600'
  let most = 0
  const count = () => { most = Math.max(most, cards.filter(c => !c.asleep).length) }
  await advance(20000, count)
  assert.ok(most > 0 && most <= 3, `${most} awake at once`)
  assert.ok(cards.every(c => c.asleep))
  assert.deepEqual(cards.map(c => [c.wakes, c.pictures]), cards.map(() => [1, 2]))
  for (const c of cards) c.size = '800x500'
  await advance(1000)
  const woken = cards.filter(c => !c.asleep)
  assert.equal(woken.length, 3)
  woken[0].ex = true; woken[1].r = rectAt(0, 0, 1200, 800); woken[2].r = rectAt(0, 0, 1200, 800) // taken in use, and grown large
  await advance(20000)
  assert.deepEqual(cards.filter(c => !c.asleep), woken)
  assert.ok(cards.every(c => woken.includes(c) || c.pictures === 3))
})

test('a card whose size differs between awake and asleep wakes once for it, and again for a really new size', async () => {
  let extra = 40
  const { cards: [c], advance } = sizedCards(1, card => `800x${430 + (card.asleep ? extra : 0)}`)
  await advance(60000)
  assert.equal(c.wakes, 1)
  assert.equal(c.asleep, true)
  extra = 90; await advance(60000)
  assert.equal(c.wakes, 2)
  // The same size, given again after the person has used the card, counts again.
  c.ex = true; await advance(500); c.ex = false; await advance(60000)
  assert.equal(c.wakes, 4)
})

test('a size taken back while the card was awake for it, then given again, still gets its new picture', async () => {
  const { cards: [c], advance } = sizedCards(1)
  await advance(3000)
  c.size = '800x600'; await advance(1000)
  assert.equal(c.asleep, false, 'awake for the new size')
  c.size = '800x430'; await advance(6000)
  assert.equal(c.asleep, true, 'undone: asleep at the old size')
  const pictures = c.pictures
  c.size = '800x600'; await advance(6000)
  assert.deepEqual([c.asleep, c.pictures], [true, pictures + 1])
})

test('three cards whose picture never comes give up their turn, stay awake as they are, and are not asked over and over', async () => {
  const { cards, advance } = sizedCards(8)
  await advance(3000)
  assert.ok(cards.every(c => c.asleep))
  const stuck = cards.slice(0, 3), answers = []
  for (const c of stuck) c.entry.prepareSleep = () => { c.pictures += 1; return new Promise(resolve => answers.push(resolve)) }
  for (const c of cards) c.size = '800x600'
  await advance(30000)
  assert.deepEqual(cards.slice(3).map(c => [c.asleep, c.wakes, c.pictures]), cards.slice(3).map(() => [true, 1, 2]))
  assert.deepEqual(stuck.map(c => [c.asleep, c.pictures]), stuck.map(() => [false, 2]))
  // A picture that comes after all, and is still wanted, lets the card rest.
  for (const answer of answers) answer({ framed: true })
  await flush(); await advance(500)
  assert.ok(stuck.every(c => c.asleep))
})

test('a picture that comes late never replaces a newer one', async () => {
  const doc = { createElementNS: () => ({ style: {}, setAttribute() {}, getContext: () => ({ drawImage() {} }), remove() { this.gone = true } }) }
  const closed = [], shots = []
  const browser = { clientWidth: 800, clientHeight: 600, offsetWidth: 800, offsetHeight: 600, offsetLeft: 0, offsetTop: 0, ownerDocument: doc, parentNode: { appendChild() {} },
    docShellIsActive: true, renderLayers: true, getBoundingClientRect: () => rectAt(100, 100, 300, 200),
    browsingContext: { currentWindowGlobal: { drawSnapshot: () => new Promise(resolve => { const name = shots.length; shots.push(() => resolve({ name, width: 300, height: 225, close() { closed.push(name) } })) }) } } }
  let t = 1000, ex = false
  const sleeper = Sleep.createCardSleeper({ viewport: () => VP, now: () => t, cards: () => [{ id: 'c', rect: () => rectAt(100, 100, 300, 200), size: () => '800x600', excluded: () => ex,
    prepareSleep: wanted => Sleep.sleepBrowserWithFrame(browser, { wanted }), setAwake: awake => Sleep.setBrowserAwake(browser, awake) }] })
  const run = async (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick(); await flush() } }
  await run(3000); assert.equal(shots.length, 1)      // asked, no answer
  ex = true; await run(500); ex = false; await run(3000) // used meanwhile, asked again
  assert.equal(shots.length, 2)
  shots[1](); await new Promise(resolve => setTimeout(resolve)); await run(500)
  const newer = browser._egdSleepFrame
  assert.ok(newer && sleeper.isAsleep('c'))
  shots[0](); await new Promise(resolve => setTimeout(resolve)); await run(500)
  assert.equal(browser._egdSleepFrame, newer)
  assert.ok(!newer.gone && sleeper.isAsleep('c') && browser.docShellIsActive === false)
  assert.ok(closed.includes(0)) // the late one is let go of
})

test('a sharper picture that never comes does not keep the card from asking again after it was awake', async () => {
  const { cards: [c], advance } = sizedCards(1)
  let asked = 0; const answers = []
  c.entry.refreshFrame = () => { asked += 1; return new Promise(resolve => answers.push(resolve)) }
  await advance(5000); assert.equal(asked, 1)
  c.ex = true; await advance(500); c.ex = false; await advance(5000)
  assert.equal(asked, 2)
  answers[0]({ framed: true }); await advance(2000) // the old answer says nothing about the new one
  assert.equal(asked, 2)
})

test('hysteresis: a size between sleep and wake limits changes nothing; a brief shrink never sleeps', () => {
  const h = harness({ a: rectAt(0, 0, 600, 380) })
  h.advance(5000)
  assert.equal(h.cards.get('a').awake, true, 'above the sleep limits')
  h.cards.get('a').r = rectAt(0, 0, 500, 300); h.advance(1000)
  h.cards.get('a').r = rectAt(0, 0, 600, 380); h.advance(3000)
  assert.deepEqual(h.cards.get('a').log, [], 'the shrink ended before the delay')
  h.cards.get('a').r = rectAt(0, 0, 500, 300); h.advance(2500)
  assert.equal(h.cards.get('a').awake, false)
  h.cards.get('a').r = rectAt(0, 0, 600, 380); h.advance(3000)
  assert.equal(h.cards.get('a').awake, false, 'between the limits it stays asleep')
})

test('an excluded card (focus, tool use) is never slept, and wakes at once if it was asleep', () => {
  const h = harness({ f: rectAt(3000, 0, 1200, 800) })
  const c = h.cards.get('f')
  c.ex = true; h.advance(5000)
  assert.deepEqual(c.log, [])
  c.ex = false; h.advance(2500)
  assert.equal(c.awake, false)
  c.ex = true; h.advance(Sleep.TICK_MS)
  assert.equal(c.awake, true)
})

test('wakeNow (before a tool runs) wakes a sleeping card immediately and a later tick keeps it awake while excluded', () => {
  const h = harness({ f: rectAt(3000, 0, 1200, 800) })
  const c = h.cards.get('f')
  h.advance(2500)
  assert.equal(h.sleeper.isAsleep('f'), true)
  h.sleeper.wakeNow(c.entry)
  assert.equal(c.awake, true)
  assert.equal(h.sleeper.isAsleep('f'), false)
})

test('removed cards are forgotten', () => {
  const h = harness({ f: rectAt(3000, 0, 1200, 800) })
  h.advance(2500); h.cards.delete('f'); h.advance(500)
  assert.equal(h.sleeper.isAsleep('f'), false)
})

test('setBrowserAwake flips docShellIsActive and renderLayers; skips non-browser frames', () => {
  const b = { docShellIsActive: true, renderLayers: true }
  assert.equal(Sleep.setBrowserAwake(b, false), true)
  assert.deepEqual(b, { docShellIsActive: false, renderLayers: false })
  Sleep.setBrowserAwake(b, true)
  assert.deepEqual(b, { docShellIsActive: true, renderLayers: true })
  assert.equal(Sleep.setBrowserAwake({}, false), false, 'iframe fallback')
  assert.equal(Sleep.setBrowserAwake(null, false), false)
})

test('overlay wiring: flag read once, default on, tools wake first, focus and Agent work excluded', () => {
  assert.equal(js.split("readDefaultOnPerfPref('egdesk.perf.sleepHiddenCards')").length - 1, 1)
  assert.match(js, /guardCardForTools\(card, card\._browserControls\)/)
  assert.match(js, /try \{ installCardSleep\(\); \} catch/)
  for (const n of ['agentSnapshot', 'agentAct', 'captureInput', 'toolObserve', 'toolAct', 'toolReconcile', 'toolNavigateChrome', 'toolActivity', 'toolBrowser']) assert.match(js, new RegExp(`'${n}'`), n)
  assert.match(js, /state\.activeEntityId === card\.id/)
  assert.match(js, /card\.contains\(focus\)/)
  assert.match(js, /control\.inFlight > 0 \|\| control\.held/)
  assert.match(js, /screenRecorder\?\.active\?\.\(\)/)
})

const flush = () => new Promise(r => setImmediate(r))
const verdict = (rect, asleep, scale) => Sleep.sleepVerdict({ rect, viewport: VP, asleep, scale })

test('L48 rules: the c12 trap (1070x398 asleep) wakes by area; tiny and unreadable cards sleep', () => {
  assert.equal(verdict(rectAt(100, 100, 1070, 398), true, 1.148), 'wake', '33% of the viewport')
  assert.equal(verdict(rectAt(100, 100, 1070, 398), false, 1.148), 'keep', 'awake stays awake')
  assert.equal(verdict(rectAt(0, 0, 900, 300), true), 'keep', '21%: hysteresis band, below WAKE_AREA_AT, short height')
  assert.equal(verdict(rectAt(0, 0, 700, 330), false), 'sleep', 'small side and under 20%')
  assert.equal(verdict(rectAt(0, 0, 1100, 340), false), 'keep', '29% area dominates even with a short side')
  assert.equal(verdict(rectAt(100, 100, 547, 342), false, 0.376), 'sleep', 'overview thumbnail')
  assert.equal(verdict(rectAt(0, 0, 1300, 850), false, 0.4), 'sleep', 'unreadable zoom sleeps even when large')
  assert.equal(verdict(rectAt(0, 0, 1300, 850), true, 0.55), 'keep', 'zoom hysteresis 0.5/0.58')
  assert.equal(verdict(rectAt(0, 0, 1300, 850), true, 0.6), 'wake')
  assert.equal(verdict(rectAt(1400, 0, 1200, 800), true, 1), 'keep', 'mostly off-screen stays asleep')
  assert.equal(verdict(null, false), 'sleep')
})

function fakeBrowser({ drawSnapshot, cw = 1200, ch = 800, onScreenW = 600 } = {}) {
  const parent = { children: [], appendChild(c) { this.children.push(c); c.parent = this } }
  const mkCanvas = () => ({ width: 0, height: 0, style: {}, attrs: {}, removed: false,
    getContext() { return { drawImage: (b) => { this.drew = b } } }, setAttribute(k) { this.attrs[k] = true },
    remove() { this.removed = true; const i = parent.children.indexOf(this); if (i >= 0) parent.children.splice(i, 1) } })
  return { parentNode: parent, offsetLeft: 0, offsetTop: 0, offsetWidth: cw, offsetHeight: ch, clientWidth: cw, clientHeight: ch,
    ownerDocument: { createElementNS: () => mkCanvas() },
    getBoundingClientRect: () => ({ width: onScreenW, height: onScreenW * ch / cw }),
    browsingContext: { currentWindowGlobal: drawSnapshot ? { drawSnapshot } : null } }
}

test('snapshot: scaled to the on-screen size, shown over the page, removed after wake, memory freed', async () => {
  const calls = []; const bitmap = { closed: false, close() { this.closed = true } }
  const b = fakeBrowser({ drawSnapshot: async (rect, scale, bg) => { calls.push({ rect, scale, bg }); bitmap.width = 1200; bitmap.height = 800; return bitmap } })
  const r = await Sleep.sleepBrowserWithFrame(b, { dpr: 2 })
  assert.equal(r.framed, true)
  assert.equal(calls[0].rect, null, 'null = visible viewport; a plain object would throw TypeError (DOMRect is an interface)')
  assert.equal(calls[0].scale, 1, 'on-screen 600 css px at dpr 2 = 1200 device px = scale 1 (capped at 1)')
  assert.equal(b._egdSleepFrame.width, 1200)
  assert.equal(bitmap.closed, true, 'ImageBitmap released right after drawing')
  assert.equal(b.parentNode.children.length, 1)
  let timer; Sleep.wakeBrowserWithFrame(b, { setTimer: (fn) => { timer = fn } })
  assert.equal(b.parentNode.children.length, 1, 'frame kept until the page repainted')
  const canvas = b._egdSleepFrame; timer()
  assert.equal(b._egdSleepFrame, null); assert.equal(canvas.removed, true); assert.equal(canvas.width, 0)
})

test('snapshot: a card that is not a whole number of px tall is shown px for px, with no bare strip at its foot', async () => {
  // The card a new desk opens with at 100%: the page is 598 x 331.8 px on screen and its snapshot 598 x 331.
  let onScreenW = 598
  const b = fakeBrowser({ cw: 1440, ch: 799, drawSnapshot: async (_rect, s) => ({ width: Math.floor(1440 * s + 1e-6), height: Math.floor(799 * s + 1e-6), close() {} }) })
  b.getBoundingClientRect = () => ({ width: onScreenW, height: onScreenW * 799 / 1440 })
  const shown = () => { const style = b._egdSleepFrame.style, px = name => Number(style[name]?.replace('px', '') ?? new RegExp(`${name}:([\\d.]+)px`).exec(style.cssText)[1]); return { width: px('width'), height: px('height') } }
  const exact = () => {
    const scale = onScreenW / 1440, canvas = b._egdSleepFrame, { width, height } = shown()
    assert.ok(Math.abs(width * scale - canvas.width) < 1e-6 && Math.abs(height * scale - canvas.height) < 1e-6, `${width * scale} x ${height * scale} px for ${canvas.width} x ${canvas.height}`)
    assert.ok(canvas.height >= 799 * scale - 0.02 && canvas.height < 799 * scale + 1, 'covers the page and no more than its last px')
  }
  assert.equal((await Sleep.sleepBrowserWithFrame(b, { dpr: 1 })).framed, true)
  exact()
  onScreenW = 700.4
  assert.deepEqual(await Sleep.refreshSleepFrame(b, { dpr: 1 }), { framed: true })
  exact()
})

test('snapshot: small card gets a small bitmap; huge card is capped by the pixel budget', async () => {
  const calls = []
  const small = fakeBrowser({ drawSnapshot: async (r, s) => { calls.push(s); return { width: 450, height: 300, close() {} } }, onScreenW: 450 })
  await Sleep.captureSleepFrame(small, { dpr: 1 })
  assert.equal(calls[0], 450 / 1200)
  const huge = fakeBrowser({ drawSnapshot: async (r, s) => { calls.push(s); return { width: 10, height: 10, close() {} } }, cw: 6000, ch: 4000, onScreenW: 6000 })
  await Sleep.captureSleepFrame(huge, { dpr: 1 })
  assert.ok(calls[1] * calls[1] * 6000 * 4000 <= Sleep.FRAME_MAX_PIXELS + 1)
})

test('snapshot failure keeps v1 behaviour: no frame, card still sleeps', async () => {
  for (const b of [fakeBrowser(), fakeBrowser({ drawSnapshot: async () => { throw new Error('boom') } }), fakeBrowser({ drawSnapshot: async () => null })]) {
    const res = await Sleep.sleepBrowserWithFrame(b)
    assert.equal(res.framed, false); assert.ok(res.error, 'error string for the report'); assert.equal(b._egdSleepError, res.error)
    assert.equal(b._egdSleepFrame, undefined)
  }
  const h = harness({ f: rectAt(3000, 0, 1200, 800) })
  const c = h.cards.get('f'); c.entry.prepareSleep = async () => { throw new Error('x') }
  h.advance(2500); await flush()
  assert.equal(c.awake, false)
})

test('sleep waits for the snapshot; woken or closed meanwhile cancels it; onForget releases a closed sleeper', async () => {
  let release; const forgotten = []
  let t = 1000; const list = new Map()
  const mk = (id) => { const c = { id, r: rectAt(3000, 0, 1200, 800), awake: true, ex: false }; c.entry = { id, rect: () => c.r, excluded: () => c.ex, setAwake: (a) => { c.awake = a }, prepareSleep: () => new Promise(res => { release = res }) }; list.set(id, c); return c }
  const sleeper = Sleep.createCardSleeper({ cards: () => [...list.values()].map(c => c.entry), viewport: () => VP, now: () => t, onForget: (id) => forgotten.push(id) })
  const adv = (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick() } }
  const a = mk('a'); adv(2500)
  assert.equal(a.awake, true, 'still awake while capturing'); assert.equal(sleeper.states()[0].preparing, true)
  a.ex = true; adv(500); release(); await flush()
  assert.equal(a.awake, true, 'tool arrived during capture: stays awake'); assert.equal(sleeper.isAsleep('a'), false)
  a.ex = false; adv(2500); release(); await flush()
  assert.equal(sleeper.isAsleep('a'), true); assert.equal(a.awake, false)
  list.delete('a'); adv(500)
  assert.deepEqual(forgotten, ['a'])
  const b = mk('b'); adv(2500); list.delete('b'); adv(500); release(); await flush()
  assert.equal(b.awake, true, 'closed during capture: never put to sleep')
})

test('L48 wiring: frame helpers, effective zoom, frame release on close, diagnostics hook', () => {
  assert.match(js, /prepareSleep: wanted => CardSleep\.sleepBrowserWithFrame\(browser, \{ \.\.\.frameOptions\(\), wanted \}\)/)
  assert.match(js, /wakeBrowserWithFrame\(browser\)/)
  assert.match(js, /onForget: \(id\)/)
  assert.match(js, /state\.cardSleepReport = \(\) => cardSleepReport\(\)/)
  assert.match(js, /scale: \(\) => \(state\.zoom > 0 \? state\.zoom : null\)/)
  assert.match(js, /lastCaptureError: String\(b\._egdSleepError/)
  assert.doesNotMatch(js, /drawSnapshot\(\{ x: 0/)
})

// Canvas zoom z; the page sits ~0.53x inside the card (innerRatio), card natural size 1000x650 layout px at zoom 1.
test('L48 canvas-zoom rule with the inner factor: 0.376 sleeps, >=0.6 mostly visible card awake, hysteresis', () => {
  const INNER = 0.53
  const cardAt = (z, left = 50, top = 40) => rectAt(left, top, 1000 * INNER * z * 1.9, 650 * INNER * z * 1.9) // the card rect grows with canvas zoom
  for (const z of [0.376]) {
    assert.equal(verdict(cardAt(z), false, z), 'sleep', 'overview, awake -> sleep')
    assert.equal(verdict(cardAt(z), true, z), 'keep', 'overview, asleep stays')
  }
  for (const z of [0.6, 1.0, 1.148]) {
    const r = rectAt(40, 30, 1100, 780) // mostly visible
    assert.equal(verdict(r, true, z), 'wake', 'asleep wakes at canvas zoom ' + z)
    assert.equal(verdict(r, false, z), 'keep', 'awake stays at canvas zoom ' + z)
  }
  assert.equal(verdict(rectAt(40, 30, 1100, 780), false, 0.52), 'keep', 'awake at 0.52 (above 0.5) stays')
  assert.equal(verdict(rectAt(40, 30, 1100, 780), true, 0.52), 'keep', 'asleep at 0.52 (below 0.58) stays: hysteresis')
  assert.equal(verdict(rectAt(40, 30, 1100, 780), false, 0.48), 'sleep')
  // the element's own ratio (~0.53 at zoom 1.0, ~0.2 at 0.376) must never be what is fed in
  assert.equal(verdict(rectAt(40, 30, 1100, 780), true, 0.53), 'keep')
})

test('first snapshot failing (not yet painted): card stays awake and retries, sleeps blank after the grace cap', async () => {
  let t = 1000, tries = 0, ok = false
  const c = { id: 'p', r: rectAt(3000, 0, 1200, 800), awake: true }
  c.entry = { id: 'p', rect: () => c.r, excluded: () => false, scale: () => 0.376, setAwake: (a) => { c.awake = a }, prepareSleep: async () => { tries++; return ok ? { framed: true } : { framed: false, error: 'loading' } } }
  const sleeper = Sleep.createCardSleeper({ cards: () => [c.entry], viewport: () => VP, now: () => t })
  const adv = async (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick(); await flush() } }
  await adv(2500)
  assert.ok(tries >= 1); assert.equal(c.awake, true, 'failed capture does not sleep yet')
  const before = tries; await adv(2000)
  assert.ok(tries > before, 'retried on the following ticks'); assert.equal(c.awake, true)
  ok = true; await adv(1000)
  assert.equal(c.awake, false, 'sleeps once a frame exists')
  // cap
  t = 1000; const d = { ...c, awake: true }
  const s2 = Sleep.createCardSleeper({ cards: () => [{ ...c.entry, id: 'q', setAwake: (a) => { d.awake = a }, prepareSleep: async () => ({ framed: false, error: 'x' }) }], viewport: () => VP, now: () => t })
  for (let i = 0; i < 20; i++) { t += Sleep.TICK_MS; s2.tick(); await flush() }
  assert.equal(d.awake, false, 'after CAPTURE_GRACE_MS sleeps blank, as v1')
})

test('capture is skipped while the document is loading (retry later)', async () => {
  const b = fakeBrowser({ drawSnapshot: async () => ({ width: 1, height: 1, close() {} }) }); b.webProgress = { isLoadingDocument: true }
  assert.equal((await Sleep.captureSleepFrame(b)).error, 'loading')
})

test('round j audit: the wake frame waits with a timer that exists in Firefox\'s system scope (no bare setTimeout in the module)', () => {
  const src = readFileSync(new URL('../overlay/resources/EGDeskCardSleep.sys.mjs', import.meta.url), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')
  assert.equal(/(^|[^.\w$])setTimeout\(/m.test(src), false, 'a bare setTimeout( is undefined in a .sys.mjs scope')
  const waited = []
  const systemScope = { ChromeUtils: { importESModule: url => (url === 'resource://gre/modules/Timer.sys.mjs' ? { setTimeout: (fn, ms) => { waited.push(ms); return 7 } } : null) } }
  assert.equal(Sleep.systemTimer(systemScope)(() => {}, 150), 7)
  assert.deepEqual(waited, [150])
  assert.equal(Sleep.systemTimer({}), null)
  assert.equal(typeof Sleep.systemTimer(), 'function') // node: the global one
})

test('w-perf-c-sleep-fix: 100% -> 20% -> 100% zoom round-trip wakes a 23.8% card and clears its low-res frame', async () => {
  const vp1280 = { width: 1280, height: 720 }
  const rect238 = rectAt(100, 100, 445, 493) // 23.8% of 1280x720 (between SLEEP_AREA_BELOW 20% and WAKE_AREA_AT 25%)
  const rect20Pct = rectAt(20, 20, 89, 99)
  const rectOff = rectAt(100, 1400, 358, 300) // off-screen vertically: visible 358x0 (0%)
  const rectTiny = rectAt(10, 10, 400, 300) // 13.0% of 1280x720 (< 20%, below SLEEP_BELOW)

  // Direct sleepVerdict checks for low-scale recovery vs fixed-zoom hysteresis
  assert.equal(Sleep.sleepVerdict({ rect: rect238, viewport: vp1280, asleep: true, scale: 1, sleptScale: 0.2 }), 'wake', 'slept at 20%, readable at 100%, area >= 20% -> wake')
  assert.equal(Sleep.sleepVerdict({ rect: rect238, viewport: vp1280, asleep: true, scale: 0.55, sleptScale: 0.2 }), 'keep', 'zoom hysteresis 0.5..0.58 still holds')
  assert.equal(Sleep.sleepVerdict({ rect: rect238, viewport: vp1280, asleep: true, scale: null, sleptScale: 0.2 }), 'keep', 'unknown current scale does not relax wake thresholds')
  assert.equal(Sleep.sleepVerdict({ rect: rect238, viewport: vp1280, asleep: true, scale: 1, sleptScale: 1 }), 'keep', 'slept at fixed 100% zoom -> stays in hysteresis band')
  assert.equal(Sleep.sleepVerdict({ rect: rect238, viewport: vp1280, asleep: true, scale: 1, sleptScale: null }), 'keep', 'unknown sleptScale keeps normal hysteresis')
  assert.equal(Sleep.sleepVerdict({ rect: rectTiny, viewport: vp1280, asleep: true, scale: 1, sleptScale: 0.2 }), 'keep', 'still small and < 20% at 100% -> stays asleep')

  let t = 1000, zoom = 1, wakeTimers = []
  const drawScales = []
  const b99 = fakeBrowser({ drawSnapshot: async (_r, s) => { drawScales.push(s); return { width: Math.max(1, Math.round(1200 * s)), height: Math.max(1, Math.round(800 * s)), close() {} } }, onScreenW: 445 })
  const c99 = { id: 'egd-browser-card-99', r: rect238, awake: true, log: [] }
  const cOff = { id: 'egd-browser-card-1', r: rectOff, awake: true, log: [] }
  const cTiny = { id: 'egd-browser-card-tiny', r: rectTiny, awake: true, log: [] }
  const mkEntry = (c, browser) => ({
    id: c.id,
    rect: () => c.r,
    scale: () => zoom,
    excluded: () => false,
    prepareSleep: browser ? () => Sleep.sleepBrowserWithFrame(browser, { dpr: 1 }) : undefined,
    setAwake: (a) => {
      c.awake = a; c.log.push(a)
      if (browser && a) Sleep.wakeBrowserWithFrame(browser, { setTimer: (fn) => wakeTimers.push(fn) })
    },
  })
  const entries = [mkEntry(c99, b99), mkEntry(cOff, null), mkEntry(cTiny, null)]
  const sleeper = Sleep.createCardSleeper({ cards: () => entries, viewport: () => vp1280, now: () => t })
  const adv = async (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick(); await flush() } }

  // Initial 100%: 23.8% card stays awake; off-screen and tiny cards sleep
  await adv(3000)
  assert.equal(c99.awake, true, '23.8% card starts awake at 100%')
  assert.equal(cOff.awake, false, 'off-screen card sleeps at 100%')
  assert.equal(cTiny.awake, false, 'tiny 13% card sleeps at 100%')

  // Zoom out to 20%: 23.8% card sleeps with a low-res snapshot
  zoom = 0.2; c99.r = rect20Pct; b99.getBoundingClientRect = () => ({ width: 89, height: 99 })
  await adv(2500)
  assert.equal(c99.awake, false, 'sleeps at 20% zoom')
  assert.ok(b99._egdSleepFrame, 'low-res sleep frame attached at 20% zoom')
  assert.ok(drawScales.length === 1 && drawScales[0] < 0.1, 'captured low-res snapshot at 20%')

  // Mid-zoom 55%: still inside zoom hysteresis (0.5..0.58)
  zoom = 0.55; c99.r = rect238
  await adv(1500)
  assert.equal(c99.awake, false, 'stays asleep inside zoom hysteresis band')

  // Return to 100%: 23.8% card wakes up and drops the blurry 20% frame; off-screen and tiny cards stay asleep
  zoom = 1; c99.r = rect238; b99.getBoundingClientRect = () => ({ width: 445, height: 493 })
  await adv(1000)
  assert.equal(c99.awake, true, '23.8% card wakes after 100% -> 20% -> 100% round-trip')
  assert.equal(wakeTimers.length, 1, 'wake frame removal scheduled')
  wakeTimers.shift()()
  assert.equal(b99._egdSleepFrame, null, 'low-res sleep frame removed after wake')
  assert.equal(cOff.awake, false, 'off-screen card stays asleep')
  assert.equal(cTiny.awake, false, 'tiny 13% card stays asleep')

  // Stays awake with zero oscillation, and handles a second 100% -> 20% -> 100% cycle identically
  await adv(5000)
  assert.deepEqual(c99.log, [false, true], 'no oscillation after waking')
  zoom = 0.2; c99.r = rect20Pct; b99.getBoundingClientRect = () => ({ width: 89, height: 99 })
  await adv(2500)
  assert.equal(c99.awake, false, 'sleeps again on second zoom-out')
  zoom = 1; c99.r = rect238; b99.getBoundingClientRect = () => ({ width: 445, height: 493 })
  await adv(1000)
  assert.equal(c99.awake, true, 'wakes again on second return to 100%')
  wakeTimers.shift()()
  assert.equal(b99._egdSleepFrame, null)

  // Size-hysteresis band (600x380 in 1440x900: 17.6% area, above SLEEP_BELOW 560x350, below WAKE_AT 640x400)
  let t2 = 1000, z2 = 1
  const cMid = { id: 'mid', r: rectAt(0, 0, 600, 380), awake: true, log: [] }
  const sMid = Sleep.createCardSleeper({
    cards: () => [{ id: cMid.id, rect: () => cMid.r, scale: () => z2, excluded: () => false, setAwake: (a) => { cMid.awake = a; cMid.log.push(a) } }],
    viewport: () => VP,
    now: () => t2,
  })
  const adv2 = (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t2 += Sleep.TICK_MS; sMid.tick() } }
  adv2(3000); assert.equal(cMid.awake, true)
  z2 = 0.2; cMid.r = rectAt(0, 0, 120, 76); adv2(2500); assert.equal(cMid.awake, false)
  z2 = 1; cMid.r = rectAt(0, 0, 600, 380); adv2(1000); assert.equal(cMid.awake, true, 'size-hysteresis card wakes on 20% -> 100% return')
  adv2(5000); assert.deepEqual(cMid.log, [false, true])
})

test('w-perf-c-sleep-fix: fixed 100% zoom micro-panning keeps area hysteresis without sleep/wake oscillation', () => {
  const vp1280 = { width: 1280, height: 720 }
  let t = 1000
  const c = { id: 'pan-card', r: rectAt(0, 0, 400, 400), awake: true, log: [] } // 17.4% (< 20%)
  const sleeper = Sleep.createCardSleeper({
    cards: () => [{ id: c.id, rect: () => c.r, scale: () => 1, excluded: () => false, setAwake: (a) => { c.awake = a; c.log.push(a) } }],
    viewport: () => vp1280,
    now: () => t,
  })
  const adv = (ms) => { for (let i = 0; i < ms; i += Sleep.TICK_MS) { t += Sleep.TICK_MS; sleeper.tick() } }
  adv(2500)
  assert.equal(c.awake, false, 'sleeps at 17.4% visible area at fixed 100% zoom')

  // Pan back and forth across 20%..23.8% at fixed 100% zoom: must stay asleep (no oscillation)
  for (let i = 0; i < 3; i++) {
    c.r = rectAt(0, 0, 445, 493) // 23.8%
    adv(3000)
    assert.equal(c.awake, false, 'stays asleep in 20%..25% hysteresis band during fixed-zoom pan')
    c.r = rectAt(0, 0, 400, 400) // 17.4%
    adv(3000)
  }
  assert.deepEqual(c.log, [false], 'zero sleep/wake oscillation while panning across 20% at fixed 100% zoom')

  // Panning to >= 25% wakes it
  c.r = rectAt(0, 0, 470, 500) // 25.5%
  adv(1000)
  assert.equal(c.awake, true, 'wakes once visible area reaches WAKE_AREA_AT (25%)')
})

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_DIR, '..', '..')
const BASE_COMMIT = 'e0311904b85919221ff6d7e734768fa613674a44'
const CANDIDATE_COMMIT = '2d78baf4efbb658a4d52f00f26dbfec38b981357'

function gitFixture(t, read) {
  try { return read() } catch (err) {
    if (err?.code !== 'EGUARD') throw err
    t.skip('git blocked by test guard (EGUARD)')
    return null
  }
}

function gitShowApp(commit, rel) {
  assert.match(commit, /^[0-9a-f]{40}$/)
  return execFileSync('git', ['show', `${commit}:apps/firefox-ui-demo/${rel}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

test('w-perf-c-sleep-fix: default-off surface path stays byte-identical to pinned base e0311904', (t) => {
  const changed = gitFixture(t, () => execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean))
  if (!changed) return
  assert.deepEqual(changed, ['apps/firefox-ui-demo/overlay/resources/EGDeskCardSleep.sys.mjs'], 'only EGDeskCardSleep.sys.mjs changes in the implementation commit')

  const untouched = [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]
  for (const rel of untouched) {
    const baseText = gitFixture(t, () => gitShowApp(BASE_COMMIT, rel))
    const candText = gitFixture(t, () => gitShowApp(CANDIDATE_COMMIT, rel))
    if (baseText === null || candText === null) return
    assert.equal(candText, baseText, `${rel} is byte-identical to base ${BASE_COMMIT.slice(0, 8)}`)
    if (rel === 'overlay/JS/eg-desk-surface.uc.js') {
      assert.match(candText, /function perfSleepHiddenCardsEnabled\(\) \{ try \{ return readSurfacePref\('egdesk\.perf\.sleepHiddenCards'\) === 'on'; \} catch \{ return false; \} \}/)
      assert.match(candText, /function installCardSleep\(\) \{\n    if \(cardSleeper \|\| !perfSleepHiddenCardsEnabled\(\)\) return;/)
      assert.match(candText, /let cardSleepModule = null; \/\/ imported only when the flag is on/)
    }
  }
})
