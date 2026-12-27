// The Agent's press led a web card outside the allowed sites and EG-Desk put a blank page there. The line under the composer sends the
// person back to the page they were on: ← on the card does that at once, and does not open the address that was kept out.
// The card's own back, forward, address and guard code runs here; the <browser> with the pages it keeps is a small stand-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readSurfaceSource } from './egdesk-surface-source.mjs'

const source = readSurfaceSource()
const between = (start, end) => {
  const first = source.indexOf(start), last = source.indexOf(end, first)
  assert.ok(first >= 0 && last > first, `surface boundary missing: ${start}`)
  return source.slice(first, last)
}
const HOME = 'https://shop.example.test/orders', INSIDE = 'https://pay.example.test/start', OUTSIDE = 'https://login.elsewhere.test/', BLANK = 'about:blank'

// keepsBlank: whether the <browser> counts the blank page among the pages it keeps.
function webCard({ keepsBlank = true, start = HOME } = {}) {
  const kept = [start], waiting = [], opened = [], attributes = new Map([['src', start]])
  let index = 0
  const browser = { localName: 'browser', currentURI: { spec: start }, stop() {},
    browsingContext: { sessionHistory: { get count() { return kept.length }, get index() { return index }, requestedIndex: -1, getEntryAtIndex: at => ({ URI: { spec: kept[at] } }) } },
    getAttribute: name => attributes.get(name) ?? null, removeAttribute: name => attributes.delete(name),
    setAttribute(name, value) { if (attributes.get(name) !== value) { attributes.set(name, value); waiting.push(() => arrive(value)) } },
    gotoIndex(at) { waiting.push(() => { index = at; land(kept[at]) }) } }
  const card = { id: 'card-a', dataset: {} }
  const browserState = { uri: start, title: '', homeUrl: start, history: [start], historyIndex: 0, canGoBack: false, canGoForward: false }
  const deps = { xulBrowser: browser, browserState, card, urlInput: { value: start }, agentProjection: { invalidate() {} }, TAG: '', console: { warn() {}, error: (...args) => assert.fail(args.join(' ')) },
    window: { setTimeout() {} }, normalizeBrowserNavigationUri: url => String(url || ''), browserSecurityKind: () => 'secure', browserDisplayHost: String, browserVisibleAddress: String, bindCardSourceRef() {},
    sourceForBrowser: () => ({}), setBrowserLoading() {}, markAgendaDirty() {}, syncBrowserChrome() {}, getBrowserStateSnapshot: () => ({ uri: browserState.uri }), reportBrowserLocation() {},
    readArrivedBrowserUri: () => browser.currentURI.spec, readBrowserTitle: () => '', browserIdentity: null, boardNotice: assert.fail, signinGuardOn: () => false, showAgentActivity() {} }
  const controls = new Function(...Object.keys(deps), `let agentNavigationGuard = null;
    ${between('    const readNativeHistoryFlags = () => {', '    const readBrowserTitle = () => {')}
    ${between('    const syncBrowserStateFromBrowser = (options = {}) => {', '    const loadBrowserUri = (url) => {')}
    ${between('    const loadBrowserUri = (url) => {', '    const reloadBrowser = () => {')}
    ${between('    const AGENT_NAVIGATION_GUARD_MS = 20000;', '    const assertGuardedDocumentCurrent = ')}
    return { back: goBrowserBack, forward: goBrowserForward, navigate: navigateBrowser, sync: syncBrowserStateFromBrowser, setAgentNavigationGuard, enforceAgentNavigationGuard };`)(...Object.values(deps))
  // What the card hears for every page that opens, in its order.
  const land = url => { browser.currentURI = { spec: url }; opened.push(url); controls.enforceAgentNavigationGuard(url); controls.sync({ markDirtyOnLocationChange: true }) }
  const arrive = url => { if (url !== BLANK || keepsBlank) { kept.splice(index + 1); kept.push(url); index = kept.length - 1 } land(url) }
  const settle = () => { while (waiting.length) waiting.shift()() }
  // The Agent presses a link on the page; the pages it leads to open one after another.
  const agentPress = (...urls) => { controls.setAgentNavigationGuard({ fromUrl: browserState.uri, allowed: url => ({ allowed: new URL(url).host.endsWith('example.test') }) }); for (const url of urls) arrive(url); settle() }
  return { card, controls, browserState, opened, agentPress, settle }
}

test('← on the blank page that took the place of one outside the allowed sites is the page before it, and the address kept out does not open', () => {
  for (const keepsBlank of [true, false]) {
    const d = webCard({ keepsBlank })
    d.agentPress(OUTSIDE)
    assert.equal(d.browserState.uri, BLANK)
    assert.equal(d.card._agentMoveBlocked, true)
    d.opened.length = 0
    assert.ok(d.controls.back())
    d.settle()
    assert.deepEqual(d.opened, [HOME], 'one press, and only the page they were on opens')
    assert.equal(d.browserState.uri, HOME)
    assert.equal(d.card._agentMoveBlocked, false)
    // The person can still go there: that is their own press.
    d.controls.forward()
    d.settle()
    assert.deepEqual(d.opened, [HOME, OUTSIDE])
  }
})

test('the page before is the last one that was allowed, and a second time is as the first', () => {
  const d = webCard()
  d.agentPress(INSIDE, OUTSIDE)
  d.controls.back()
  d.settle()
  assert.equal(d.browserState.uri, INSIDE)
  d.agentPress(OUTSIDE)
  assert.equal(d.browserState.uri, BLANK)
  d.controls.back()
  d.settle()
  assert.equal(d.browserState.uri, INSIDE)
  d.controls.back()
  d.settle()
  assert.equal(d.browserState.uri, HOME, 'from a page, one page at a time')
})

test('the Agent\'s own back from that blank page is judged as before, by the address kept out', async () => {
  const d = webCard()
  d.agentPress(OUTSIDE)
  const history = new Function('assertBrowserToolBinding', 'assertGuardedDocumentCurrent', 'browserState', 'showAgentActivity', 'goBrowserBack', 'goBrowserForward', 'reloadBrowser', 'setAgentNavigationGuard',
    `${between('    const browserToolHistory = async (', '    // BRW-05 (D-B1): the person\'s answer')}\nreturn browserToolHistory`)(() => {}, () => {}, d.browserState, () => {}, d.controls.back, d.controls.forward, () => {}, d.controls.setAgentNavigationGuard)
  const only = hosts => ({ allowed: url => ({ allowed: hosts.includes(new URL(url).host) }) })
  await assert.rejects(history({}, 'back', { url: BLANK }, only(['shop.example.test'])), /outside the allowed sites/)
  assert.equal(d.browserState.uri, BLANK)
  // Allowed by the person meanwhile: it lands where its answer says.
  const { dispatchReceipt } = await history({}, 'back', { url: BLANK }, only(['shop.example.test', 'login.elsewhere.test']))
  d.settle()
  assert.equal(dispatchReceipt.targetUrl, OUTSIDE)
  assert.equal(d.browserState.uri, OUTSIDE)
})
