// Exercises the interactive transport without starting Firefox or a bridge.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { serveQaDesk } from './egdesk-t3-qa-desk.mjs'
import { privateDeskEnv } from './egdesk-real-firefox-bridge.support.mjs'

const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex')
const port = 49876

function fixture() {
  const input = new PassThrough()
  const output = new PassThrough()
  const events = new EventEmitter()
  const replies = []
  output.on('data', bytes => replies.push(JSON.parse(bytes)))
  const stats = { closes: 0, shots: 0 }
  const stack = {
    profileId: 'test-profile', bridgePort: port, dataDir: 'private-data',
    bridge: {
      child: new EventEmitter(), baseUrl: 'http://127.0.0.1:' + port, pid: 10,
      appServerPort: port + 1,
      health: { ok: true, port, process: { pid: 10 }, deskTools: true,
        ontology: { ready: true, profileId: 'test-profile', token: 'never-echo' } },
    },
    firefox: {
      proc: new EventEmitter(), pid: 11, profile: 'private-profile',
      callChrome: async () => ({ count: 1, cards: [{ id: 'test-widget' }] }),
      send: async (name, args) => {
        assert.equal(name, 'WebDriver:TakeScreenshot')
        assert.deepEqual(args, { full: false, hash: false })
        stats.shots++
        return { value: png.toString('base64') }
      },
    },
    bootState: { bridgePortPref: port, hasCanvasLayer: true, hasDeskTools: true, sseReady: { sourceReady: true } },
    modulesCheck: { explicitPort: port, initialBrowserFocus: false, remainingCards: 0 },
    teardown: async () => { stats.closes++ },
  }
  const run = options => serveQaDesk({ input, output, events, boot: async () => stack, timeoutMs: 1000, ...options })
  return { input, output, events, replies, stats, stack, run }
}

test('the interactive child environment uses an isolated home and no caller keys or service settings', () => {
  const env = privateDeskEnv('temporary-home')
  assert.equal(env.HOME, 'temporary-home')
  assert.equal(env.TMPDIR, env.HOME)
  assert.ok(!Object.keys(env).some(key => /KEY|SECRET|TOKEN|PASS|CREDENTIAL|^EGDESK_|CODEX|CLAUDE|GEMINI/.test(key)))
})

test('requests stay ordered, never accept output paths, and return only private PNG paths', async t => {
  const { input, replies, stats, run } = fixture()
  const done = run()
  input.end('bad\n{"action":"capture","path":"outside"}\n{"action":"inspect"}\n{"action":"capture"}\n{"action":"capture"}\n{"action":"shutdown"}\n')
  assert.equal(await done, 0)
  const [ready, bad, extra, state, shot, next, shutdown] = replies
  assert.equal(ready.event, 'ready')
  assert.equal(ready.bridgePort, port)
  assert.equal(ready.profile, 'private-profile')
  assert.equal(ready.dataDir, 'private-data')
  assert.equal(bad.error, 'invalid_request')
  assert.equal(extra.error, 'invalid_request')
  assert.equal(state.cards[0].id, 'test-widget')
  assert.equal(shot.event, 'capture')
  const dir = path.dirname(shot.path)
  assert.equal(path.dirname(dir), fs.realpathSync.native(os.tmpdir()))
  assert.match(path.basename(dir), /^egdesk-t3-captures-/)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.equal(shot.filename, path.basename(shot.path))
  assert.equal(path.dirname(next.path), dir)
  assert.notEqual(shot.path, next.path)
  assert.deepEqual(fs.readFileSync(shot.path), png)
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(shot.path).mode & 0o777, 0o600)
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  }
  assert.equal(JSON.stringify(replies).includes(png.toString('base64')), false)
  assert.equal(JSON.stringify(replies).includes('never-echo'), false)
  assert.deepEqual(shutdown, { ok: true, event: 'shutdown', reason: 'request' })
  assert.deepEqual(stats, { closes: 1, shots: 2 })
})

test('지도는 실제 열려 있는 공개 개념만 검사하고 다른 화면이나 검색 입력은 저장하지 않는다', async () => {
  for (const mode of ['verified', 'missing', 'changed', 'search', 'reload']) {
    const { input, replies, stats, stack, run } = fixture()
    const view = { subjectId: 'egdesk.card', relatedId: 'source.ref', relations: [{ source: 'egdesk.card', target: 'source.ref', relation: 'binds' }] }
    const card = {
      id: 'map', innerText: 'not part of the report',
      matches: q => q === '.egd-ontology-card',
      _ontologyProductFocus: () => mode === 'missing' ? null : view,
      _ontologyReloading: mode === 'reload',
      querySelector: () => ({ dataset: { selectedNodeId: mode === 'changed' ? 'another' : view.subjectId, searchActive: String(mode === 'search') } }),
      getBoundingClientRect: () => ({ x: 1, y: 2, width: 720, height: 460 }),
    }
    stack.firefox.callChrome = async (fn, bridgePort) => runInNewContext('(' + fn + ')(bridgePort)', {
      bridgePort, requestAnimationFrame: f => f(),
      Services: { prefs: { getIntPref: () => port } },
      document: { documentURI: 'chrome://browser/content/browser.xhtml', getElementById: () => ({ querySelectorAll: () => [card] }) },
      window: {
        __egdesk: { browserAgentTools: { rootSseReady: () => ({ sourceReady: true }) }, state: { surface: {}, zoom: 1 } },
        gBrowser: { browsers: [{ currentURI: { spec: 'about:blank' } }] },
      },
    })
    const done = run()
    input.end(mode === 'verified' ? '{"action":"inspect"}\n' : '{"action":"capture"}\n')
    assert.equal(await done, 0)
    if (mode === 'verified') {
      assert.deepEqual(replies[1].cards[0].ontology, view)
      assert.doesNotMatch(JSON.stringify(replies), /not part of the report/)
    } else assert.equal(replies[1].error, 'desk_unavailable', mode)
    assert.equal(stats.shots, 0)
  }
})

test('unexpected browser content blocks capture before Marionette receives a screenshot command', async () => {
  const { input, replies, stats, stack, run } = fixture()
  stack.firefox.callChrome = async (fn, bridgePort) => runInNewContext('(' + fn + ')(bridgePort)', {
    bridgePort, requestAnimationFrame: f => f(),
    Services: { prefs: { getIntPref: () => port } },
    document: { documentURI: 'chrome://browser/content/browser.xhtml', getElementById: () => ({ querySelectorAll: () => [] }) },
    window: {
      __egdesk: { browserAgentTools: { rootSseReady: () => ({ sourceReady: true }) }, state: { surface: {} } },
      gBrowser: { browsers: [{ currentURI: { spec: 'file:///not-a-fixture' } }] },
    },
  })
  const done = run()
  input.end('{"action":"capture"}\n')
  assert.equal(await done, 0)
  assert.deepEqual(replies[1], { ok: false, event: 'capture', error: 'desk_unavailable' })
  assert.equal(replies[2].reason, 'eof')
  assert.equal(stats.shots, 0)
})

for (const reason of ['eof', 'signal', 'timeout', 'child_exit']) {
  test(reason + ' tears down the isolated stack once and releases signal handlers', async () => {
    const { input, events, replies, stats, stack, run } = fixture()
    const done = run({ timeoutMs: reason === 'timeout' ? 25 : 1000 })
    await new Promise(resolve => setImmediate(resolve))
    if (reason === 'eof') input.end()
    if (reason === 'signal') events.emit('SIGTERM')
    if (reason === 'child_exit') stack.bridge.child.emit('exit')
    assert.equal(await done, ['timeout', 'child_exit'].includes(reason) ? 1 : 0)
    assert.equal(replies.at(-1).reason, reason)
    assert.equal(stats.closes, 1)
    assert.deepEqual(events.eventNames(), [])
  })
}

test('a stalled inspection cannot hold the desk beyond its deadline', async () => {
  const { input, stats, stack, run, replies } = fixture()
  stack.firefox.callChrome = () => new Promise(() => {})
  const done = run({ timeoutMs: 25 })
  input.write('{"action":"capture"}\n')
  assert.equal(await done, 1)
  assert.equal(replies.at(-1).reason, 'timeout')
  assert.deepEqual(stats, { closes: 1, shots: 0 })
})

test('closing stdin while a screenshot is pending cancels it and tears down once', async () => {
  const { input, stats, stack, run, replies } = fixture()
  const started = Promise.withResolvers()
  stack.firefox.send = () => {
    started.resolve()
    return new Promise(() => {})
  }
  const done = run()
  input.write('{"action":"capture"}\n')
  await started.promise
  input.end()
  assert.equal(await done, 0)
  assert.equal(replies.at(-1).reason, 'eof')
  assert.equal(stats.closes, 1)
  assert.equal(replies.length, 2)
})

test('an interrupted boot never advertises a ready desk or prints a child error', async () => {
  const { events, run, replies } = fixture()
  const boot = ({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('never-echo')), { once: true })
  })
  const done = run({ boot })
  events.emit('SIGHUP')
  assert.equal(await done, 0)
  assert.deepEqual(replies, [{ ok: true, event: 'shutdown', reason: 'signal' }])
  assert.deepEqual(events.eventNames(), [])
})

test('the bridge and profile must both belong to the new desk before ready is announced', async () => {
  const { stack, run, replies, stats } = fixture()
  stack.bridge.health.process.pid++
  assert.equal(await run(), 1)
  assert.deepEqual(replies, [{ ok: false, event: 'shutdown', reason: 'desk_error' }])
  assert.equal(stats.closes, 1)
})

test('a mismatched profile never becomes ready and teardown failures are visible without child logs', async () => {
  const { stack, run, replies } = fixture()
  stack.bridge.health.ontology.profileId = 'different'
  stack.teardown = async () => { throw new Error('never-echo') }
  assert.equal(await run(), 1)
  assert.deepEqual(replies, [{ ok: false, event: 'shutdown', reason: 'cleanup_error' }])
})
