// EGDESK_BROWSER_BACKGROUND_LIVE (default off), the bridge's half: which sign-ins the task graph still waits on (GET /v1/workflow/browser-awaits), and the
// switch the screen reads. The bridge processes here have their own home, data folder and free loopback ports, and stand-ins for the engines: nothing reaches
// a running EG-Desk, a real engine or the network, and no window is opened.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardBridgeRequest } from './codex-bridge-http.mjs'
import * as awaitRouter from './egdesk-await-router.mjs'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { openTaskGraph } from './egdesk-task-graph.mjs'
import { openTaskStore } from './egdesk-task-store.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'

const { MAX_OPEN_BROWSER_AWAITS, createAwaitGateRouter, describeOpenBrowserAwaits, matchesBrowserAwaitTarget } = awaitRouter
const HERE = path.dirname(fileURLToPath(import.meta.url))
const FLAG = 'EGDESK_BROWSER_BACKGROUND_LIVE'
const ROUTE = '/v1/workflow/browser-awaits'
const OWNER = 'egdesk-local'
const LOGIN = 'https://login.example'
const NOT_ON = [undefined, '', 'off', '0', 'false', '1', 'true', 'ON', ' on', 'on ']
const bridgeText = readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')

const oauth = (gateId, extra = {}) => ({ gateId, kind: 'oauth', origin: LOGIN, pathPrefix: '/callback', ...extra })
const openGate = (gate, extra = {}) => ({ graphId: 'graph-1', taskId: 'task-1', gate, ...extra })
const row = (gateId, extra = {}) => ({ graphId: 'graph-1', taskId: 'task-1', gateId, origin: LOGIN, pathPrefix: '/callback', cardId: null, expiresAt: null, ...extra })
const spec = (suffix, tasks) => ({ graphId: `graph-${suffix}`, requestId: `request-${suffix}`, runId: `run-${suffix}`, parentTaskId: null, requestedBy: 'local-user',
  tasks: tasks.map(([taskId, gates]) => ({ taskId, ownerId: 'agent-a', sourceRef: `source-${taskId}`, dependsOn: [], approvalRequired: false, gates })) })
const scopeOf = ({ tasks, ...scope }) => scope
async function until(fn, ms, what) {
  for (const start = Date.now(); ;) {
    const got = await fn()
    if (got) return got
    if (Date.now() - start > ms) assert.fail(`waited ${ms} ms for ${what()}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
const openGraph = (store = null) => openTaskGraph({ store, maxConcurrency: 4, execute() {}, interrupt() {}, requestApproval() {}, verifyReceipt: () => true })

// ---- describeOpenBrowserAwaits ----
test('only sign-ins still waited on are listed, each with the same seven fields and nothing else', () => {
  const awaits = describeOpenBrowserAwaits([
    openGate({ gateId: 'g-user', kind: 'userAction', label: '사내 지침: 결재 뒤 계속' }),
    openGate(oauth('g-card', { cardId: 'card-1', expiresAt: '2027-01-05T09:00:00.000Z', label: '사내 지침', clientSecret: 'kept-out' }), { instructions: '사내 지침' }),
    openGate({ gateId: 'g-file', kind: 'file', root: 'root-1', relativeGlob: 'out/*.pdf' }),
    openGate(oauth('g-late', { cardId: 'card-2' }), { expired: true }),
    openGate({ gateId: 'g-exit', kind: 'terminalExit', sessionId: 'term-1' }),
    openGate(oauth('g-any', { timeoutMs: 60_000 })),
  ])
  assert.deepEqual(awaits, [row('g-card', { cardId: 'card-1', expiresAt: '2027-01-05T09:00:00.000Z' }), row('g-any')])
  for (const entry of awaits) assert.deepEqual(Object.keys(entry), ['graphId', 'taskId', 'gateId', 'origin', 'pathPrefix', 'cardId', 'expiresAt'])
  assert.doesNotMatch(JSON.stringify(awaits), /지침|kept-out|timeoutMs/)
})

test('an address that carries a query, a sign-in name or a token never gets out', () => {
  const token = `ghp_${'a1B2'.repeat(9)}`
  const awaits = describeOpenBrowserAwaits([
    openGate(oauth('g-query', { pathPrefix: '/callback?code=private' })),
    openGate(oauth('g-hash', { pathPrefix: '/callback#private' })),
    openGate(oauth('g-dots', { pathPrefix: '/a/../callback' })),
    openGate(oauth('g-user', { origin: LOGIN.replace('//', '//person:private@') })),
    openGate(oauth('g-path', { origin: 'https://login.example/private' })),
    openGate(oauth('g-scheme', { origin: 'file:///private' })),
    openGate(oauth('g-token', { pathPrefix: `/callback/${token}` })),
  ])
  assert.deepEqual(awaits.map(entry => entry.gateId), ['g-token'], 'the router opens none of the others either')
  assert.equal(awaits[0].pathPrefix, '/callback/[key]')
  assert.doesNotMatch(JSON.stringify(awaits), /private|ghp_/)
})

test('a secret written in percent code inside an address is masked with the part it stands in, and an ordinary address stays as it was', () => {
  const shown = pathPrefix => describeOpenBrowserAwaits([openGate(oauth('g', { pathPrefix }))]).map(entry => entry.pathPrefix)
  const jwt = `eyJ${['a1B2', 'c3D4', 'e5F6'].map(part => part.repeat(4)).join('.')}`, mail = 'alice%40corp.example'
  for (const part of [`Bearer%20${jwt}`, `bearer%20${jwt}`, mail, 'alice%2540corp.example', 'token%3Dsupersecret123', 'token%3dsupersecret123', '%74oken%3Dsupersecret123', `%65${jwt.slice(1)}`, `oauth%2F${mail}`,
    encodeURIComponent('비밀번호=abcd1234'), `${mail}%ZZ`, `%FF%20${mail}`, `%${mail}`]) {
    assert.deepEqual(shown(`/cb/${part}`), ['/cb/[token]'], part)
    assert.deepEqual(shown(`/cb/${part}/%EC%BD%9C%EB%B0%B1/done`), ['/cb/[token]/%EC%BD%9C%EB%B0%B1/done'], 'the rest of the address still tells where it is')
  }
  assert.deepEqual(shown(`/${mail}/${jwt}/token%3Dsupersecret123`), ['/[token]/[token]/[token]'])
  assert.deepEqual(shown(`/cb/%${'25'.repeat(9)}41`), ['/cb/[token]'], 'what is still in code after a few turns is not told')
  for (const path of ['/callback', '/%EC%BD%9C%EB%B0%B1/done', '/oauth%2Fcallback', '/a%20b/100%25', '/cb/%ZZ', '/cb/100%', '/cb/%FF%FE', '/basic%20information/token%20list']) assert.deepEqual(shown(path), [path])
  const start = performance.now()
  shown(`/cb/%${'25'.repeat(250)}40`)
  assert.ok(performance.now() - start < 1000)
})

test('a gate that names a card in a way the router never matches is left out, not widened to every card', () => {
  for (const cardId of ['', 7, {}, ['card-1']]) assert.deepEqual(describeOpenBrowserAwaits([openGate(oauth('g', { cardId }))]), [], JSON.stringify(cardId))
})

test('at most 64 sign-ins are listed, in the order they were asked for, and other waits do not use up the places', () => {
  assert.equal(MAX_OPEN_BROWSER_AWAITS, 64)
  const gates = Array.from({ length: 80 }, (_, n) => [openGate({ gateId: `u-${n}`, kind: 'userAction' }), openGate(oauth(`g-${n}`))]).flat()
  assert.deepEqual(describeOpenBrowserAwaits(gates).map(entry => entry.gateId), Array.from({ length: 64 }, (_, n) => `g-${n}`))
})

test('what is not a list, and broken rows, give an empty answer and never throw; the list it was given stays as it was', () => {
  for (const value of [undefined, null, {}, 'gates', 3]) assert.deepEqual(describeOpenBrowserAwaits(value), [])
  assert.deepEqual(describeOpenBrowserAwaits([null, 3, {}, { gate: null }, openGate(oauth('')), { taskId: 't', gate: oauth('g') }, { graphId: 'g', gate: oauth('g') }]), [])
  const gates = [openGate(oauth('g', { cardId: 'card-1', expiresAt: 'soon' }))], before = structuredClone(gates)
  const first = describeOpenBrowserAwaits(gates)
  assert.deepEqual(first, [row('g', { cardId: 'card-1' })], 'a time that is not one is unknown')
  first[0].cardId = 'changed'
  assert.deepEqual(gates, before)
})

// ---- matchesBrowserAwaitTarget ----
test('a Browser card is waited on by its own name first, then by the card that opened it, then by its site', () => {
  const awaits = [row('g-site'), row('g-opener', { cardId: 'card-main' }), row('g-own', { cardId: 'card-popup' }), row('g-other', { origin: 'https://other.example' })]
  const kinds = candidate => { const found = matchesBrowserAwaitTarget(awaits, candidate); return [found.matched, found.matchKind, found.awaits.map(entry => entry.gateId)] }
  assert.deepEqual(kinds({ cardId: 'card-popup', openerCardId: 'card-main', origin: LOGIN }), [true, 'card', ['g-own']])
  assert.deepEqual(kinds({ cardId: 'card-new', openerCardId: 'card-main', origin: LOGIN }), [true, 'opener', ['g-opener']])
  assert.deepEqual(kinds({ cardId: 'card-new', openerCardId: null, origin: LOGIN }), [true, 'origin', ['g-site']])
  assert.deepEqual(kinds({ origin: 'https://other.example' }), [true, 'origin', ['g-other']])
})

test('a gate as the graph keeps it, with no card written down at all, is waited on by its site too', () => {
  const { cardId, ...open } = row('g-open')
  assert.equal(Object.hasOwn(open, 'cardId'), false)
  const candidate = { cardId: 'card-new', openerCardId: 'card-main', origin: LOGIN }
  for (const awaits of [[open], [{ ...open, cardId: undefined }], [row('g-open')]]) assert.deepEqual(matchesBrowserAwaitTarget(awaits, candidate), { matched: true, matchKind: 'origin', awaits })
  assert.equal(matchesBrowserAwaitTarget([open, row('g-own', { cardId: 'card-new' })], candidate).matchKind, 'card', 'a wait that names the card still comes first')
  for (const wrong of ['', 0, false, 'card-1']) assert.equal(matchesBrowserAwaitTarget([{ ...open, cardId: wrong }], candidate).matched, false, JSON.stringify(wrong))
  assert.equal(matchesBrowserAwaitTarget([open], { ...candidate, origin: 'https://other.example' }).matched, false)
})

test('a card nothing waits on is not matched: another card on the same site, a look-alike site, or nothing to go by', () => {
  const none = { matched: false, matchKind: null, awaits: [] }
  const named = [row('g', { cardId: 'card-1' })]
  assert.deepEqual(matchesBrowserAwaitTarget(named, { cardId: 'card-2', openerCardId: 'card-3', origin: LOGIN }), none, 'the wait names another card')
  for (const origin of ['https://login.example.evil', 'http://login.example', 'https://login.example:8443', 'https://login.example/', undefined, null, '']) {
    assert.deepEqual(matchesBrowserAwaitTarget([row('g')], { cardId: 'card-2', origin }), none, String(origin))
  }
  for (const candidate of [undefined, null, {}, { cardId: '', openerCardId: '', origin: '' }, 'card-1']) assert.deepEqual(matchesBrowserAwaitTarget([row('g'), ...named], candidate), none)
  for (const awaits of [undefined, null, {}, [], [null, 3, {}]]) assert.deepEqual(matchesBrowserAwaitTarget(awaits, { cardId: 'card-1', origin: LOGIN }), none)
})

// ---- the router beside them ----
test('reading the list opens nothing, and the sign-in and popup rules of the router are as before', async t => {
  const graph = await openGraph()
  const bus = createWorkflowEventBus()
  const router = createAwaitGateRouter({ graph, bus, owner: OWNER })
  t.after(() => { router.close(); graph.close?.() })
  const list = () => describeOpenBrowserAwaits(graph.openGates()).map(entry => entry.gateId)
  const publish = async (topic, payload) => { bus.publish({ topic, owner: OWNER, payload }); await bus.flush(); await router.drain() }
  await graph.submitGraph(spec('live', [['task-own', [oauth('g-own', { cardId: 'card-1' })]], ['task-popup', [oauth('g-popup', { cardId: 'card-2', pathPrefix: '/done' })]],
    ['task-hand', [{ gateId: 'g-hand', kind: 'userAction' }]]]))
  assert.deepEqual(list(), ['g-own', 'g-popup'])
  assert.deepEqual(list(), ['g-own', 'g-popup'], 'asking twice changes nothing')
  assert.equal(graph.openGates().length, 3)

  await publish('browser.navigated', { cardId: 'card-1', origin: LOGIN, path: '/callback' })
  await publish('browser.oauthCompleted', { cardId: 'card-9', origin: LOGIN, path: '/callback' })
  assert.deepEqual(list(), ['g-own', 'g-popup'], 'a page change and another card finish no sign-in')
  await publish('browser.oauthCompleted', { cardId: 'card-1', origin: LOGIN, path: '/callback' })
  assert.deepEqual(list(), ['g-popup'], 'a finished sign-in leaves the list')

  await publish('browser.popupClosed', { cardId: 'card-popup', openerCardId: 'card-2', origin: LOGIN, path: '/signed', closedBy: 'page' })
  assert.deepEqual(list(), ['g-popup'], 'the close alone finishes nothing')
  await publish('browser.loaded', { cardId: 'card-2', origin: LOGIN, path: '/home' })
  assert.deepEqual(list(), [], 'the opener card moving on afterwards does')
  assert.deepEqual(graph.openGates().map(open => open.gate.gateId), ['g-hand'])
})

test('a cancelled graph and a wait whose time ran out leave the list', async t => {
  const graph = await openGraph()
  t.after(() => graph.close?.())
  const stopped = spec('stopped', [['task-a', [oauth('g-stopped')]]]), timed = spec('timed', [['task-b', [oauth('g-timed', { timeoutMs: 30 })]]])
  await graph.submitGraph(stopped)
  await graph.submitGraph(timed)
  assert.deepEqual(describeOpenBrowserAwaits(graph.openGates()).map(entry => [entry.gateId, entry.expiresAt]), [['g-stopped', null], ['g-timed', null]])
  await graph.cancelGraph(scopeOf(stopped))
  await graph.activateGraph(scopeOf(timed))
  await until(() => graph.openGates().every(open => open.expired === true), 5000, () => 'the wait to run out')
  assert.equal(graph.openGates().length, 1, 'it can still be continued by hand')
  assert.deepEqual(describeOpenBrowserAwaits(graph.openGates()), [])
})

// ---- the switch ----
test('the screen is told of it only for exactly "on", and every read of the switch in the bridge is that same check', () => {
  const lines = bridgeText.split('\n').map(line => line.trim()).filter(line => line.includes('{ browserBackgroundLive: true }'))
  assert.deepEqual(lines, [`...(process.env.${FLAG} === 'on' ? { browserBackgroundLive: true } : {}),`])
  const listed = env => new Function('process', `return { ${lines[0].replace(/,$/, '')} }`)({ env })
  for (const value of NOT_ON) assert.deepEqual(Object.keys(listed(value === undefined ? {} : { [FLAG]: value })), [], String(value))
  assert.deepEqual(listed({ [FLAG]: 'on' }), { browserBackgroundLive: true })
  const reads = [...bridgeText.matchAll(new RegExp(`process\\.env\\.${FLAG}.{0,9}`, 'g'))].map(match => match[0])
  assert.deepEqual(reads, Array(2).fill(`process.env.${FLAG} === 'on'`), 'the capability and the address')
  assert.deepEqual(bridgeText.split('\n').filter(line => line.includes(ROUTE)).map(line => line.trim()), [`if (process.env.${FLAG} === 'on' && route === '${ROUTE}') {`], 'the switch is asked before the address')
})

test('the switch is written down once among what the real-engine check does not reproduce', () => {
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(flag => flag === FLAG).length, 1)
  assert.equal(BRIDGE_COMPOSITION.flags.includes(FLAG), false)
})

// ---- the real bridge process ----
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
function place(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-bgl-bridge-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return Object.fromEntries(['bin', 'home', 'data', 'tmp'].map(name => { const folder = path.join(dir, name); mkdirSync(folder, { mode: 0o700 }); return [name, folder] }))
}
async function seed(at, graphs) {
  const store = openWorkflowStore({ directory: path.join(at.data, 'workflow-store') })
  const graph = await openGraph(await openTaskStore({ store, legacyDirectory: path.join(at.data, 'task-graph') }))
  for (const value of graphs) await graph.submitGraph(value)
  graph.close?.(); await graph.drain?.(); store.close()
}
async function bridge(t, at, value) {
  const [port, appPort] = [await freePort(), await freePort()]
  const stub = (name, body) => { const file = path.join(at.bin, name); writeFileSync(file, body); chmodSync(file, 0o755); return file }
  const env = { PATH: '/usr/bin:/bin', HOME: at.home, TMPDIR: at.tmp, EGDESK_DATA_DIR: at.data, EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(appPort), EGDESK_FIREFOX_BIN: '/nonexistent',
    EGDESK_CODEX_BIN: stub('fake-codex', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-fake"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi\nexit 0\n'),
    EGDESK_CLAUDE_BIN: stub('fake-claude', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; exit 0; fi\nexit 0\n'),
    EGDESK_SCREEN_RECORDER_BIN: stub('fake-recorder', '#!/bin/bash\nexit 0\n'), ...(value === undefined ? {} : { [FLAG]: value }) }
  const child = spawn(process.execPath, [path.join(HERE, 'codex-bridge-server.mjs')], { cwd: path.join(HERE, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = '', ended = null
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  const exited = new Promise(resolve => child.once('exit', (code, signal) => { ended = { code, signal }; resolve(ended) }))
  t.after(async () => { if (!ended) { child.kill('SIGTERM'); await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10_000).unref())]) } if (!ended) { child.kill('SIGKILL'); await exited } })
  await until(() => ended || out.includes(`listening on http://127.0.0.1:${port}`), 30_000, () => `the bridge; ${err.slice(-400)}`)
  assert.equal(ended, null, err.slice(-600))
  return (method, route, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers: { connection: 'close', ...headers } }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, allow: res.headers.allow, body: text ? JSON.parse(text) : null }))
    })
    req.once('error', reject)
    req.end()
  })
}

test('switch off or anything but "on": the bridge says nothing of it and the address does not exist', { timeout: 120_000 }, async t => {
  for (const value of [undefined, '1', 'ON']) {
    const at = place(t)
    await seed(at, [spec('seeded', [['task-a', [oauth('g-card', { cardId: 'card-1' })]]])])
    const ask = await bridge(t, at, value)
    const state = await ask('GET', '/v1/state')
    assert.equal(state.status, 200)
    assert.equal(Object.hasOwn(state.body.capabilities, 'browserBackgroundLive'), false, String(value))
    const missing = await ask('GET', '/v1/workflow/no-such-address')
    assert.deepEqual([missing.status, missing.body], [404, { error: 'Not found' }])
    for (const [method, route] of [['GET', ROUTE], ['POST', ROUTE], ['GET', `${ROUTE}?card=1`]]) assert.deepEqual(await ask(method, route), missing, `${value} ${method} ${route}`)
  }
})

test('switch on: the sign-ins waited on are read back, only from this computer and only by a plain GET', { timeout: 120_000 }, async t => {
  const at = place(t)
  await seed(at, [spec('seeded', [['task-a', [oauth('g-card', { cardId: 'card-1' }), { gateId: 'g-hand', kind: 'userAction', label: '사내 지침' }]], ['task-b', [oauth('g-any', { pathPrefix: '/done' })]]])])
  const ask = await bridge(t, at, 'on')
  assert.equal((await ask('GET', '/v1/state')).body.capabilities.browserBackgroundLive, true)
  const expected = { status: 200, allow: undefined, body: { ok: true, awaits: [
    { ...row('g-card', { cardId: 'card-1' }), graphId: 'graph-seeded', taskId: 'task-a' }, { ...row('g-any', { pathPrefix: '/done' }), graphId: 'graph-seeded', taskId: 'task-b' }] } }
  assert.deepEqual(await ask('GET', ROUTE), expected)
  assert.deepEqual(await ask('GET', ROUTE), expected, 'asking twice changes nothing')

  for (const headers of [{ origin: 'https://evil.example' }, { host: 'evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.deepEqual((await ask('GET', ROUTE, headers)), { status: 403, allow: undefined, body: { error: 'Loopback origin required' } }, JSON.stringify(headers))
  }
  assert.equal(guardBridgeRequest({ url: ROUTE, headers: { host: '127.0.0.1:39999' }, socket: { remoteAddress: '192.0.2.7' } }, 39999), false, 'another computer')
  for (const method of ['POST', 'PUT', 'DELETE']) assert.deepEqual(await ask(method, ROUTE), { status: 405, allow: 'GET', body: { code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' } }, method)
  assert.deepEqual(await ask('GET', `${ROUTE}?card=card-1`), { status: 400, allow: undefined, body: { code: 'INVALID_BROWSER_AWAITS_QUERY', error: 'This address takes no query' } })
  assert.equal((await ask('GET', `${ROUTE}/more`)).status, 404)
})

test('switch on, but the place tasks are kept in cannot be opened: the bridge says so instead of "nothing is waited on"', { timeout: 60_000 }, async t => {
  const at = place(t)
  writeFileSync(path.join(at.data, 'workflow-store'), 'not a folder')
  const ask = await bridge(t, at, 'on')
  assert.deepEqual(await ask('GET', ROUTE), { status: 503, allow: undefined, body: { code: 'TASK_STORAGE_UNAVAILABLE', error: 'Local task storage is unavailable' } })
})
