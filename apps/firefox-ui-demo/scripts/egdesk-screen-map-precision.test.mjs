import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildScreenMap, extractConsts, extractInjections, extractImportBindings, extractEndpoints, scanValue } from './egdesk-screen-map.mjs'

// Round m (L172): confidence per edge, argument/constant/template tracing, store dependency injection, constants in routes, messages.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/screen-map-precision')
const map = buildScreenMap({ root })
const byTestid = id => map.elements.find(e => e.testid === id)
const callsOf = id => map.edges.filter(e => e.type === 'calls' && e.from === byTestid(id).id)
const sendsOf = id => map.edges.filter(e => e.type === 'sends' && e.from === byTestid(id).id)
const epId = (method, p) => map.endpoints.find(e => e.method === method && e.path === p)?.id

test('route constants are resolved to values (path constant, capture group constant, regex constant)', () => {
  const ids = map.endpoints.map(e => `${e.method} ${e.path}`).sort()
  assert.deepEqual(ids, ['* /v1/far', '* /v1/inject', '* /v1/ping', 'GET /v1/alias/list', 'GET /v1/inject/items', 'PUT /v1/inject/items/:id'])
})

test('handler passed by name: arg confidence, with the constant path resolved', () => {
  const edges = callsOf('fx-const')
  assert.equal(edges.length, 1)
  assert.equal(edges[0].to, epId('GET', '/v1/inject/items'))
  assert.equal(edges[0].confidence, 'arg')
  assert.equal(edges[0].literal, '/v1/inject/items')
})

test('template with a base-url constant resolves to the path; arrow handler calling a named function is arg', () => {
  assert.deepEqual(byTestid('fx-template').calls, ['/v1/ping'])
})

test('inline handler containing the call is direct', () => {
  assert.deepEqual(byTestid('fx-inline').calls, ['/v1/ping'])
  assert.equal(byTestid('fx-inline').confidence, 'direct')
})

test('handler received as a parameter is traced to the call site (arg, one level)', () => {
  const edges = callsOf('fx-param')
  assert.equal(edges.length, 1)
  assert.equal(edges[0].to, epId('PUT', '/v1/inject/items/:id'))
  assert.equal(edges[0].confidence, 'arg')
  assert.equal(edges[0].via, 'param-arg')
  assert.equal(byTestid('fx-param').handlerTrace, 'resolved')
})

test('addEventListener handler on the element variable is followed; message send becomes element -> message -> handler', () => {
  const sends = sendsOf('fx-listener')
  assert.equal(sends.length, 1)
  assert.equal(sends[0].to, 'msg:fx:save-topic')
  assert.equal(sends[0].confidence, 'arg')
  const msg = map.messages.find(m => m.id === 'msg:fx:save-topic')
  assert.equal(msg.handlers.length, 1)
  assert.equal(msg.handlers[0].fn, 'receiveMessage')
  assert.ok(map.edges.some(e => e.type === 'handled-by' && e.from === 'msg:fx:save-topic' && e.to.startsWith('overlay/resources/fake-actor.sys.mjs:')))
  assert.ok(map.messages.some(m => m.id === 'msg:fx:other' && m.handlers.length === 1))
})

test('custom event names connect element -> event -> listener', () => {
  const sends = sendsOf('fx-event')
  assert.equal(sends[0].to, 'event:egdesk:fx-event')
  assert.equal(map.messages.find(m => m.id === 'event:egdesk:fx-event').handlers[0].fn, null)
})

test('callee is depth 1 only and only for elements without a handler; handler to a function with no data stays unlinked', () => {
  const callee = callsOf('fx-callee')
  assert.ok(callee.length >= 1 && callee.every(e => e.confidence === 'callee' && e.via === 'callee'))
  // handler -> stepOne (arg) -> stepTwo (callee, depth 1) -> stepThree -> fetch: the third hop is not followed
  assert.equal(byTestid('fx-deep').linked, false)
  assert.equal(byTestid('fx-deep').handlerTrace, 'resolved')
  assert.equal(byTestid('fx-ui-only').linked, false)
})

test('store dependency injection: factory variable -> handler module (inject), one-hop service (inject-alias), no deeper', () => {
  const uses = (from, to) => map.edges.find(e => e.type === 'uses-store' && e.from === from && e.to === to)
  assert.equal(uses('helper/fake-inject-http.mjs', 'helper/fake-store.mjs').via, 'inject')
  assert.equal(uses('helper/fake-alias-http.mjs', 'helper/fake-store.mjs').via, 'inject-alias')
  assert.equal(uses('helper/fake-far-http.mjs', 'helper/fake-store.mjs'), undefined)
})

test('summary reports linked ratio by confidence and store links by kind', () => {
  const s = map.summary
  assert.equal(s.elementToEndpointEdges, map.edges.filter(e => e.type === 'calls').length)
  assert.equal(s.elementToEndpointEdgesByConfidence.direct + s.elementToEndpointEdgesByConfidence.arg + s.elementToEndpointEdgesByConfidence.callee, s.elementToEndpointEdges)
  assert.equal(s.elementsWithEndpointByConfidence.direct + s.elementsWithEndpointByConfidence.arg + s.elementsWithEndpointByConfidence.callee, s.elementsWithEndpoint)
  assert.ok(s.elementsWithEndpointRatioByConfidence.arg > 0)
  assert.equal(s.endpointsWithStoreByVia.inject, 4) // endpoints whose module got the store by injection
  assert.equal(s.endpointsWithStoreByVia['inject-alias'], 1)
  assert.ok(s.messagesWithHandler >= 2)
})

test('building blocks: constants, imports, values, injections are deterministic', () => {
  const consts = extractConsts(["const A = '/v1/x', B = `${A}/y`", 'function f() {', "  const local = '/v1/z'", '}'])
  assert.equal(consts.get('A')[0].value, '/v1/x')
  assert.equal(consts.get('B')[0].value, '${A}/y')
  assert.equal(consts.get('local')[0].indent, 2)
  const rx = extractConsts(['const ID = /^proc-[0-9a-f]+$/'])
  assert.equal(rx.get('ID')[0].kind, 'regex')
  assert.equal([...extractImportBindings("import { a, b as c } from './x.mjs'\nimport d from './y.mjs'")].map(([k, v]) => `${k}=${v}`).join(','), 'a=./x.mjs,c=./x.mjs')
  assert.equal(scanValue(['f(a, b)'], 0, 2).text, 'a')
  assert.equal(scanValue(["f({ x: 1, y: 2 }, 3)"], 0, 2).text, '{ x: 1, y: 2 }')
  assert.deepEqual(extractEndpoints('x.mjs', "const R = '/v1/r'\nif (url.pathname === R) return true"), [{ method: '*', path: '/v1/r', file: 'x.mjs', line: 2, handler: null }])
  const src = "import { openAStore } from './s.mjs'\nimport { mk } from './m.mjs'\nconst s = openAStore()\nconst h = mk({ store: s })\n"
  const resolve = (from, spec) => (spec === './s.mjs' ? 'helper/s.mjs' : spec === './m.mjs' ? 'helper/m.mjs' : null)
  assert.deepEqual(extractInjections('helper/b.mjs', src, resolve, new Set(['helper/s.mjs'])), [{ module: 'helper/m.mjs', store: 'helper/s.mjs', via: 'inject' }])
})

test('deterministic output', () => {
  assert.equal(JSON.stringify(buildScreenMap({ root })), JSON.stringify(map))
})
