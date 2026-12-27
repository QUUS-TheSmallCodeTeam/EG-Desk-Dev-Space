import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { openBoundOntologyStore, prepareOntologyProfileBinding } from './egdesk-ontology-http.mjs'
import { UPKEEP_QUEUE_FILE } from './egdesk-memory-upkeep.mjs'

// Memory upkeep, part 3 (flag EGDESK_MEMORY_UPKEEP): the real bridge process with the flag off and on. Its own profile, data folder, home and free ports, and stand-ins for the engines:
// nothing here reaches a running EG-Desk, a real engine or a model, and no window is ever connected.
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PAST = '2026-01-01T00:00:00.000Z'
const stub = (dir, name, body) => { const file = path.join(dir, name); writeFileSync(file, body); chmodSync(file, 0o755); return file }
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
async function until(fn, ms, what) {
  for (const start = Date.now(); ;) {
    const got = await fn()
    if (got) return got
    if (Date.now() - start > ms) assert.fail(`waited ${ms} ms for ${what()}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

function place(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-mu-bridge-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const at = Object.fromEntries(['bin', 'home', 'data', 'tmp', 'profile'].map(name => { const folder = path.join(dir, name); mkdirSync(folder, { mode: 0o700 }); return [name, folder] }))
  writeFileSync(path.join(at.profile, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  const binding = prepareOntologyProfileBinding({ profilePath: at.profile, dataDir: at.data })
  const withStore = use => { const store = openBoundOntologyStore({ binding, dataDir: at.data, openStore: openOntologyStore }); try { return use(store) } finally { store.close() } }
  const ids = withStore(store => {
    const { thingId } = store.applyFactNote({ newConcept: { label: '대한물산', body: '거래처' }, label: '메모', text: '대한물산은 부산에 있는 거래처예요', provenance: { confirmationId: 'seed', auto: true } })
    const note = (text, n, extra) => store.applyFactNote({ aboutConceptId: thingId, label: '메모', text, ...extra, provenance: { confirmationId: `n-${n}`, auto: true, turn: { conversationId: 'c-old', runId: `r-${n}`, answerId: `a-${n}` } } }).nodeId
    return { over: note('대한물산 할인은 1월 1일까지예요', 1, { expiresAt: PAST }), stays: note('대한물산 결제 조건은 30일이에요', 2) }
  })
  return { ...at, binding, withStore, ids, queueFile: path.join(at.data, 'settings', UPKEEP_QUEUE_FILE) }
}

async function bridge(t, at, flags) {
  const [port, appPort] = [await freePort(), await freePort()]
  const env = { PATH: '/usr/bin:/bin', HOME: at.home, TMPDIR: at.tmp, EGDESK_DATA_DIR: at.data, EGDESK_FIREFOX_PROFILE: at.profile, EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_CODEX_BIN: stub(at.bin, 'fake-codex', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-fake"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi\nexit 0\n'),
    EGDESK_CLAUDE_BIN: stub(at.bin, 'fake-claude', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; exit 0; fi\nexit 0\n'),
    EGDESK_SCREEN_RECORDER_BIN: stub(at.bin, 'fake-recorder', '#!/bin/bash\nexit 0\n'), ...flags }
  const child = spawn(process.execPath, [path.join(HERE, 'codex-bridge-server.mjs')], { cwd: path.join(HERE, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = '', ended = null
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  const exited = new Promise(resolve => child.once('exit', (code, signal) => { ended = { code, signal }; resolve(ended) }))
  t.after(async () => { if (!ended) { child.kill('SIGKILL'); await exited } })
  await until(() => ended || out.includes(`listening on http://127.0.0.1:${port}`), 20_000, () => `the bridge; ${err.slice(-400)}`)
  assert.equal(ended, null, err.slice(-600))
  const ask = async (route, options = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { ...options, headers: { 'x-egdesk-ontology-profile': at.binding.profileId, 'x-egdesk-ontology-token': at.binding.token, 'content-type': 'application/json', connection: 'close' } })
    return [res.status, await res.json()]
  }
  return { ask, stderr: () => err, async stop() { child.kill('SIGTERM'); await until(() => ended, 15_000, () => `the end; ${err.slice(-400)}`); return ended } }
}
const factsOf = graph => Object.fromEntries(graph.nodes.filter(node => node.type === 'fact').map(node => [node.id, node]))

test('the bridge with the flag off: no address, no file, and a memory past its time is as it was', { timeout: 60_000 }, async t => {
  const at = place(t), before = at.withStore(store => JSON.stringify(store.readGraph()))
  const w = await bridge(t, at, {})
  for (const route of ['/ontology/upkeep/notices', '/ontology/upkeep/history', '/ontology/upkeep/status']) assert.deepEqual(await w.ask(route), [404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' }], route)
  const [status, health] = await w.ask('/health')
  assert.equal(status, 200)
  assert.equal(health.ontology.ready, true, 'the memory itself is open')
  assert.doesNotMatch(JSON.stringify(health), /upkeep/i)
  const [, state] = await w.ask('/v1/state'), [, graph] = await w.ask('/ontology/graph')
  assert.ok(state.capabilities, 'the window reads what the bridge can do from here')
  assert.equal('memoryUpkeep' in state.capabilities, false)
  assert.equal('upkeep' in graph, false, 'the window is not told of it, so it asks for nothing')
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.doesNotMatch(w.stderr(), /upkeep/i)
  assert.equal(existsSync(at.queueFile), false)
  assert.equal(at.withStore(store => JSON.stringify(store.readGraph())), before)
})

test('the bridge with the flag on: a memory past its time is put away at startup with no window, can be brought back, and the bridge ends as before', { timeout: 60_000 }, async t => {
  const at = place(t), w = await bridge(t, at, { EGDESK_MEMORY_UPKEEP: 'on' })
  const history = await until(async () => { const [status, body] = await w.ask('/ontology/upkeep/history'); assert.equal(status, 200); return body.changes.length ? body : null }, 10_000, () => 'the first pass')
  assert.equal(history.changes.length, 1)
  assert.deepEqual(history.changes[0].items, [{ id: at.ids.over, reason: null, label: '대한물산 할인은 1월 1일까지예요', aboutLabel: '대한물산', currentStatus: 'expired', actionKind: 'restore_fact', canUndo: true }])
  assert.equal((await w.ask('/v1/state'))[1].capabilities.memoryUpkeep, true)
  assert.equal((await w.ask('/ontology/graph'))[1].upkeep, true)
  assert.deepEqual(await w.ask('/ontology/upkeep/notices'), [200, { status: 'ok', notices: [] }])
  const [, state] = await w.ask('/ontology/upkeep/status')
  assert.deepEqual([state.status, state.pending, state.failed, state.running], ['ok', 0, 0, false])
  assert.equal(existsSync(at.queueFile), false, 'nothing is left to do, so there is no list')
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  const facts = at.withStore(store => factsOf(store.readGraph()))
  assert.equal(facts[at.ids.over].status, 'expired')
  assert.match(facts[at.ids.over].value, /1월 1일까지/, 'the words stay')
  assert.equal('status' in facts[at.ids.stays], false)

  const again = await bridge(t, at, { EGDESK_MEMORY_UPKEEP: 'on' })
  const [restored, answer] = await again.ask('/ontology/upkeep/restore', { method: 'POST', body: JSON.stringify({ factId: at.ids.over }) })
  assert.equal(restored, 200, JSON.stringify(answer))
  const [, after] = await again.ask('/ontology/upkeep/history')
  assert.deepEqual(after.changes.map(row => [row.kind, row.items[0].currentStatus, row.items[0].canUndo]), [['memory_restore', 'active', false], ['expire_overdue', 'active', false]])
  assert.deepEqual(await again.stop(), { code: 0, signal: null })
  const back = at.withStore(store => factsOf(store.readGraph()))[at.ids.over]
  assert.notEqual(back.status, 'expired')
})
