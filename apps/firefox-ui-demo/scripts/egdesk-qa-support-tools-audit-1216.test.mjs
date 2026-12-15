// Regression tests for Round 20261216 QA support, profile-guard, fixture, and verification scripts audit.
// 임시 이름(승인 대기): egdesk-qa-support-tools-audit-1216.test.mjs
// Pure-Node only (0 Firefox spawns, 0 live bridge ports, 0 live profile mutations).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { allOnWorld, fillFromGuide } from './egdesk-all-on.support.mjs';
import {
  clearGitShowMemoryCache,
  execGitSyncCached,
  gitShowCached,
  gitShowSpecCached,
  normalizeGitRelPath,
} from './egdesk-git-show-cache.support.mjs';
import { createQaContextFixture } from './egdesk-context-qa-fixture.mjs';
import { createPortableTransferFixture } from './egdesk-portable-transfer-fixture.mjs';
import {
  createTaskGateFixture,
  TASK_GATE_CONTROL_ROUTE,
  TASK_GATE_SEED_MESSAGE,
} from './egdesk-task-gate-fixture.mjs';
import {
  createProductionHistoryHttp,
  seedHistoryRestart,
  verifyHistoryRestart,
  verifyPagedCanonicalHistory,
} from './verify-chat-history-restart.mjs';
import {
  assertConfirmedExit,
  assertConpty,
  TerminalTranscript,
} from './verify-windows-terminal.mjs';
import {
  replayEmpiricalCases,
  validateExternalInputPath,
} from './replay-resource-utilization.mjs';
import {
  ACCEPTED_DESK_INVARIANTS,
  CHAOS_ACTION_CATALOG,
  createSeededRng,
  evaluateChaosInvariantLedger,
  generateSeededChaosSchedule,
} from './chaos-action-interleaver.mjs';
import { bootstrapQaProfile, LOADER_FILES } from './egdesk-chat-qa-profile.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';
import * as historyAdapter from './egdesk-chat-history-shape-b-qa-adapter.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = 'owned-audit-1216-unit-token';

function makeTempDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeQaProfile(t) {
  const loader = createPrivateQaTempDirectory('egdesk-audit-loader-');
  t.after(() => fs.rmSync(loader, { recursive: true, force: true }));
  for (const name of LOADER_FILES) {
    fs.writeFileSync(path.join(loader, name), `audit loader ${name}\n`, { mode: 0o600 });
  }
  const { profile } = bootstrapQaProfile({ loaderSource: loader });
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  return profile;
}

async function sendInMemory(fixture, port, method, route, body, options = {}) {
  const bytes = body === undefined
    ? []
    : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const req = Object.assign(Readable.from(bytes), {
    method,
    url: route,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: `127.0.0.1:${port}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.token ? { 'x-egdesk-qa-token': TOKEN } : {}),
      ...options.headers,
    },
  });
  let status;
  let text = '';
  const headers = {};
  const res = {
    setHeader(key, value) { headers[key.toLowerCase()] = value; },
    writeHead(code, supplied) {
      status = code;
      for (const [k, v] of Object.entries(supplied || {})) headers[k.toLowerCase()] = v;
    },
    end(value) { text = value === undefined ? '' : String(value); },
  };
  const handled = await fixture.handle(req, res);
  return { handled, status, headers, text, body: text ? JSON.parse(text) : undefined };
}

test('1. test-firefox-profile-guard: does not mutate live macOS defaults, scrubs outer env, and exercises bypass guards', (t) => {
  const tmp = makeTempDir(t, 'egd-audit-pg-');
  const defaultsLog = path.join(tmp, 'defaults.log');
  const spyBin = path.join(tmp, 'bin');
  fs.mkdirSync(spyBin, { mode: 0o700 });
  fs.writeFileSync(
    path.join(spyBin, 'defaults'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${defaultsLog.replaceAll("'", "'\\''")}'\nexit 0\n`,
    { mode: 0o700 },
  );

  const guardTestPath = path.join(SCRIPTS_DIR, 'test-firefox-profile-guard.mjs');
  const env = {
    ...process.env,
    PATH: `${spyBin}${path.delimiter}${process.env.PATH || ''}`,
    EGDESK_BRIDGE_PORT: '54321',
    EGDESK_FIREFOX_PROFILE: '/nonexistent-live-profile-leak',
    EGDESK_FIREFOX_BIN: '/nonexistent',
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;

  const cacheRun = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-name-pattern=clears the local startup cache', guardTestPath],
    { encoding: 'utf8', env },
  );
  assert.equal(cacheRun.status, 0, cacheRun.stderr || cacheRun.stdout);
  const defaultsCalls = fs.existsSync(defaultsLog)
    ? fs.readFileSync(defaultsLog, 'utf8').trim().split('\n').filter(Boolean)
    : [];
  assert.deepEqual(defaultsCalls, [], 'profile-guard test must never invoke host macOS defaults write');

  const bypassRun = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-name-pattern=trailing-slash symlinks', guardTestPath],
    { encoding: 'utf8', env },
  );
  assert.equal(bypassRun.status, 0, bypassRun.stderr || bypassRun.stdout);
  assert.match(bypassRun.stdout, /# pass 1\b/, 'profile-guard suite must execute the new bypass-guard test');
});

test('2. egdesk-all-on.support: advance rejects NaN/negative/Infinity, byFeature/fillFromGuide resist prototype collision, http blocks non-loopback', async (t) => {
  const w = allOnWorld(t, { on: false });
  assert.equal(w.dir, fs.realpathSync.native(w.dir), 'temp dir must be canonicalized');

  const clockBefore = w.clock();
  for (const badMs of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    await assert.rejects(() => w.advance(badMs), RangeError);
    assert.equal(w.clock(), clockBefore, 'failed advance must not corrupt virtual clock');
  }

  w.decisions.push(
    { step: 'proto-audit', feature: 'toString' },
    { step: 'proto-audit', feature: '__proto__' },
    { step: 'proto-audit', feature: 'constructor' },
  );
  const counts = w.byFeature('proto-audit');
  assert.equal(counts.toString, 1);
  assert.equal(counts.constructor, 1);
  assert.equal(Object.getOwnPropertyDescriptor(counts, '__proto__')?.value, 1);
  assert.equal(Object.getPrototypeOf(counts), Object.prototype);

  const guidePrompt = [
    'Design guide (decided; do not change it):',
    JSON.stringify({
      titleMax: 80,
      items: [{
        id: 'card-1',
        shows: 'facts',
        materials: ['toString', 'm1'],
        slots: [{ name: 'lines', min: 1, max: 3, of: [{ name: 'label', max: 24 }, { name: 'text', max: 90 }] }],
      }],
    }),
    '',
    'Materials:',
    JSON.stringify([{ alias: 'm1', title: '메모', text: '정상 내용입니다.' }]),
    '',
    'Rules:',
  ].join('\n');
  const filled = fillFromGuide(guidePrompt);
  assert.match(filled, /정상 내용입니다\./);

  await assert.rejects(() => w.http('GET', 'http://evil.invalid/chat/state'), /must start with \//);
});

test('3. egdesk-git-show-cache.support: blocks git flag injection, path traversal, env cache poisoning, and bounds memory cache', () => {
  clearGitShowMemoryCache();
  let spyCalls = 0;
  const spyExec = () => {
    spyCalls++;
    return Buffer.from('should-not-run', 'utf8');
  };

  for (const [fn, label] of [
    [() => gitShowCached('--output=/tmp/egd-pwn', '', { repoRoot: '/fake/repo', execFileSync: spyExec }), 'commit flag'],
    [() => gitShowSpecCached('--format=%H', { repoRoot: '/fake/repo', execFileSync: spyExec }), 'spec flag'],
    [() => execGitSyncCached(['-c', 'core.fsmonitor=evil', 'status'], { execFileSync: spyExec }), 'git -c'],
    [() => execGitSyncCached(['--exec-path=/tmp', 'status'], { execFileSync: spyExec }), 'git --exec-path'],
    [() => execGitSyncCached(['show', '--output=/tmp/egd-pwn', 'HEAD:a.txt'], { execFileSync: spyExec }), 'show --output'],
    [() => gitShowCached('deadbeef', '../../etc/passwd', { repoRoot: '/fake/repo', cwd: '/fake/repo', execFileSync: spyExec }), 'relative traversal'],
    [() => gitShowCached('deadbeef', 'apps/../../etc/passwd', { repoRoot: '/fake/repo', cwd: '/fake/repo', execFileSync: spyExec }), 'nested traversal'],
    [() => gitShowCached('deadbeef', '/etc/passwd', { repoRoot: '/fake/repo', cwd: '/fake/repo', execFileSync: spyExec }), 'absolute path'],
    [() => gitShowCached('deadbeef', 'apps/a.txt\nfoo', { repoRoot: '/fake/repo', cwd: '/fake/repo', execFileSync: spyExec }), 'newline in path'],
  ]) {
    assert.throws(fn, RangeError, `expected RangeError for ${label}`);
  }
  assert.equal(spyCalls, 0, 'blocked invocations must never reach execFileSync');

  // normalizeGitRelPath must preserve dot-prefixed filenames like ..notes inside repo
  assert.equal(normalizeGitRelPath('/fake/repo', '/fake/repo', './..notes'), '..notes');

  // Custom options.env must neither poison memoryCache nor receive stale default-repo hits
  clearGitShowMemoryCache();
  const customOut = gitShowCached('106f1e84', 'apps/env-iso.txt', {
    repoRoot: '/fake/repo',
    env: { GIT_DIR: '/other/repo/.git' },
    execFileSync: () => Buffer.from('poisoned-from-custom-env', 'utf8'),
  });
  assert.equal(customOut, 'poisoned-from-custom-env');
  const defaultOut = gitShowCached('106f1e84', 'apps/env-iso.txt', {
    repoRoot: '/fake/repo',
    execFileSync: () => Buffer.from('canonical-repo-content', 'utf8'),
  });
  assert.equal(defaultOut, 'canonical-repo-content', 'custom env call must not poison default cache');

  // Bounded LRU eviction prevents unbounded memory growth
  clearGitShowMemoryCache();
  let fetchCount = 0;
  const countingExec = (_cmd, args) => {
    fetchCount++;
    return Buffer.from(`payload:${args[1]}:${fetchCount}`, 'utf8');
  };
  const firstVal = gitShowCached('106f1e84', 'apps/lru-0.txt', { repoRoot: '/fake/repo', execFileSync: countingExec });
  for (let i = 1; i <= 270; i++) {
    gitShowCached('106f1e84', `apps/lru-${i}.txt`, { repoRoot: '/fake/repo', execFileSync: countingExec });
  }
  const refetchedFirst = gitShowCached('106f1e84', 'apps/lru-0.txt', { repoRoot: '/fake/repo', execFileSync: countingExec });
  assert.notEqual(refetchedFirst, firstVal, 'oldest entry must be evicted once cache cap is exceeded');
});

test('4. egdesk-context-qa-fixture: rejects __proto__ keys, undefined attachment shape, invalid setSourceStatus, empty owner, and avoids reader key collisions', (t) => {
  const profile = makeQaProfile(t);
  const ctx = createQaContextFixture(profile);

  const protoBody = JSON.parse(
    '{"clientThreadId":"t1","attachments":[{"id":"a1","kind":"browser","label":"L","capturedAt":1700000000000,"captureScope":{"type":"document-text"},"sourceRef":{"viewId":"v1","__proto__":{"polluted":true}},"content":{"mime":"text/plain","text":"hello","truncated":false}}]}',
  );
  assert.throws(
    () => ctx.captureBatch(protoBody, 'owner-a'),
    err => err?.code === 'INVALID_CAPTURE' && err?.httpStatus === 400,
  );
  assert.equal(({}).polluted, undefined);

  assert.throws(
    () => ctx.captureBatch({
      clientThreadId: 't1',
      attachments: [{ id: 'a2', kind: 'browser', label: 'L', content: { mime: 'text/plain', text: 'hi', truncated: false } }],
    }, 'owner-a'),
    err => err?.code === 'INVALID_CAPTURE' && err?.httpStatus === 400,
  );

  assert.throws(
    () => ctx.registerStored({
      owner: '',
      manifest: { sourceId: 's0', sourceRef: { kind: 'browser', viewId: 'v0' } },
      text: 'x',
      binding: {},
      packet: {},
    }),
    err => err?.code === 'INVALID_CONTEXT',
  );

  // Reader session keys with embedded colons must never collide across (runId, sourceId)
  const route = { conversationId: 'conv-1', clientThreadId: 'th-1', engineId: 'codex', engineProfileId: 'codex-default' };
  const runAB = { ...route, runId: 'a:b', answerId: 'conv-1/a:b' };
  const runA = { ...route, runId: 'a', answerId: 'conv-1/a' };
  const dummyPacket = { packetId: 'p1', binding: { conversationId: 'conv-1', runId: 'a:b', answerId: 'conv-1/a:b' } };
  ctx.registerStored({
    owner: 'owner-a',
    manifest: { sourceId: 'c', hash: '0'.repeat(64), version: 1, clientThreadId: 'th-1', sourceRef: { kind: 'browser', viewId: 'v1' }, shape: { readable: true } },
    text: 'first source body',
    binding: runAB,
    packet: dummyPacket,
  });
  ctx.registerStored({
    owner: 'owner-a',
    manifest: { sourceId: 'b:c', hash: '1'.repeat(64), version: 1, clientThreadId: 'th-1', sourceRef: { kind: 'browser', viewId: 'v2' }, shape: { readable: true } },
    text: 'second source body',
    binding: runA,
    packet: dummyPacket,
  });

  const s1 = ctx.startReader('c', runAB, 'owner-a');
  const s2 = ctx.startReader('b:c', runA, 'owner-a');
  assert.notEqual(s1.readerSessionId, s2.readerSessionId, 'reader sessions with colliding colon concatenations must stay isolated');

  // Direct setSourceStatus must reject bogus state / NaN changedAt
  assert.throws(
    () => ctx.setSourceStatus({ ...route, owner: 'owner-a', sourceId: 'c', state: 'bogus', reason: null, changedAt: null }),
    err => err?.code === 'INVALID_SOURCE_STATUS',
  );
  assert.throws(
    () => ctx.setSourceStatus({ ...route, owner: 'owner-a', sourceId: 'c', state: 'stale', reason: 'fileChanged', changedAt: Number.NaN }),
    err => err?.code === 'INVALID_SOURCE_STATUS',
  );
});

test('5. egdesk-portable-transfer-fixture: blocks live port 39219, dangling user.js symlink, and dot-segment URL normalization bypasses', async (t) => {
  const profile = makeQaProfile(t);
  const baseEnv = {
    EGDESK_QA_PORTABLE_TRANSFER_FIXTURE: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '49328',
  };

  // Live bridge port 39219 must be rejected before creating any temp fixture dir
  let leakedPortable = null;
  try {
    leakedPortable = createPortableTransferFixture({ profile, token: TOKEN, env: { ...baseEnv, EGDESK_QA_FIXTURE_PORT: '39219' } });
  } catch (err) {
    assert.match(String(err?.message || err), /EGDESK_QA_FIXTURE_PORT/);
  } finally {
    if (leakedPortable) {
      const leakedRoot = leakedPortable.snapshot().root;
      try { leakedPortable.dispose(); } finally { fs.rmSync(leakedRoot, { recursive: true, force: true }); }
    }
  }
  assert.equal(leakedPortable, null, 'live bridge port 39219 must be rejected');

  // Dangling symlink at profile/user.js must be refused
  const danglingProfile = makeQaProfile(t);
  fs.symlinkSync(path.join(danglingProfile, 'nonexistent-target.js'), path.join(danglingProfile, 'user.js'));
  assert.throws(
    () => createPortableTransferFixture({ profile: danglingProfile, token: TOKEN, env: baseEnv }),
    /private, canonical and unlinked/,
  );

  const fixture = createPortableTransferFixture({ profile, token: TOKEN, env: baseEnv });
  const root = fixture.snapshot().root;
  t.after(() => {
    try { fixture.dispose(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  const id = fixture.snapshot().seed.profileId;

  for (const [method, badUrl, body, opts] of [
    ['POST', '/profiles/x/../import', { text: fixture.snapshot().seed.importText, filename: 'a.md', dryRun: true }, {}],
    ['POST', `/profiles/x/../${id}/duplicate`, { revision: 2 }, {}],
    ['POST', '/__qa/portable-transfer/x/../control', { operation: 'queue-picker', kind: 'open', result: 'cancel' }, { token: true }],
    ['GET', `/profiles/x/../${id}`, undefined, {}],
  ]) {
    const res = await sendInMemory(fixture, 49328, method, badUrl, body, opts);
    assert.equal(res.status, 403, `${method} ${badUrl} must be blocked`);
    assert.equal(res.body.code, 'QA_PORTABLE_ROUTE_BLOCKED', `${method} ${badUrl}`);
    assert.equal(fixture.snapshot().requests.at(-1).delegated, false);
  }
});

test('6. egdesk-task-gate-fixture: blocks live port 39219, dot-segment routes, oversized control body, __proto__ payloads, accept-held pause leak, and dispose crash', async (t) => {
  const profile = makeQaProfile(t);
  const env = {
    EGDESK_QA_TASK_GATE_FIXTURE: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '49329',
  };

  let leakedTaskGate = null;
  try {
    leakedTaskGate = await createTaskGateFixture({ profile, token: TOKEN, env: { ...env, EGDESK_QA_FIXTURE_PORT: '39219' } });
  } catch (err) {
    assert.match(String(err?.message || err), /nonproduction fixture port/);
  } finally {
    if (leakedTaskGate) {
      const leakedRoot = leakedTaskGate.snapshot().root;
      try { await leakedTaskGate.dispose(); } finally { fs.rmSync(leakedRoot, { recursive: true, force: true }); }
    }
  }
  assert.equal(leakedTaskGate, null, 'live bridge port 39219 must be rejected');

  const fixture = await createTaskGateFixture({ profile, token: TOKEN, env });
  const root = fixture.snapshot().root;
  t.after(async () => {
    try { await fixture.dispose(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Dot-segment URL normalization bypass must be rejected before delegation
  const dotControl = await sendInMemory(fixture, 49329, 'POST', '/__qa/task-gate/x/../control', { action: 'flush' }, { token: true });
  assert.equal(dotControl.status, 400);
  const dotSend = await sendInMemory(fixture, 49329, 'POST', '/chat/x/../send', { message: TASK_GATE_SEED_MESSAGE, clientThreadId: 't1', requestId: 'r1', profileEnabled: false });
  assert.equal(dotSend.status, 403);
  assert.equal(fixture.snapshot().requests.at(-1)?.delegated ?? false, false);

  // Control body > 2048 bytes rejected with 413
  const bigControl = await sendInMemory(fixture, 49329, 'POST', TASK_GATE_CONTROL_ROUTE, JSON.stringify({ action: 'x'.repeat(4096) }), { token: true });
  assert.equal(bigControl.status, 413);

  // __proto__ key in /chat/send rejected cleanly
  const protoSeed = await sendInMemory(
    fixture,
    49329,
    'POST',
    '/chat/send',
    `{"message":"${TASK_GATE_SEED_MESSAGE}","clientThreadId":"t1","requestId":"r1","profileEnabled":false,"__proto__":{"polluted":true}}`,
  );
  assert.equal(protoSeed.status, 400);
  assert.equal(({}).polluted, undefined);

  // Seed normally, hold an invalid /tasks/continue, fail accept-held -> pauseBroadcast must NOT stay stuck true!
  const seeded = await sendInMemory(fixture, 49329, 'POST', '/chat/send', {
    message: TASK_GATE_SEED_MESSAGE,
    clientThreadId: 'qa-audit-room',
    requestId: 'qa-audit-req',
    profileEnabled: false,
  });
  assert.equal(seeded.status, 202);
  assert.equal((await sendInMemory(fixture, 49329, 'POST', TASK_GATE_CONTROL_ROUTE, { action: 'hold-next' }, { token: true })).status, 200);
  const heldReq = sendInMemory(fixture, 49329, 'POST', '/tasks/continue', { boardId: 'invalid-board' });
  for (let i = 0; i < 50 && !fixture.snapshot().held; i++) await new Promise(r => setImmediate(r));
  assert.ok(fixture.snapshot().held, 'request must be held');

  const failedAccept = await sendInMemory(fixture, 49329, 'POST', TASK_GATE_CONTROL_ROUTE, { action: 'accept-held' }, { token: true });
  assert.equal(failedAccept.status, 500);
  assert.equal(fixture.snapshot().pauseBroadcast, false, 'failed accept-held must restore pauseBroadcast');

  // Even if the database file vanishes before dispose(), dispose() must release held request & close cleanly
  const dbPath = fixture.snapshot().database;
  fs.rmSync(dbPath, { force: true });
  await fixture.dispose();
  const heldOutcome = await heldReq;
  assert.equal(heldOutcome.status, 503, 'dispose must still release held request when snapshot fails');
});

test('7. verify-chat-history-restart: honors isolated EGDESK_BRIDGE_PORT, rejects 39219, NaN PIDs/revisions, boolean cursors, and __proto__ checkpoints', async () => {
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };
  const customHttp = createProductionHistoryHttp(fakeFetch, { env: { EGDESK_BRIDGE_PORT: '49555' } });
  await customHttp.health();
  assert.equal(new URL(urls[0]).origin, 'http://127.0.0.1:49555', 'must honor EGDESK_BRIDGE_PORT');

  assert.throws(() => createProductionHistoryHttp(fakeFetch, { env: { EGDESK_BRIDGE_PORT: '39219' } }));
  assert.throws(() => createProductionHistoryHttp(fakeFetch, { port: 39219 }));
  await assert.rejects(() => customHttp.setRoomAgent({ clientThreadId: 't1', profileId: 'agent-1', revision: Number.NaN }));

  const mockHttp = {
    async health() { return { ok: true, appServerReady: false }; },
    async importHistory() { return { imported: true, alreadyImported: false }; },
    async importHistoryOutcome() { return { status: 409, body: {} }; },
    async setRoomAgent() { return { accepted: true, agent: { profileId: 'qa-room-agent-chat-01', revision: null, setAt: 100 } }; },
    async threads() { return { protocolVersion: 1, threads: [], hasMore: false, nextCursor: null }; },
    async history() { return { protocolVersion: 1, events: [], hasMore: false, nextCursor: null, projectionTruncated: false }; },
  };
  await assert.rejects(
    () => seedHistoryRestart({ http: mockHttp, adapter: historyAdapter, dataDir: '/tmp/qa', bridgePid: Number.NaN }),
    /positive integer/,
  );
  await assert.rejects(
    () => seedHistoryRestart({ http: mockHttp, adapter: historyAdapter, dataDir: '', bridgePid: 123 }),
    /dataDir/,
  );

  // Checkpoint with NaN / null seedBridgePid must NOT bypass restart PID check
  const fakeCheckpoint = {
    kind: 'egdesk-production-chat-history-restart-v1',
    dataDir: '/tmp/qa',
    seedBridgePid: Number.NaN,
    clientThreadId: 't1',
    expected: {
      kind: 'egdesk-chat-history-qa-projection-v1',
      clientThreadId: 't1',
      title: 'x',
      thread: { agent: null },
      messages: [{ id: 'm1', role: 'user', rawText: 'EGDESK_QA_HISTORY_1' }],
      attachmentRefs: [{}],
      briefingRefs: [{}],
    },
  };
  await assert.rejects(
    () => verifyHistoryRestart({ http: mockHttp, adapter: historyAdapter, dataDir: '/tmp/qa', bridgePid: 222, checkpoint: fakeCheckpoint }),
    /seed bridge PID/,
  );

  // Checkpoint with __proto__ own key rejected
  const protoCheckpoint = JSON.parse(JSON.stringify({ ...fakeCheckpoint, seedBridgePid: 111 }));
  Object.defineProperty(protoCheckpoint, '__proto__', { value: { polluted: true }, enumerable: true });
  await assert.rejects(
    () => verifyHistoryRestart({ http: mockHttp, adapter: historyAdapter, dataDir: '/tmp/qa', bridgePid: 222, checkpoint: protoCheckpoint }),
    /forbidden key/,
  );

  // Boolean nextCursor (true -> Number(true) === 1 > 0) and non-integer event.seq must be rejected
  const cov = { scope: 'egdesk-local', status: 'complete', reasons: [], nativeHistoryComplete: null };
  const thread = { localConversationId: 'l1', clientThreadId: 'c1', conversationId: 'n1', title: 't', coverage: cov };
  const baseSeed = {
    kind: 'egdesk-canonical-pagination-seed-v1',
    clientThreadId: 'c1',
    localConversationId: 'l1',
    conversationId: 'n1',
    title: 't',
    coverage: cov,
    marker: 'M',
    eventCount: 101,
    firstEventId: 'e1',
    firstEventSeq: 1,
    lastEventId: 'e101',
    lastEventSeq: 101,
    laterBody: { eventId: 'e101', seq: 101, message: {}, run: {} },
  };
  await assert.rejects(
    () => verifyPagedCanonicalHistory({
      async threads() { return { protocolVersion: 1, threads: [thread], hasMore: false, nextCursor: null }; },
      async history() {
        return { protocolVersion: 1, thread, coverage: cov, events: [{ seq: 1, eventId: 'e1' }], hasMore: true, nextCursor: true, projectionTruncated: false };
      },
    }, baseSeed),
    /non-negative integer/,
  );
  await assert.rejects(
    () => verifyPagedCanonicalHistory({
      async threads() { return { protocolVersion: 1, threads: [thread], hasMore: false, nextCursor: null }; },
      async history() {
        return { protocolVersion: 1, thread, coverage: cov, events: [{ seq: Number.POSITIVE_INFINITY, eventId: 'e1' }], hasMore: false, nextCursor: null, projectionTruncated: false };
      },
    }, baseSeed),
    /exclusive/,
  );
});

test('8. verify-windows-terminal: guards TerminalTranscript dimensions/feed, assertConpty shellId, and assertConfirmedExit NaN/zero fields', () => {
  for (const [cols, rows] of [[Number.NaN, 24], [0, 24], [-1, 24], [80, Number.POSITIVE_INFINITY], [2000, 24]]) {
    assert.throws(() => new TerminalTranscript(cols, rows), RangeError);
  }
  const transcript = new TerminalTranscript(80, 24);
  assert.throws(() => transcript.resize(0, 24), RangeError);
  assert.throws(() => transcript.resize(80, Number.NaN), RangeError);
  assert.throws(() => transcript.feed(undefined), TypeError);

  assert.throws(() => assertConpty({
    ok: true,
    usePty: true,
    transport: 'conpty',
    degraded: false,
    resizeSupported: true,
    status: 'RUNNING',
    outputTruncated: false,
  }, undefined), /powershell or cmd/);

  const validStopped = {
    status: 'EXITED',
    exited: true,
    exitConfirmed: true,
    exitSource: 'conpty-worker.native-onExit',
    nativeExitConfirmed: true,
    workerCloseConfirmed: true,
    workerExitCode: 0,
    workerExitSignal: null,
    stopRequested: true,
    exitedAt: 1000,
    exitCode: 0,
  };
  assert.throws(() => assertConfirmedExit({ ...validStopped, exitedAt: 0 }, { stopped: true }));
  assert.throws(() => assertConfirmedExit({ ...validStopped, exitedAt: -5 }, { stopped: true }));
  assert.throws(() => assertConfirmedExit({ ...validStopped, exitCode: Number.NaN }, { stopped: true }));
});

test('9. replay-resource-utilization: eliminates prototype collision, blocks other git repos, symlinks, and NUL paths', (t) => {
  const summary = replayEmpiricalCases([{
    categories: ['overconsumption_or_constraint'],
    matched: { overconsumption_or_constraint: ['toString', '__proto__', 'constructor'] },
    source: { kind: 'toString' },
  }]);
  assert.equal(summary.sourceKindCounts.toString, 1, 'toString must count as numeric 1, not Object.prototype.toString + 1');
  assert.equal(summary.signalFrequency.overconsumption_or_constraint.toString, 1);
  assert.equal(summary.signalFrequency.overconsumption_or_constraint.constructor, 1);
  assert.equal(Object.getOwnPropertyDescriptor(summary.signalFrequency.overconsumption_or_constraint, '__proto__')?.value, 1);
  assert.equal(Object.getPrototypeOf(summary.signalFrequency.overconsumption_or_constraint), Object.prototype);

  // Separate git repo outside EG-Desk must still be refused
  const externalRepo = makeTempDir(t, 'egd-audit-other-repo-');
  fs.mkdirSync(path.join(externalRepo, '.git'), { mode: 0o700 });
  const inOtherRepoFile = path.join(externalRepo, 'cases.json');
  fs.writeFileSync(inOtherRepoFile, JSON.stringify({ cases: [] }), { mode: 0o600 });
  const repoCheck = validateExternalInputPath(inOtherRepoFile);
  assert.equal(repoCheck.ok, false);
  assert.equal(repoCheck.reason, 'inside_git_repo');

  // Symlink input must be refused
  const externalDir = makeTempDir(t, 'egd-audit-ext-');
  const realFile = path.join(externalDir, 'real.json');
  const linkFile = path.join(externalDir, 'link.json');
  fs.writeFileSync(realFile, JSON.stringify({ cases: [] }), { mode: 0o600 });
  fs.symlinkSync(realFile, linkFile);
  const symCheck = validateExternalInputPath(linkFile);
  assert.equal(symCheck.ok, false);
  assert.equal(symCheck.reason, 'symlink_refused');

  // NUL byte path returns clean { ok: false } instead of uncaught TypeError
  const nulCheck = validateExternalInputPath(`${realFile}\0.json`);
  assert.equal(nulCheck.ok, false);
  assert.equal(nulCheck.reason, 'invalid_path');
});

test('10. chaos-action-interleaver: handles NaN minInterruptions, null options/seeds, deep-frozen catalog, and fractional Esc counts', () => {
  // Seed 18 produced 0 interruptions when minInterruptions was NaN
  const sched = generateSeededChaosSchedule({ seed: 18, length: 14, minInterruptions: Number.NaN });
  assert.ok(sched.interruptionCount >= 3, `NaN minInterruptions must fall back to >= 3, got ${sched.interruptionCount}`);

  // Null options and null-prototype seed must not crash
  const fromNull = generateSeededChaosSchedule(null);
  assert.equal(fromNull.length, 14);
  const rng = createSeededRng(Object.create(null));
  const v = rng();
  assert.ok(Number.isFinite(v) && v >= 0 && v < 1);

  // Catalog & invariant entries must be deeply frozen
  assert.equal(Object.isFrozen(CHAOS_ACTION_CATALOG[0]), true);
  assert.equal(Object.isFrozen(ACCEPTED_DESK_INVARIANTS[0]), true);

  // Fractional escStepsToExitFocus must fail single-esc-escape invariant
  const ledger = evaluateChaosInvariantLedger([{ step: 0, action: 'esc', escStepsToExitFocus: 0.5 }]);
  assert.equal(ledger.ok, false);
  assert.equal(ledger.violationCount, 1);
  assert.equal(ledger.violations[0].invariantId, 'single-esc-escape');
});
