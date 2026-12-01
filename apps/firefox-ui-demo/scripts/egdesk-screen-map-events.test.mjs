import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildScreenMap, scanArgs, paramList, localConstValues, buildSseLinks } from './egdesk-screen-map.mjs'

// Round m (L181): bridge SSE events -> overlay handler -> screen elements; JSActor method names constant inside one function; positional handler arguments.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/screen-map-events')
const off = buildScreenMap({ root })
const on = buildScreenMap({ root, eventLinks: true })
const ev = name => on.sseEvents.find(e => e.id === 'sse:' + name)
const el = id => on.elements.find(e => e.testid === id)
const updates = name => on.edges.filter(e => e.type === 'updates' && e.from === 'sse:' + name).map(e => e.to)

test('flag off: no SSE section, no new edge types, no new summary keys, no rule-2/3 sends', () => {
  assert.equal(off.sseEvents, undefined)
  assert.ok(!off.edges.some(e => ['emits', 'sse-handled-by', 'updates'].includes(e.type)))
  assert.ok(!Object.keys(off.summary).some(k => k.startsWith('sse')))
  assert.equal(off.messages.some(m => m.name === 'fx:one' || m.name === 'fx:two'), false)
  assert.equal(off.edges.some(e => e.type === 'sends' && e.from === off.elements.find(x => x.testid === 'fx-pos').id), false)
})

test('emitters: broadcast/emit call (also multi-line), SSE_EVENT constant; passthrough wrappers name nothing', () => {
  assert.deepEqual(ev('fx.alpha').emitters.map(e => [e.file, e.how]), [['helper/fake-bus.mjs', 'call']])
  assert.equal(ev('fx.beta').emitters[0].how, 'call')
  assert.ok(ev('fx.gamma').emitters.some(e => e.how === 'const'))
  assert.equal(ev('fx.orphan').handlers.length, 1)
  assert.deepEqual(ev('fx.nohandler-here').handlers, [])
  assert.ok(on.edges.some(e => e.type === 'emits' && e.from === 'helper/fake-bus.mjs' && e.to === 'sse:fx.alpha'))
})

test('handlers: switch cases (fallthrough shares a body), .type === guard, DOM switch ignored, unemitted case still listed', () => {
  assert.equal(ev('fx.alpha').handlers[0].fn, 'handleEvent')
  assert.equal(ev('fx.beta').handlers[0].line, ev('fx.gamma').handlers[0].line)
  assert.equal(ev('fx.guard').handlers[0].fn, 'receive')
  assert.deepEqual(ev('fx.guard').handlers[0].calls, ['stepGuard'])
  assert.ok(ev('fx.unemitted') && ev('fx.unemitted').emitters.length === 0 && ev('fx.unemitted').handlers.length === 1)
  assert.equal(on.sseEvents.some(e => e.name === 'click'), false)
  assert.ok(on.edges.some(e => e.type === 'sse-handled-by' && e.from === 'sse:fx.alpha' && e.to.startsWith('overlay/JS/fake-surface.uc.js:')))
})

test('overlay function -> element: a called function two levels down; written state keys -> elements that read them', () => {
  assert.deepEqual(updates('fx.alpha'), [el('fx-alpha-box').id])
  const beta = updates('fx.beta')
  assert.ok(beta.includes(el('fx-beta-label').id) && beta.includes(el('fx-gamma-count').id))
  assert.equal(beta.includes(el('fx-unrelated').id), false)
  assert.equal(on.edges.find(e => e.type === 'updates' && e.from === 'sse:fx.alpha').confidence, 'callee')
  assert.equal(on.edges.find(e => e.type === 'updates' && e.to === el('fx-beta-label').id).confidence, 'state')
  assert.deepEqual(updates('fx.orphan'), [])
})

test('rule 2: a method name constant inside the function resolves; a parameter or a mixed assignment does not', () => {
  const names = on.messages.map(m => m.name)
  for (const n of ['fx:one', 'fx:two', 'fx:three', 'fx:four']) assert.ok(names.includes(n), n)
  assert.equal(localConstValues(['function k() {', '  let m', '  m = computeName()', '  if (x) m = \'fx:five\'', '  actor.sendQuery(m)', '}'], { start: 0, end: 5 }, 'm', 4), null)
  assert.ok(on.summary.messageSendsUnresolvedName >= 1 && on.summary.messageSendsUnresolvedName <= off.summary.messageSendsUnresolvedName, 'the parameter send stays unresolved')
  const L = ['function g(method) {', '  actor.sendQuery(method)', '}']
  assert.equal(localConstValues(L, { start: 0, end: 2 }, 'method', 1), null)
})

test('rule 3: fn(arg, handler) at a direct same-file call is followed one level; another file is not', () => {
  const pos = el('fx-pos')
  assert.ok(on.edges.some(e => e.type === 'sends' && e.from === pos.id && e.to === 'msg:fx:pos-topic'))
  assert.equal(on.edges.some(e => e.type === 'sends' && e.from === pos.id && e.to === 'msg:fx:other-file-topic'), false)
  assert.equal(pos.handlerTrace, 'resolved')
})

test('helpers: scanArgs splits top-level arguments; paramList keeps patterns whole', () => {
  assert.deepEqual(scanArgs(['f(x, () => { y(1, 2) }, z)'], 0, 2).map(a => a.text.trim()), ['x', '() => { y(1, 2) }', 'z'])
  assert.deepEqual(paramList(['const r = (a, {b, c}, d = 1) => {'], 0, 0), ['a', '{b, c}', 'd'])
  assert.equal(typeof buildSseLinks, 'function')
})

test('deterministic, relative paths, summary counts', () => {
  assert.equal(JSON.stringify(buildScreenMap({ root, eventLinks: true })), JSON.stringify(on))
  assert.ok(!JSON.stringify(on).includes(root))
  const s = on.summary
  assert.equal(s.sseEvents, on.sseEvents.length)
  assert.equal(s.sseEventLinks, s.sseEmitEdges + s.sseHandlerEdges + s.sseUpdateEdges)
  assert.equal(s.sseEventsWithEmitterAndHandler, on.sseEvents.filter(e => e.emitters.length && e.handlers.length).length)
})
