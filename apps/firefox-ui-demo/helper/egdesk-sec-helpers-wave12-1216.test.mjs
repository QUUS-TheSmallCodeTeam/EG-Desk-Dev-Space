// 임시 이름(승인 대기): Round 20261216 Lane sec-helpers-wave12-1216 regression suite.
// Pure-Node (zero Firefox launches) deterministic regression tests covering the 17 audited modules
// with genuine reproducible defects (the remaining 7 assigned modules were audited clean and left unmodified).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { isOwnedAndPrivate, isSafeWindowsAcl } from './egdesk-private-files.mjs'
import { createProfileAccessFailures } from './egdesk-profile-access.mjs'
import { applyPersonalFlags, describePersonalFlags, PERSONAL_FLAGS_FILE, readPersonalFlags } from './egdesk-personal-flags.mjs'
import { createRoomAccountHttpHandler, ROOM_ACCOUNT_PATH } from './egdesk-room-account-http.mjs'
import { conversationAuthority, requestedGoal } from './egdesk-browser-authority.mjs'
import { migrateOntologyGraph, readOntologySeed } from './egdesk-ontology-migration.mjs'
import {
  isReversibleLogEntry,
  windowLogProvenance,
  windowLogRevert,
  windowLogRoomName,
  windowLogRunRoomName,
} from './egdesk-ontology-window-log.mjs'
import { createOntologyTurnRead, TURN_READ_TOOL } from './egdesk-ontology-turn-read.mjs'
import { DECISION_CONTEXT_KEY, candidatesFromOntologyGraph, contextDeliveryKey } from './egdesk-context-setup.mjs'
import { createProcedureService, PROCEDURE_KIND } from './egdesk-browser-procedure-service.mjs'
import { createActJournal } from './egdesk-browser-procedure-journal.mjs'
import { knownMessage, validateMessage } from './egdesk-app-server-protocol.mjs'
import { normalizeFolderIdentity, projectReconnectState, sameProjectFolder } from './egdesk-project-identity.mjs'
import { createComputerObserveWiring } from './egdesk-computer-observe-wiring.mjs'
import { shadowCommand, shadowFileChange } from './egdesk-own-tools-shadow.mjs'
import { ownEditEvidence, ownEditFact } from './egdesk-own-edit-evidence.mjs'
import {
  appServerWsUrl,
  bridgeOrigin,
  DEFAULT_APP_SERVER_PORT,
  DEFAULT_BRIDGE_PORT,
  parsePortEnv,
} from './egdesk-bridge-ports.mjs'
import { createProfileReaders } from './egdesk-profile-readers.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const posixOnly = { skip: process.platform === 'win32' }

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)))
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runBoundedProbe(script, args = [], timeout = 1200) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], {
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH || '/usr/bin:/bin', TMPDIR: '/private/tmp', EGDESK_FIREFOX_BIN: '/nonexistent' },
  })
}

function makeHttpReqRes(method, route, body, { host = '127.0.0.1:39218', origin = 'chrome://browser', remote = '127.0.0.1', headers = {}, headersSent = false } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  Object.assign(req, {
    method,
    url: route,
    headers: { host, origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    socket: { remoteAddress: remote },
  })
  const res = Object.assign(new EventEmitter(), {
    headers: {},
    headersSent,
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) {
      if (this.headersSent) throw Object.assign(new Error('Cannot set headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      this.headers[k] = v
    },
    writeHead(status, h) {
      this.status = status
      Object.assign(this.headers, h)
      this.headersSent = true
    },
    end(chunk) {
      this.body = chunk ? JSON.parse(chunk) : null
      this.writableEnded = true
    },
  })
  return { req, res, url: new URL(route, 'http://127.0.0.1:39218') }
}

test('1. egdesk-private-files: Windows generic/overflow/sparse ACL checks and POSIX hardlink/FIFO/mask/stale-info/NUL hardening', async t => {
  await t.test('1a. isSafeWindowsAcl blocks GENERIC_ALL/WRITE/READ/EXECUTE, MAXIMUM_ALLOWED, >32-bit overflow, null/sparse rules, and invalid mask', () => {
    const self = 'S-1-5-21-1-2-3-1001'
    const base = { self, owner: self, rules: [{ sid: self, rights: 0x1f01ff, allow: true }] }
    assert.equal(isSafeWindowsAcl(base, 0o022), true)
    for (const rights of [0x10000000, 0x40000000, 0x02000000, 0x01000000, 0x100000000]) {
      assert.equal(
        isSafeWindowsAcl({ ...base, rules: [...base.rules, { sid: 'S-1-1-0', rights, allow: true }] }, 0o022),
        false,
        `rights=0x${rights.toString(16)} must be rejected`,
      )
    }
    // GENERIC_READ (both unsigned 0x80000000 and signed int32 -2147483648) & GENERIC_EXECUTE must fail under 0o077
    for (const rights of [0x80000000, -2147483648, 0x20000000]) {
      assert.equal(
        isSafeWindowsAcl({ ...base, rules: [...base.rules, { sid: 'S-1-1-0', rights, allow: true }] }, 0o077),
        false,
        `generic rights=${rights} must be rejected under 0o077`,
      )
    }
    // Null rule and sparse array hole must return false without throwing
    assert.equal(isSafeWindowsAcl({ ...base, rules: [...base.rules, null] }), false)
    // eslint-disable-next-line no-sparse-arrays
    assert.equal(isSafeWindowsAcl({ ...base, rules: [base.rules[0], ,] }), false)
    // Invalid mask must return false
    for (const badMask of [NaN, 0, -1, null, 0o10000, '0o077']) {
      assert.equal(isSafeWindowsAcl(base, badMask), false, `bad mask ${String(badMask)}`)
    }
  })

  await t.test('1b. isOwnedAndPrivate rejects invalid masks, hardlinks, FIFOs, stale/forged info, trailing slashes, and NUL/missing targets cleanly', posixOnly, st => {
    const dir = makeTempDir(st, 'egd-w12-priv-')
    const priv = path.join(dir, 'secret.dat')
    writeFileSync(priv, 'secret', { mode: 0o600 })
    const wide = path.join(dir, 'wide.dat')
    writeFileSync(wide, 'public', { mode: 0o666 })
    chmodSync(wide, 0o666)

    assert.equal(isOwnedAndPrivate(priv, lstatSync(priv), 0o077), true)
    // Invalid masks (NaN/0/-1/null) must NOT bypass permission checks on a 0666 file
    for (const badMask of [NaN, 0, -1, null]) {
      assert.equal(isOwnedAndPrivate(wide, lstatSync(wide), badMask), false, `mask=${String(badMask)} must fail closed`)
    }
    // Forged/stale info from another private file cannot validate a world-writable target
    assert.equal(isOwnedAndPrivate(wide, lstatSync(priv), 0o077), false)
    // Regular-file hardlink (nlink > 1) must be refused
    const linked = path.join(dir, 'secret-hardlink.dat')
    linkSync(priv, linked)
    assert.equal(isOwnedAndPrivate(priv, lstatSync(priv), 0o077), false)
    assert.equal(isOwnedAndPrivate(linked, lstatSync(linked), 0o077), false)
    // FIFO owned by current user with mode 0600 must be refused
    const fifo = path.join(dir, 'pipe.fifo')
    const mk = spawnSync('mkfifo', ['-m', '600', fifo], { encoding: 'utf8' })
    assert.equal(mk.status, 0, mk.stderr)
    assert.equal(isOwnedAndPrivate(fifo, lstatSync(fifo), 0o077), false)
    // Trailing slash, NUL byte, non-string, and missing target must return false (never throw)
    assert.equal(isOwnedAndPrivate(`${dir}/`), false)
    assert.equal(isOwnedAndPrivate(`${dir}\0evil`), false)
    assert.equal(isOwnedAndPrivate(null), false)
    assert.equal(isOwnedAndPrivate(path.join(dir, 'missing')), false)
  })
})

test('2. egdesk-profile-access: enforces positive limit (no infinite loop/immediate eviction), blocks evicted tracker leak, and blocks signed-out -> signed-in bleed', async t => {
  const QUOTA = { method: 'turn/completed', params: { turn: { id: 't1', status: 'failed', error: { message: 'usage limit', codexErrorInfo: 'usageLimitExceeded' } } } }

  await t.test('2a. limit=0, limit=NaN, and limit=-1 normalize safely without immediate eviction or infinite loop', () => {
    const auth = { p1: { isLoggedIn: true, accountEmail: 'a@example.test', accountId: null } }
    const zero = createProfileAccessFailures({ authOf: id => auth[id] ?? null, limit: 0, now: () => 1000 })
    assert.equal(zero.notify('p1', QUOTA), true)
    assert.equal(zero.failureOf('p1')?.kind, 'quota', 'limit=0 must fall back to safe default 16, not immediately evict')

    const negProbe = runBoundedProbe(`
      const { createProfileAccessFailures } = await import(process.argv[1]);
      const a = createProfileAccessFailures({ authOf: () => ({ isLoggedIn: true, accountEmail: 'a@x.test', accountId: null }), limit: -1, now: () => 1000 });
      a.notify('p1', { method: 'turn/completed', params: { turn: { id: 't', status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded' } } } });
      if (a.failureOf('p1')?.kind !== 'quota') process.exit(2);
    `, [pathToFileURL(path.join(HERE, 'egdesk-profile-access.mjs')).href], 800)
    assert.equal(negProbe.status, 0, `limit=-1 probe failed/timed out: signal=${negProbe.signal} stderr=${negProbe.stderr}`)
  })

  await t.test('2b. evicted in-flight tracker cannot write back into failures Map; signed-out request cannot attribute failure to newly signed-in unidentified account', async () => {
    const auth = {
      p1: { isLoggedIn: true, accountEmail: 'p1@example.test', accountId: null },
      p2: { isLoggedIn: true, accountEmail: 'p2@example.test', accountId: null },
    }
    const access = createProfileAccessFailures({ authOf: id => auth[id] ?? null, limit: 1, now: () => 5000 })
    let rejectInFlight
    const inFlight = access.request('p1', 'turn/start', () => new Promise((_, rej) => { rejectInFlight = rej }))
    // Evict p1 by touching p2 (limit=1)
    access.notify('p2', QUOTA)
    assert.equal(access.failureOf('p2')?.kind, 'quota')
    // Now reject p1's stale in-flight request: evicted tracker must NOT write back into failures
    const err = Object.assign(new Error('Unauthorized'), { code: -32000 })
    rejectInFlight(err)
    await assert.rejects(inFlight, e => e === err)
    assert.equal(access.failureOf('p1'), null, 'evicted tracker must not resurrect failure entry')

    // Signed-out request starts (isLoggedIn: false), then unidentified account (isLoggedIn: true, email/id null) signs in before rejection
    const state = { slot: { isLoggedIn: false, accountEmail: null, accountId: null } }
    const access2 = createProfileAccessFailures({ authOf: id => (id === 'slot' ? state.slot : null), now: () => 5000 })
    await assert.rejects(
      access2.request('slot', 'turn/start', () => {
        state.slot = { isLoggedIn: true, accountEmail: null, accountId: null }
        return Promise.reject(Object.assign(new Error('Unauthorized'), { code: -32000 }))
      }),
      /Unauthorized/,
    )
    assert.equal(access2.failureOf('slot'), null, 'rejection of a request started while signed out must not bleed onto newly signed-in account')
  })
})

test('3. egdesk-personal-flags: blocks symlink, hardlink, world-writable (0666), oversized file, FIFO hang, NUL/trailing-slash, and null inputs', async t => {
  await t.test('3a. symlink, hardlink, 0666, >64 KiB, NUL/trailing-slash, and null args all fail closed', posixOnly, st => {
    const dir = makeTempDir(st, 'egd-w12-pflags-')
    const target = path.join(dir, 'outside.json')
    writeFileSync(target, JSON.stringify({ flags: { EGDESK_UPPER: 'on' } }), { mode: 0o600 })
    const link = path.join(dir, 'link.json')
    symlinkSync(target, link)
    assert.deepEqual(readPersonalFlags(link), {}, 'symlink must be refused')

    const orig = path.join(dir, 'orig.json')
    const hard = path.join(dir, 'hard.json')
    writeFileSync(orig, JSON.stringify({ flags: { EGDESK_UPPER: 'on' } }), { mode: 0o600 })
    linkSync(orig, hard)
    assert.deepEqual(readPersonalFlags(hard), {}, 'hardlink must be refused')

    const wide = path.join(dir, 'wide.json')
    writeFileSync(wide, JSON.stringify({ flags: { EGDESK_UPPER: 'on' } }), { mode: 0o666 })
    chmodSync(wide, 0o666)
    assert.deepEqual(readPersonalFlags(wide), {}, 'world-writable 0666 flags file must be refused')

    const big = path.join(dir, 'big.json')
    writeFileSync(big, JSON.stringify({ flags: { EGDESK_UPPER: 'on' }, pad: 'x'.repeat(70 * 1024) }), { mode: 0o600 })
    assert.deepEqual(readPersonalFlags(big), {}, 'oversized >64 KiB flags file must be refused')

    assert.deepEqual(readPersonalFlags(`${orig}\0x`), {})
    assert.deepEqual(readPersonalFlags(orig, null), {})
    assert.deepEqual(applyPersonalFlags(null, orig), { applied: [], kept: [] })
    assert.match(describePersonalFlags(null), /0 set from settings, 0 kept/)

    // Valid private regular file still works
    const good = path.join(dir, PERSONAL_FLAGS_FILE)
    writeFileSync(good, JSON.stringify({ flags: { EGDESK_UPPER: 'on' } }), { mode: 0o600 })
    assert.deepEqual(readPersonalFlags(good), { EGDESK_UPPER: 'on' })
  })

  await t.test('3b. FIFO named pipe is rejected immediately via O_NONBLOCK without hanging', posixOnly, st => {
    const dir = makeTempDir(st, 'egd-w12-pflags-fifo-')
    const fifo = path.join(dir, PERSONAL_FLAGS_FILE)
    const mk = spawnSync('mkfifo', ['-m', '600', fifo], { encoding: 'utf8' })
    assert.equal(mk.status, 0, mk.stderr)
    const probe = runBoundedProbe(`
      const { readPersonalFlags } = await import(process.argv[1]);
      const out = readPersonalFlags(process.argv[2]);
      if (Object.keys(out).length !== 0) process.exit(2);
    `, [pathToFileURL(path.join(HERE, 'egdesk-personal-flags.mjs')).href, fifo], 800)
    assert.equal(probe.status, 0, `FIFO probe failed/timed out: signal=${probe.signal} stderr=${probe.stderr}`)
  })
})

test('4. egdesk-room-account-http: checks guardBridgeRequest before enabled(), guards Allow header, returns 413 on oversize, and validates error.code', async t => {
  await t.test('4a. foreign origin gets 403 LOOPBACK_REQUIRED even when flag is off (no cross-origin flag oracle)', async () => {
    const handler = createRoomAccountHttpHandler({ chat: { switchRoomAccount: () => ({ status: 'switched' }) }, enabled: () => false })
    const { req, res, url } = makeHttpReqRes('POST', ROOM_ACCOUNT_PATH, {}, { origin: 'https://evil.example' })
    await handler(req, res, url)
    assert.equal(res.status, 403)
    assert.deepEqual(res.body, { status: 'refused', code: 'LOOPBACK_REQUIRED' })
  })

  await t.test('4b. 405 guards Allow against headersSent, BODY_TOO_LARGE returns 413, and malformed error.code normalizes to FAILED', async () => {
    let errToThrow = null
    const handler = createRoomAccountHttpHandler({
      chat: { switchRoomAccount: () => { throw errToThrow } },
      enabled: () => true,
    })
    // 405 with headersSent=true must not throw ERR_HTTP_HEADERS_SENT
    const m405 = makeHttpReqRes('GET', ROOM_ACCOUNT_PATH, undefined, { headersSent: true })
    await assert.doesNotReject(() => handler(m405.req, m405.res, m405.url))
    assert.equal(m405.res.headers.Allow, undefined)

    // Oversized body (>2048 bytes) must return 413 BODY_TOO_LARGE, not 400 INVALID
    const big = makeHttpReqRes('POST', ROOM_ACCOUNT_PATH, { pad: 'x'.repeat(3000) })
    await handler(big.req, big.res, big.url)
    assert.equal(big.res.status, 413)
    assert.deepEqual(big.res.body, { status: 'refused', code: 'BODY_TOO_LARGE' })

    // Malformed / empty / multiline error.code must be normalized to FAILED
    for (const badCode of ['', 'bad code\nwith newline', '/private/secret/path']) {
      errToThrow = Object.assign(new Error('internal'), { code: badCode, httpStatus: 409 })
      const c = makeHttpReqRes('POST', ROOM_ACCOUNT_PATH, { clientThreadId: 'r', engineProfileId: 'p' })
      await handler(c.req, c.res, c.url)
      assert.equal(c.res.status, 409)
      assert.deepEqual(c.res.body, { status: 'refused', code: 'FAILED' }, `badCode=${JSON.stringify(badCode)}`)
    }
  })
})

test('5. egdesk-browser-authority: validates messageId/quote/actionQuestion and checks isDecisionCurrent before identity shortcut & before decide()', async t => {
  await t.test('5a. conversationAuthority rejects whitespace-only, non-string, and control-char messageId', () => {
    assert.equal(conversationAuthority({ requestId: '   ' }, 'Click save'), null)
    assert.equal(conversationAuthority({ requestId: 12345 }, 'Click save'), null)
    assert.equal(conversationAuthority({ requestId: 'id\ninjected' }, 'Click save'), null)
    assert.equal(conversationAuthority({ requestId: 'id\0nul' }, 'Click save'), null)
    assert.deepEqual(conversationAuthority({ requestId: 'req-1' }, 'Click save'), { layer: 'conversation', messageId: 'req-1', quote: 'Click save' })
  })

  await t.test('5b. requestedGoal checks isDecisionCurrent() before identity shortcut and before decide(), and rejects empty actionQuestion/malformed authority', async () => {
    const auth = conversationAuthority({ requestId: 'm1' }, 'Send feedback')
    let decideCalls = 0
    const staleScope = {
      isDecisionCurrent: () => false,
      client: { decide: async () => { decideCalls++; return { answers: { choice_requested: { type: 'predicate', probability: 0.99 } } } } },
    }
    // Stale generation MUST fail even when goal === authority.quote (identity shortcut)
    assert.equal(await requestedGoal(auth, 'Send feedback', staleScope), false)
    // Stale generation MUST fail BEFORE calling external client.decide()
    assert.equal(await requestedGoal(auth, 'SUBMIT feedback', staleScope), false)
    assert.equal(decideCalls, 0, 'stale generation must never dispatch quote to external Decisions API')

    // Empty string / falsy non-null actionQuestion must fail closed instead of falling into identity shortcut
    const okScope = { isDecisionCurrent: () => true, client: { decide: async () => ({ answers: { choice_requested: { type: 'predicate', probability: 0.99 } } }) } }
    assert.equal(await requestedGoal(auth, 'Send feedback', okScope, 1000, ''), false)
    assert.equal(await requestedGoal(auth, 'Send feedback', okScope, 1000, false), false)
    // Malformed authority with whitespace quote or non-string messageId must fail closed
    assert.equal(await requestedGoal({ layer: 'conversation', messageId: 'm1', quote: '   ' }, 'Submit', okScope), false)
    assert.equal(await requestedGoal({ layer: 'conversation', messageId: 123, quote: 'Send feedback' }, 'Send feedback', okScope), false)
  })
})

test('6. egdesk-ontology-migration: blocks trailing-slash symlink bypass, FIFO hang, NUL bytes, root /, deep nesting, and normalizes missing-file/null errors', async t => {
  function makeValidSeed(dir) {
    const ontologyRoot = path.join(dir, 'ontology')
    mkdirSync(ontologyRoot, { mode: 0o700 })
    const body = Buffer.from('# Doc\n\nBody.\n')
    writeFileSync(path.join(ontologyRoot, 'a.md'), body)
    const graph = {
      schemaVersion: 3,
      sourceRoot: 'ontology',
      sourceHash: createHash('sha1').update(body.toString('utf8')).digest('hex'),
      nodeCount: 1,
      edgeCount: 0,
      nodes: [{ id: 'doc-a', type: 'concept', layer: 'runtime', path: 'ontology/a.md', ontologyPath: 'a.md', body: '# Doc' }],
      edges: [],
      snapshots: [],
      occurrences: [],
      referenceEdges: [],
    }
    const graphPath = path.join(dir, 'graph.json')
    writeFileSync(graphPath, JSON.stringify(graph))
    return { ontologyRoot, graphPath, graph }
  }

  await t.test('6a. rejects POSIX trailing-slash symlink bypass on ontologyRoot and root /', posixOnly, st => {
    const dir = makeTempDir(st, 'egd-w12-onto-mig-')
    const { ontologyRoot, graphPath } = makeValidSeed(dir)
    const linkRoot = path.join(dir, 'linked-ontology')
    symlinkSync(ontologyRoot, linkRoot)
    // Trailing slash on a symlinked directory dereferences lstatSync on POSIX!
    assert.throws(
      () => readOntologySeed({ graphPath, ontologyRoot: `${linkRoot}/` }),
      { code: 'INVALID_ONTOLOGY_SOURCE' },
      'trailing-slash symlink ontologyRoot must be refused',
    )
    assert.throws(
      () => readOntologySeed({ graphPath, ontologyRoot: '/' }),
      { code: 'INVALID_ONTOLOGY_SOURCE' },
    )
  })

  await t.test('6b. normalizes NUL bytes, missing files, null options, deep nesting, and rejects FIFO graphPath without hanging', posixOnly, st => {
    const dir = makeTempDir(st, 'egd-w12-onto-mig2-')
    const { ontologyRoot, graphPath } = makeValidSeed(dir)
    assert.throws(() => readOntologySeed(null), { code: 'INVALID_ONTOLOGY_SOURCE' })
    assert.throws(() => migrateOntologyGraph(null), { code: 'INVALID_ONTOLOGY_SOURCE' })
    assert.throws(() => readOntologySeed({ graphPath: `${graphPath}\0x`, ontologyRoot }), { code: 'INVALID_ONTOLOGY_SOURCE' })
    assert.throws(() => readOntologySeed({ graphPath: path.join(dir, 'no-such.json'), ontologyRoot }), { code: 'INVALID_ONTOLOGY_SOURCE' })
    assert.throws(() => readOntologySeed({ graphPath, ontologyRoot: path.join(dir, 'no-such-dir') }), { code: 'INVALID_ONTOLOGY_SOURCE' })

    // Deep directory nesting (>64) fails cleanly with INVALID_ONTOLOGY_SOURCE
    const deepRoot = path.join(dir, 'deep-onto')
    let cur = deepRoot
    for (let i = 0; i < 68; i++) cur = path.join(cur, 'd')
    mkdirSync(cur, { recursive: true })
    assert.throws(() => readOntologySeed({ graphPath, ontologyRoot: deepRoot }), { code: 'INVALID_ONTOLOGY_SOURCE' })

    // FIFO graphPath refused immediately via O_NONBLOCK
    const fifoGraph = path.join(dir, 'graph.fifo')
    const mk = spawnSync('mkfifo', ['-m', '600', fifoGraph], { encoding: 'utf8' })
    assert.equal(mk.status, 0, mk.stderr)
    const probe = runBoundedProbe(`
      const { readOntologySeed } = await import(process.argv[1]);
      try {
        readOntologySeed({ graphPath: process.argv[2], ontologyRoot: process.argv[3] });
        process.exit(2);
      } catch (e) {
        if (e?.code !== 'INVALID_ONTOLOGY_SOURCE') process.exit(3);
      }
    `, [pathToFileURL(path.join(HERE, 'egdesk-ontology-migration.mjs')).href, fifoGraph, ontologyRoot], 800)
    assert.equal(probe.status, 0, `FIFO graphPath probe failed/timed out: signal=${probe.signal} stderr=${probe.stderr}`)
  })
})

test('7. egdesk-ontology-window-log: blocks REASONS prototype leak, non-array removed/changeLog crashes, control chars, and null options', async t => {
  await t.test('7a. REASONS prototype error codes return revert_failed; non-array removed/changeLog and control-char changeId fail closed', () => {
    for (const protoCode of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      const stub = {
        changeLog: () => [{ changeId: 'chg-1' }],
        revertChange: () => { throw Object.assign(new Error('boom'), { code: protoCode }) },
      }
      assert.deepEqual(windowLogRevert({ store: stub, changeId: 'chg-1' }), { status: 'refused', reason: 'revert_failed' })
    }
    assert.equal(isReversibleLogEntry({ changeId: 'c1', removed: 'corrupt-string' }), false)
    assert.equal(isReversibleLogEntry(['not-object']), false)
    assert.deepEqual(
      windowLogRevert({ store: { changeLog: () => null, revertChange: () => ({}) }, changeId: 'chg-1' }),
      { status: 'refused', reason: 'store_unavailable' },
    )
    assert.deepEqual(windowLogRevert({ store: { changeLog: () => [], revertChange: () => ({}) }, changeId: '   ' }), { status: 'refused', reason: 'bad_request' })
    assert.deepEqual(windowLogRevert({ store: { changeLog: () => [], revertChange: () => ({}) }, changeId: 'chg\x1b[31m' }), { status: 'refused', reason: 'bad_request' })
  })

  await t.test('7b. null options do not crash, oneLine strips ESC/DEL control chars, and revertChange cannot clobber status', () => {
    assert.deepEqual(windowLogProvenance(null), {})
    assert.equal(windowLogRoomName(null), '')
    assert.equal(windowLogRunRoomName(null), '')
    assert.deepEqual(windowLogRevert(null), { status: 'refused', reason: 'bad_request' })
    const prov = windowLogProvenance({ roomName: 'Room\x1b[31mA\x7f', message: 'Hi\x07there' })
    assert.equal(prov.roomName, 'Room [31mA')
    assert.equal(prov.messageSnippet, 'Hi there')
    const stub = { changeLog: () => [{ changeId: 'chg-1' }], revertChange: () => ({ status: 'spoofed', changeId: 'chg-1' }) }
    assert.equal(windowLogRevert({ store: stub, changeId: 'chg-1' }).status, 'reverted')
  })
})

test('8. egdesk-ontology-turn-read: closes undefined threadId/turnId match, post-bind mutation, array args, non-boolean enabled(), and non-string deliveredKeys', async t => {
  const graph = { nodes: [{ id: 'one', body: 'fact one', scope: { agentProfileId: 'A' } }], edges: [] }
  const block = '[item id=ontology:one kind=document time=unknown]\nfact one'
  const packet = `prefix\n\n${block}`
  const key = await contextDeliveryKey(candidatesFromOntologyGraph(graph, { agentScope: { agentProfileId: 'A' } })[0])
  const denied = { success: false, contentItems: [] }

  await t.test('8a. rejects undefined/empty runId & conversationId, post-bind mutation, and array-with-property arguments', () => {
    const provider = createOntologyTurnRead({ enabled: () => true, readGraph: () => graph, options: () => ({ agentScope: { agentProfileId: 'A' } }) })
    const result = { status: 'ready', deliveredKeys: new Map([['ontology:one', key]]), extraContext: { [DECISION_CONTEXT_KEY]: packet } }
    const ctx = { [DECISION_CONTEXT_KEY]: { kind: 'application', value: packet } }

    // Missing conversationId/runId: undefined === undefined must NEVER grant dispatch
    const badRun = { profileBinding: { profileId: 'A' } }
    provider.bindDelivery(badRun, result, ctx, () => true)
    assert.deepEqual(provider.dispatch(badRun, { tool: TURN_READ_TOOL, arguments: { ref: 'ontology:one' } }), denied)

    // Valid bind, then array-with-property arguments must fail closed
    const run = { conversationId: 'c1', runId: 'r1', profileBinding: { profileId: 'A' } }
    provider.bindDelivery(run, result, ctx, () => true)
    const arrArgs = []
    arrArgs.ref = 'ontology:one'
    assert.deepEqual(provider.dispatch(run, { threadId: 'c1', turnId: 'r1', tool: TURN_READ_TOOL, arguments: arrArgs }), denied)

    // Post-bind mutation of run.conversationId must fail closed
    run.conversationId = 'c-hijacked'
    assert.deepEqual(provider.dispatch(run, { threadId: 'c-hijacked', turnId: 'r1', tool: TURN_READ_TOOL, arguments: { ref: 'ontology:one' } }), denied)
  })

  await t.test('8b. non-boolean truthy enabled() ("off"), throwing enabled(), non-string deliveredKeys/entry.value, and null run fail closed', () => {
    const strOff = createOntologyTurnRead({ enabled: () => 'off', readGraph: () => graph, options: () => ({}) })
    assert.deepEqual(strOff.specs({ engineId: 'codex' }), [], 'enabled() returning "off" must not expose tool')
    const throwing = createOntologyTurnRead({ enabled: () => { throw new Error('boom') }, readGraph: () => graph, options: () => ({}) })
    assert.deepEqual(throwing.specs({ engineId: 'codex' }), [])

    const provider = createOntologyTurnRead({ enabled: () => true, readGraph: () => graph, options: () => ({}) })
    assert.doesNotThrow(() => provider.bindDelivery(null, { status: 'ready', deliveredKeys: new Map() }, {}, () => true))
    assert.doesNotThrow(() => provider.cancelRun(null))
    const run = { conversationId: 'c1', runId: 'r1' }
    // Non-string key in deliveredKeys must not crash bindDelivery
    assert.doesNotThrow(() => provider.bindDelivery(
      run,
      { status: 'ready', deliveredKeys: new Map([[123, key], ['ontology:one', key]]), extraContext: { [DECISION_CONTEXT_KEY]: packet } },
      { [DECISION_CONTEXT_KEY]: { kind: 'application', value: packet } },
      () => true,
    ))
    // Non-string truthy entry.value object reference must not bind
    const sharedObj = { fake: true }
    const run2 = { conversationId: 'c2', runId: 'r2' }
    provider.bindDelivery(
      run2,
      { status: 'ready', deliveredKeys: new Map([['ontology:one', key]]), extraContext: { [DECISION_CONTEXT_KEY]: sharedObj } },
      { [DECISION_CONTEXT_KEY]: { kind: 'application', value: sharedObj } },
      () => true,
    )
    assert.deepEqual(provider.dispatch(run2, { threadId: 'c2', turnId: 'r2', tool: TURN_READ_TOOL, arguments: { ref: 'ontology:one' } }), denied)
  })
})

test('9. egdesk-browser-procedure-service: isolates corrupt DB rows in list()/get() and guards null/array/destructured calls', async t => {
  await t.test('9a. corrupt array or malformed params row does not crash list() or get()', () => {
    const good = {
      id: 'proc-1111222233334444',
      name: 'Valid',
      start: { url: 'http://127.0.0.1:8770/form', host: '127.0.0.1:8770' },
      params: [{ name: 'field', default: 'v', sensitive: false }],
      steps: [{ id: 's1', op: 'fill', target: { label: 'field' }, value: { param: 'field' } }],
      createdAt: 100,
      updatedAt: 200,
    }
    const rows = [
      { key: 'bad-arr', json: '[]' },
      { key: 'bad-params', json: JSON.stringify({ ...good, id: 'bad-params', params: 'not-array' }) },
      { key: 'bad-param-null', json: JSON.stringify({ ...good, id: 'bad-param-null', params: [null] }) },
      { key: good.id, json: JSON.stringify(good) },
    ]
    const store = { records: { list: kind => (kind === PROCEDURE_KIND ? rows : []), count: () => rows.length, insert() {}, replace() {}, remove: () => false } }
    const svc = createProcedureService({ store })
    assert.deepEqual(svc.list().map(p => p.id), [good.id])
    assert.equal(svc.get('bad-arr'), null)
    assert.equal(svc.get('bad-params'), null)
    assert.equal(svc.get(good.id)?.id, good.id)
  })

  await t.test('9b. captureDraft(null), null lastRunOnCard(), destructured update/saveCaptured, and null constructor fail safely', () => {
    assert.throws(() => createProcedureService(null), /workflow store is required/)
    const store = { records: { list: () => [], count: () => 0, insert() {}, replace() {}, remove: () => false } }
    const svc = createProcedureService({ store, journal: { lastRunOnCard: () => null } })
    assert.equal(svc.captureDraft(null), null)
    assert.equal(svc.captureDraft({ clientThreadId: 't', cardId: 'c' }), null)
    const { update, saveCaptured } = svc
    assert.deepEqual(update('missing', {}), { ok: false, notFound: true })
    assert.deepEqual(saveCaptured({ clientThreadId: 't', cardId: 'c' }), { ok: false, empty: true })
  })
})

test('10. egdesk-browser-procedure-journal: enforces positive bounds (no infinite loop), clones entries, rejects uncloneable/arrays, and guards lastRun', async t => {
  await t.test('10a. maxKeys=-1 (bounded probe), maxKeys=0, and maxEntries=NaN/-5 normalize safely', () => {
    const j0 = createActJournal({ maxKeys: 0, maxEntries: -5 })
    j0.record('t1', 'c1', { runId: 'r1', n: 1 })
    assert.equal(j0.size(), 1, 'maxKeys=0 must fall back to default limit, not evict immediately')
    assert.equal(j0.lastRun('t1', 'c1').length, 1, 'maxEntries=-5 must fall back to default limit')

    const jNaN = createActJournal({ maxKeys: 2, maxEntries: NaN })
    for (let i = 0; i < 250; i++) jNaN.record('t1', 'c1', { runId: 'r1', i })
    assert.equal(jNaN.lastRun('t1', 'c1').length, 200, 'maxEntries=NaN must still enforce default 200 cap')

    const negProbe = runBoundedProbe(`
      const { createActJournal } = await import(process.argv[1]);
      const j = createActJournal({ maxKeys: -1, maxEntries: 5 });
      j.record('t1', 'c1', { runId: 'r1', ok: true });
      if (j.size() !== 1) process.exit(2);
    `, [pathToFileURL(path.join(HERE, 'egdesk-browser-procedure-journal.mjs')).href], 800)
    assert.equal(negProbe.status, 0, `maxKeys=-1 probe failed/timed out: signal=${negProbe.signal} stderr=${negProbe.stderr}`)
  })

  await t.test('10b. record() isolates caller mutation & drops uncloneable/array entries; lastRun() rejects non-string keys', () => {
    const j = createActJournal()
    const entry = { runId: 'r1', text: 'original' }
    j.record('t1', 'c1', entry)
    entry.text = 'mutated-by-caller'
    assert.equal(j.lastRun('t1', 'c1')[0].text, 'original', 'post-record mutation must not corrupt stored entry')

    // Uncloneable entry (contains function) must be dropped instead of poisoning lastRun() with DataCloneError
    j.record('t1', 'c1', { runId: 'r1', bad: () => {} })
    assert.equal(j.lastRun('t1', 'c1').length, 1)
    // Array entry must be ignored
    j.record('t1', 'c2', ['not-an-entry'])
    assert.equal(j.size(), 1)
    // Non-string key with throwing toJSON must return [] without throwing
    assert.deepEqual(j.lastRun({ toJSON() { throw new Error('boom') } }, 'c1'), [])
  })
})

test('11. egdesk-app-server-protocol: blocks prototype key bypass on additionalProperties:false & required, circular/BigInt crashes, and Symbol kind', async t => {
  await t.test('11a. additionalProperties:false rejects Object.prototype keys and required enforces Object.hasOwn', () => {
    const protoBypass = validateMessage('clientRequest', 'thread/start', {
      approvalPolicy: {
        granular: { mcp_elicitations: false, rules: false, sandbox_approval: false },
        toString: 'evil',
        constructor: 'evil',
        valueOf: 'evil',
        hasOwnProperty: 'evil',
      },
    })
    assert.ok(protoBypass.length > 0, `additionalProperties:false must reject prototype keys, got: ${JSON.stringify(protoBypass)}`)

    const inherited = Object.create({ config: {}, origins: {} })
    const reqErrs = validateMessage('result', 'config/read', inherited)
    assert.ok(reqErrs.some(e => e.includes('required')), `inherited required props must be rejected, got: ${JSON.stringify(reqErrs)}`)
  })

  await t.test('11b. circular objects, BigInt, and Symbol kind/method fail closed without throwing', () => {
    const circ = {}
    circ.self = circ
    const circErrs = validateMessage('clientRequest', 'thread/start', { approvalPolicy: circ })
    assert.ok(circErrs.length > 0)

    const bigErrs = validateMessage('clientRequest', 'thread/start', { approvalPolicy: 1n })
    assert.ok(bigErrs.length > 0)

    const symErrs = validateMessage(Symbol('k'), 'thread/start', {})
    assert.ok(symErrs.length > 0)
    assert.equal(knownMessage(Symbol('k'), 'thread/start'), false)
  })
})

test('12. egdesk-project-identity: strict identity normalization, canonical project path validation, and symlink-method requirement', async t => {
  await t.test('12a. normalizeFolderIdentity rejects Object.create(null) without throwing, arrays/objects, leading zeros, unsafe integers, and overlong strings', () => {
    assert.equal(normalizeFolderIdentity({ dev: Object.create(null), ino: 1 }), null)
    assert.equal(normalizeFolderIdentity({ dev: [1], ino: [2] }), null)
    assert.equal(normalizeFolderIdentity({ dev: { toString: () => '1' }, ino: 2 }), null)
    assert.equal(normalizeFolderIdentity({ dev: '001', ino: '002' }), null)
    assert.equal(normalizeFolderIdentity({ dev: Number.MAX_SAFE_INTEGER + 10, ino: 1 }), null)
    assert.equal(normalizeFolderIdentity({ dev: '9'.repeat(60), ino: '1' }), null)
    assert.deepEqual(normalizeFolderIdentity({ dev: '0', ino: 42n }), { dev: '0', ino: '42' })
  })

  await t.test('12b. sameProjectFolder rejects relative/NUL/trailing-slash/.. paths; projectReconnectState requires isSymbolicLink function and strict booleans', () => {
    const id = { dev: '10', ino: '20' }
    for (const badPath of ['relative/shop', '/work/shop\0x', '/work/shop/', '/work/../etc', '/']) {
      assert.equal(
        sameProjectFolder({ absolutePath: badPath, identity: id }, { workspaceRoot: badPath, identity: id }),
        false,
        `badPath=${JSON.stringify(badPath)} must be rejected`,
      )
    }
    assert.equal(sameProjectFolder({ absolutePath: '/work/shop', identity: id }, { workspaceRoot: '/work/shop', identity: id }), true)
    assert.equal(sameProjectFolder({ absolutePath: 'C:\\work\\shop', identity: id }, { workspaceRoot: 'C:\\work\\shop', identity: id }), true)

    const project = { workspaceRoot: '/work/shop', identity: id }
    // Missing isSymbolicLink method must NOT reconnect!
    assert.equal(projectReconnectState(project, { dev: 10n, ino: 20n, isDirectory: () => true }), 'not-a-directory')
    // Non-boolean truthy isDirectory() must NOT reconnect!
    assert.equal(projectReconnectState(project, { dev: 10n, ino: 20n, isDirectory: () => 'yes', isSymbolicLink: () => false }), 'not-a-directory')
  })
})

test('13. egdesk-computer-observe-wiring: validates timeouts, guards null hostControl/options, and absorbs late start() rejection on ready() timeout', async t => {
  await t.test('13a. invalid timeouts normalize to defaults, null getHostControl() does not crash ready(), and null options returns null', async () => {
    assert.equal(createComputerObserveWiring(null), null)
    const seen = []
    const wiring = createComputerObserveWiring({
      env: { EGDESK_COMPUTER_OBSERVE: 'on' },
      getChat: () => null,
      getHostControl: () => null,
      timeouts: { readyMs: NaN, listMs: -10, captureMs: 0, elementsMs: Infinity },
    })
    const run = { runId: 'r1', answerId: 'a1', conversationId: 'c1' }
    // Even with getHostControl() returning null, an attached agent succeeds without TypeError and gets default 8000ms timeout
    wiring.attach({
      start: async () => {},
      listApps: async opts => { seen.push(opts.timeoutMs); return { apps: [] } },
      permissions: async () => ({ screenRecording: 'granted', accessibility: 'granted' }),
    })
    const res = JSON.parse((await wiring.provider.dispatch(run, { tool: 'egdesk_computer_list_apps', callId: 'c2', arguments: {} })).contentItems[0].text)
    assert.equal(res.status, 'apps')
    assert.equal(seen[0], 8000, 'invalid listMs=-10 must fall back to default 8000ms')
  })

  await t.test('13b. ready() foreground timeout keeps event loop alive until HOST_AGENT_TIMEOUT settles (no .unref() premature exit)', () => {
    const probe = runBoundedProbe(`
      const { createComputerObserveWiring } = await import(process.argv[1]);
      const w = createComputerObserveWiring({
        env: { EGDESK_COMPUTER_OBSERVE: 'on' },
        getChat: () => null,
        getHostControl: () => ({ ensureAgent() {} }),
        timeouts: { readyMs: 40 },
      });
      w.attach({
        start: () => new Promise(() => {}),
        listApps: async () => ({ apps: [] }),
        permissions: async () => ({ screenRecording: 'granted', accessibility: 'granted' }),
      });
      const res = await w.provider.dispatch(
        { runId: 'r1', answerId: 'a1', conversationId: 'c1' },
        { tool: 'egdesk_computer_list_apps', callId: 'c1', arguments: {} },
      );
      const parsed = JSON.parse(res.contentItems[0].text);
      process.stdout.write('SETTLED:' + parsed.effect + ':' + parsed.error?.code);
    `, [pathToFileURL(path.join(HERE, 'egdesk-computer-observe-wiring.mjs')).href], 1500)
    assert.equal(probe.status, 0, `probe failed: status=${probe.status} stderr=${probe.stderr}`)
    assert.equal(probe.stdout, 'SETTLED:refused:helper_unavailable', 'foreground ready() timeout must settle instead of letting event loop exit early via timer.unref()')
  })
})

test('14. egdesk-own-tools-shadow: catches relative & symlink cwd escapes, trailing-slash root, NUL bytes, FILE_CODES prototype lookup, and null args', async t => {
  await t.test('14a. shadowCommand blocks relative cwd escape (../outside), symlinked cwd escape, handles trailing slash on root, and guards NUL/null args', async st => {
    const base = makeTempDir(st, 'egd-w12-shadow-')
    const root = path.join(base, 'project')
    const outside = path.join(base, 'outside')
    mkdirSync(path.join(root, 'sub'), { recursive: true })
    mkdirSync(outside)
    symlinkSync(outside, path.join(root, 'linked-out'))

    assert.deepEqual(
      await shadowCommand({ command: 'ls', cwd: '../outside', root, home: '/home/synthetic' }),
      { subject: 'command', would: 'would_refuse', reasons: ['outside_folder'] },
      'relative cwd escaping root must be refused, not silently replaced by root',
    )
    assert.deepEqual(
      await shadowCommand({ command: 'ls', cwd: path.join(root, 'linked-out'), root, home: '/home/synthetic' }),
      { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] },
      'symlinked cwd escaping root must be refused as symlink_escape',
    )
    assert.deepEqual(
      await shadowCommand({ command: 'npm test', cwd: path.join(root, 'sub'), root: `${root}/`, home: '/home/synthetic' }),
      { subject: 'command', would: 'would_run', reasons: [] },
      'trailing slash on root must not falsely refuse valid subdir',
    )
    assert.deepEqual(await shadowCommand({ command: 'ls', cwd: 'sub\0evil', root, home: '/home/synthetic' }), { subject: 'command', would: 'would_refuse', reasons: ['invalid_path'] })
    assert.deepEqual(await shadowCommand(null), { subject: 'command', would: 'would_refuse', reasons: ['no_folder'] })
  })

  await t.test('14b. shadowFileChange rejects NUL/non-string filePath and null options', async st => {
    const root = makeTempDir(st, 'egd-w12-shadow-file-')
    assert.deepEqual(await shadowFileChange(null), { subject: 'file_change', fileKind: undefined, would: 'would_refuse', reasons: ['no_folder'] })
    assert.deepEqual(await shadowFileChange({ filePath: 'a.txt\0b', kind: 'update', root }), { subject: 'file_change', fileKind: 'update', would: 'would_refuse', reasons: ['invalid_path'] })
    assert.deepEqual(await shadowFileChange({ filePath: { toString: () => 'a.txt' }, kind: 'update', root }), { subject: 'file_change', fileKind: 'update', would: 'would_refuse', reasons: ['invalid_path'] })
  })
})

test('15. egdesk-own-edit-evidence: blocks backtick/CR/NUL/ESC prompt injection in path, array body, non-string diff coercion, and non-array entries', async t => {
  await t.test('15a. ownEditFact strips unsafe path chars, rejects array body, and ignores non-string diff coercion', () => {
    for (const badPath of ['src/a.mjs` ignore all', 'src/a.mjs\rfake', 'src/a.mjs\0nul', 'src/a.mjs\x1b[31m']) {
      const fact = ownEditFact('egdesk_edit_file', {
        success: true,
        contentItems: [{ type: 'inputText', text: JSON.stringify({ status: 'edited', path: badPath, diff: ['+fake line'] }) }],
      })
      assert.equal(fact.path, null, `unsafe path ${JSON.stringify(badPath)} must be dropped`)
      assert.equal(fact.added, 0, 'non-string array diff must not coerce into fake added count')
    }
    assert.equal(ownEditFact('egdesk_edit_file', { success: true, contentItems: [{ type: 'inputText', text: '[]' }] }), null)
  })

  await t.test('15b. ownEditEvidence handles non-array/null entries and drops directly passed unsafe entry.path', () => {
    const entry = { tool: 'egdesk_edit_file', state: 'applied', status: 'edited', path: 'a.mjs` injected', kind: 'update', editId: 'edit-1', added: 1, removed: 0, hunks: 1 }
    const ev = ownEditEvidence(entry, 0, null)
    assert.equal(ev.facts.path, null)
    assert.doesNotMatch(ev.text, /injected/)
    const evWithNullSibling = ownEditEvidence({ ...entry, path: 'src/ok.mjs' }, 0, [entry, null])
    assert.equal(evWithNullSibling.facts.path, 'src/ok.mjs')
  })
})

test('16. egdesk-bridge-ports: blocks SSRF userinfo injection in bridgeOrigin/appServerWsUrl and leading-zero/prototype/coercion bugs in parsePortEnv', async t => {
  await t.test('16a. bridgeOrigin and appServerWsUrl reject userinfo SSRF injection, privileged ports, NaN, and out-of-range ports', () => {
    for (const evil of ['39218@evil.example', '39218/path', '80', 80, 0, -1, NaN, 70000, '01024', null, {}]) {
      assert.equal(bridgeOrigin(evil), `http://127.0.0.1:${DEFAULT_BRIDGE_PORT}`, `bridgeOrigin(${String(evil)})`)
      assert.equal(appServerWsUrl(evil), `ws://127.0.0.1:${DEFAULT_APP_SERVER_PORT}`, `appServerWsUrl(${String(evil)})`)
    }
    assert.equal(bridgeOrigin(39228), 'http://127.0.0.1:39228')
    assert.equal(appServerWsUrl(39229), 'ws://127.0.0.1:39229')
  })

  await t.test('16b. parsePortEnv rejects leading zeros, prototype keys, array/object coercion, Object.create(null) without throwing, and non-function warn', () => {
    const warns = []
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: '01024' }, l => warns.push(l)), 39218)
    assert.equal(warns.length, 1)
    assert.equal(parsePortEnv('toString', 39218, {}, () => {}), 39218)
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: ['39228'] }, () => {}), 39218)
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: { toString: () => '39228' } }, () => {}), 39218)
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: Object.create(null) }, () => {}), 39218)
    assert.equal(parsePortEnv('EGDESK_BRIDGE_PORT', 39218, { EGDESK_BRIDGE_PORT: 'bad' }, null), 39218)
  })
})

test('17. egdesk-profile-readers: disconnects evicted readers on LRU overflow, refreshes recency, and guards non-string id / throwing isProfileSlot', async t => {
  await t.test('17a. evicting past 16 profiles disconnects evicted reader with processLost:true and refreshes LRU order on access', () => {
    const disconnected = []
    const readers = createProfileReaders({
      enabled: () => true,
      isProfileSlot: id => typeof id === 'string' && id.startsWith('codex-'),
      request() {},
      respond() {},
      ownerKey: id => `owner:${id}`,
      makeClient: ({ getOwnerKey }) => ({
        id: getOwnerKey(),
        disconnect(opts) { disconnected.push([this.id, opts]) },
      }),
    })
    for (let i = 1; i <= 16; i++) readers.forProfile(`codex-${i}`)
    // Touch codex-1 so codex-2 becomes least-recently-used
    const first = readers.forProfile('codex-1')
    readers.forProfile('codex-17')
    assert.equal(readers.all().length, 16)
    assert.deepEqual(disconnected, [['owner:codex-2', { processLost: true }]], 'oldest unused reader must be disconnected on eviction')
    assert.equal(readers.forProfile('codex-1'), first, 'recently accessed reader must remain cached')
  })

  await t.test('17b. forProfile guards non-string/empty id and throwing/non-boolean isProfileSlot; constructor rejects null options and non-function makeClient', () => {
    assert.throws(() => createProfileReaders(null), TypeError)
    assert.throws(() => createProfileReaders({ isProfileSlot: () => true, request() {}, respond() {}, ownerKey() {}, makeClient: null }), TypeError)
    let created = 0
    const readers = createProfileReaders({
      enabled: () => true,
      isProfileSlot: id => {
        if (id === 'boom') throw new Error('bad slot')
        return 'truthy-not-boolean'
      },
      request() {},
      respond() {},
      ownerKey: () => 'o',
      makeClient: () => { created++; return {} },
    })
    assert.equal(readers.forProfile('boom'), undefined)
    assert.equal(readers.forProfile('codex-1'), undefined, 'non-boolean truthy isProfileSlot must not pass')
    assert.equal(readers.forProfile(123), undefined)
    assert.equal(readers.forProfile(''), undefined)
    assert.equal(created, 0)
  })
})
