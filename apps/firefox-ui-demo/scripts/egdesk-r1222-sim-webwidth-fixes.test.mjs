// The page in a Browser card is laid out for the card's own width, so its text can be read at 100%.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as Sleep from '../overlay/resources/EGDeskCardSleep.sys.mjs'

const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const from = js.indexOf('    let logicalHeight = 0, lastCardSize'), to = js.indexOf("    if (typeof installBrowserTileHeadRefit === 'function')", from)
const fitAt = js.indexOf('  function browserPresentationFit('), fitSource = js.slice(fitAt, js.indexOf('\n  }\n', fitAt) + 4)

// The real layout code of a Browser card around a stand-in page. minWidth: the narrowest the page can be laid out.
function browserCard({ width = 600, height = 400, minWidth = 0, zoom = 1, options = {}, card: extra = {} } = {}) {
  const view = { zoom, minWidth, widths: [], asleep: false, woken: 0 }
  const wrap = { style: {} }
  const style = new Proxy(wrap.style, { set(target, key, value) {
    if (key === 'transform') view.watch?.wrap()
    if (key === 'width' && target.width !== value) view.widths.push(Number.parseFloat(value))
    target[key] = value; return true
  } })
  wrap.style = style
  const card = { id: 'web', isConnected: true, clientWidth: width, clientHeight: height, setAttribute() {}, ...extra }
  const inverse = () => Math.max(1, 1 / view.zoom)
  const header = { get offsetHeight() { return 67 * inverse() }, style: { setProperty() { view.watch?.head() } } }
  const body = { get clientWidth() { view.watch?.body(); return card.clientWidth }, get clientHeight() { view.watch?.body(); return Math.max(0, card.clientHeight - header.offsetHeight) } }
  const page = {}, presentation = { invalidate() {}, read: () => null }
  const names = { body, card, header, wrap, options, presentation, agentProjection: { invalidate() {} }, CARD_LOGICAL_W: 1440,
    canvasZoom: () => view.zoom, syncBrowserBoardCollision() {}, deskWindow: { slots: {}, onResize() {} }, pageTitle: {}, agentBadge: {}, agentHandButton: {},
    browserPresentationFont: () => null, xulBrowser: { fullZoom: 1, browsingContext: { currentWindowGlobal: page } },
    browserAgentActorRequest: async method => {
      assert.equal(method, 'contentWidth')
      const viewport = Number.parseFloat(style.width)
      return { viewport, content: Math.max(viewport, view.minWidth) }
    },
    cardSleeper: { isAsleep: () => view.asleep, wakeNow() { view.asleep = false; view.woken++ } }, cardSleepEntry: item => item,
    window: { setTimeout: fn => setTimeout(fn, 0), clearTimeout } }
  const update = new Function(...Object.keys(names), `${fitSource}\n${js.slice(from, to)}\nreturn updateFitScale`)(...Object.values(names))
  update()
  return { card, view, update, style, presentation, get page() { return Number.parseFloat(style.width) }, get scale() { return Number.parseFloat(style.transform.slice(6)) } }
}
const rest = () => new Promise(resolve => setTimeout(resolve, 30))

test('a 600px card lays its page out at 800px, so 16px text is about 12px at 100%', () => {
  const c = browserCard()
  assert.equal(c.page, 800)
  assert.ok(c.scale >= 0.745 && 16 * c.scale >= 11.9)
})

test('narrow and wide cards: never below about 0.75, never wider than 1440, wide cards as before', () => {
  for (const [width, page] of [[320, 427], [860, 1147], [1080, 1440], [1440, 1440], [2000, 1440]]) {
    const c = browserCard({ width, height: 700 })
    assert.equal(c.page, page, `${width}px card`)
    assert.ok(c.scale >= 0.74)
  }
})

test('the Desk zoom never lays the page out again', () => {
  const c = browserCard()
  const height = c.style.height
  for (const zoom of [0.8, 0.36, 0.11, 2, 1]) { c.view.zoom = zoom; c.update() }
  assert.deepEqual(c.view.widths, [800])
  assert.equal(c.style.height, height)
})

test('a 1200px fixed page is laid out at 1200px in one step, a page wider than that at most 1440px', async () => {
  const fixed = browserCard({ minWidth: 1200 })
  await fixed.card._fitPageToSite('https://a.example/table')
  assert.deepEqual(fixed.view.widths, [800, 1200])
  const huge = browserCard({ minWidth: 3000 })
  await huge.card._fitPageToSite('https://a.example/map')
  assert.deepEqual(huge.view.widths, [800, 1440])
})

test('moving inside one site keeps the width; another site starts from the card width again', async () => {
  const c = browserCard({ minWidth: 1200 })
  await c.card._fitPageToSite('https://a.example/1')
  c.view.minWidth = 0
  await c.card._fitPageToSite('https://a.example/2')
  assert.deepEqual(c.view.widths, [800, 1200])
  await c.card._fitPageToSite('https://b.example/')
  assert.equal(c.page, 800)
})

test('a card made narrower asks the page once more and widens it if it would be cut', async () => {
  const c = browserCard({ width: 960, minWidth: 1200 })
  await c.card._fitPageToSite('https://a.example/table')
  assert.equal(c.page, 1280)
  c.card.clientWidth = 600; c.update()
  await rest()
  assert.equal(c.page, 1200)
})

test('a sleeping page is left to the sleeper, which wakes a few at a time; made narrower it is asked for its width once awake', async () => {
  const c = browserCard()
  c.view.asleep = true; c.view.zoom = 0.36; c.update()
  assert.equal(c.view.woken, 0)
  c.card.clientWidth = 700; c.update()
  assert.equal(c.view.woken, 0)
  c.view.minWidth = 700
  c.card.clientWidth = 400; c.update(); await rest()
  assert.equal(c.page, 533)
  assert.equal(c.view.woken, 0)
  c.view.asleep = false; c.card._pageAwake(); await rest()
  assert.equal(c.page, 700)
  c.view.minWidth = 900; c.card._pageAwake(); await rest()
  assert.equal(c.page, 700) // woken without a new size: nothing to ask
})

test('a card that is woken tells its page fit', () => {
  const at = js.indexOf('  function cardSleepEntry('), source = js.slice(at, js.indexOf('\n  }\n', at) + 4)
  const card = { id: 'web', _xulBrowser: {}, told: 0, _pageAwake() { this.told++ } }
  const entry = new Function('CardSleep', `${source}\nreturn cardSleepEntry`)({ setBrowserAwake() {}, wakeBrowserWithFrame() {} })(card)
  entry.setAwake(false); assert.equal(card.told, 0)
  entry.setAwake(true); assert.equal(card.told, 1)
})

test('a zoom step writes every head, then measures every web card, then writes every fit', () => {
  const at = js.indexOf('      const webPages = '), loop = js.slice(at, js.indexOf('      let cachedSafeViewport = null;', at))
  assert.ok(at > 0 && loop.length < 900)
  const cards = [600, 420, 900].map(width => browserCard({ width })), order = []
  const entries = new Map(cards.map((c, i) => {
    c.card.isConnected = true; c.card._browserPresentation = c.presentation
    const seen = () => { if (order.at(-1) !== `read ${i}`) order.push(`read ${i}`) }
    c.watch = { head: () => order.push(`head ${i}`), body: seen, wrap: () => order.push(`fit ${i}`) }
    return [i, { kind: 'browser', card: c.card }]
  }))
  const before = cards.map(c => c.style.transform)
  for (const c of cards) { c.view.zoom = 0.4; c.view.watch = c.watch }
  new Function('entries', 'authorVisible', loop)(entries, () => true)
  for (const c of cards) c.view.watch = null
  assert.deepEqual(order, ['head 0', 'head 1', 'head 2', 'read 0', 'read 1', 'read 2', 'fit 0', 'fit 1', 'fit 2'])
  assert.ok(cards.every((c, i) => c.style.transform !== before[i]))
  const together = cards.map(c => c.style.transform)
  for (const c of cards) c.update()
  assert.deepEqual(cards.map(c => c.style.transform), together)
})

test('a first Browser saved with its page height keeps the same page shape', () => {
  const c = browserCard({ width: 1440, height: 900, card: { _fixedLogicalHeight: 840 } })
  assert.deepEqual([c.style.width, c.style.height], ['1440px', '840px'])
  for (const zoom of [0.5, 1]) { c.view.zoom = zoom; c.update() }
  assert.deepEqual([c.style.width, c.style.height], ['1440px', '840px'], 'the Desk zoom keeps it')
})

test('a first Browser fills its card again once the card itself changes size', () => {
  for (const c of [browserCard({ width: 1366, height: 768, options: { firstUse: true } }), browserCard({ width: 1366, height: 768, card: { _fixedLogicalHeight: 739 } })]) {
    for (const [width, height] of [[1440, 1000], [600, 900], [1366, 768]]) {
      Object.assign(c.card, { clientWidth: width, clientHeight: height }); c.update()
      const shown = Number.parseFloat(c.style.height) * c.scale
      assert.ok(Math.abs(shown - (height - 67)) <= 3, `${width}x${height}: ${shown} of ${height - 67}`)
    }
  }
})

test('the still of a sleeping card has every device px of a 2x screen even when the page is laid out narrow', async () => {
  const asked = []
  const browser = { clientWidth: 800, clientHeight: 444, getBoundingClientRect: () => ({ width: 598, height: 332 }),
    browsingContext: { currentWindowGlobal: { drawSnapshot: async (_rect, scale) => { asked.push(scale); return { width: 800 * scale, height: 444 * scale, close() {} } } } } }
  assert.equal((await Sleep.captureSleepFrame(browser, { dpr: 2 })).width, 1196)
  assert.deepEqual(asked, [1196 / 800])
})

test('the still of the start page shows the card box, not the whole window', async () => {
  class DOMRect { constructor(...box) { this.box = box } }
  let box = null
  const browser = { ownerDocument: { defaultView: { DOMRect } }, clientWidth: 800, clientHeight: 411, getBoundingClientRect: () => ({ width: 598, height: 307 }),
    browsingContext: { currentWindowGlobal: { isInProcess: true, drawSnapshot: async rect => { box = rect?.box; return { width: 598, height: 307, close() {} } } } } }
  await Sleep.captureSleepFrame(browser, { dpr: 1 })
  assert.deepEqual(box, [0, 0, 800, 411])
})

test('the page reports its two widths only after its style sheets are in', async () => {
  globalThis.JSWindowActorChild ||= class {}
  const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const link = { sheet: null, disabled: false }
  const doc = { readyState: 'interactive', querySelectorAll: () => [link], scrollingElement: { scrollWidth: 1200, clientWidth: 800 } }
  Object.defineProperty(actor, 'document', { value: doc })
  assert.equal(await actor.receiveMessage({ name: 'contentWidth' }), null)
  link.sheet = {}
  assert.deepEqual(await actor.receiveMessage({ name: 'contentWidth' }), { content: 1200, viewport: 800 })
})
