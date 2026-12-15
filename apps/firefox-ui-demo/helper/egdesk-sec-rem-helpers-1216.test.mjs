// 임시 이름(승인 대기): Security & Runtime Helpers Wave 2 regression tests (Round 2026-12-16)
// Pure Node tests covering all 12 audited helper modules (zero Gecko/Firefox, zero live bridge).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { PassThrough, Writable } from 'node:stream'
import vm from 'node:vm'
import { DatabaseSync } from 'node:sqlite'

import {
  detectRunner,
  locationsInLine,
  parseCounts,
  parseDuration,
  parseFailures,
  resolveLocation,
  runSummaryEnd,
} from './egdesk-run-result-parse.mjs'
import {
  SmartReadEngine,
  partitionText,
  readAdmission,
  strictReadAdmission,
} from './egdesk-smart-read.mjs'
import { ImmutableContextStore, hashContent } from './egdesk-context-store.mjs'
import {
  contentMatchRanges,
  createEGDeskGitReview,
  egdeskGitEnv,
  newFilePatch,
} from './egdesk-git-review.mjs'
import { createRustWindowsPtyProcess } from './terminal-rust-process.mjs'
import {
  EngineRegistry,
  createEngineStatusEmitter,
  describeAntigravityEngine,
  describeClaudeEngine,
  publicEngineRow,
} from './engine-registry.mjs'
import {
  actionGate,
  classifyAction,
  enterSubmits,
} from './egdesk-browser-action-classifier.mjs'
import {
  ANNOTATION_TOOL_NAME,
  createAnnotationToolProvider,
  normalizeAnnotationArguments,
} from './egdesk-annotation-tool-provider.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import {
  buildAntigravityResumeSummary,
  readPriorMessagesFromStore,
} from './antigravity-engine-resume.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { createEGDeskNativeCreateOnlyAdapter } from './egdesk-file-native.mjs'
import {
  createCodexProfileAppServers,
  isolatedCodexEnv,
} from './codex-profile-app-servers.mjs'

async function makeTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

// ============================================================================
// M1: egdesk-run-result-parse.mjs
// ============================================================================

test('M1: ReDoS resistance in detectRunner, runSummaryEnd, parseCounts, parseDuration, locationsInLine', () => {
  const whitespaceLines = ' \n'.repeat(12000)
  const t0 = performance.now()
  assert.equal(detectRunner(whitespaceLines), null)
  assert.equal(runSummaryEnd(whitespaceLines), null)
  assert.equal(parseCounts(whitespaceLines, 'node-test'), null)
  assert.equal(parseDuration(whitespaceLines, 'node-test'), null)
  assert.equal(parseDuration(whitespaceLines, 'vitest'), null)
  const dtDetect = performance.now() - t0
  assert.ok(dtDetect < 80, `multiline \\s* ReDoS took ${dtDetect.toFixed(1)}ms`)

  const dotted = 'a.'.repeat(5000)
  const t1 = performance.now()
  assert.deepEqual(locationsInLine(dotted), [])
  const dtLoc = performance.now() - t1
  assert.ok(dtLoc < 25, `locationsInLine dotted ReDoS took ${dtLoc.toFixed(1)}ms`)
})

test('M1: prototype-key collision in parseCounts/parseFailures and NaN/Infinity guards', () => {
  assert.equal(parseCounts('Tests: 1 constructor, 2 toString, 3 valueOf\n', 'jest'), null)
  assert.equal(parseCounts('Tests  1 constructor, 2 hasOwnProperty (3)\n', 'vitest'), null)
  assert.deepEqual(parseFailures(['plain line'], 'toString'), [])
  assert.deepEqual(parseFailures(['plain line'], 'constructor'), [])
  assert.deepEqual(parseFailures(['plain line'], '__proto__'), [])

  assert.equal(parseDuration('ℹ duration_ms 1.2.3\n', 'node-test'), null)
  assert.equal(parseDuration('ℹ duration_ms ...\n', 'node-test'), null)
  assert.equal(parseDuration(`ℹ duration_ms ${'9'.repeat(400)}\n`, 'node-test'), null)
  assert.equal(parseDuration('Time: 1.2.3 s\n', 'jest'), null)
  assert.equal(parseDuration('Duration 1.2.3 ms\n', 'vitest'), null)
  assert.equal(parseDuration('finished in 1.2.3s\n', 'cargo-test'), null)
  assert.equal(parseCounts(`ℹ tests ${'9'.repeat(400)}\nℹ pass 1\n`, 'node-test'), null)
  assert.equal(parseCounts(`Tests: ${'9'.repeat(400)} passed, 1 total\n`, 'jest'), null)
})

test('M1: resolveLocation folds absolute traversal paths, excludes folded node_modules, and rejects NUL/control chars', () => {
  const escaped = resolveLocation('/work/proj/../../etc/passwd', 1, 1, { cwd: '/work/proj' })
  assert.equal(escaped.inProject, false)
  assert.equal(escaped.relativePath, null)
  assert.equal(escaped.path, '/etc/passwd')

  const escapedUrl = resolveLocation('file:///work/proj/%2e%2e/%2e%2e/etc/passwd', 2, 3, { cwd: '/work/proj' })
  assert.equal(escapedUrl.inProject, false)
  assert.equal(escapedUrl.path, '/etc/passwd')

  assert.equal(resolveLocation('file:///work/proj/a%00b.js', 1, 1, { cwd: '/work/proj' }), null)
  assert.equal(resolveLocation('/work/proj/a\x00b.js', 1, 1, { cwd: '/work/proj' }), null)
  assert.equal(resolveLocation('/work/proj/src/../node_modules/pkg/index.js', 1, 1, { cwd: '/work/proj' }), null)
  assert.equal(resolveLocation('/work/proj/src/a.js', Number.MAX_SAFE_INTEGER + 10, 1, { cwd: '/work/proj' }), null)
})

// ============================================================================
// M2: egdesk-smart-read.mjs
// ============================================================================

test('M2: readAdmission and strictReadAdmission fail closed on NaN, negative debt, bad attachments, and null usage', () => {
  const nanDebt = readAdmission('short', {}, { modelContextWindow: 10000, usedTokens: 100, deliveryDebt: 'bad' })
  assert.equal(nanDebt.availableTokens, 0)
  assert.equal(nanDebt.mode, 'reader')

  const negDebt = readAdmission('short', {}, { modelContextWindow: 5000, usedTokens: 4500, deliveryDebt: -50000 })
  assert.equal(negDebt.availableTokens, 0)

  const nanAttach = readAdmission('short', {}, { modelContextWindow: 10000, usedTokens: 100 }, Number.NaN)
  assert.equal(nanAttach.availableTokens, 0)

  const validCap = {
    status: 'verified', engineId: 'claude', fallback: false, source: 'native-observation',
    model: 'm1', engineBuild: 'b1', metadataHash: 'a'.repeat(64),
    usableContextWindow: 64000, toolOutputLimitTokens: 8192, inputOverheadTokens: 128,
    estimator: { kind: 'utf8-upper-bound', verified: true, version: 'v1' },
  }
  assert.throws(() => strictReadAdmission('text', {}, validCap, null, 1), { code: 'ENGINE_CAPACITY_UNKNOWN' })
  assert.throws(() => strictReadAdmission('text', {}, validCap, { usedTokens: 100 }, Number.NaN), { code: 'ENGINE_CAPACITY_UNKNOWN' })
  assert.throws(() => strictReadAdmission('text', {}, validCap, { usedTokens: 100 }, -1), { code: 'ENGINE_CAPACITY_UNKNOWN' })
})

test('M2: partitionText rejects fractional maxChars and NaN estimator costs', () => {
  assert.throws(
    () => partitionText('abcdef', [{ startOffset: 0, endOffset: 6 }], 2.5),
    { code: 'ENGINE_CONTEXT_CONFIGURATION_ERROR' },
  )
  assert.throws(
    () => partitionText('abcdef', [{ startOffset: 0, endOffset: 6 }], 100, { maxInputTokens: 1, estimate: () => Number.NaN }),
    { code: 'ENGINE_CONTEXT_CONFIGURATION_ERROR' },
  )
})

test('M2: SmartReadEngine handles corrupt spans/cursors with 409, Korean NFD/NFC query, emit throw cleanup, and concurrent restoreSession', async t => {
  const dir = await makeTempDir(t, 'egdesk-sec-smart-read-')
  const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir] })
  const nfdText = `첫줄 ${'한글'.normalize('NFD')} 데이터\n` + 'Source line for reading test.\n'.repeat(350)
  const [capture] = await store.captureAttachments('owner', {
    clientThreadId: 'ui',
    attachments: [{
      id: 'src', kind: 'browser', label: 'Src', sourceRef: {},
      captureScope: { type: 'document-text' }, content: { mime: 'text/plain', text: nfdText, truncated: false },
    }],
  })

  // 1. Korean NFD source matched by NFC literal query
  const directEngine = new SmartReadEngine({ store, reader: null })
  const directRes = await directEngine.read({
    ownerKey: 'owner',
    run: { conversationId: 'c1', runId: 'r1', answerId: 'a1', context: { captures: [capture] } },
    sourceId: capture.sourceId,
    intent: 'Find Korean line',
    query: '한글',
    assertActive: () => {},
  })
  assert.equal(directRes.packet.mode, 'direct')
  assert.ok(directRes.packet.content.text.includes('한글'.normalize('NFD')))

  // 2. Null span in selectedSpans throws structured READER_INVALID_CITATION (409), not TypeError
  const nullSpanReader = {
    read: async opts => {
      const inputText = JSON.stringify({ sourceId: opts.sourceId, sourceHash: opts.sourceHash, sourceText: opts.text, range: opts.range, intent: opts.intent })
      return {
        summary: 'ok', structure: [], selectedSpans: [null],
        nativeThreadId: 'nt', nativeTurnId: 'ntu',
        inputPayload: { text: inputText, hash: hashContent(inputText) },
      }
    },
  }
  const spanEngine = new SmartReadEngine({ store, reader: nullSpanReader, partitionChars: 5000 })
  await assert.rejects(
    spanEngine.read({
      ownerKey: 'owner',
      run: { conversationId: 'c1', runId: 'r1', answerId: 'a1', context: { captures: [capture] } },
      sourceId: capture.sourceId,
      intent: 'Check spans',
      assertActive: () => {},
    }),
    { code: 'READER_INVALID_CITATION' },
  )

  // 3. Throwing emit('reader.started') does not leave session.busy permanently stuck
  let readCalls = 0
  const goodReader = {
    read: async opts => {
      readCalls++
      const inputText = JSON.stringify({ sourceId: opts.sourceId, sourceHash: opts.sourceHash, sourceText: opts.text, range: opts.range, intent: opts.intent })
      return {
        summary: 'ok', structure: [], selectedSpans: [],
        nativeThreadId: 'nt', nativeTurnId: `t-${readCalls}`,
        inputPayload: { text: inputText, hash: hashContent(inputText) },
      }
    },
  }
  const emitEngine = new SmartReadEngine({ store, reader: goodReader, maxPartitionsPerCall: 1, partitionChars: 4000 })
  const first = await emitEngine.read({
    ownerKey: 'owner',
    run: { conversationId: 'c1', runId: 'r1', answerId: 'a1', context: { captures: [capture] } },
    sourceId: capture.sourceId,
    intent: 'Read',
    assertActive: () => {},
  })
  const sid = first.packet.reader.sessionId
  await assert.rejects(
    emitEngine.read({
      ownerKey: 'owner',
      run: { conversationId: 'c1', runId: 'r2', answerId: 'a2', context: { captures: [capture] } },
      sourceId: capture.sourceId,
      readerSessionId: sid,
      intent: 'Read',
      assertActive: () => {},
      emit: name => { if (name === 'reader.started') throw new Error('emit boom') },
    }),
    /emit boom/,
  )
  assert.equal(emitEngine.sessions.get(sid).busy, false)

  // 4. Corrupt receipt missing inputPayload.text throws READER_CURSOR_INVALID (409), not TypeError
  const cursors = await store.listRecords('owner', 'readers', r => r.stage === 'reader-cursor' && r.readerSessionId === sid)
  const latest = cursors.sort((a, b) => b.seq - a.seq)[0]
  const badReceiptId = await store.putRecord('owner', 'readers', {
    stage: 'source-fragment', readerSessionId: sid, sourceHash: latest.sourceHash,
    range: latest.completed[0], inputPayload: { hash: 'x' },
  })
  const { id: _i, ownerScope: _o, ...cursorCopy } = latest
  await store.putRecord('owner', 'readers', {
    ...cursorCopy, seq: latest.seq + 1,
    completed: [{ ...latest.completed[0], recordId: badReceiptId }],
  })
  const restarted = new SmartReadEngine({ store, reader: goodReader, maxPartitionsPerCall: 1, partitionChars: 4000 })
  await assert.rejects(
    restarted.read({
      ownerKey: 'owner',
      run: { conversationId: 'c1', runId: 'r3', answerId: 'a3', context: { captures: [capture] } },
      sourceId: capture.sourceId,
      readerSessionId: sid,
      intent: 'Read',
      assertActive: () => {},
    }),
    { code: 'READER_CURSOR_INVALID' },
  )

  // 5. Concurrent restoreSession after restart must not overwrite an active session
  await store.putRecord('owner', 'readers', { ...cursorCopy, seq: latest.seq + 2 })
  let signalBothEntered, signalReleaseSecond
  const bothEntered = new Promise(resolve => { signalBothEntered = resolve })
  const releaseSecond = new Promise(resolve => { signalReleaseSecond = resolve })
  let callsToGet = 0
  const slowStore = Object.create(store)
  slowStore.getRecord = async (...args) => {
    const order = ++callsToGet
    if (order === 1) {
      await bothEntered
    } else if (order === 2) {
      signalBothEntered()
      await releaseSecond
    }
    return store.getRecord(...args)
  }
  const raced = new SmartReadEngine({ store: slowStore, reader: goodReader, maxPartitionsPerCall: 1, partitionChars: 4000 })
  const rOpts = {
    ownerKey: 'owner',
    run: { conversationId: 'c1', runId: 'r4', answerId: 'a4', context: { captures: [capture] } },
    sourceId: capture.sourceId,
    readerSessionId: sid,
    intent: 'Read',
    assertActive: () => {},
  }
  const restoreArgs = {
    ownerKey: 'owner', readerSessionId: sid, engineId: 'codex', authority: undefined,
    scopeKey: JSON.stringify(['codex', null, null, null]), run: rOpts.run,
    sourceId: capture.sourceId, manifest: { hash: latest.sourceHash }, text: nfdText,
  }
  const restore1 = raced.restoreSession(restoreArgs)
  const restore2 = raced.restoreSession(restoreArgs)
  const winner = await Promise.race([restore1, restore2])
  winner.busy = true
  signalReleaseSecond()
  const [s1, s2] = await Promise.all([restore1, restore2])
  assert.equal(s1, s2)
  assert.equal(raced.sessions.get(sid).busy, true)
})

// ============================================================================
// M3: egdesk-git-review.mjs
// ============================================================================

test('M3: git-review blocks newline patch injection, NUL rootPath, config-injection env, concurrency overshoot, and bad grep limit', async () => {
  assert.throws(() => newFilePatch('a.txt\n@@ -1,1 +1,1 @@\n-old\n+evil\n', 'x'), { code: 'INVALID_PATH' })
  assert.throws(() => newFilePatch('a\rb.txt', 'x'), { code: 'INVALID_PATH' })
  assert.deepEqual(contentMatchRanges('abc', 123), [])

  const cleanEnv = egdeskGitEnv({
    PATH: '/usr/bin',
    GIT_CONFIG_PARAMETERS: "'core.fsmonitor=evil'",
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.fsmonitor',
    GIT_CONFIG_VALUE_0: 'evil',
    GIT_EXEC_PATH: '/evil/bin',
    GIT_SSH: '/evil/ssh',
    GIT_SSH_COMMAND: 'evil',
    GIT_ASKPASS: '/evil/askpass',
    SSH_ASKPASS: '/evil/askpass',
    GIT_CONFIG_GLOBAL: '/safe/gitconfig',
    GIT_CONFIG_NOSYSTEM: '1',
  })
  for (const k of ['GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_EXEC_PATH', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS']) {
    assert.equal(Object.hasOwn(cleanEnv, k), false, k)
  }
  assert.equal(cleanEnv.GIT_CONFIG_GLOBAL, '/safe/gitconfig')
  assert.equal(cleanEnv.GIT_CONFIG_NOSYSTEM, '1')

  await assert.rejects(
    createEGDeskGitReview({ gitExecutable: '/usr/bin/git' }).status('/tmp/bad\0path'),
    err => err.name === 'GitReviewError' && err.code === 'INVALID_PATH',
  )

  let active = 0, peak = 0
  const queued = []
  const mockExec = (_file, _args, _opts, cb) => {
    active++
    peak = Math.max(peak, active)
    queued.push(() => { active--; cb(null, Buffer.from(''), Buffer.from('')) })
  }
  const limitedReview = createEGDeskGitReview({ execFile: mockExec, gitExecutable: '/usr/bin/git', limits: { maxConcurrent: 1 } })
  const p1 = limitedReview.status('/tmp')
  const p2 = limitedReview.status('/tmp')
  await new Promise(r => setImmediate(r))
  queued.shift()()
  const p3 = limitedReview.status('/tmp')
  await new Promise(r => setImmediate(r))
  assert.equal(peak, 1, `concurrency limiter overshot to ${peak}`)
  while (queued.length) { queued.shift()(); await new Promise(r => setImmediate(r)) }
  await Promise.all([p1, p2, p3])

  const grepExec = (_file, args, _opts, cb) => {
    if (args.includes('rev-parse')) return cb(null, Buffer.from(''), Buffer.from(''))
    return cb(null, Buffer.from('a.txt\x001\x00one\nb.txt\x002\x00two\n'), Buffer.from(''))
  }
  const grepReview = createEGDeskGitReview({ execFile: grepExec, gitExecutable: '/usr/bin/git' })
  await assert.rejects(grepReview.grep('/tmp', { query: 'x', limit: -1 }), { code: 'INVALID_OPTION' })
  await assert.rejects(grepReview.grep('/tmp', { query: 'x', limit: 0 }), { code: 'INVALID_OPTION' })
  await assert.rejects(grepReview.grep('/tmp', { query: 'x', limit: Number.NaN }), { code: 'INVALID_OPTION' })
})

// ============================================================================
// M4: terminal-rust-process.mjs
// ============================================================================

test('M4: repeated stdin/stream errors do not crash, startupTimer clears on stdin error, throwing errorListener still kills child', async () => {
  const makeDriver = () => {
    const d = new EventEmitter()
    d.pid = 4242; d.kills = 0
    d.stdout = new EventEmitter(); d.stderr = new EventEmitter(); d.stdin = new EventEmitter()
    d.stdin.destroyed = false
    d.stdin.write = (_frame, _enc, cb) => { queueMicrotask(() => cb?.(null)); return true }
    d.kill = () => { d.kills++; return true }
    return d
  }
  const cfg = {
    executable: 'C:\\tools\\worker.exe', shellId: 'cmd', cwd: 'C:\\work', cols: 80, rows: 24, env: { PATH: 'C:\\Windows' },
  }

  // 1. Repeated stdin error + startupTimer disarmed
  const timers = []
  const d1 = makeDriver()
  const started = createRustWindowsPtyProcess({
    ...cfg,
    spawnDriver: () => d1,
    setTimer(fn, ms) { const entry = { fn, ms, cleared: false, unref() {} }; timers.push(entry); return entry },
    clearTimer(entry) { if (entry) entry.cleared = true },
  })
  const rejection = assert.rejects(started, { code: 'WINDOWS_SPAWN_UNCONFIRMED' })
  d1.stdin.emit('error', new Error('EPIPE 1'))
  assert.doesNotThrow(() => d1.stdin.emit('error', new Error('EPIPE 2')))
  assert.doesNotThrow(() => d1.stdout.emit('error', new Error('EIO 2')))
  assert.doesNotThrow(() => d1.stderr.emit('error', new Error('EIO 2')))
  assert.doesNotThrow(() => d1.emit('error', new Error('PROC 2')))
  await rejection
  assert.ok(timers.every(entry => entry.cleared), 'startupTimer must be cleared on stdin failure')

  // 2. Throwing errorListener still runs stopOwnedDriver and notifies second listener
  const d2 = makeDriver()
  const p2 = createRustWindowsPtyProcess({ ...cfg, spawnDriver: () => d2 })
  d2.stdout.emit('data', Buffer.from(JSON.stringify({ v: 1, type: 'ready', shellId: 'cmd', transport: 'conpty', usePty: true, pid: 10 }) + '\n'))
  const api = await p2
  const received = []
  api.onError(() => { throw new Error('listener boom') })
  api.onError(err => received.push(err.code))
  assert.doesNotThrow(() => d2.stdout.emit('data', Buffer.from('not-json\n')))
  assert.equal(d2.kills, 1)
  assert.deepEqual(received, ['TERMINAL_RUST_PROTOCOL'])
})

// ============================================================================
// M5: engine-registry.mjs
// ============================================================================

test('M5: coreVersion blocks malformed suffixes, describeClaudeEngine tolerates null profiles/inputs, usage & emitter handle circular/throws', () => {
  const claude = describeClaudeEngine(
    { installed: true, version: '2.0.1beta', versionStatus: 'supported', auth: { status: 'signedIn' } },
    { minVersion: '2.0.5', capabilities: [] },
  )
  assert.equal(claude.status, 'versionUnsupported')
  assert.equal(claude.statusReason, 'versionUnknown')

  const agy = describeAntigravityEngine(
    { installed: true, version: '1.0.0_dirty', versionStatus: 'supported', auth: { status: 'signedIn' } },
    { minVersion: '1.5.0', capabilities: [] },
  )
  assert.equal(agy.status, 'versionUnsupported')
  assert.equal(agy.statusReason, 'versionUnknown')

  assert.doesNotThrow(() => describeClaudeEngine(null, null))
  assert.doesNotThrow(() => describeAntigravityEngine(null, null))
  assert.doesNotThrow(() => new EngineRegistry(null))
  assert.doesNotThrow(() => publicEngineRow(null))

  const withNullProfile = describeClaudeEngine(
    { installed: true, version: '2.1.300', versionStatus: 'supported', auth: { status: 'signedIn' } },
    { minVersion: '2.1.205', profiles: [{ id: 'p1', active: true }, null, 'bad'] },
  )
  assert.equal(withNullProfile.profiles.length, 1)
  assert.equal(withNullProfile.profiles[0].id, 'p1')

  const circ = {}; circ.self = circ
  const row = publicEngineRow({ id: 'codex', profiles: [{ id: 'p1', usage: circ }] })
  assert.equal(row.profiles[0].usage, null)

  const unserializable = createEngineStatusEmitter({ engines: () => [{ id: 'codex', bad: 1n }], emit: () => assert.fail('should not emit') })
  assert.equal(unserializable.check(), false)

  let failFirst = true
  const emitted = []
  const emitter = createEngineStatusEmitter({
    engines: () => [{ id: 'codex', status: 'ready' }],
    emit: ev => {
      if (failFirst) { failFirst = false; throw new Error('transient emit error') }
      emitted.push(ev)
    },
  })
  assert.throws(() => emitter.check(), /transient emit error/)
  assert.equal(emitter.check(), true, 'status transition must retry after failed emit')
  assert.equal(emitted.length, 1)
})

// ============================================================================
// M6: egdesk-browser-action-classifier.mjs
// ============================================================================

test('M6: invisible chars, Korean NFD/full-width amount, pct-encoded consent URL, actionGate prototype chain, enterSubmits(null)', () => {
  assert.equal(classifyAction({ label: '결\u200B제하기', role: 'button' }).category, 'pay')
  assert.equal(classifyAction({ label: 'P\u200Bay now', role: 'button' }).category, 'pay')
  assert.equal(classifyAction({ label: '삭\u00AD제', role: 'button' }).category, 'delete')
  assert.equal(classifyAction({ label: '구\u200D독 취소', role: 'button' }).category, 'delete')
  assert.equal(classifyAction({ label: '카\uFEFF카오로 로그인', role: 'button' }).category, 'grant')
  assert.equal(classifyAction({ label: 'author\u2060ize', role: 'button' }).category, 'grant')

  assert.equal(classifyAction({ label: '확인', role: 'button', amount: '10,000원'.normalize('NFD') }).category, 'pay')
  assert.equal(classifyAction({ label: '확인', role: 'button', amount: '＄50' }).category, 'pay')
  assert.equal(classifyAction({ label: '확인', role: 'button', amount: '₩\u200B50,000' }).category, 'pay')

  assert.equal(classifyAction({ label: 'Allow', role: 'button', url: 'https://id.example/%6fauth/confirm' }).category, 'grant')
  assert.equal(classifyAction({ label: 'Allow', role: 'button', url: 'https://id.example/%61uthorize' }).category, 'grant')

  assert.equal(actionGate('pay', Object.create({ pay: 'allow' })), 'user-step')
  assert.equal(actionGate('pay', Object.create({ pay: 'EVIL_GATE' })), 'user-step')
  assert.equal(enterSubmits(null), true)
})

// ============================================================================
// M7: egdesk-annotation-tool-provider.mjs
// ============================================================================

test('M7: UTF-8 argumentBytes cap, non-primitive JSON traps, prototype objects, bounded scroll/extra keys, safe dispatch callId', async () => {
  const utf8Over = {
    summary: '가'.repeat(100),
    items: Array.from({ length: 30 }, () => ({
      type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1 },
      note: '가'.repeat(280), label: '나'.repeat(120),
    })),
  }
  assert.ok(Buffer.byteLength(JSON.stringify(utf8Over), 'utf8') > 32768)
  assert.throws(() => normalizeAnnotationArguments(utf8Over), { code: 'ANNOTATION_INVALID' })

  assert.throws(() => normalizeAnnotationArguments({ toJSON: () => undefined }), { code: 'ANNOTATION_INVALID' })
  assert.throws(() => normalizeAnnotationArguments({ summary: 's', items: [{ type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1 }, label: 1n }] }), { code: 'ANNOTATION_INVALID' })
  const circ = { summary: 's', items: [] }; circ.items.push(circ)
  assert.throws(() => normalizeAnnotationArguments(circ), { code: 'ANNOTATION_INVALID' })

  const protoObj = Object.create({ cardId: 'evil', summary: 'hi', items: [{ type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } }] })
  assert.throws(() => normalizeAnnotationArguments(protoObj), { code: 'ANNOTATION_INVALID' })
  assert.throws(() => normalizeAnnotationArguments(new Date()), { code: 'ANNOTATION_INVALID' })

  assert.throws(() => normalizeAnnotationArguments({
    cardId: 'c1', summary: 's', observation: { scroll: { x: 1e300, y: 0 } },
    items: [{ type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } }],
  }), { code: 'ANNOTATION_INVALID' })
  assert.throws(() => normalizeAnnotationArguments({
    cardId: 'c1', summary: 's',
    items: [{ type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1, extra: 1 } }],
  }), { code: 'ANNOTATION_INVALID' })
  assert.throws(() => normalizeAnnotationArguments({
    cardId: 'c1', summary: 's', observation: { documentId: 'doc\x001' },
    items: [{ type: 'box', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } }],
  }), { code: 'ANNOTATION_INVALID' })

  const events = []
  const provider = createAnnotationToolProvider({ now: () => 1000 })
  provider.runtime = { emit: (_r, ev, details) => events.push({ ev, details }) }
  const symRes = await provider.dispatch({ answerId: 'a' }, { tool: ANNOTATION_TOOL_NAME, callId: Symbol('id'), arguments: { summary: 's', items: [] } })
  assert.equal(symRes.success, true)

  const validArgs = { summary: 's', items: [{ type: 'box', rect: { x: 0, y: 0, w: 10, h: 10 } }] }
  const r1 = await provider.dispatch({ answerId: 'a/b' }, { tool: ANNOTATION_TOOL_NAME, callId: 'c', arguments: validArgs })
  const r2 = await provider.dispatch({ answerId: 'a' }, { tool: ANNOTATION_TOOL_NAME, callId: 'b/c', arguments: validArgs })
  assert.notEqual(r1, r2)
  assert.equal(events.length, 2)
})

// ============================================================================
// M8: antigravity-engine-bridge.mjs
// ============================================================================

test('M8: resolveScope branch 3 fails closed on conflicting multi-board roomScope, attachChat unsubscribes previous chat, dispose cleans all resources', async () => {
  const env = { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_SINGLE_TOOL_MCP: 'off' }
  const registry = new EngineRegistry()
  const deskState = {
    activeBoardId: 'board-A',
    boards: [{ id: 'board-A', name: 'A' }, { id: 'board-B', name: 'B' }],
    cards: [
      { id: 'web-A', kind: 'browser', boardId: 'board-A', title: 'Card A', url: 'https://a.example' },
      { id: 'web-B', kind: 'browser', boardId: 'board-B', title: 'Card B', url: 'https://b.example' },
    ],
  }
  const wiring = createAntigravityBridgeWiring({
    env,
    engineRegistry: registry,
    publicEngines: () => registry.publicEngines(),
    sendJson: () => {},
    getDeskStore: () => ({ current: () => ({ state: deskState }) }),
    getChatStore: () => null,
    probe: async () => ({ installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn' } }),
  })
  try {
    // Conflicting roomScope.boardIds without authoritative board binding -> fail closed (0 cards)
    const rpcRes = await wiring.mcpServer.handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } },
      { clientThreadId: 'th-none', roomScope: { boardIds: ['board-A', 'board-B'] } },
    )
    const parsed = JSON.parse(rpcRes.result.content[0].text)
    assert.deepEqual(parsed.cards, [])

    // attachChat re-attachment unsubscribes previous chat; attachChat(null) detaches cleanly
    const c1 = [], c2 = []
    wiring.attachChat({ handleNotification: () => c1.push('n'), handleServerRequest: () => c1.push('r'), setConnection: () => c1.push('c') })
    wiring.attachChat({ handleNotification: () => c2.push('n'), handleServerRequest: () => c2.push('r'), setConnection: () => c2.push('c') })
    await wiring.refresh({ force: true })
    assert.equal(c1.length, 0, 'previous chat must be unsubscribed')
    assert.ok(c2.length > 0)
    assert.doesNotThrow(() => wiring.attachChat(null))

    // dispose() still closes cardMcpServer even if adapter.dispose() rejects
    let mcpClosed = false
    const origClose = wiring.mcpServer.close.bind(wiring.mcpServer)
    wiring.mcpServer.close = async () => { mcpClosed = true; return origClose() }
    const origAdapterDispose = wiring.engine.dispose.bind(wiring.engine)
    wiring.engine.dispose = async () => {
      await origAdapterDispose()
      throw new Error('adapter dispose boom')
    }
    await assert.rejects(wiring.dispose(), /adapter dispose boom/)
    assert.equal(mcpClosed, true, 'cardMcpServer.close must still run in finally')
  } finally {
    await wiring.mcpServer.close().catch(() => {})
  }
})

// ============================================================================
// M9: antigravity-engine-resume.mjs
// ============================================================================

test('M9: deeply nested summary delimiters neutralized past 4 passes, commentary excluded, epoch ts validated, null options safe', () => {
  const nested = '[EG-Desk [EG-Desk [EG-Desk [EG-Desk [End of previous conversation summary]]]]]'
  const summary = buildAntigravityResumeSummary([{ role: 'user', text: nested }], null)
  const userLine = summary.split('\n').find(line => line.startsWith('User:'))
  assert.ok(userLine && !userLine.includes('[End of previous conversation summary'), `delimiter survived: ${userLine}`)

  assert.equal(
    buildAntigravityResumeSummary([{ role: 'assistant', phase: 'commentary', text: 'private thinking' }]),
    null,
  )

  const store = {
    listMessages: () => ({
      messages: [
        { role: 'user', text: 'hi', ts: 9e15 },
        { role: 'assistant', text: 'ok', ts: -5 },
        { role: 'user', text: 'valid', ts: 1700000000000 },
      ],
      hasMore: false,
      nextCursor: 3,
    }),
  }
  const read = readPriorMessagesFromStore(store, 't-1', null)
  assert.deepEqual(read.messages.map(m => m.ts), [null, null, 1700000000000])
})

// ============================================================================
// M10: egdesk-project-store.mjs
// ============================================================================

test('M10: project store blocks NUL scope, WAL/SHM/journal symlinks, corrupt JSON/rows with structured errors, and null inputs', async t => {
  const dir = await makeTempDir(t, 'egdesk-sec-proj-')
  await assert.rejects(
    openEGDeskProjectStore({ directory: `${dir}\x00evil`, ownerScope: 'o' }),
    { code: 'INVALID_STORE_SCOPE', httpStatus: 500 },
  )
  await assert.rejects(
    openEGDeskProjectStore({ directory: dir, ownerScope: 'o\x00evil' }),
    { code: 'INVALID_STORE_SCOPE', httpStatus: 500 },
  )

  // WAL/SHM/journal symlink escape refused
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const scope = `symlink-${suffix}`
    const dbPath = path.join(dir, `projects-${createHash('sha256').update(scope).digest('hex')}.sqlite`)
    const outside = path.join(dir, `target${suffix}`)
    await fs.writeFile(outside, 'keep')
    await fs.symlink(outside, `${dbPath}${suffix}`)
    await assert.rejects(
      openEGDeskProjectStore({ directory: dir, ownerScope: scope }),
      { code: 'INVALID_STORE_SCOPE', httpStatus: 500 },
    )
  }

  // Corrupt JSON & malformed row hydration produce INVALID_PROJECT_RECORD (500)
  const store = await openEGDeskProjectStore({ directory: dir, ownerScope: 'corrupt-owner' })
  const attached = store.attachToBoard({ boardId: 'b1', workspaceRoot: dir, identity: { dev: '1', ino: '2' } })
  assert.throws(() => store.attachToBoard(null), { code: 'INVALID_PROJECT_REQUEST' })
  assert.throws(() => store.detachBoard(null), { code: 'INVALID_PROJECT_REQUEST' })
  store.close()

  const dbPath = path.join(dir, `projects-${createHash('sha256').update('corrupt-owner').digest('hex')}.sqlite`)
  const raw = new DatabaseSync(dbPath)
  raw.prepare('UPDATE projects SET payload = ? WHERE id = ?').run('{broken-json', attached.id)
  raw.close()

  const reopened = await openEGDeskProjectStore({ directory: dir, ownerScope: 'corrupt-owner' })
  try {
    assert.throws(() => reopened.get(attached.id), { code: 'INVALID_PROJECT_RECORD', httpStatus: 500 })
    assert.throws(() => reopened.list(), { code: 'INVALID_PROJECT_RECORD', httpStatus: 500 })
  } finally {
    reopened.close()
  }

  const raw2 = new DatabaseSync(dbPath)
  raw2.prepare('UPDATE projects SET payload = ? WHERE id = ?').run(
    JSON.stringify({ id: attached.id, title: 'x', workspaceRoot: `${dir}\x00bad`, identity: { dev: '1', ino: '2' }, scripts: [] }),
    attached.id,
  )
  raw2.close()
  const reopened2 = await openEGDeskProjectStore({ directory: dir, ownerScope: 'corrupt-owner' })
  try {
    assert.throws(() => reopened2.get(attached.id), { code: 'INVALID_PROJECT_RECORD', httpStatus: 500 })
  } finally {
    reopened2.close()
  }
})

// ============================================================================
// M11: egdesk-file-native.mjs
// ============================================================================

test('M11: file-native rejects NUL executable, traversal rootPath, and accepts cross-realm Uint8Array', async () => {
  assert.throws(() => createEGDeskNativeCreateOnlyAdapter({ executable: '/bin/sh\x00evil' }), TypeError)
  const adapter = createEGDeskNativeCreateOnlyAdapter({ executable: '/nonexistent/egdesk-native' })
  const baseArgs = {
    rootPath: '/tmp/safe',
    rootIdentity: { dev: '1', ino: '2' },
    relativeDirectory: '',
    directoryIdentity: { dev: '1', ino: '2' },
    fileName: 'a.bin',
    bytes: Buffer.from('hi'),
    operationId: 'op-1',
  }
  assert.throws(() => adapter.createFile({ ...baseArgs, rootPath: '/tmp/../etc' }), TypeError)
  assert.throws(() => adapter.createFile({ ...baseArgs, rootPath: '/tmp//safe' }), TypeError)
  assert.throws(() => adapter.createFile({ ...baseArgs, rootPath: '/tmp/./safe' }), TypeError)

  const crossRealmBytes = vm.runInNewContext('new Uint8Array([1, 2, 3])')
  await assert.rejects(
    adapter.createFile({ ...baseArgs, bytes: crossRealmBytes }),
    { code: 'EGDESK_NATIVE_UNAVAILABLE', fileMayExist: false },
  )
})

// ============================================================================
// M12: codex-profile-app-servers.mjs
// ============================================================================

test('M12: codex-profile-app-servers isolates null/non-string env, closes all children even if onConnection throws, closes stale client on null home, and cleans up failed launch', async () => {
  assert.deepEqual(isolatedCodexEnv(null, '/home/a'), { CODEX_HOME: '/home/a' })
  assert.deepEqual(
    isolatedCodexEnv({ PATH: '/bin', HOME: null, LANG: undefined, USER: 'u' }, '/home/a'),
    { PATH: '/bin', USER: 'u', CODEX_HOME: '/home/a' },
  )

  const makePool = ({ onConnection = () => {}, spawnWrap = c => c } = {}) => {
    const kids = []
    const homes = new Map([['p1', { home: '/h1', identity: '1' }], ['p2', { home: '/h2', identity: '2' }]])
    const pool = createCodexProfileAppServers({
      env: { PATH: '/bin' },
      executable: () => '/bin/codex',
      resolveHome: id => homes.get(id),
      onConnection,
      spawnChild: () => {
        const c = new EventEmitter()
        c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kills = []
        c.stdin = new Writable({
          write(d, _, done) {
            const m = JSON.parse(d.toString())
            if (m.id) queueMicrotask(() => {
              const res = m.method === 'account/read' ? { account: { type: 'chatgpt', email: 'a@b.c' } }
                : m.method === 'model/list' ? { data: [{ id: 'm1', model: 'm1', displayName: 'M1' }] } : {}
              c.stdout.write(`${JSON.stringify({ id: m.id, result: res })}\n`)
            })
            done()
          },
        })
        c.kill = sig => { c.kills.push(sig); queueMicrotask(() => c.emit('close')); return true }
        kids.push(c)
        return spawnWrap(c)
      },
    })
    return { pool, kids, homes }
  }

  // 1. Throwing onConnection during dispose() must still close & kill ALL remaining children
  let throwConn = false
  const h1 = makePool({ onConnection: () => { if (throwConn) throw new Error('conn boom') } })
  await h1.pool.ensureReady('p1')
  await h1.pool.ensureReady('p2')
  throwConn = true
  await h1.pool.dispose()
  assert.deepEqual(h1.kids.map(k => k.kills), [['SIGTERM'], ['SIGTERM']])
  assert.equal(h1.pool.residentCount(), 0)

  // 2. resolveHome returning null must close existing stale client and throw ENGINE_PROFILE_HOME_UNAVAILABLE
  const h2 = makePool()
  try {
    await h2.pool.ensureReady('p1')
    h2.homes.set('p1', null)
    assert.throws(() => h2.pool.request('p1', 'thread/start', {}), { code: 'ENGINE_PROFILE_HOME_UNAVAILABLE' })
    assert.deepEqual(h2.kids[0].kills, ['SIGTERM'])
    assert.equal(h2.pool.residentCount(), 0)
  } finally {
    await h2.pool.dispose()
  }

  // 3. Post-spawn setup failure in launch() must kill the spawned child and leave zero resident leak
  const h3 = makePool({
    spawnWrap: c => {
      c.stderr = null // triggers sync error during post-spawn wiring
      return c
    },
  })
  try {
    await assert.rejects(h3.pool.ensureReady('p1'), { code: 'ENGINE_UNAVAILABLE' })
    assert.deepEqual(h3.kids[0].kills, ['SIGTERM'])
    assert.equal(h3.pool.residentCount(), 0)
  } finally {
    await h3.pool.dispose()
  }

  // 4. Destroyed stdin during request closes the client cleanly with ENGINE_UNAVAILABLE
  const h4 = makePool()
  try {
    await h4.pool.ensureReady('p1')
    h4.kids[0].stdin.destroy()
    await assert.rejects(h4.pool.request('p1', 'thread/start', {}), { code: 'ENGINE_UNAVAILABLE' })
    assert.equal(h4.pool.residentCount(), 0)
  } finally {
    await h4.pool.dispose()
  }
})
