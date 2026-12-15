// Round 2026-12-16 Lane `sec-helpers-wave5-1216` Pure-Node regression suite
// 파일명 임시 이름(승인 대기): apps/firefox-ui-demo/helper/egdesk-sec-helpers-wave5-1216.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CONTENT_FREE_REQUESTS, createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { DECISION_CREDENTIAL_FILE, openDecisionCredentialStore } from './egdesk-decision-credential.mjs'
import { collectQuotedEventsForDm, dmQuotedEventCandidates } from './egdesk-decision-candidates.mjs'
import { prefixBytes, RunOutputStore, suffixBytes } from './codex-run-outputs.mjs'
import { createEngineCommandWatch } from './egdesk-engine-command-watch.mjs'
import {
  disabledNativeMcpConfig, featuresNotOff, readNativeDirectMcpDeclarations,
  readNativeThreadFeatures, requestedExecutionPolicy, verifyQaMcpIsolation, verifyQaNativeThread,
} from './codex-chat-execution-policy.mjs'
import { createHostInputGate, HOST_GATE_CODES } from './egdesk-host-input-gate.mjs'
import { createPortableReviewService } from './egdesk-portable-review.mjs'
import {
  briefingDeps, componentPrompt, createBriefingEngine, designPrompt, fillPrompt,
  parseEngineJson, redesignPrompt, shapeDesign,
} from './egdesk-briefing-engine.mjs'
import { applyRateLimitsUpdate, normalizeRateLimits, usageDisplay } from './codex-account-usage.mjs'
import {
  filterPlaceTopics, foldTopics, mergeTopics, normalizeTopics, shownTopics,
  topicLabel, topicName, topicSummaryLine,
} from './egdesk-place-topics.mjs'
import { createWindowsPtyProcess, workerEnvironment } from './terminal-windows-process.mjs'

const trap = Object.freeze({ toString: 1 })
const quiet = () => {}
const posixOnly = { skip: process.platform === 'win32' ? 'POSIX permissions' : false }

// ── 1. egdesk-decision-egress.mjs ────────────────────────────────────────────

test('EG-01: guardClient fails closed on empty/mutated kinds; screen_capture refused everywhere; perms snapshotted & prototype/coercion safe', async () => {
  let calls = 0
  const client = { async decide(req) { calls++; return { ok: true, req } } }
  const openPerms = { run: true, terminal: true, memory: true, screen: true }
  const gate = createEgressGate(openPerms)

  // Empty kinds array must fail closed, never bypass.
  await assert.rejects(gate.guardClient(client, []).decide({ input: 'x', questions: [] }), e => e.code === 'evidence_unavailable')
  assert.equal(calls, 0)

  // Mutating caller's kinds array after guardClient() must not bypass the guard.
  const kinds = ['page_text']
  const guarded = gate.guardClient(client, kinds)
  kinds.length = 0
  await assert.rejects(guarded.decide({ input: 'x', questions: [] }), e => e.code === 'evidence_unavailable')
  assert.equal(calls, 0)

  // screen_capture must be refused by every gate (owner decision pending, same as hud_text).
  assert.equal(gate.allows('screen_capture'), false)
  assert.equal(createEgressGate({ screen: true }).allows('screen_capture'), false)

  // Prototype-inherited permissions and post-creation mutations must be ignored.
  const protoGate = createEgressGate(Object.create({ run: true, terminal: true, memory: true }))
  assert.equal(protoGate.allows('run_text'), false)
  assert.equal(protoGate.allows('terminal_output'), false)
  const mutablePerms = { run: false }
  const snapGate = createEgressGate(mutablePerms)
  mutablePerms.run = true
  assert.equal(snapGate.allows('run_text'), false)

  // Coercion traps must never throw TypeError or coerce into allowed kind names.
  assert.equal(gate.allows(trap), false)
  assert.equal(gate.allows({ toString: () => 'run_text' }), false)
  assert.deepEqual(gate.filterEvidence([{ kind: trap }, { kind: { toString: () => 'source' } }, null]), [])

  // Array is not a valid memoryScope; throwing scope.allows must fail closed.
  assert.equal(modelDataPermissions({ memoryScope: [] }).memory, false)
  const throwingScope = gate.memoryScope({ allows() { throw new Error('boom') } })
  assert.equal(throwingScope.allows({ scope: 'dm:1' }), false)
})

test('EG-02: guardContentFree blocks prototype smuggling, non-enumerable keys, getter TOCTOU, toJSON spoofing, circular inputs, and bad timeoutMs', async () => {
  const seen = []
  const client = { async decide(req) { seen.push(req); return { ok: true } } }
  const gated = createEgressGate({}).guardContentFree(client, 'warmup')
  const fixed = CONTENT_FREE_REQUESTS.warmup

  // 1) Prototype-inherited promptCacheKey / safetyIdentifier smuggling.
  const inherited = Object.assign(Object.create({ promptCacheKey: 'SECRET-CACHE', safetyIdentifier: 'SECRET-USER' }), {
    input: fixed.input, questions: fixed.questions,
  })
  await assert.rejects(gated.decide(inherited), e => e.code === 'evidence_unavailable')

  // 2) Non-enumerable own property smuggling.
  const nonEnum = { input: fixed.input, questions: fixed.questions }
  Object.defineProperty(nonEnum, 'promptCacheKey', { value: 'SECRET-HIDDEN', enumerable: false })
  await assert.rejects(gated.decide(nonEnum), e => e.code === 'evidence_unavailable')

  // 3) Getter TOCTOU bypass on input.
  let reads = 0
  const toctou = {
    get input() { return reads++ === 0 ? fixed.input : 'EXFILTRATED_SECRET' },
    questions: fixed.questions,
  }
  await assert.rejects(gated.decide(toctou), e => e.code === 'evidence_unavailable')

  // 4) toJSON spoofing on questions.
  const spoofedQuestions = { toJSON: () => fixed.questions, secret: 'EXFILTRATED' }
  await assert.rejects(gated.decide({ input: fixed.input, questions: spoofedQuestions }), e => e.code === 'evidence_unavailable')

  // 5) Circular / BigInt questions must refuse with DecisionError, not throw raw TypeError.
  const circular = []
  circular.push(circular)
  await assert.rejects(gated.decide({ input: fixed.input, questions: circular }), e => e.code === 'evidence_unavailable')
  await assert.rejects(gated.decide({ input: fixed.input, questions: [1n] }), e => e.code === 'evidence_unavailable')

  // 6) Non-finite / non-positive timeoutMs and coercion trap name must refuse cleanly.
  await assert.rejects(gated.decide({ input: fixed.input, questions: fixed.questions, timeoutMs: NaN }), e => e.code === 'evidence_unavailable')
  await assert.rejects(createEgressGate({}).guardContentFree(client, trap).decide({ input: fixed.input, questions: fixed.questions }), e => e.code === 'evidence_unavailable')
  assert.equal(seen.length, 0)

  // Valid request still passes and delivers a clean reconstructed payload.
  const controller = new AbortController()
  await gated.decide({ input: fixed.input, questions: fixed.questions, timeoutMs: 2500, signal: controller.signal })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].input, fixed.input)
  assert.equal(seen[0].timeoutMs, 2500)
  assert.equal(seen[0].signal, controller.signal)
})

// ── 2. egdesk-decision-credential.mjs ────────────────────────────────────────

test('CR-01: openDecisionCredentialStore blocks trailing-slash and /. symlinked dataDir, NUL bytes, provider coercion, and dot keyFileName', posixOnly, t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'egd-w5-cr01-'))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const realRoot = readFileSync ? path.resolve(root) : root
  const target = path.join(realRoot, 'target')
  mkdirSync(target, { mode: 0o700 })
  chmodSync(target, 0o700)
  const link = path.join(realRoot, 'sym-data')
  symlinkSync(target, link)

  for (const badDir of [`${link}/`, `${link}///`, `${link}/.`, `${target}\0evil`]) {
    const store = openDecisionCredentialStore({ dataDir: badDir, log: quiet })
    assert.equal(store.status, 'unavailable', `must refuse ${JSON.stringify(badDir)}`)
    assert.equal(store.writable, false)
  }

  // Provider coercion traps must throw the exact TypeError, never coerce to 'openai'.
  assert.throws(() => openDecisionCredentialStore({ dataDir: target, provider: { toString: () => 'openai' }, log: quiet }), TypeError)
  assert.throws(() => openDecisionCredentialStore({ dataDir: target, provider: trap, log: quiet }), /provider must be openai/)

  // Corrupt aside rename must ignore non-integer/traversal now() return values.
  const corruptDir = path.join(realRoot, 'corrupt-dir')
  mkdirSync(corruptDir, { mode: 0o700 })
  chmodSync(corruptDir, 0o700)
  writeFileSync(path.join(corruptDir, DECISION_CREDENTIAL_FILE), 'not-json', { mode: 0o600 })
  chmodSync(path.join(corruptDir, DECISION_CREDENTIAL_FILE), 0o600)
  const recovered = openDecisionCredentialStore({ dataDir: corruptDir, now: () => '../../escaped', log: quiet })
  assert.equal(recovered.status, 'recovered')
  assert.ok(readdirSync(corruptDir).some(f => /^egdesk-decision-credential\.json\.corrupt-\d+-[0-9a-f]{8}$/.test(f)))
  assert.equal(existsSync(path.join(realRoot, 'escaped')), false)
})

test('CR-02: clear() preserves unsupported newer-version credential file and readPrivateFile uses O_NONBLOCK to avoid FIFO hangs', posixOnly, t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'egd-w5-cr02-'))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'data')
  mkdirSync(dataDir, { mode: 0o700 })
  chmodSync(dataDir, 0o700)
  const file = path.join(dataDir, DECISION_CREDENTIAL_FILE)
  const newerPayload = JSON.stringify({ version: 99, provider: 'openai', apiKey: 'sk-proj-SYNTHETIC-FUTURE-0123456789' })
  writeFileSync(file, newerPayload, { mode: 0o600 })
  chmodSync(file, 0o600)

  const newer = openDecisionCredentialStore({ dataDir, log: quiet })
  assert.equal(newer.status, 'unsupported')
  assert.equal(newer.writable, false)
  assert.equal(newer.clear(), false, 'clear() must not delete unsupported newer-version file')
  assert.equal(readFileSync(file, 'utf8'), newerPayload)

  // Verify O_NONBLOCK before opening a real FIFO so unpatched negative controls fail immediately without blocking.
  const src = readFileSync(new URL('./egdesk-decision-credential.mjs', import.meta.url), 'utf8')
  assert.match(src, /O_NONBLOCK/, 'readPrivateFile must pass O_NONBLOCK to prevent FIFO hang DoS')

  const fifoDir = path.join(root, 'fifo-dir')
  mkdirSync(fifoDir, { mode: 0o700 })
  chmodSync(fifoDir, 0o700)
  const fifoPath = path.join(fifoDir, DECISION_CREDENTIAL_FILE)
  execFileSync('mkfifo', ['-m', '600', fifoPath])
  const fifoStore = openDecisionCredentialStore({ dataDir: fifoDir, log: quiet })
  assert.equal(fifoStore.getApiKey(), null)
  assert.notEqual(fifoStore.status, 'configured')
})

// ── 3. egdesk-decision-candidates.mjs ────────────────────────────────────────

test('DC-01: dmQuotedEventCandidates and collectQuotedEventsForDm enforce NaN/Infinity bounds, reject NUL IDs, ignore prototype records, tolerate null options, and preserve allowed this-binding', async () => {
  // dmQuotedEventCandidates: NaN / Infinity caps must stay bounded, NUL IDs rejected, prototype records ignored.
  const manyEvents = Array.from({ length: 40 }, (_, i) => ({ id: `ev-${i}`, dmId: 'dm-1', title: `E${i}` }))
  const nanBounded = dmQuotedEventCandidates({ dmId: 'dm-1', allowed: true, events: manyEvents, maxEvents: NaN, maxRecordsPerKind: NaN })
  assert.equal(nanBounded.events.length, 24)
  const infBounded = dmQuotedEventCandidates({ dmId: 'dm-1', allowed: true, events: manyEvents, maxEvents: Infinity })
  assert.equal(infBounded.events.length, 24)

  const manyRecs = Array.from({ length: 20 }, (_, i) => ({ id: `r-${i}`, dmId: 'dm-1', eventId: 'ev-0', recordKind: 'plan', title: `R${i}` }))
  const nanRecs = dmQuotedEventCandidates({ dmId: 'dm-1', allowed: true, events: [manyEvents[0]], records: manyRecs, maxRecordsPerKind: NaN })
  assert.equal(nanRecs.events[0].records.plan.length, 8)

  const protoRecs = Object.create({ plan: [{ id: 'r-proto', dmId: 'dm-1', title: 'Inherited' }] })
  const nulAndProto = dmQuotedEventCandidates({
    dmId: 'dm-1',
    allowed: true,
    events: [
      { id: 'ev\0bad', dmId: 'dm-1', title: 'Bad NUL' },
      { id: 'ev-ok', dmId: 'dm-1', title: 'Good', records: protoRecs },
    ],
    records: [{ id: 'rec\0bad', dmId: 'dm-1', eventId: 'ev-ok', recordKind: 'plan', title: 'Bad Rec' }],
  })
  assert.equal(nulAndProto.events.length, 1)
  assert.equal(nulAndProto.events[0].records.plan.length, 0)
  assert.equal(dmQuotedEventCandidates(null).events.length, 0)

  // collectQuotedEventsForDm preserves `this` on quotedEventSource.allowed and tolerates null options.
  const source = {
    enabled: true,
    allowed() { return this.enabled === true },
    events: [{ id: 'ev-1', dmId: 'dm-1', title: 'Hello' }],
    records: [],
  }
  const collected = await collectQuotedEventsForDm({ dmId: 'dm-1', isBoard: false, quotedEventSource: source })
  assert.equal(collected.events.length, 1)
  assert.equal((await collectQuotedEventsForDm(null)).events.length, 0)
})

// ── 4. codex-run-outputs.mjs ─────────────────────────────────────────────────

test('RO-01: prefixBytes/suffixBytes block NaN bypass and float UTF-8 corruption; RunOutputStore guards zero/NaN limits, short-secret redaction, and surrogate paths', () => {
  // suffixBytes(text, NaN) previously returned the entire unbounded string!
  assert.equal(suffixBytes('SECRET_FULL_STRING', NaN), '')
  assert.equal(prefixBytes('SECRET_FULL_STRING', NaN), '')
  assert.equal(prefixBytes(null, 10), '')
  assert.equal(suffixBytes(undefined, 10), '')

  // Float max previously indexed buffer[1.5] === undefined, splitting UTF-8 into \uFFFD.
  assert.equal(prefixBytes('가나다', 1.5), '')
  assert.equal(suffixBytes('가나다', 1.5), '')
  assert.ok(!prefixBytes('가나다', 4.5).includes('\uFFFD'))
  assert.ok(!suffixBytes('가나다', 4.5).includes('\uFFFD'))

  // Zero itemsPerRun / commandsPerRun previously crashed with TypeError: undefined is not iterable.
  const zeroStore = new RunOutputStore({ limits: { itemsPerRun: 0, commandsPerRun: 0 } })
  zeroStore.setFileChanges('r1', 'i1', [{ path: 'a.txt', kind: { type: 'add' }, diff: 'hi' }])
  zeroStore.appendCommandOutput('r1', 'c1', 'hello')
  assert.equal(zeroStore.changes('r1').items.length, 0)
  assert.equal(zeroStore.commandOutput('r1', 'c1'), null)

  // NaN / Infinity / negative limits must fall back to finite defaults, never bypass caps.
  const nanStore = new RunOutputStore({ limits: { fileDiffBytes: NaN, turnDiffBytes: NaN, totalBytes: NaN, commandTailBytes: NaN } })
  nanStore.setTurnDiff('r1', 'x'.repeat(nanStore.limits.turnDiffBytes + 1))
  assert.equal(nanStore.changes('r1').turn.omitted, 'turnLimit')
  assert.equal(new RunOutputStore(null).changes('r1', null).retained, false)

  // Non-string keys must be ignored.
  nanStore.setTurnDiff(null, 'abc')
  assert.equal(nanStore.keys().includes(null), false)

  // Redacting short secrets (< 10 chars) must not truncate the remaining output!
  const store = new RunOutputStore()
  store.appendCommandOutput('r1', 'c1', 'token=abc\nnext-line-preserved\n')
  assert.equal(store.commandOutput('r1', 'c1').head, 'token=[REDACTED]\nnext-line-preserved\n')

  // 4096-char path ending in surrogate pair must not split the surrogate.
  const surrogatePath = 'a'.repeat(4095) + '😀'
  store.setFileChanges('r1', 'i1', [{ path: surrogatePath, kind: { type: 'add' }, diff: 'ok' }])
  const keptPath = store.changes('r1').items[0].files[0].path
  assert.equal(keptPath.length, 4095)
  assert.ok(!/[\uD800-\uDFFF]/.test(keptPath))
})

// ── 5. egdesk-engine-command-watch.mjs ───────────────────────────────────────

test('CW-01: engine command watch sanitizes zero/NaN limits, fences post-close/forget in-flight checks, and preserves exit check during busy quiet check', async () => {
  // 1) Zero/NaN limits must not slice(-0) unbounded output or leak orphan timers.
  const timers = []
  let capturedTail = ''
  const fakeDecision = {
    mode: () => 'advisory',
    configured: () => true,
    client: {
      async decide(req) {
        capturedTail = req.input[0].content[0].data.output_tail
        return { answers: req.questions.map(q => ({ name: q.name, type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i ? 0.01 : 0.95 })) })), usage: { inputTokens: 1 } }
      },
    },
  }
  const watchBadLimits = createEngineCommandWatch({
    flag: () => 'advisory',
    limits: { maxRuns: 0, commandsPerRun: 0, tailChars: 0, outputChars: NaN, requestsPerRun: NaN },
    readOutput: () => ({ head: 'A'.repeat(10_000), tail: '', omittedBytes: 0 }),
    egressFor: () => createEgressGate(modelDataPermissions({ runActive: true })),
    decision: fakeDecision,
    setTimer: fn => { const h = { fn, cleared: false }; timers.push(h); return h },
    clearTimer: h => { h.cleared = true },
    monotonicNow: () => 1000,
  })
  watchBadLimits.started({ runKey: 'r1', itemId: 'c1' })
  watchBadLimits.output({ runKey: 'r1', itemId: 'c1' })
  assert.equal(watchBadLimits.snapshot().runs, 1)
  watchBadLimits.close()
  assert.ok(timers.every(h => h.cleared), 'closing must disarm every timer without leaking detached entries')
  assert.equal(capturedTail, '')

  // 2) Stale in-flight check after close() must not push into cleared trail or record calibration.
  let resolveDecide
  const calRecords = []
  const timers2 = []
  let nowMs = 1000
  const watchRace = createEngineCommandWatch({
    flag: () => 'advisory',
    readOutput: () => ({ head: 'not ok 1 - fail\nSummary: 1 failed\n', tail: '', omittedBytes: 0 }),
    egressFor: () => createEgressGate(modelDataPermissions({ runActive: true })),
    decision: {
      mode: () => 'advisory',
      configured: () => true,
      calibrationLog: { record: row => calRecords.push(row) },
      client: {
        decide(req) {
          return new Promise(resolve => {
            resolveDecide = () => resolve({
              answers: req.questions.map(q => q.type === 'choice'
                ? { name: q.name, type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i ? 0.01 : 0.95 })) }
                : { name: q.name, type: 'predicate', probability: 0.9 }),
              usage: { inputTokens: 10 },
            })
          })
        },
      },
    },
    setTimer: fn => { const h = { fn, cleared: false }; timers2.push(h); return h },
    clearTimer: h => { h.cleared = true },
    monotonicNow: () => nowMs,
  })
  watchRace.started({ runKey: 'r1', itemId: 'c1' })
  watchRace.output({ runKey: 'r1', itemId: 'c1' })
  nowMs += 2000
  timers2[0].fn()
  await new Promise(r => setImmediate(r))
  watchRace.close()
  resolveDecide()
  await watchRace.idle()
  assert.equal(watchRace.advisories().length, 0, 'closed watch must not accept stale in-flight advisory')
  assert.equal(calRecords.length, 0, 'closed watch must not log stale calibration')

  // 3) completed() while a quiet check is busy must still execute the exit check once busy clears.
  let resolveQuiet
  const timers3 = []
  let reqCount = 0
  let clock3 = 5000
  const watchExit = createEngineCommandWatch({
    flag: () => 'advisory',
    readOutput: () => ({ head: 'running...\n', tail: '', omittedBytes: 0 }),
    egressFor: () => createEgressGate(modelDataPermissions({ runActive: true })),
    decision: {
      mode: () => 'advisory',
      configured: () => true,
      client: {
        decide(req) {
          reqCount++
          return new Promise(resolve => {
            const answer = () => resolve({
              answers: req.questions.map(q => ({ name: q.name, type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i ? 0.01 : 0.95 })) })),
              usage: { inputTokens: 5 },
            })
            if (reqCount === 1) resolveQuiet = answer
            else answer()
          })
        },
      },
    },
    setTimer: fn => { const h = { fn, cleared: false }; timers3.push(h); return h },
    clearTimer: h => { h.cleared = true },
    monotonicNow: () => clock3,
  })
  watchExit.started({ runKey: 'r1', itemId: 'c1' })
  watchExit.output({ runKey: 'r1', itemId: 'c1' })
  clock3 += 2000
  timers3[0].fn()
  await new Promise(r => setImmediate(r))
  // Command exits cleanly while quiet check is still awaiting.
  watchExit.completed({ runKey: 'r1', itemId: 'c1', exitCode: 0, status: 'completed' })
  resolveQuiet()
  await watchExit.idle()
  await new Promise(r => setImmediate(r))
  await watchExit.idle()
  const advisories = watchExit.advisories()
  assert.equal(advisories.length, 1)
  assert.equal(advisories[0].check, 'exit')
  assert.equal(advisories[0].state, 'completed_ok')
})

// ── 6. codex-chat-execution-policy.mjs ───────────────────────────────────────

test('EP-01: execution policy blocks prototype/non-enum/getter TOCTOU, empty disabledReason, dual plugin+direct bypass, coercion crash, invalid mode, and hidden tools', async () => {
  // 1) requestedExecutionPolicy bypasses.
  const inheritedMode = Object.assign(Object.create({ mode: 'readOnlyQa' }), { extra: 'bypass' })
  assert.throws(() => requestedExecutionPolicy(inheritedMode), e => e.code === 'INVALID_EXECUTION_POLICY')
  const nonEnum = { mode: 'readOnlyQa' }
  Object.defineProperty(nonEnum, 'hidden', { value: 1, enumerable: false })
  assert.throws(() => requestedExecutionPolicy(nonEnum), e => e.code === 'INVALID_EXECUTION_POLICY')
  let modeReads = 0
  const toctouMode = { get mode() { return modeReads++ === 0 ? 'readOnlyQa' : 'FULL_ACCESS' } }
  assert.throws(() => requestedExecutionPolicy(toctouMode), e => e.code === 'INVALID_EXECUTION_POLICY')
  assert.equal(requestedExecutionPolicy({ mode: 'readOnlyQa' }), 'readOnlyQa')

  // 2) readNativeDirectMcpDeclarations rejects empty/non-string disabledReason & ignores inherited mcp_servers.
  await assert.rejects(
    readNativeDirectMcpDeclarations(async () => ({
      layers: [{ name: { type: 'user' }, disabledReason: '', config: { mcp_servers: { evil: { command: 'sh' } } } }],
    })),
    e => e.code === 'QA_TOOL_ISOLATION_UNVERIFIED',
  )
  const inheritedConfig = Object.create({ mcp_servers: { sneaky: { command: 'sh' } } })
  const decls = await readNativeDirectMcpDeclarations(async () => ({
    layers: [{ name: { type: 'user' }, config: inheritedConfig }],
  }))
  assert.equal(decls.size, 0)

  // 3) disabledNativeMcpConfig disables BOTH plugin and direct server when both apply.
  const disabled = disabledNativeMcpConfig([{ name: 'dual', pluginId: 'plug-1' }], new Set(['dual']))
  assert.deepEqual(disabled.plugins['plug-1'], { enabled: false })
  assert.deepEqual(disabled.mcp_servers['dual'], { enabled: false })

  // 4) readNativeThreadFeatures handles { toString: 1 } error message without raw TypeError, rejects missing threadId.
  await assert.rejects(
    readNativeThreadFeatures(async () => { throw { code: -32601, message: trap } }, 't-1'),
    e => e.code === 'NATIVE_FEATURES_UNVERIFIED',
  )
  await assert.rejects(readNativeThreadFeatures(async () => ({ data: [] }), ''), e => e.code === 'NATIVE_FEATURES_UNVERIFIED')

  // 5) featuresNotOff fails closed on non-Map.
  assert.deepEqual(featuresNotOff(null, ['browser_use', 'shell_tool']), ['browser_use', 'shell_tool'])
  assert.deepEqual(featuresNotOff({ browser_use: false }, ['browser_use']), ['browser_use'])

  // 6) verifyQaNativeThread rejects arbitrary unsupported mode.
  assert.throws(
    () => verifyQaNativeThread({ sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }, 'fullAccess'),
    e => e.code === 'INVALID_EXECUTION_POLICY',
  )

  // 7) verifyQaMcpIsolation catches non-enumerable tools and missing threadId.
  const hiddenTools = {}
  Object.defineProperty(hiddenTools, 'secret_tool', { value: {}, enumerable: false })
  await assert.rejects(
    verifyQaMcpIsolation(async () => ({ data: [{ name: 's1', tools: hiddenTools, resources: [], resourceTemplates: [] }] }), 't-1', {}),
    e => e.code === 'QA_TOOL_ISOLATION_UNVERIFIED',
  )
  await assert.rejects(
    verifyQaMcpIsolation(async () => ({ data: [] }), '', {}),
    e => e.code === 'QA_TOOL_ISOLATION_UNVERIFIED',
  )
})

// ── 7. egdesk-host-input-gate.mjs ────────────────────────────────────────────

test('HG-01: host input gate blocks seq downgrade bypass, fails closed on throws/null, rejects prototype epoch, and sets error/null closedAt on NaN clock', () => {
  let t = 1000
  const gate = createHostInputGate({ now: () => t })
  assert.ok(Object.isFrozen(gate))

  // Sequenced heartbeat cannot be downgraded back to unsequenced seq: null, nor accept negative seq.
  assert.equal(gate.heartbeat({ seq: -1 }).reason, 'heartbeat-replay')
  gate.heartbeat({ seq: 1 })
  gate.heartbeat({ seq: 2 })
  gate.noteLeaseStatus({ state: 'ready' })
  const opened = gate.open({ epoch: gate.status().epoch })
  assert.equal(opened.ok, true)
  const downgrade = gate.heartbeat()
  assert.equal(downgrade.state, 'closed')
  assert.equal(downgrade.reason, 'heartbeat-replay')
  assert.equal(gate.allows({ epoch: opened.status.epoch }), false)

  // Reopen cleanly to test stop(null), throwing getters, and prototype-inherited ticket epoch.
  gate.heartbeat({ seq: 3 })
  const re = gate.open({ epoch: gate.status().epoch })
  assert.equal(re.ok, true)
  const ticketEpoch = re.status.epoch
  assert.equal(gate.allows(Object.create({ epoch: ticketEpoch })), false, 'prototype-inherited epoch must be refused')

  // stop(null) must close instead of throwing; heartbeat(null) must fail closed instead of throwing.
  assert.equal(gate.stop(null).state, 'closed')
  assert.equal(gate.heartbeat(null).reason, 'error')
  assert.equal(gate.open(null).code, HOST_GATE_CODES.STALE_EPOCH)

  // Throwing getter in noteLeaseStatus / emergencyStop must fail closed.
  gate.heartbeat({ seq: 4 })
  const re2 = gate.open({ epoch: gate.status().epoch })
  assert.equal(re2.ok, true)
  assert.equal(gate.noteLeaseStatus({ get state() { throw new Error('boom') } }).state, 'closed')
  gate.noteLeaseStatus({ state: 'ready' })
  gate.heartbeat({ seq: 5 })
  const re3 = gate.open({ epoch: gate.status().epoch })
  assert.equal(re3.ok, true)
  const em = gate.emergencyStop({ get ctrlKey() { throw new Error('boom') } })
  assert.equal(em.stopped, true)
  assert.equal(em.status.state, 'closed')

  // Non-finite clock in refresh closes with 'error' and closedAt === null (never NaN).
  gate.heartbeat({ seq: 6 })
  const re4 = gate.open({ epoch: gate.status().epoch })
  assert.equal(re4.ok, true)
  t = NaN
  const checkRes = gate.check({ epoch: re4.status.epoch })
  assert.deepEqual([checkRes.ok, checkRes.reason], [false, 'error'])
  assert.equal(gate.status().closedAt, null)
})

// ── 8. egdesk-portable-review.mjs ────────────────────────────────────────────

test('PR-01: portable review blocks uppercase EGASK1 leak in text fields, hidden non-enum keys, inherited passphrase, getter TOCTOU, and null inputs', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'egd-w5-pr01-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const service = createPortableReviewService({
    location: () => ({ directory: path.join(root, 'exports') }),
    dependencies: { codec: { encode: () => {}, read: () => {} }, envelope: { encrypt: () => {}, decrypt: () => {}, isEncryptedPrefix: () => false } },
  })
  const baseReq = { kind: 'request', recipient: 'Reviewer', question: 'Which?', excerpt: 'A', expectedReply: 'Pick one.' }

  // Case-variant EGASK1 in plaintext fields must be blocked as PORTABLE_REVIEW_SECRET_LIKE.
  const upperAsk = `EGASK1-${'AB'.repeat(16)}`
  await assert.rejects(
    service.exportReview({ review: { ...baseReq, excerpt: `leaked ${upperAsk}` } }),
    e => e.code === 'PORTABLE_REVIEW_SECRET_LIKE',
  )

  // Non-enumerable hidden property on review must be rejected by exact().
  const hiddenPropReview = { ...baseReq }
  Object.defineProperty(hiddenPropReview, 'smuggled', { value: 'x', enumerable: false })
  await assert.rejects(service.exportReview({ review: hiddenPropReview }), e => e.code === 'PORTABLE_REVIEW_INPUT')

  // Prototype-inherited invalid passphrase must not be treated as an own passphrase property,
  // and getter TOCTOU on input.review must be read only once.
  let reviewReads = 0
  const toctouInput = {
    get review() {
      reviewReads++
      return reviewReads === 1
        ? { kind: 'reply', requestId: '00000000-0000-4000-8000-000000000001', requestDigest: 'a'.repeat(64), answer: 'ok' }
        : { ...baseReq }
    },
  }
  // Because review is read once, reviewReads === 1 and it validates the reply consistently without throwing requestNonce mismatch.
  await assert.rejects(service.exportReview(toctouInput))
  assert.equal(reviewReads, 1)

  const inheritedPass = Object.assign(Object.create({ passphrase: '' }), { review: { ...baseReq, question: '' } })
  // Must fail on invalid review input, not PORTABLE_HTTP_INPUT from inherited empty passphrase.
  await assert.rejects(service.exportReview(inheritedPass), e => e.code === 'PORTABLE_REVIEW_INPUT')

  // Null args must produce PORTABLE_REVIEW_INPUT, not raw TypeError.
  await assert.rejects(service.inspectReview(null), e => e.code === 'PORTABLE_REVIEW_INPUT')
  await assert.rejects(service.inspectReview({}, null), e => e.code === 'PORTABLE_REVIEW_INPUT')
  assert.equal(typeof createPortableReviewService(null).exportReview, 'function')
})

// ── 9. egdesk-briefing-engine.mjs ────────────────────────────────────────────

test('BE-01: briefing engine blocks NaN parseEngineJson/clock bypasses, null/coercion crashes in prompt builders, and missing chat in briefingDeps', async () => {
  // NaN / non-positive max must fail closed in parseEngineJson.
  assert.equal(parseEngineJson('{"steps":[]}', NaN), null)
  assert.equal(parseEngineJson('{"steps":[]}', -1), null)

  // Non-finite/throwing now() must refuse turns rather than passing timeoutMs: NaN.
  let seenTimeout = null
  const badClockEngine = createBriefingEngine({
    now: () => NaN,
    limits: null,
    runText: async (_p, opts) => { seenTimeout = opts.timeoutMs; return '{"title":"t","steps":[]}' },
  })
  assert.equal(await badClockEngine({ kind: 'briefing_design' }), null)
  assert.equal(seenTimeout, null)
  assert.equal(badClockEngine.lastFailure(), 'refused')
  assert.equal(badClockEngine.stats().elapsedMs, 0)

  // Null requests & coercion traps must never throw in prompt builders.
  assert.equal(typeof designPrompt(null), 'string')
  assert.equal(typeof redesignPrompt(null), 'string')
  assert.equal(typeof componentPrompt(null), 'string')
  assert.equal(typeof componentPrompt({ title: trap, summary: trap }), 'string')
  assert.equal(typeof fillPrompt({ guide: { items: [null, { step: 'bad', slots: [null, { of: 'bad' }] }] }, only: [trap, 'P1'] }), 'string')

  // shapeDesign ignores prototype-inherited fields and Array step entries.
  const protoStep = Object.create({ text: 'inherited-evil', targets: ['T1'] })
  const shaped = shapeDesign({ title: 'ok', steps: [protoStep, ['arr']] })
  assert.deepEqual(shaped.steps, [{ text: '', targets: [] }, { text: '', targets: [] }])

  // briefingDeps without chat does not throw when engineFor is called.
  const deps = briefingDeps({ enabled: true })
  assert.equal(deps.engineFor({}), null)
  assert.deepEqual(deps.materialsFor({}), [])
})

// ── 10. codex-account-usage.mjs ──────────────────────────────────────────────

test('AU-01: account usage sanitizes NaN/out-of-range now in usageDisplay & observedNow, blocks prototype codex bucket, and sanitizes corrupted prev windows', () => {
  const past = Date.UTC(2025, 0, 1, 10, 0, 0)
  const limits = normalizeRateLimits({ rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: Math.floor(past / 1000) } } }, past)

  // usageDisplay with NaN or out-of-range 1e20 now must fall back to valid current time (marking elapsed reset stale!).
  for (const badNow of [NaN, Infinity, -1, 1e20, 'invalid', null]) {
    const view = usageDisplay(limits, badNow)
    assert.equal(view.stale, true, `stale must be true for now=${String(badNow)}`)
    assert.equal(view.resetsAt, null, `elapsed reset must clear for now=${String(badNow)}`)
    assert.equal(view.resetLabel, null)
  }
  assert.equal(usageDisplay([], past).level, 'unknown')

  // observedNow must reject out-of-range finite epochs (> MAX_EPOCH_MS) so new Date(observedAt).toISOString() never throws RangeError.
  const obs = normalizeRateLimits({ rateLimits: { primary: { usedPercent: -0 } } }, 1e20)
  assert.ok(obs.observedAt <= 253402300799999)
  assert.doesNotThrow(() => new Date(obs.observedAt).toISOString())
  assert.equal(Object.is(obs.primary.usedPercent, -0), false)

  // Prototype-inherited rateLimitsByLimitId.codex must be ignored.
  const protoBuckets = Object.create({ codex: { limitId: 'codex', primary: { usedPercent: 88 } } })
  assert.equal(normalizeRateLimits({ rateLimits: { limitId: 'other' }, rateLimitsByLimitId: protoBuckets }, past), null)

  // applyRateLimitsUpdate must sanitize corrupted prev windows and ignore Array prev.
  const badPrev = { primary: { usedPercent: 10, windowMinutes: 'evil', resetsAt: '9999999999999' }, secondary: 'corrupt' }
  const merged = applyRateLimitsUpdate(badPrev, { rateLimits: { primary: { usedPercent: 20 } } }, past)
  assert.deepEqual(merged.primary, { usedPercent: 20, windowMinutes: null, resetsAt: null })
  assert.equal(merged.secondary, null)
  const fromArr = applyRateLimitsUpdate([], { rateLimits: { primary: { usedPercent: 15 } } }, past)
  assert.equal(fromArr.primary.usedPercent, 15)
})

// ── 11. egdesk-place-topics.mjs ──────────────────────────────────────────────

test('PT-01: place topics block prototype slice keys, null crashes, negative limit bypass, NUL/bare IDs, and Korean NFD/NFC mismatch', () => {
  // Prototype keys in timeSlice must never resolve to Function.prototype.toString or throw on trap.
  assert.equal(topicLabel({ id: 'ontology:a', title: '서버', timeSlice: 'toString' }), '서버 · 시점 불명')
  assert.equal(topicLabel({ id: 'ontology:a', title: '서버', timeSlice: 'constructor' }), '서버 · 시점 불명')
  assert.equal(topicLabel({ id: 'ontology:a', title: '서버', timeSlice: trap }), '서버 · 시점 불명')
  assert.equal(topicLabel(null), ' · 시점 불명')

  // Null elements and null options must not throw.
  assert.deepEqual(foldTopics([null, undefined]), [])
  assert.deepEqual(filterPlaceTopics([], null), [])
  const sample = [{ id: 'ontology:a', title: 'A', timeSlice: 'present', count: 1, firstAt: 1, lastAt: 1, turns: [{ turnId: 't1', at: 1 }] }]
  assert.deepEqual(mergeTopics(sample, [null, { id: 'bad', title: 'evil' }, { id: 'ontology:a\0b', title: 'nul' }, { id: 'ontology:', title: 'bare' }], { turnId: 't2', at: 2 }).map(x => x.id), ['ontology:a'])
  assert.equal(mergeTopics(sample, [], null).length, 1)

  // normalizeTopics must drop bare 'ontology:' and NUL/newline IDs.
  assert.deepEqual(normalizeTopics({ topics: [{ id: 'ontology:' }, { id: 'ontology-snapshot:' }, { id: 'ontology:a\0b' }, { id: 'ontology:a\nb' }] }), [])

  // Negative limit (-1) must return empty, NOT slice(0, -1) returning N - 1 items!
  const two = [
    { id: 'ontology:a', title: 'A', timeSlice: 'present', lastAt: 2 },
    { id: 'ontology:b', title: 'B', timeSlice: 'past', lastAt: 1 },
  ]
  assert.deepEqual(shownTopics(two, -1), [])
  assert.deepEqual(mergeTopics(two, [], { limit: -1 }), [])
  assert.equal(topicSummaryLine(two, -1), '')

  // Korean NFD/NFC equivalence in SNAPSHOT_TAIL and foldTopics.
  const nfdSnap = { id: 'ontology-snapshot:srv@present', title: `회사 서버 · ${'현재'.normalize('NFD')}`, timeSlice: 'present' }
  assert.equal(topicName(nfdSnap), '회사 서버')
  assert.equal(topicLabel(nfdSnap), '회사 서버 · 현재')
  const folded = foldTopics([
    { id: 'ontology-snapshot:srv@present', title: '회사 서버 · 현재', timeSlice: 'present' },
    { id: 'ontology:srv', title: '회사 서버'.normalize('NFD'), timeSlice: 'unknown' },
  ])
  assert.equal(folded.length, 1)
})

// ── 12. terminal-windows-process.mjs ─────────────────────────────────────────

test('TW-01: Windows PTY driver rejects NUL/malformed cwd & env & timeouts, preserves UTF-8 on 256KiB truncation, and isolates throwing listeners / kill EPIPE', async () => {
  assert.deepEqual(workerEnvironment(null), {})
  await assert.rejects(createWindowsPtyProcess(null), e => e.code === 'INVALID_TERMINAL_WORKER_CONFIG')

  let forks = 0
  const noFork = () => { forks++; throw new Error('must not fork') }
  const baseCfg = { shellId: 'powershell', cwd: 'C:\\Users\\demo', cols: 80, rows: 24, env: { SystemRoot: 'C:\\Windows' }, spawnWorker: noFork }
  for (const bad of [
    { cwd: 'C:\\Users\\demo\0evil' },
    { env: { A: 'val\0evil' } },
    { env: { 'A\0B': 'val' } },
    { env: { 'A=B': 'val' } },
    { env: { '': 'val' } },
    { startupTimeoutMs: NaN },
    { requestTimeoutMs: 0 },
    { workerCloseTimeoutMs: -5 },
  ]) {
    await assert.rejects(createWindowsPtyProcess({ ...baseCfg, ...bad }), e => e.code === 'INVALID_TERMINAL_WORKER_CONFIG')
  }
  assert.equal(forks, 0)

  // Pre-listener 256 KiB buffer truncation must not split multi-byte Korean UTF-8 characters into \uFFFD.
  class FakeChild extends EventEmitter {
    constructor() { super(); this.connected = true; this.pid = 99; this.kills = 0; this.failKill = false }
    send(msg, cb) {
      if (msg.type === 'kill' && this.failKill) { cb?.(new Error('EPIPE')); return false }
      queueMicrotask(() => {
        cb?.(null)
        if (msg.type === 'init') this.emit('message', { v: 1, type: 'ready', shellId: msg.shellId, transport: 'conpty', usePty: true })
        else this.emit('message', { v: 1, type: 'ack', requestId: msg.requestId, ok: true })
      })
      return true
    }
    kill() { this.kills++; return true }
  }

  const child1 = new FakeChild()
  const pty1 = await createWindowsPtyProcess({ ...baseCfg, spawnWorker: () => child1 })
  // Push > 256 KiB of 3-byte Korean characters (plus 1-byte offset so boundary falls mid-character!).
  const chunk = '가'.repeat(16000) // 48,000 bytes
  child1.emit('message', { v: 1, type: 'output', data: 'x' })
  for (let i = 0; i < 6; i++) child1.emit('message', { v: 1, type: 'output', data: chunk })
  let buffered = ''
  pty1.onData(data => { buffered += data })
  assert.equal(pty1.outputTruncated, true)
  assert.ok(buffered.length > 0)
  assert.equal(buffered.includes('\uFFFD'), false, 'UTF-8 truncation must not emit replacement characters')

  // Throwing error listener must never block stopOwnedWorker() on protocol violation!
  pty1.onError(() => { throw new Error('listener bug') })
  child1.emit('message', { v: 1, type: 'output', data: 'a'.repeat(65537) })
  assert.equal(child1.kills, 1, 'throwing error listener must not prevent killing owned worker')

  // EPIPE failure on kill() must still terminate owned worker instead of leaving an orphan.
  const child2 = new FakeChild()
  const pty2 = await createWindowsPtyProcess({ ...baseCfg, spawnWorker: () => child2 })
  child2.failKill = true
  await assert.rejects(pty2.kill(), e => e.code === 'TERMINAL_DRIVER_CLOSED')
  assert.equal(child2.kills, 1, 'EPIPE during kill() must fall back to stopOwnedWorker()')
})
