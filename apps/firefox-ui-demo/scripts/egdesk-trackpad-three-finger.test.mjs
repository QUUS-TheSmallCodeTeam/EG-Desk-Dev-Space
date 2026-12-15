import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  TRACKPAD_THREE_FINGER_EVENT as BRIDGE_EVENT, TRACKPAD_THREE_FINGER_FLAG, TRACKPAD_SETTINGS_DOMAINS, assessTrackpadSettings,
  createTrackpadThreeFingerService, helperArgs, parseDefaultsDomain, parseHelperLine, readTrackpadSettings,
} from '../helper/egdesk-trackpad-three-finger.mjs'
import {
  TRACKPAD_THREE_FINGER_EVENT, canScrollToward, createThreeFingerScrollController, pickThreeFingerScrollTarget, scrollVectorFromMove,
} from '../overlay/resources/EGDeskTrackpadThreeFinger.sys.mjs'

// 임시 이름 (round 20261215 lane WHEEL3F): trackpad 3-finger drag -> element scroll prototype (flag EGDESK_TRACKPAD_THREE_FINGER_SCROLL, default off).
const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.join(here, '..')
const read = rel => readFileSync(path.join(appDir, rel), 'utf8')
const swiftSource = path.join(appDir, 'helper-native', 'trackpad-three-finger', 'main.swift')
const buildScript = path.join(here, 'build-trackpad-three-finger.sh')

// ---------- one real swiftc build per run (macOS only), shared by the recognizer and delivery tests ----------
let builtBin = null, buildSkip = null
function helperBin() {
  if (builtBin || buildSkip) return builtBin
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/swiftc')) { buildSkip = 'needs macOS swiftc'; return null }
  try { execFileSync('/usr/bin/swiftc', ['--version'], { stdio: 'ignore' }) } catch { buildSkip = 'process spawn is not available here'; return null }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-3f-'))
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })
  const bin = path.join(dir, 'egdesk-trackpad-three-finger')
  execFileSync('nice', ['-n', '10', 'bash', buildScript, bin], { stdio: 'pipe', timeout: 170_000 })
  builtBin = bin
  return bin
}
const frame = (t, pts, extra = {}) => JSON.stringify({ t, touches: pts.map(([id, x, y, state]) => ({ id, x, y, ...(state === undefined ? {} : { state }) })), ...extra })
const tri = (x, y, ids = [1, 2, 3]) => ids.map((id, i) => [id, x + i * 0.05, y])
function simulate(lines, args = []) {
  const r = spawnSync(helperBin(), ['--simulate', ...args], { input: lines.join('\n') + '\n', encoding: 'utf8', timeout: 20_000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return r.stdout.trim().split('\n').map(l => JSON.parse(l)).filter(e => !['ready', 'stopped'].includes(e.event))
}

// ================= 1. flag off: negative control =================
test('flag off: the service answers 404, never spawns the helper, never reads the trackpad settings', async () => {
  let spawned = 0, settingsRead = 0, broadcasts = 0
  for (const env of [{}, { [TRACKPAD_THREE_FINGER_FLAG]: '' }, { [TRACKPAD_THREE_FINGER_FLAG]: 'ON' }, { [TRACKPAD_THREE_FINGER_FLAG]: '1' }, { [TRACKPAD_THREE_FINGER_FLAG]: 'true' }, { [TRACKPAD_THREE_FINGER_FLAG]: 'off' }]) {
    const svc = createTrackpadThreeFingerService({ env, spawn: () => { spawned++; throw new Error('must not spawn') }, readSettings: () => { settingsRead++; return {} }, broadcast: () => broadcasts++, exists: () => true, identifyPeer: async () => ({ ok: true, pid: 4242 }), log: () => {} })
    assert.deepEqual(svc.startFor(4242), { started: false, reason: 'off' })
    for (const [method, p] of [['GET', '/v1/trackpad-three-finger'], ['POST', '/v1/trackpad-three-finger/window']]) {
      const res = fakeRes()
      assert.equal(await svc.handle(fakeReq(method, p, { pid: 4242 }), res, new URL(`http://127.0.0.1${p}`)), true)
      assert.equal(res.statusCode, 404); assert.deepEqual(JSON.parse(res.body), { status: 'off' })
    }
    assert.equal(await svc.handle(fakeReq('GET', '/v1/state'), fakeRes(), new URL('http://127.0.0.1/v1/state')), false, 'other routes are not touched')
    assert.equal(await svc.loadSettings(), null)
    assert.equal(svc.snapshot().flag, 'off')
  }
  assert.equal(spawned, 0); assert.equal(settingsRead, 0); assert.equal(broadcasts, 0)
})

test('flag off: bridge capability key absent unless exactly "on"; wiring and registrations are in place', () => {
  const bridge = read('helper/codex-bridge-server.mjs')
  const line = bridge.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_TRACKPAD_THREE_FINGER_SCROLL') && l.includes('{ trackpadThreeFingerScroll: true }'))
  assert.ok(line, 'capability spread for EGDESK_TRACKPAD_THREE_FINGER_SCROLL')
  const evalCap = env => new Function('process', `return { ${line.replace(/,$/, '')} };`)({ env })
  for (const v of [undefined, '', 'off', '1', 'true', 'ON', 'yes']) assert.deepEqual(evalCap(v === undefined ? {} : { EGDESK_TRACKPAD_THREE_FINGER_SCROLL: v }), {}, `value ${v}`)
  assert.deepEqual(evalCap({ EGDESK_TRACKPAD_THREE_FINGER_SCROLL: 'on' }), { trackpadThreeFingerScroll: true })
  assert.match(bridge, /import \{ createTrackpadThreeFingerService \} from '\.\/egdesk-trackpad-three-finger\.mjs'/)
  assert.match(bridge, /if \(await trackpadThreeFinger\.handle\(req, res, url\)\) return/)
  assert.match(bridge, /try \{ await trackpadThreeFinger\.closing\(\) \} catch \{\}/)
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_TRACKPAD_THREE_FINGER_SCROLL'/)
  assert.match(read('scripts/egdesk-round-m-off-path.test.mjs'), /'trackpadThreeFingerScroll'/)
  // the frozen Desk HTTP module is not part of this lane
  assert.doesNotMatch(read('helper/egdesk-desk-http.mjs'), /trackpad/i)
})

// The uc.js connection, cut out of the surface and run with fakes: capability off -> no module import, no fetch, no listener.
function loadUcSync() {
  const src = read('overlay/JS/eg-desk-surface.uc.js')
  const start = src.indexOf('  let trackpadThreeFingerModule = null;')
  const end = src.indexOf('  function ensureCardScrollActor() {', start)
  assert.ok(start > 0 && end > start, 'the uc.js block is found')
  return src.slice(start, end)
}
function runUcSync(capSequence, { moduleFactory } = {}) {
  const calls = { imports: [], fetches: [], created: 0, disposed: 0 }
  const state = { cardFullscreen: null, activeEntityId: null }
  const ChromeUtils = { importESModule: (url) => { calls.imports.push(url); if (url.endsWith('EGDeskTrackpadThreeFinger.sys.mjs')) return moduleFactory(calls); return { findPrimaryScrollableElement: () => null } } }
  const fetch = (url, init) => { calls.fetches.push({ url, init }); return Promise.resolve({ json: () => ({ state: 'running' }) }) }
  const body = `${loadUcSync()}\nlet chromeBarWheelRailModule = null;\nfor (const on of caps) syncTrackpadThreeFingerCap(on);\nreturn state;`
  const fn = new Function('state', 'ChromeUtils', 'fetch', 'bridgeUrl', 'window', 'document', 'driveBrowserCardScroll', 'TAG', 'console', 'caps', body)
  const quiet = { info() {}, warn() {} }
  globalThis.Services = { appinfo: { processID: 777 } }
  try { fn(state, ChromeUtils, fetch, u => u, {}, { getElementById: () => null }, () => null, '[t]', quiet, capSequence) } finally { delete globalThis.Services }
  return { calls, state }
}
const fakeModuleFactory = calls => ({ createThreeFingerScrollController: () => { calls.created++; return { dispose: () => { calls.disposed++ }, handleBridgeEvent: () => true } } })

test('flag off: the uc.js connection imports nothing, posts nothing and creates no controller', () => {
  const off = runUcSync([false, false, false], { moduleFactory: fakeModuleFactory })
  assert.deepEqual(off.calls.imports, []); assert.deepEqual(off.calls.fetches, []); assert.equal(off.calls.created, 0); assert.equal(off.state.trackpadThreeFinger, null)
  const on = runUcSync([true, true, false], { moduleFactory: fakeModuleFactory })
  assert.equal(on.calls.created, 1, 'one controller'); assert.equal(on.calls.disposed, 1, 'turned off -> disposed')
  assert.equal(on.calls.fetches.length, 1, 'one window post (30 s throttle)')
  assert.equal(on.calls.fetches[0].url, 'http://127.0.0.1:39218/v1/trackpad-three-finger/window')
  assert.deepEqual(JSON.parse(on.calls.fetches[0].init.body), { pid: 777 })
  const src = read('overlay/JS/eg-desk-surface.uc.js')
  assert.match(src, /if \(event\?\.type === 'trackpad\.three-finger'\) \{ state\.trackpadThreeFinger\?\.handleBridgeEvent\?\.\(event\); return; \}/)
  assert.match(src, /syncTrackpadThreeFingerCap\(bridgeState\.capabilities\.trackpadThreeFingerScroll === true\)/)
})

// ================= 2. recognizer (real helper, simulation mode) =================
test('helper source and build: private framework opened with dlopen, never linked; front app gate; simulate path never opens a device', () => {
  const src = readFileSync(swiftSource, 'utf8'), build = readFileSync(buildScript, 'utf8')
  assert.match(src, /dlopen\("\/System\/Library\/PrivateFrameworks\/MultitouchSupport\.framework\/MultitouchSupport"/)
  for (const sym of ['MTDeviceCreateList', 'MTRegisterContactFrameCallback', 'MTDeviceStart']) assert.match(src, new RegExp(`dlsym\\(handle, "${sym}"\\)`))
  assert.match(src, /NSWorkspace\.shared\.frontmostApplication/); assert.match(src, /didActivateApplicationNotification/)
  assert.ok(src.indexOf('if simulate {') < src.indexOf('dlopen('), 'simulation mode exits before the framework is opened')
  const buildCode = build.split('\n').filter(l => !l.trim().startsWith('#')).join('\n')
  assert.match(buildCode, /swiftc -O/); assert.doesNotMatch(buildCode, /MultitouchSupport|-F\s*\/System\/Library\/PrivateFrameworks/)
  assert.match(build, /\.tmp\/bin\/egdesk-trackpad-three-finger/)
  assert.doesNotMatch(src, /defaults write|CGEventPost|CGEventCreate/, 'reads only; posts no input events and writes no settings')
})

test('recognizer: 2 and 4 fingers are ignored; 3 fingers start, move by the centroid, end when the count changes', { skip: process.platform !== 'darwin' }, t => {
  if (!helperBin()) return t.skip(buildSkip)
  assert.deepEqual(simulate([frame(0, [[1, 0.4, 0.5], [2, 0.5, 0.5]]), frame(0.01, [[1, 0.4, 0.6], [2, 0.5, 0.6]]), frame(0.02, [])]), [], 'two fingers: nothing')
  const four = [frame(0, [...tri(0.3, 0.5), [4, 0.7, 0.5]]), frame(0.01, [...tri(0.3, 0.6), [4, 0.7, 0.6]]), frame(0.02, [])]
  assert.deepEqual(simulate(four), [], 'four fingers: nothing')
  const ev = simulate([frame(0, tri(0.3, 0.5)), frame(0.01, tri(0.3, 0.6)), frame(0.02, tri(0.35, 0.55)), frame(0.03, [[1, 0.3, 0.55]])])
  assert.deepEqual(ev.map(e => e.event), ['start', 'move', 'move', 'end'])
  assert.equal(ev[1].dx, 0); assert.equal(ev[1].dy, -100, 'fingers up on the pad (device y +0.1) -> dy -100 (screen up)')
  assert.equal(ev[2].dx, 50); assert.equal(ev[2].dy, 50)
  assert.equal(ev[3].reason, 'fewer-fingers')
  for (const e of ev) { assert.equal(typeof e.ms, 'number'); assert.equal(typeof e.t, 'number') }
})

test('recognizer: finger count changes (3->4 ends, 4->3 does not start, 4->2->3 starts), finger swap, hover states, front gate, eof', { skip: process.platform !== 'darwin' }, t => {
  if (!helperBin()) return t.skip(buildSkip)
  const ev = simulate([
    frame(0, tri(0.3, 0.5)), frame(0.01, tri(0.3, 0.52)),
    frame(0.02, [...tri(0.3, 0.52), [4, 0.8, 0.5]]), // 3 -> 4: end
    frame(0.03, tri(0.3, 0.6)), frame(0.04, tri(0.3, 0.7)), // 4 -> 3: no start
    frame(0.05, [[1, 0.3, 0.7], [2, 0.35, 0.7]]), // -> 2
    frame(0.06, tri(0.3, 0.7)), frame(0.07, tri(0.3, 0.71)), // 2 -> 3: start + move
  ])
  assert.deepEqual(ev.map(e => e.event + (e.reason ? `:${e.reason}` : '')), ['start', 'move', 'end:more-fingers', 'start', 'move', 'end:eof'])
  const swap = simulate([frame(0, tri(0.3, 0.5)), frame(0.01, tri(0.3, 0.5, [1, 2, 9]).map(([id, x, y]) => [id, x + 0.2, y])), frame(0.02, tri(0.5, 0.51, [1, 2, 9])), frame(0.03, [])])
  assert.deepEqual(swap.map(e => e.event), ['start', 'move', 'end'], 'a swapped finger re-bases (no jump)')
  assert.equal(swap[1].dx, 0); assert.equal(swap[1].dy, -10)
  const hover = simulate([frame(0, [[1, 0.3, 0.5, 4], [2, 0.4, 0.5, 4], [3, 0.5, 0.5, 2]]), frame(0.01, [[1, 0.3, 0.6, 4], [2, 0.4, 0.6, 4], [3, 0.5, 0.6, 2]])])
  assert.deepEqual(hover, [], 'a hovering contact (state 2) is not a touch')
  const make = simulate([frame(0, [[1, 0.3, 0.5, 3], [2, 0.4, 0.5, 4], [3, 0.5, 0.5, 4]]), frame(0.01, [])])
  assert.deepEqual(make.map(e => e.event), ['start', 'end'], 'state 3 (make touch) counts')
  assert.deepEqual(simulate([frame(0, tri(0.3, 0.5)), frame(0.01, tri(0.3, 0.6))], ['--front', 'no']), [], 'not front: nothing')
  const lost = simulate([frame(0, tri(0.3, 0.5)), JSON.stringify({ front: false }), frame(0.02, tri(0.3, 0.6)), frame(0.03, tri(0.3, 0.7))])
  assert.deepEqual(lost.map(e => e.event + (e.reason ? `:${e.reason}` : '')), ['start', 'end:not-front'])
})

test('helper usage errors exit 2 with a JSON line and never open a device', { skip: process.platform !== 'darwin' }, t => {
  if (!helperBin()) return t.skip(buildSkip)
  for (const args of [[], ['--pid', 'x'], ['--pid', '1'], ['--simulate', '--front', 'maybe'], ['--bogus', '1']]) {
    const r = spawnSync(helperBin(), args, { encoding: 'utf8', timeout: 10_000 })
    assert.equal(r.status, 2, args.join(' ')); assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).reason, 'usage')
  }
  assert.ok(statSync(helperBin()).size > 10_000)
})

// ================= 3. target picking matrix =================
function node({ id = '', cls = [], parent = null, sh = 100, ch = 100, st = 0, sw = 100, cw = 100, sl = 0, tag = 'div' } = {}) {
  const n = {
    nodeType: 1, localName: tag, id, parentElement: parent, scrollHeight: sh, clientHeight: ch, scrollTop: st, scrollWidth: sw, clientWidth: cw, scrollLeft: sl,
    isConnected: true, classList: { contains: c => cls.includes(c) },
    contains(o) { for (let x = o; x; x = x.parentElement) if (x === n) return true; return false },
    closest(sel) { for (let x = n; x; x = x.parentElement) if (sel === '.egd-canvas-card' && x.classList.contains('egd-canvas-card')) return x; return null },
    scrollBy({ left = 0, top = 0 }) { n.scrollTop = Math.max(0, Math.min(n.scrollHeight - n.clientHeight, n.scrollTop + top)); n.scrollLeft = Math.max(0, Math.min(n.scrollWidth - n.clientWidth, n.scrollLeft + left)) },
  }
  return n
}
function desk() {
  const layer = node({ id: 'egd-canvas-layer' })
  const chat = node({ id: 'card-chat', cls: ['egd-canvas-card'], parent: layer })
  const messages = node({ id: 'messages', parent: chat, sh: 2000, ch: 400, st: 100 })
  const code = node({ id: 'code', parent: messages, sh: 300, ch: 100, st: 200, sw: 900, cw: 300 }) // at its bottom edge, can scroll sideways
  const leaf = node({ id: 'leaf', parent: code })
  const plain = node({ id: 'plain-card', cls: ['egd-canvas-card'], parent: layer })
  const plainText = node({ id: 'plain-text', parent: plain })
  const plainPrimary = node({ id: 'plain-primary', parent: plain, sh: 800, ch: 200 })
  const browser = node({ id: 'card-browser', cls: ['egd-canvas-card', 'egd-browser-card'], parent: layer })
  const browserBar = node({ id: 'browser-bar', parent: browser })
  const dock = node({ id: 'docked', cls: ['egd-canvas-card', 'egd-side-dock-card'], parent: node({ id: 'side-dock' }) })
  const dockText = node({ id: 'dock-text', parent: dock })
  const empty = node({ id: 'empty-canvas', parent: layer })
  const at = { '10,10': leaf, '20,20': plainText, '30,30': browserBar, '40,40': dockText, '50,50': empty, '60,60': messages }
  const doc = { elementFromPoint: (x, y) => at[`${x},${y}`] || null }
  const primaryOf = new Map([[chat, messages], [plain, plainPrimary]])
  return { doc, chat, messages, code, leaf, plain, plainPrimary, browser, dock, empty, findPrimaryScrollableElement: card => primaryOf.get(card) || null }
}
const P = (x, y) => ({ x, y })

test('target matrix: hovered card ancestor in the move direction, edge chaining, primary fallback, Browser actor path, active card, Side Dock, non-desk views', () => {
  const d = desk()
  const pick = (pointer, vector, extra = {}) => pickThreeFingerScrollTarget({ doc: d.doc, pointer, vector, findPrimaryScrollableElement: d.findPrimaryScrollableElement, ...extra })
  const sum = r => r && { kind: r.kind, id: r.element?.id || null, card: r.card.id, via: r.via }
  // down: code is at its bottom edge -> chains to messages (nearest ancestor that can still scroll down)
  assert.deepEqual(sum(pick(P(10, 10), { x: 0, y: 40 })), { kind: 'element', id: 'messages', card: 'card-chat', via: 'ancestor' })
  // up: code can scroll up -> code itself (nearest)
  assert.deepEqual(sum(pick(P(10, 10), { x: 0, y: -40 })), { kind: 'element', id: 'code', card: 'card-chat', via: 'ancestor' })
  // sideways: code scrolls horizontally
  assert.deepEqual(sum(pick(P(10, 10), { x: 40, y: 0 })), { kind: 'element', id: 'code', card: 'card-chat', via: 'ancestor' })
  // no scrollable ancestor in that card -> the card's primary scroll box
  assert.deepEqual(sum(pick(P(20, 20), { x: 0, y: 40 })), { kind: 'element', id: 'plain-primary', card: 'plain-card', via: 'primary' })
  // Browser card under the pointer -> actor path
  assert.deepEqual(sum(pick(P(30, 30), { x: 0, y: 40 })), { kind: 'browser', id: null, card: 'card-browser', via: 'pointer' })
  // not over a card -> active card primary (DOM) / actor (Browser); no active card -> nothing
  assert.deepEqual(sum(pick(P(50, 50), { x: 0, y: 40 }, { activeCard: d.plain })), { kind: 'element', id: 'plain-primary', card: 'plain-card', via: 'primary' })
  assert.deepEqual(sum(pick(null, { x: 0, y: 40 }, { activeCard: d.browser })), { kind: 'browser', id: null, card: 'card-browser', via: 'active' })
  assert.equal(pick(P(50, 50), { x: 0, y: 40 }), null)
  // over a Side Dock card -> nothing (not the active card either)
  assert.equal(pick(P(40, 40), { x: 0, y: 40 }, { activeCard: d.plain }), null)
  // Focus / maximize / 2-split (not desk mode) -> nothing
  assert.equal(pick(P(10, 10), { x: 0, y: 40 }, { isDeskMode: () => false, activeCard: d.plain }), null)
  // zero movement -> nothing
  assert.equal(pick(P(10, 10), { x: 0, y: 0 }), null)
  // overflow hidden is not a scroll box (styleOf), messages at the top cannot scroll up -> primary fallback is messages itself
  const styleOf = n => (n.id === 'code' ? { overflowY: 'hidden', overflowX: 'hidden' } : { overflowY: 'auto', overflowX: 'auto' })
  assert.deepEqual(sum(pick(P(10, 10), { x: 0, y: -40 }, { styleOf })), { kind: 'element', id: 'messages', card: 'card-chat', via: 'ancestor' })
  d.messages.scrollTop = 0
  assert.deepEqual(sum(pick(P(10, 10), { x: 0, y: -40 }, { styleOf })), { kind: 'element', id: 'messages', card: 'card-chat', via: 'primary' })
  // the injected card resolver (card chrome layer) is used
  assert.deepEqual(sum(pick(P(50, 50), { x: 0, y: 40 }, { cardFromElement: () => d.plain })), { kind: 'element', id: 'plain-primary', card: 'plain-card', via: 'primary' })
  assert.equal(canScrollToward(null, 0, 1), false)
  assert.deepEqual(scrollVectorFromMove({ dx: 10, dy: -50 }, 2), { x: -20, y: 100 })
  assert.deepEqual(scrollVectorFromMove({ dx: 10, dy: -50 }, 2, false), { x: 20, y: -100 })
})

test('controller: moves summed per frame, scroll by the vector; Browser through the actor (one in flight); disabled / other events; injected picker', async () => {
  const d = desk()
  const frames = []
  const win = { listeners: {}, addEventListener(t, f) { this.listeners[t] = f }, removeEventListener(t) { delete this.listeners[t] } }
  const ctl = createThreeFingerScrollController({ win, doc: d.doc, findPrimaryScrollableElement: d.findPrimaryScrollableElement, requestFrame: cb => frames.push(cb), getActiveCard: () => d.plain })
  assert.equal(typeof win.listeners.mousemove, 'function', 'pointer tracked with mousemove')
  win.listeners.mousemove({ clientX: 60, clientY: 60 })
  assert.equal(ctl.handleBridgeEvent({ type: 'other' }), false)
  assert.equal(ctl.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'start' }), true)
  ctl.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -30 })
  ctl.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -20 })
  assert.equal(frames.length, 1, 'one frame for two moves')
  frames.shift()()
  assert.equal(d.messages.scrollTop, 200, '100 + (30 + 20) * 2 px: fingers up -> content up (scrollTop grows)')
  assert.deepEqual(ctl.stats().last, { kind: 'element', via: 'ancestor', cardId: 'card-chat', vector: { x: 0, y: 100 } })
  // pointer leaves cards -> active card
  ctl.notePointer(50, 50)
  ctl.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -10 }); frames.shift()()
  assert.equal(d.plainPrimary.scrollTop, 20)
  // Browser card: actor path, vertical only, one request in flight, the rest summed
  const sent = []; let release
  const ctl2 = createThreeFingerScrollController({ win: null, doc: d.doc, requestFrame: cb => cb(), driveBrowserScroll: (card, p) => { sent.push([card.id, p]); return new Promise(r => { release = r }) } })
  ctl2.notePointer(30, 30)
  for (const dy of [-10, -10, -5]) ctl2.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 7, dy })
  assert.deepEqual(sent, [['card-browser', { mode: 'by', value: 20 }]])
  release(); await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(sent[1], ['card-browser', { mode: 'by', value: 30 }])
  // disabled: consumed, nothing scrolls
  const before = d.messages.scrollTop
  const off = createThreeFingerScrollController({ doc: d.doc, isEnabled: () => false, requestFrame: cb => cb() })
  off.notePointer(60, 60)
  assert.equal(off.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -50 }), true)
  assert.equal(d.messages.scrollTop, before)
  // injected picker (WHEELDEV merge point)
  const seen = []
  const inj = createThreeFingerScrollController({ doc: d.doc, requestFrame: cb => cb(), pickTarget: args => { seen.push(args.vector); return { kind: 'element', element: d.plainPrimary, card: d.plain, via: 'injected' } } })
  inj.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -5 })
  assert.deepEqual(seen, [{ x: 0, y: 10 }]); assert.equal(d.plainPrimary.scrollTop, 30)
  ctl.dispose(); assert.equal(win.listeners.mousemove, undefined)
  assert.equal(ctl.handleBridgeEvent({ type: TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -5 }), false, 'disposed')
})

// ================= 4. bridge delivery =================
function fakeReq(method, url, body, { contentType = 'application/json', host = '127.0.0.1:0' } = {}) {
  const r = new PassThrough()
  Object.assign(r, { method, url, headers: { host, 'content-type': contentType }, socket: { remoteAddress: '127.0.0.1', remotePort: 5555, localPort: 0 } })
  r.end(body === undefined ? '' : JSON.stringify(body))
  return r
}
function fakeRes() {
  return { statusCode: 0, body: '', headers: {}, destroyed: false, writableEnded: false, headersSent: false,
    setHeader(k, v) { this.headers[k] = v }, writeHead(code, h) { this.statusCode = code; Object.assign(this.headers, h || {}); this.headersSent = true }, end(b) { this.body = String(b || ''); this.writableEnded = true } }
}
function fakeChild() {
  const c = new EventEmitter()
  c.stdout = new PassThrough(); c.stdin = new PassThrough(); c.pid = 9999; c.exitCode = null; c.killed = false
  c.kill = () => { c.killed = true; c.exitCode = 0; c.emit('exit', 0) }
  return c
}

test('bridge: window post (peer-checked) spawns the helper with --pid; helper lines become SSE frames; bad lines dropped; refusals', async () => {
  const frames = [], spawns = []
  let child = null
  const env = { [TRACKPAD_THREE_FINGER_FLAG]: 'on', EGDESK_TRACKPAD_THREE_FINGER_HELPER: '/fake/helper' }
  const svc = createTrackpadThreeFingerService({ env, broadcast: f => frames.push(f), exists: p => p === '/fake/helper', spawn: (bin, args) => { spawns.push([bin, args]); child = fakeChild(); return child },
    identifyPeer: async () => ({ ok: true, pid: 4242 }), readSettings: async () => ({ ready: false, conflicts: [{ key: 'TrackpadThreeFingerDrag', value: 1 }], unknown: [] }), now: () => 1000, log: () => {} })
  const post = async (body, opts) => { const res = fakeRes(); await svc.handle(fakeReq('POST', '/v1/trackpad-three-finger/window', body, opts), res, new URL('http://127.0.0.1/v1/trackpad-three-finger/window')); return res }
  assert.equal((await post({ pid: 1 })).statusCode, 400)
  assert.equal((await post({ pid: 4242, extra: 1 })).statusCode, 400)
  assert.equal((await post({ pid: 4242 }, { contentType: 'text/plain' })).statusCode, 415)
  assert.equal((await post({ pid: 5151 })).statusCode, 403, 'the posted pid must be the sender')
  assert.equal(JSON.parse((await post({ pid: 5151 })).body).reason, 'pid-mismatch')
  const ok = await post({ pid: 4242 })
  assert.equal(ok.statusCode, 200); assert.equal(JSON.parse(ok.body).started, true)
  assert.deepEqual(spawns, [['/fake/helper', ['--pid', '4242']]])
  assert.equal(JSON.parse((await post({ pid: 4242 })).body).reason, 'already-running'); assert.equal(spawns.length, 1)
  child.stdout.write('{"event":"ready","mode":"live","devices":1}\n{"event":"start","t":1,"ms":990}\n{"event":"move","dx":1.5,"dy":-2,"t":1.01,"ms":995}\nnot json\n{"event":"move","dx":5000,"dy":0}\n{"event":"end","t":1.02,"ms":999,"reason":"fewer-fingers"}\n')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(frames, [
    { type: BRIDGE_EVENT, phase: 'start', seq: 1, ts: 1000 },
    { type: BRIDGE_EVENT, phase: 'move', dx: 1.5, dy: -2, seq: 2, ts: 1000 },
    { type: BRIDGE_EVENT, phase: 'end', reason: 'fewer-fingers', seq: 3, ts: 1000 },
  ])
  const snap = svc.snapshot()
  assert.equal(snap.state, 'running'); assert.deepEqual(snap.counts, { start: 1, move: 1, end: 1, dropped: 2 }); assert.equal(snap.lastLatencyMs, 1)
  const res = fakeRes(); await svc.handle(fakeReq('GET', '/v1/trackpad-three-finger'), res, new URL('http://127.0.0.1/v1/trackpad-three-finger'))
  assert.equal(res.statusCode, 200); assert.equal(JSON.parse(res.body).settings.conflicts[0].key, 'TrackpadThreeFingerDrag')
  const far = fakeRes(); await svc.handle(fakeReq('GET', '/v1/trackpad-three-finger', undefined, { host: 'evil.example:80' }), far, new URL('http://127.0.0.1/v1/trackpad-three-finger'))
  assert.equal(far.statusCode, 403)
  await svc.closing(); assert.equal(child.killed, true)
  const missing = createTrackpadThreeFingerService({ env: { [TRACKPAD_THREE_FINGER_FLAG]: 'on' }, exists: () => false, spawn: () => assert.fail('no spawn'), log: () => {} })
  assert.deepEqual(missing.startFor(4242), { started: false, reason: 'helper-missing' })
  assert.deepEqual(helperArgs({ pid: 7, simulate: true }), ['--simulate', '--front', 'yes', '--pid', '7'])
  assert.equal(parseHelperLine('{"event":"move","dx":"1","dy":0}'), null)
})

test('bridge: settings are read only with `defaults read` on the two trackpad domains and assessed', async () => {
  const sample = '{\n    Clicking = 1;\n    TrackpadThreeFingerDrag = 1;\n    TrackpadThreeFingerHorizSwipeGesture = 2;\n    TrackpadThreeFingerVertSwipeGesture = 0;\n    TrackpadFourFingerVertSwipeGesture = 2;\n    TrackpadRightClick = 1;\n}\n'
  assert.deepEqual(parseDefaultsDomain(sample), { TrackpadThreeFingerDrag: 1, TrackpadThreeFingerHorizSwipeGesture: 2, TrackpadThreeFingerVertSwipeGesture: 0, TrackpadFourFingerVertSwipeGesture: 2 })
  const calls = []
  const s = await readTrackpadSettings({ run: async (bin, args) => { calls.push([bin, ...args]); return sample } })
  assert.deepEqual(calls, TRACKPAD_SETTINGS_DOMAINS.map(d => ['/usr/bin/defaults', 'read', d]))
  assert.equal(s.ready, false)
  assert.deepEqual(s.conflicts.map(c => `${c.key}=${c.value}:${c.meaning}`).sort(), [
    'TrackpadThreeFingerDrag=1:accessibility-three-finger-drag', 'TrackpadThreeFingerDrag=1:accessibility-three-finger-drag',
    'TrackpadThreeFingerHorizSwipeGesture=2:full-screen-apps-3-fingers', 'TrackpadThreeFingerHorizSwipeGesture=2:full-screen-apps-3-fingers'])
  const clean = 'TrackpadThreeFingerDrag = 0;\nTrackpadThreeFingerHorizSwipeGesture = 0;\nTrackpadThreeFingerVertSwipeGesture = 0;\n'
  assert.equal(assessTrackpadSettings(Object.fromEntries(TRACKPAD_SETTINGS_DOMAINS.map(d => [d, parseDefaultsDomain(clean)]))).ready, true)
  const unset = assessTrackpadSettings(Object.fromEntries(TRACKPAD_SETTINGS_DOMAINS.map(d => [d, {}])))
  assert.equal(unset.ready, false, 'unset swipe keys are the macOS default (3 fingers)')
  const failed = await readTrackpadSettings({ run: async () => { throw new Error('no domain') } })
  assert.equal(failed.ready, false); assert.deepEqual(failed.unknown, [...TRACKPAD_SETTINGS_DOMAINS])
  const svcSrc = read('helper/egdesk-trackpad-three-finger.mjs')
  assert.doesNotMatch(svcSrc, /'write'|defaults write|'delete'/, 'never writes OS settings')
})

test('bridge delivery end to end: real helper in simulation mode -> service -> loopback HTTP + SSE stream (the /events frame format)', { skip: process.platform !== 'darwin' }, async t => {
  if (!helperBin()) return t.skip(buildSkip)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-3f-sse-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const simFile = path.join(dir, 'frames.jsonl')
  writeFileSync(simFile, [JSON.stringify({ wait_ms: 150 }), frame(0, tri(0.3, 0.5)), frame(0.01, tri(0.3, 0.45)), frame(0.02, tri(0.32, 0.45)), frame(0.03, [])].join('\n') + '\n')
  const clients = new Set()
  // same frame format as codex-bridge-server.mjs broadcast(): `event: codex\ndata: <json>\n\n`
  const broadcast = event => { const payload = `event: codex\ndata: ${JSON.stringify(event)}\n\n`; for (const c of clients) c.write(payload) }
  let svc
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': ok\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return }
    if (await svc.handle(req, res, url)) return
    res.writeHead(404); res.end()
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise(r => { for (const c of clients) c.destroy(); server.close(r) }))
  const port = server.address().port
  svc = createTrackpadThreeFingerService({ env: { [TRACKPAD_THREE_FINGER_FLAG]: 'on', EGDESK_TRACKPAD_THREE_FINGER_HELPER: helperBin(), EGDESK_TRACKPAD_THREE_FINGER_SIMULATE: simFile },
    broadcast, port, identifyPeer: async () => ({ ok: true, pid: process.pid }), readSettings: async () => ({ ready: true, conflicts: [], unknown: [] }), log: () => {} })
  t.after(() => svc.closing())
  const ac = new AbortController()
  const stream = await fetch(`http://127.0.0.1:${port}/events`, { signal: ac.signal })
  const reader = stream.body.getReader()
  const posted = await fetch(`http://127.0.0.1:${port}/v1/trackpad-three-finger/window`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pid: process.pid }) })
  assert.equal(posted.status, 200)
  let text = ''
  const deadline = Date.now() + 10_000
  while (!text.includes('"phase":"end"') && Date.now() < deadline) {
    const { value, done } = await Promise.race([reader.read(), new Promise(r => setTimeout(() => r({ value: null, done: false }), 500))])
    if (done) break
    if (value) text += Buffer.from(value).toString('utf8')
  }
  ac.abort()
  const got = text.split('\n\n').filter(b => b.startsWith('event: codex')).map(b => JSON.parse(b.split('\ndata: ')[1]))
  assert.deepEqual(got.map(f => f.phase), ['start', 'move', 'move', 'end'])
  assert.deepEqual(got.slice(1, 3).map(f => [f.dx, f.dy]), [[0, 50], [20, 0]])
  assert.ok(got.every(f => f.type === 'trackpad.three-finger'))
  const snap = await (await fetch(`http://127.0.0.1:${port}/v1/trackpad-three-finger`)).json()
  assert.equal(snap.flag, 'on'); assert.equal(snap.simulate, true); assert.equal(snap.counts.move, 2)
  assert.ok(snap.lastLatencyMs !== null && snap.lastLatencyMs < 1000, `helper -> bridge latency ${snap.lastLatencyMs} ms`)
})
