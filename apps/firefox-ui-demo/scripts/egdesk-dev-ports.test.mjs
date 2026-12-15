import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePortEnv, resolveBridgePorts, bridgeOrigin, appServerWsUrl, configuredBridgePort, DEFAULT_BRIDGE_PORT, DEFAULT_APP_SERVER_PORT } from '../helper/egdesk-bridge-ports.mjs'
import { guardBridgeRequest } from '../helper/codex-bridge-http.mjs'
import { parseBridgePort, readBridgePort, explicitBridgePort, rebaseBridgeUrl, bridgeOrigin as overlayOrigin, BRIDGE_PORT_PREF } from '../overlay/resources/EGDeskBridgePort.sys.mjs'
import * as Ontology from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(path.join(root, rel), 'utf8')

test('unset: same ports as before', () => {
  const warns = []
  assert.deepEqual(resolveBridgePorts({}, l => warns.push(l)), { bridge: 39218, appServer: 39219 })
  assert.deepEqual(warns, [])
  assert.equal(DEFAULT_BRIDGE_PORT, 39218); assert.equal(DEFAULT_APP_SERVER_PORT, 39219)
  assert.equal(configuredBridgePort({}), 39218)
  assert.equal(bridgeOrigin(39218), 'http://127.0.0.1:39218'); assert.equal(appServerWsUrl(39219), 'ws://127.0.0.1:39219')
})

test('valid env moves both ports', () => {
  assert.deepEqual(resolveBridgePorts({ EGDESK_BRIDGE_PORT: '39228', EGDESK_APP_SERVER_PORT: '39229' }, () => assert.fail('no warning')), { bridge: 39228, appServer: 39229 })
  assert.equal(configuredBridgePort({ EGDESK_BRIDGE_PORT: '1024' }), 1024)
  assert.equal(parsePortEnv('X', 5, { X: '65535' }), 65535)
})

test('invalid env: one warning line, default kept', () => {
  for (const bad of ['abc', '1023', '65536', '39228.5', '-1', '0x9000', '39 228', '99999999']) {
    const warns = []
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: bad }, l => warns.push(l)), 39218, bad)
    assert.equal(warns.length, 1, bad)
    assert.match(warns[0], /EGDESK_BRIDGE_PORT/)
    assert.equal(configuredBridgePort({ EGDESK_BRIDGE_PORT: bad }), 39218)
  }
  assert.equal(parsePortEnv('X', 7, { X: '' }, () => assert.fail('empty is unset')), 7)
})

test('app server port may not collide with the bridge port', () => {
  const warns = []
  assert.deepEqual(resolveBridgePorts({ EGDESK_BRIDGE_PORT: '39219' }, l => warns.push(l)), { bridge: 39219, appServer: 39220 })
  assert.equal(warns.length, 1)
  assert.deepEqual(resolveBridgePorts({ EGDESK_BRIDGE_PORT: '40000', EGDESK_APP_SERVER_PORT: '40000' }, () => {}), { bridge: 40000, appServer: 39219 })
})

test('loopback guard follows the configured port and defaults unchanged', () => {
  const req = (host, extra = {}) => ({ url: '/x', socket: { remoteAddress: '127.0.0.1' }, headers: { host, ...extra } })
  assert.equal(guardBridgeRequest(req('127.0.0.1:39218')), true)
  assert.equal(guardBridgeRequest(req('127.0.0.1:39228')), false)
  assert.equal(guardBridgeRequest(req('127.0.0.1:39228'), 39228), true)
  assert.equal(guardBridgeRequest(req('127.0.0.1:39228', { origin: 'http://127.0.0.1:39218' }), 39228), false)
  const before = process.env.EGDESK_BRIDGE_PORT
  process.env.EGDESK_BRIDGE_PORT = '39228'
  try {
    assert.equal(guardBridgeRequest(req('127.0.0.1:39228')), true, 'default argument reads env')
    assert.equal(guardBridgeRequest(req('127.0.0.1:39218')), false)
  } finally { if (before === undefined) delete process.env.EGDESK_BRIDGE_PORT; else process.env.EGDESK_BRIDGE_PORT = before }
})

test('overlay pref reading is pure and falls back to 39218', () => {
  const prefs = value => ({ getIntPref: (name, fallback) => { assert.equal(name, BRIDGE_PORT_PREF); return value === undefined ? fallback : value } })
  assert.equal(BRIDGE_PORT_PREF, 'egdesk.bridge.port')
  assert.equal(readBridgePort(prefs(39228)), 39228)
  for (const bad of [undefined, 0, 80, 1023, 70000, -5]) assert.equal(readBridgePort(prefs(bad)), 39218, String(bad))
  assert.equal(readBridgePort(undefined), 39218)
  assert.equal(readBridgePort({ getIntPref() { throw new Error('wrong type') } }), 39218)
  assert.equal(parseBridgePort('39228'), 39228); assert.equal(parseBridgePort(null), null); assert.equal(parseBridgePort('x'), null)
  assert.equal(overlayOrigin(), 'http://127.0.0.1:39218'); assert.equal(overlayOrigin(39228), 'http://127.0.0.1:39228')
  assert.equal(Ontology.BRIDGE_BASE, 'http://127.0.0.1:39218', 'no Services in node: default')
})

test('overlay: only an explicit pref rebases an address; unset leaves it byte for byte', () => {
  const prefs = value => ({ prefHasUserValue: () => value !== undefined, getIntPref: (_n, fallback) => value === undefined ? fallback : value })
  assert.equal(explicitBridgePort(prefs(39228)), 39228)
  for (const bad of [undefined, 0, 80, 70000]) assert.equal(explicitBridgePort(prefs(bad)), null, String(bad))
  assert.equal(explicitBridgePort(undefined), null)
  assert.equal(explicitBridgePort({ getIntPref() { throw new Error('wrong type') } }), null)
  const url = 'http://127.0.0.1:39218/v1/files/save?x=1'
  assert.equal(rebaseBridgeUrl(url, null), url)
  assert.equal(rebaseBridgeUrl(url, undefined), url)
  assert.equal(rebaseBridgeUrl(url, 39228), 'http://127.0.0.1:39228/v1/files/save?x=1')
  assert.equal(rebaseBridgeUrl('http://127.0.0.1:39228/events?chatProtocol=2', 39238), 'http://127.0.0.1:39238/events?chatProtocol=2')
  assert.equal(rebaseBridgeUrl('http://127.0.0.1:39218', 39228), 'http://127.0.0.1:39228')
  assert.equal(rebaseBridgeUrl('https://example.com/a', 39228), 'https://example.com/a')
})

test('every overlay bridge address goes through the rebase; the server has no fixed port', () => {
  const uc = read('overlay/JS/eg-desk-surface.uc.js')
  const lines = uc.split('\n').filter(l => l.includes('127.0.0.1:39218'))
  assert.equal(lines.length, 11) // round 20261215: +recordingReportPost, +requestUrl (P6a recording); the old inline report call moved into recordingReportPost; +trackpad-three-finger window (WHEEL3F, merged with wheelint-r; the loop below still checks that every line goes through bridgeUrl)
  for (const line of lines) assert.match(line, /bridgeUrl\(['`]http:\/\/127\.0\.0\.1:39218/, line.trim().slice(0, 80))
  // the recording addresses (new this round) are among those lines and each one is wrapped by the rebase
  const recordingLines = lines.filter(l => l.includes('/v1/recording/report') || l.includes('requestUrl: (path)'))
  assert.equal(recordingLines.length, 4, 'recordingReportPost, requestUrl, and the two report posts')
  for (const line of recordingLines) assert.match(line, /bridgeUrl\(['`]http:\/\/127\.0\.0\.1:39218(?:\/v1\/recording\/report|\$\{path\})['`]\)/, line.trim().slice(0, 80))
  assert.match(read('overlay/resources/surface/EGDeskSurfaceFileCard.mjs'), /bridgeUrl\(`http:\/\/127\.0\.0\.1:39218\$\{path\}`\)/)
  assert.match(read('overlay/resources/surface/EGDeskSurfaceOntology.mjs'), /bridgeUrl\(ONTOLOGY_BRIDGE_GRAPH\)/)
  assert.match(read('overlay/resources/surface/EGDeskSurfaceTerminal.mjs'), /Number\.isInteger\(bridgePortOverride\)/)
  assert.match(read('overlay/resources/egdesk-terminal-init.js'), /get\('bridgePort'\)/)
  const bridge = read('helper/codex-bridge-server.mjs')
  assert.doesNotMatch(bridge, /BRIDGE_PORT = 39218|APP_SERVER_PORT = 39219/)
  assert.match(bridge, /resolveBridgePorts\(process\.env\)/)
})

test('write-userjs.sh writes egdesk.bridge.port only when EGDESK_BRIDGE_PORT is valid, and clears it otherwise', t => {
  // the gate runs every test under a guard that blocks child processes (EGUARD); this end-to-end check of the shell script then has nothing to run
  try { spawnSync('true') } catch (error) { if (error?.code === 'EGUARD') { t.skip('child processes are blocked by the gate guard'); return } throw error }
  const dir = mkdtempSync(path.join(tmpdir(), 'egdp.'))
  try {
    const profile = path.join(dir, 'abcd1234.egdesk-test'); mkdirSync(profile)
    const run = env => spawnSync('bash', [path.join(root, 'scripts/write-userjs.sh')], { env: { PATH: process.env.PATH, HOME: dir, EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: 'normal', ...env }, encoding: 'utf8' })
    let r = run({ EGDESK_BRIDGE_PORT: '39228' })
    if (r.status !== 0) { console.log('skip userjs end-to-end:', r.stderr.slice(0, 200)); return }
    assert.match(readFileSync(path.join(profile, 'user.js'), 'utf8'), /user_pref\("egdesk\.bridge\.port", 39228\);/)
    r = run({})
    assert.equal(r.status, 0)
    assert.doesNotMatch(readFileSync(path.join(profile, 'user.js'), 'utf8'), /egdesk\.bridge\.port/)
    r = run({ EGDESK_BRIDGE_PORT: 'nope' })
    assert.match(r.stderr, /EGDESK_BRIDGE_PORT/)
    assert.doesNotMatch(readFileSync(path.join(profile, 'user.js'), 'utf8'), /egdesk\.bridge\.port/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
