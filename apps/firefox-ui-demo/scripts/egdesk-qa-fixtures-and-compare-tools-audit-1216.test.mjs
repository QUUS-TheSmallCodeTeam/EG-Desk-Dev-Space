// Regression tests for Round 20261216 Cycle U3: QA Profile/Fixture/Support & Compare/Benchmark Tooling Audit.
// 임시 이름(승인 대기): egdesk-qa-fixtures-and-compare-tools-audit-1216.test.mjs
// Pure-Node only (0 Firefox spawns, 0 live bridge ports, 0 live profile mutations).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import {
  assertQaFixtureManifest,
  assertQaProfile,
  bootstrapQaProfile,
  canonicalTempRoot,
  LOADER_FILES,
  QA_FIXTURE_DIRECTORY,
  QA_FIXTURE_MANIFEST,
  QA_MARKER_NAME,
  qaProfileSourceFingerprints,
} from './egdesk-chat-qa-profile.mjs';
import {
  assertFreshAccountRoom,
  assertNativeTerminalExit,
  assertPlainRenderedMessage,
  assertRealTurnArtifact,
  ChatProtocolProbe,
} from './egdesk-chat-qa-contract.sys.mjs';
import {
  CHAT_ORIGIN_FILE_CONTROL,
  CHAT_ORIGIN_FILE_SEED,
  createChatOriginFileFixture,
} from './egdesk-chat-origin-file-fixture.mjs';
import {
  chatRunOutputsFixtureEnabled,
  createChatRunOutputsFixture,
} from './egdesk-chat-run-outputs-fixture.mjs';
import {
  assertImported,
  makeSeed,
  readCanonical,
} from './egdesk-chat-history-shape-b-qa-adapter.mjs';
import {
  chromeWithFileEditor,
  fileEditorSelectors,
  readShownFileEditor,
  resolveShownFileEditor,
} from './egdesk-qa-file-editor.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';
import {
  assertFullPublicCheckpoint,
  PAGINATION_SEED_FILE,
  seedCanonicalPagedHistory,
} from './seed-chat-history-pagination.mjs';
import { world as boardWorld } from './egdesk-board-world.support.mjs';
import {
  costOf,
  fastScript,
  journeyWorld,
  ruleJudge,
  runJourneyConversation,
} from './egdesk-real-engine-journey.support.mjs';
import { run as runCameraHarness, section as harnessSection } from './egdesk-perf-camera-harness.support.mjs';
import {
  buildProviders,
  loadScreenInputs,
  main as decisionCompareMain,
  parseArgs as parseDecisionCompareArgs,
  readProviderKey,
} from './egdesk-decision-compare.mjs';
import {
  compareGraphs,
  compareSemantics,
  compareStructure,
  documentCanon,
  documentHash,
  stableJson,
} from './egdesk-ontology-compare.mjs';
import {
  assertDriverExit,
  distribution,
  parseBenchmarkOptions,
  validateMemory,
  verifyBulkPayload,
} from './benchmark-windows-terminal.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = 'owned-u3-audit-1216-unit-token';
const SURFACE_SRC = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const ONTOLOGY_SEED = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));

function makeTempDir(t, prefix = 'egdesk-u3-audit-') {
  const dir = createPrivateQaTempDirectory(prefix);
  t.after(() => {
    assert.equal(path.dirname(dir), canonicalTempRoot());
    assert.ok(path.basename(dir).startsWith(prefix));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeLoaderDir(t) {
  const dir = makeTempDir(t, 'egdesk-u3-loader-');
  for (const name of LOADER_FILES) {
    fs.writeFileSync(path.join(dir, name), `u3 loader ${name}\n`, { mode: 0o600 });
  }
  return dir;
}

function makeBootstrappedProfile(t) {
  const loader = makeLoaderDir(t);
  const res = bootstrapQaProfile({ loaderSource: loader });
  t.after(() => {
    assert.equal(path.dirname(res.profile), canonicalTempRoot());
    assert.ok(path.basename(res.profile).startsWith('egdesk-chat-test-'));
    fs.rmSync(res.profile, { recursive: true, force: true });
  });
  return { ...res, loader };
}

function cleanChildEnv(extra = {}) {
  const env = { ...process.env, EGDESK_FIREFOX_BIN: '/nonexistent', ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

async function sendFixtureReq(fixture, port, method, route, body, options = {}) {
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
  const res = {
    setHeader() {},
    writeHead(code) { status = code; },
    end(value) { text = value === undefined ? '' : String(value); },
  };
  const handled = await fixture.handle(req, res);
  return { handled, status, text, body: text ? JSON.parse(text) : undefined };
}

// ============================================================================
// 1. egdesk-chat-qa-profile.mjs
// ============================================================================

test('1. egdesk-chat-qa-profile: refuses dangling symlink/hardlink fingerprints, symlinked loaderSource, NUL paths, and tampered falsy/proto manifest', (t) => {
  const { profile, loader } = makeBootstrappedProfile(t);

  // Dangling symlink in chrome/JS/eg-desk-surface.uc.js must be refused (not silently null)
  const jsDir = path.join(profile, 'chrome', 'JS');
  fs.mkdirSync(jsDir, { mode: 0o700 });
  const surfaceLink = path.join(jsDir, 'eg-desk-surface.uc.js');
  fs.symlinkSync(path.join(profile, 'nonexistent-surface.js'), surfaceLink);
  assert.throws(() => qaProfileSourceFingerprints(profile), /noncanonical, linked or unowned/);
  fs.unlinkSync(surfaceLink);

  // Hardlinked chrome file must be refused
  const parked = path.join(profile, 'parked-surface.js');
  fs.writeFileSync(parked, '// surface\n', { mode: 0o600 });
  fs.linkSync(parked, surfaceLink);
  assert.throws(() => qaProfileSourceFingerprints(profile), /noncanonical, linked or unowned/);
  fs.unlinkSync(surfaceLink);
  fs.unlinkSync(parked);

  // Symlinked loaderSource directory & trailing slash must be refused BEFORE realpath resolution
  const linkLoader = path.join(canonicalTempRoot(), `egdesk-u3-link-loader-${process.pid}-${Date.now()}`);
  fs.symlinkSync(loader, linkLoader);
  t.after(() => fs.rmSync(linkLoader, { force: true }));
  assert.throws(() => bootstrapQaProfile({ loaderSource: linkLoader }), /real directory/);
  assert.throws(() => bootstrapQaProfile({ loaderSource: `${loader}/` }), /trailing separator/);
  assert.throws(() => bootstrapQaProfile({ loaderSource: `${loader}\0` }), /explicit dedicated loader source/);

  // NUL byte in assertQaProfile refuses cleanly instead of raw ERR_INVALID_ARG_VALUE
  assert.throws(() => assertQaProfile(`${profile}\0`), /Refusing EG-Desk QA profile/);

  // Oversized marker file refused cleanly
  const markerPath = path.join(profile, QA_MARKER_NAME);
  const origMarker = fs.readFileSync(markerPath);
  fs.writeFileSync(markerPath, Buffer.alloc(1024, 0x41));
  assert.throws(() => assertQaProfile(profile), /exact V1 bytes/);
  fs.writeFileSync(markerPath, origMarker);

  // Tampered manifest: array, __proto__, and falsy empty realTurnCwd/backendDataDir must all be refused
  const manifestPath = path.join(profile, QA_FIXTURE_DIRECTORY, QA_FIXTURE_MANIFEST);
  const origManifest = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(origManifest);

  fs.writeFileSync(manifestPath, '[]');
  assert.throws(() => assertQaFixtureManifest(profile), /clean JSON object/);

  fs.writeFileSync(manifestPath, origManifest.replace(/\}\s*$/, ',"__proto__":{"polluted":true}}'));
  assert.throws(() => assertQaFixtureManifest(profile), /clean JSON object/);

  fs.writeFileSync(manifestPath, JSON.stringify({ ...parsed, realTurnCwd: '' }));
  assert.throws(() => assertQaFixtureManifest(profile), /real-turn cwd/);

  fs.writeFileSync(manifestPath, JSON.stringify({ ...parsed, backendDataDir: '' }));
  assert.throws(() => assertQaFixtureManifest(profile), /backend data directory/);

  fs.writeFileSync(manifestPath, JSON.stringify({ ...parsed, deskRecovery: '' }));
  assert.throws(() => assertQaFixtureManifest(profile), /Desk recovery fixture/);

  // Restore valid manifest -> positive control still passes
  fs.writeFileSync(manifestPath, origManifest);
  assert.equal(assertQaFixtureManifest(profile).profile, profile);
});

// ============================================================================
// 2. egdesk-chat-qa-contract.sys.mjs
// ============================================================================

test('2. egdesk-chat-qa-contract: blocks String(undefined) false-green, empty sessionId/exitedAt<=0, hardlinked artifacts, and prototype pollution in ChatProtocolProbe', (t) => {
  // String(undefined) === 'undefined' false-green closed
  assert.throws(() => assertPlainRenderedMessage('undefined', 'undefined', undefined), /must be a string/);
  assert.throws(() => assertPlainRenderedMessage('null', 'null', null), /must be a string/);
  assert.equal(assertPlainRenderedMessage('undefined', 'undefined', 'undefined'), true);

  // assertFreshAccountRoom requires valid previous room IDs
  assert.throws(() => assertFreshAccountRoom({}, {
    localThreadId: 'r1', wireClientThreadId: 'w1', conversationId: null, messageCount: 0, bindingHeld: false,
  }), /fresh empty/);

  // assertNativeTerminalExit rejects undefined sessionId matching missing receipt.sessionId and exitedAt <= 0
  const baseReceipt = {
    status: 'EXITED', exited: true, exitConfirmed: true, exitSource: 'pty.onExit', exitedAt: 1700000000000,
  };
  assert.throws(() => assertNativeTerminalExit(baseReceipt, undefined));
  assert.throws(() => assertNativeTerminalExit({ ...baseReceipt, sessionId: 's1', exitedAt: 0 }, 's1'));
  assert.throws(() => assertNativeTerminalExit({ ...baseReceipt, sessionId: 's1', exitedAt: -10 }, 's1'));
  assert.equal(assertNativeTerminalExit({ ...baseReceipt, sessionId: 's1' }, 's1'), true);

  // assertRealTurnArtifact rejects hardlinked file and boolean verifiedAt
  const { profile, realTurnCwd } = makeBootstrappedProfile(t);
  const file = path.join(realTurnCwd, 'note.txt');
  const hardCopy = path.join(realTurnCwd, 'note-hard.txt');
  fs.writeFileSync(file, 'ok\n', { mode: 0o600 });
  const artifact = {
    id: 'a1', type: 'file', target: { path: file }, status: 'available', relation: 'referenced',
    sourceItemId: 'm1', conversationId: 'c1', runId: 'r1', answerId: 'c1/r1', verifiedAt: new Date().toISOString(),
  };
  assert.equal(assertRealTurnArtifact(profile, artifact), file);
  assert.throws(() => assertRealTurnArtifact(profile, { ...artifact, verifiedAt: true }), /explicit/);
  assert.throws(() => assertRealTurnArtifact(profile, { ...artifact, id: '' }), /explicit/);
  fs.linkSync(file, hardCopy);
  assert.throws(() => assertRealTurnArtifact(profile, artifact), /user-owned regular file/);
  fs.unlinkSync(hardCopy);

  // ChatProtocolProbe blocks __proto__/constructor/prototype IDs & details, handles toString safely
  const probe = new ChatProtocolProbe();
  const ev = (seq, event, details = {}, itemId) => ({
    type: 'chat.event', v: 2, provider: 'codex', streamId: 's1', seq,
    conversationId: 'c1', runId: 'r1', answerId: 'c1/r1', event, details, ...(itemId ? { itemId } : {}),
  });
  probe.ingest(ev(1, 'run.started'));
  assert.throws(() => probe.ingest(ev(2, 'message.delta', { messageId: '__proto__', delta: 'pwn' })), /forbidden/);
  assert.throws(() => probe.ingest(ev(3, 'activity.started', { id: 'constructor' })), /forbidden/);
  assert.throws(() => probe.ingest(ev(4, 'activity.started', JSON.parse('{"id":"act-1","__proto__":{"polluted":1}}'))), /forbidden/);
  assert.equal(({}).polluted, undefined);

  // 'toString' as messageId must NOT touch Object.prototype.toString
  const origToStringText = Object.prototype.toString.text;
  probe.ingest(ev(5, 'message.delta', { messageId: 'toString', delta: 'hello' }));
  assert.equal(Object.prototype.toString.text, origToStringText);
  assert.equal(probe.byRun('r1').messages.toString.text, 'hello');

  // artifact.available clones artifact so external mutation does not alter probe state
  const art = { id: 'art-1', target: { path: '/qa/a' } };
  probe.ingest(ev(6, 'artifact.available', { artifact: art }));
  art.id = 'mutated';
  assert.equal(probe.byRun('r1').artifacts[0].id, 'art-1');
});

// ============================================================================
// 3. egdesk-chat-origin-file-fixture.mjs
// ============================================================================

test('3. egdesk-chat-origin-file-fixture: blocks live ports/dangling prefs symlink, dot-segment bypass, oversized control, __proto__, seed lock race, and dispose crash', async (t) => {
  const baseEnv = {
    EGDESK_QA_CHAT_ORIGIN_FILE_FIXTURE: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '49331',
  };

  // Reserved live/debug ports refused with zero mkdtemp side effects
  const { profile: pPort } = makeBootstrappedProfile(t);
  const mkdtempSpy = t.mock.method(fs, 'mkdtempSync', () => assert.fail('must not create temp dir before validation'));
  for (const port of ['39218', '39219', '2828', '6000']) {
    await assert.rejects(createChatOriginFileFixture({
      profile: pPort, token: TOKEN, env: { ...baseEnv, EGDESK_QA_FIXTURE_PORT: port },
    }));
  }

  // Dangling symlink at profile/prefs.js refused with zero mkdtemp side effects
  fs.symlinkSync(path.join(pPort, 'nonexistent-prefs.js'), path.join(pPort, 'prefs.js'));
  await assert.rejects(
    createChatOriginFileFixture({ profile: pPort, token: TOKEN, env: baseEnv }),
    /pre-existing preferences/,
  );
  assert.equal(mkdtempSpy.mock.callCount(), 0);
  mkdtempSpy.mock.restore();

  // Normal setup for HTTP/lifecycle security checks
  const { profile } = makeBootstrappedProfile(t);
  const fixture = await createChatOriginFileFixture({ profile, token: TOKEN, env: baseEnv });
  const root = fixture.snapshot().root;
  t.after(async () => {
    try { await fixture.dispose(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Dot-segment URL normalization bypasses blocked
  const dotCtrl = await sendFixtureReq(fixture, 49331, 'POST', '/__qa/chat-origin-file/x/../control', { action: 'prepare-room', clientThreadId: 'r1' }, { token: true });
  assert.equal(dotCtrl.status, 400);
  const dotSend = await sendFixtureReq(fixture, 49331, 'POST', '/chat/x/../send', { message: CHAT_ORIGIN_FILE_SEED });
  assert.equal(dotSend.status, 403);

  // Oversized control payload rejected with 413
  const bigCtrl = await sendFixtureReq(fixture, 49331, 'POST', CHAT_ORIGIN_FILE_CONTROL, JSON.stringify({ action: 'x'.repeat(4096) }), { token: true });
  assert.equal(bigCtrl.status, 413);

  // __proto__ payload in /chat/send rejected with 400
  const protoSend = await sendFixtureReq(
    fixture,
    49331,
    'POST',
    '/chat/send',
    `{"message":"${CHAT_ORIGIN_FILE_SEED}","clientThreadId":"r1","__proto__":{"polluted":true}}`,
  );
  assert.equal(protoSend.status, 400);
  assert.equal(({}).polluted, undefined);

  // Concurrent rejected /chat/send must NOT clear active seedStarting lock (ownsSeedLock fix)
  assert.equal((await sendFixtureReq(fixture, 49331, 'POST', CHAT_ORIGIN_FILE_CONTROL, { action: 'prepare-room', clientThreadId: 'qa-race-room' }, { token: true })).status, 200);
  const view = (await sendFixtureReq(fixture, 49331, 'POST', '/v1/files/projects/room-default', { roomId: 'qa-race-room' })).body.result;
  const expectedRoomProject = {
    roomId: view.roomId, status: view.status, source: view.source,
    boardId: view.inheritance.boardId, projectId: view.project.projectId, rootId: view.project.rootId,
  };
  const validSendBody = {
    message: CHAT_ORIGIN_FILE_SEED, clientThreadId: 'qa-race-room', requestId: 'req-race-1',
    profileEnabled: false, expectedRoomProject,
  };
  // Pause req1's stream right after passing the seedStarting check? No, chatHandler runs async after seedStarting=true,
  // so firing req1, req2 (invalid seed), and req3 (duplicate valid seed) in the same tick exercises the lock race!
  const [r1, r2, r3] = await Promise.all([
    sendFixtureReq(fixture, 49331, 'POST', '/chat/send', validSendBody),
    sendFixtureReq(fixture, 49331, 'POST', '/chat/send', { message: 'WRONG_SEED', clientThreadId: 'qa-race-room' }),
    sendFixtureReq(fixture, 49331, 'POST', '/chat/send', { ...validSendBody, requestId: 'req-race-3' }),
  ]);
  assert.equal(r1.status, 202);
  assert.equal(r2.status, 403);
  assert.equal(r3.status, 403, 'rejected concurrent req2 must not unlock req1 so req3 can slip in');

  // Even if database file disappears before dispose(), dispose() still sets disposed=true and closes cleanly
  fs.rmSync(fixture.snapshot().database, { force: true });
  await fixture.dispose();
  assert.equal((await sendFixtureReq(fixture, 49331, 'GET', '/chat/state')).status, 503);
});

// ============================================================================
// 4. egdesk-chat-run-outputs-fixture.mjs
// ============================================================================

test('4. egdesk-chat-run-outputs-fixture: enforces port/mode isolation, slash-free IDs, __proto__ query hygiene, and seed rollback', () => {
  const validEnv = { EGDESK_QA_RUN_OUTPUTS_FIXTURE: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_REAL_TURN: '0' };
  assert.throws(() => chatRunOutputsFixtureEnabled(null));
  for (const badPatch of [
    { EGDESK_QA_FIXTURE_PORT: '39218' },
    { EGDESK_QA_FIXTURE_PORT: '39219' },
    { EGDESK_QA_FIXTURE_PORT: '2828' },
    { EGDESK_QA_FIXTURE_PORT: '6000' },
    { EGDESK_QA_TASK_GATE_FIXTURE: '1' },
    { EGDESK_QA_CHAT_ORIGIN_FILE_FIXTURE: '1' },
    { EGDESK_QA_BROWSER_RELAY: '1' },
  ]) {
    assert.throws(() => chatRunOutputsFixtureEnabled({ ...validEnv, ...badPatch }), JSON.stringify(badPatch));
  }

  // Slash in conversationId/runId rejected (prevents answerId collision a/b + c == a + b/c)
  const runs = new Map();
  let failEnvelope = false;
  const f = createChatRunOutputsFixture({
    runs,
    env: validEnv,
    envelope() { if (failEnvelope) throw new Error('boom'); },
  });
  const slashRun = {
    scenario: 'RUN_OUTPUTS', conversationId: 'conv/1', runId: 'run-1',
    answerId: 'conv/1/run-1', status: 'running', activities: new Map(), messages: new Map(), pendingApprovals: [],
  };
  runs.set(slashRun.runId, slashRun);
  assert.throws(() => f.seed(slashRun), TypeError);

  // Partial seed failure forgets retained bytes from RunOutputStore
  failEnvelope = true;
  const failRun = {
    scenario: 'RUN_OUTPUTS', conversationId: 'conv-1', runId: 'run-fail',
    answerId: 'conv-1/run-fail', status: 'running', activities: new Map(), messages: new Map(), pendingApprovals: [],
  };
  runs.set(failRun.runId, failRun);
  assert.throws(() => f.seed(failRun), /boom/);
  assert.equal(f.stats().retainedBytes, 0, 'failed seed must roll back RunOutputStore');

  // __proto__ query parameter rejected cleanly and never stored as own key in stats().requests
  const badUrl = new URL('http://fixture.invalid/chat/command-output?__proto__=pwn&conversationId=c&runId=r&itemId=i');
  const resp = f.route('GET', badUrl);
  assert.equal(resp.status, 400);
  const recordedQuery = f.stats().requests.at(-1).query;
  assert.equal(Object.hasOwn(recordedQuery, '__proto__'), false);

  // Missing searchParams handled safely without uncaught TypeError
  assert.equal(f.route('GET', { pathname: '/chat/command-output' }).status, 400);
});

// ============================================================================
// 5. egdesk-chat-history-shape-b-qa-adapter.mjs
// ============================================================================

test('5. egdesk-chat-history-shape-b-qa-adapter: rejects boolean/cyclic cursors, NaN seq/firstSeq, __proto__ payloads, and false-green empty/undefined assertions', async () => {
  const cov = { scope: 'egdesk-local', status: 'complete', reasons: [], nativeHistoryComplete: true };
  const thread = { localConversationId: 'l1', clientThreadId: 't1', conversationId: 'n1', title: 'T', coverage: cov };

  // Empty clientThreadId rejected
  await assert.rejects(() => readCanonical({ threads: async () => ({}) }, ''), /clientThreadId/);

  // Cyclic thread listing cursor (A -> B -> A) rejected immediately
  let threadCalls = 0;
  await assert.rejects(() => readCanonical({
    async threads({ cursor }) {
      threadCalls++;
      return { protocolVersion: 1, threads: [], hasMore: true, nextCursor: cursor === 'A' ? 'B' : 'A' };
    },
  }, 't1'), /stalled/);
  assert.ok(threadCalls <= 3, `cyclic cursor must stop promptly, made ${threadCalls} calls`);

  // Boolean nextCursor (true -> Number(true) === 1) rejected
  await assert.rejects(() => readCanonical({
    async threads() { return { protocolVersion: 1, threads: [thread], hasMore: false, nextCursor: null }; },
    async history() {
      return { protocolVersion: 1, thread, coverage: cov, runs: [], messages: [], events: [{ seq: 1, eventId: 'e1' }], hasMore: true, nextCursor: true, projectionTruncated: false };
    },
  }, 't1'), /non-negative integer/);

  // NaN run.firstSeq rejected
  await assert.rejects(() => readCanonical({
    async threads() { return { protocolVersion: 1, threads: [thread], hasMore: false, nextCursor: null }; },
    async history() {
      return { protocolVersion: 1, thread, coverage: cov, runs: [{ localRunId: 'lr1', firstSeq: Number.NaN }], messages: [], events: [{ seq: 1, eventId: 'e1' }], hasMore: false, nextCursor: null, projectionTruncated: false };
    },
  }, 't1'), /firstSeq/);

  // __proto__ payload rejected
  await assert.rejects(() => readCanonical({
    async threads() { return JSON.parse('{"protocolVersion":1,"threads":[],"hasMore":false,"__proto__":{"polluted":1}}'); },
  }, 't1'), /forbidden key/);

  // assertImported rejects undefined localConversationId === undefined and empty / NaN events
  const { importRequest } = makeSeed();
  const origRun = importRequest.snapshot.runs[0];
  const baseObserved = {
    thread: { localConversationId: 'local-1', conversationId: importRequest.snapshot.conversationId },
    coverage: cov,
    runs: [{ ...origRun, localRunId: 'lr-1' }],
    messages: origRun.messages.map((m, i) => ({ ...m, localMessageId: `lm-${i}`, localRunId: 'lr-1', requestId: origRun.requestId, rawText: m.text })),
    attachmentRefs: origRun.contextCaptures,
    briefingRefs: [origRun.briefing],
    events: [{ seq: 1, eventId: 'e1' }],
  };
  const baseReceipt = { imported: true, alreadyImported: false, clientThreadId: importRequest.clientThreadId, localConversationId: 'local-1', coverage: cov };
  assert.equal(assertImported({ importRequest, receipt: baseReceipt, observed: baseObserved }), true);

  assert.throws(() => assertImported({
    importRequest,
    receipt: { ...baseReceipt, localConversationId: undefined },
    observed: { ...baseObserved, thread: { ...baseObserved.thread, localConversationId: undefined } },
  }), /localConversationId/);
  assert.throws(() => assertImported({ importRequest, receipt: baseReceipt, observed: { ...baseObserved, events: [] } }), /must include events/);
  assert.throws(() => assertImported({ importRequest, receipt: baseReceipt, observed: { ...baseObserved, events: [{ seq: Number.NaN }] } }), /ascending integer seq/);
});

// ============================================================================
// 6. egdesk-qa-file-editor.mjs
// ============================================================================

test('6. egdesk-qa-file-editor: blocks selector injection, hidden textarea false positive, string-fn injection, and NaN/Infinity loadTimeoutMs', async () => {
  for (const bad of ['', '   ', '#c, *', '#c\n.other', '#c\0']) {
    assert.throws(() => fileEditorSelectors(bad, 'textarea'), /File Card selector/);
  }

  // Hidden textarea with hidden CodeMirror host must return null (neither editor shown)
  const bothHiddenCard = {
    querySelector: sel => (sel === '[data-testid="file-editor"]' ? { hidden: true, value: 'x' } : { hidden: true, querySelector: () => null }),
  };
  assert.equal(readShownFileEditor(bothHiddenCard), null);

  // Non-function fn injection refused before calling evaluateChrome
  let evalCalls = 0;
  const spyHarness = { evaluateChrome(src) { evalCalls++; return runInNewContext(`(${src})()`, {}); } };
  assert.throws(() => chromeWithFileEditor(spyHarness, '() => evil()'), TypeError);
  assert.throws(() => chromeWithFileEditor(null, () => 1), TypeError);
  assert.throws(() => chromeWithFileEditor(spyHarness, () => 1, () => {}), TypeError);
  assert.equal(evalCalls, 0);

  // Invalid loadTimeoutMs and selector refused before evaluateChrome
  for (const badTimeout of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY, '5000']) {
    await assert.rejects(() => resolveShownFileEditor(spyHarness, '#card', { loadTimeoutMs: badTimeout }), RangeError);
  }
  await assert.rejects(() => resolveShownFileEditor(spyHarness, '#c, *'), /File Card selector/);
  assert.equal(evalCalls, 0);
});

// ============================================================================
// 7. egdesk-qa-platform.mjs
// ============================================================================

test('7. egdesk-qa-platform: rejects coercive/overlong prefix, enforces 0o700, and refuses TMPDIR inside live app-data', (t) => {
  assert.throws(() => createPrivateQaTempDirectory({ toString: () => 'egdesk-coerce-' }), /Invalid QA temp prefix/);
  assert.throws(() => createPrivateQaTempDirectory(`egdesk-${'a'.repeat(70)}-`), /Invalid QA temp prefix/);

  const created = createPrivateQaTempDirectory('egdesk-u3-plat-');
  t.after(() => fs.rmSync(created, { recursive: true, force: true }));
  assert.equal(fs.lstatSync(created).mode & 0o777, 0o700);

  // Isolated subprocess with synthetic HOME and TMPDIR pointing to HOME/Library/Application Support/eg-desk
  const fakeHome = makeTempDir(t, 'egdesk-u3-home-');
  const fakeLiveData = path.join(fakeHome, 'Library', 'Application Support', 'eg-desk');
  fs.mkdirSync(fakeLiveData, { recursive: true, mode: 0o700 });
  const check = spawnSync(
    process.execPath,
    ['-e', `import { createPrivateQaTempDirectory } from ${JSON.stringify(new URL('./egdesk-qa-platform.mjs', import.meta.url).href)}; createPrivateQaTempDirectory('egdesk-u3-bad-');`],
    { encoding: 'utf8', env: cleanChildEnv({ HOME: fakeHome, TMPDIR: fakeLiveData }) },
  );
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /live user profile or app-data/);
  assert.deepEqual(fs.readdirSync(fakeLiveData), [], 'must not create any dir inside live app-data');
});

// ============================================================================
// 8. bootstrap-egdesk-chat-test-profile.mjs
// ============================================================================

test('8. bootstrap-egdesk-chat-test-profile: inert on import, validates CLI args strictly, and runs cleanly as CLI', async (t) => {
  const prevExitCode = process.exitCode;
  const mod = await import('./bootstrap-egdesk-chat-test-profile.mjs');
  assert.equal(process.exitCode, prevExitCode, 'importing bootstrap CLI must not mutate process.exitCode');
  const { parseBootstrapArgs, runBootstrapCli } = mod;
  assert.equal(typeof parseBootstrapArgs, 'function');
  assert.equal(typeof runBootstrapCli, 'function');

  assert.throws(() => parseBootstrapArgs(['--loader-source'], {}), /Usage:/);
  assert.throws(() => parseBootstrapArgs(['--loader-source', '--desk-recovery'], {}), /Usage:/);
  assert.throws(() => parseBootstrapArgs(['--loader-source', '/tmp/a\0b'], {}), /Usage:/);
  assert.throws(() => parseBootstrapArgs([], { EGDESK_QA_LOADER_SOURCE: '   ' }), /personal profiles are not searched/);
  assert.throws(() => parseBootstrapArgs(['--loader-source', '/tmp/x', '--desk-recovery', 'corrupt'], {}), /EGDESK_QA_STATE_FIXTURES=1/);

  const loader = makeLoaderDir(t);
  let out = '', err = '';
  const code = runBootstrapCli(['--loader-source', loader], {}, {
    stdout: s => { out += s; },
    stderr: s => { err += s; },
  });
  assert.equal(code, 0, err);
  const created = JSON.parse(out);
  t.after(() => fs.rmSync(created.profile, { recursive: true, force: true }));
  assert.equal(assertQaProfile(created.profile), created.profile);

  // Real subprocess invocation verifies import.meta.url guard activates on direct CLI run
  const cliRun = spawnSync(
    process.execPath,
    [path.join(HERE, 'bootstrap-egdesk-chat-test-profile.mjs'), '--loader-source', loader],
    { encoding: 'utf8', env: cleanChildEnv() },
  );
  assert.equal(cliRun.status, 0, cliRun.stderr);
  const cliCreated = JSON.parse(cliRun.stdout);
  t.after(() => fs.rmSync(cliCreated.profile, { recursive: true, force: true }));
  assert.equal(assertQaProfile(cliCreated.profile), cliCreated.profile);
});

// ============================================================================
// 9. seed-chat-history-pagination.mjs
// ============================================================================

test('9. seed-chat-history-pagination: guards checkpoint __proto__, non-integer/boolean cursors, invalid dataDir/now, arbitrary helper module, and dangling checkpoint symlink', (t) => {
  assert.throws(
    () => assertFullPublicCheckpoint(JSON.parse('{"a":1,"__proto__":{"polluted":1}}'), { a: 1 }, 'ckpt'),
    /forbidden key/,
  );

  // Relative dataDir, NUL dataDir, and NaN now rejected
  assert.throws(() => seedCanonicalPagedHistory({ openChatStore() {}, dataDir: 'relative/path', ownerScope: 'local' }), /absolute dataDir/);
  assert.throws(() => seedCanonicalPagedHistory({ openChatStore() {}, dataDir: '/tmp/a\0b', ownerScope: 'local' }), /absolute dataDir/);
  assert.throws(() => seedCanonicalPagedHistory({ openChatStore() {}, dataDir: '/synthetic/dir', ownerScope: 'local', now: Number.NaN }), /positive integer/);

  // Boolean nextCursor (true -> Number(true) === 1) and non-integer seq rejected in allEvents
  const makeCapturingBadStore = (listEventsFn) => () => {
    let thread;
    return {
      createConversation(arg) { thread = { localConversationId: 'l1', ...arg, conversationId: null }; return thread; },
      bindNative({ conversationId }) { thread.conversationId = conversationId; },
      appendMessage() {},
      appendEvent() {},
      getConversation: () => thread,
      listEvents: listEventsFn,
      close() {},
    };
  };
  assert.throws(() => seedCanonicalPagedHistory({
    openChatStore: makeCapturingBadStore(() => ({ events: [{ seq: 1, eventId: 'e1' }], hasMore: true, nextCursor: true })),
    dataDir: '/synthetic/dir',
    ownerScope: 'local',
    now: 1000,
  }), /non-negative integer/);
  assert.throws(() => seedCanonicalPagedHistory({
    openChatStore: makeCapturingBadStore(() => ({ events: [{ seq: Number.POSITIVE_INFINITY, eventId: 'e1' }], hasMore: false, nextCursor: null })),
    dataDir: '/synthetic/dir',
    ownerScope: 'local',
    now: 1000,
  }), /exclusive/);

  // CLI rejects arbitrary helper module (only egdesk-chat-store.mjs allowed) and dangling checkpoint symlink before creating SQLite
  const { profile, backendDataDir } = makeBootstrappedProfile(t);
  const wrongModule = path.resolve(HERE, '../helper/egdesk-private-files.mjs');
  const wrongModRun = spawnSync(
    process.execPath,
    [path.join(HERE, 'seed-chat-history-pagination.mjs'), '--profile', profile, '--store-module', wrongModule, '--owner-scope', 'local-desktop-v1'],
    { encoding: 'utf8', env: cleanChildEnv({ EGDESK_DATA_DIR: backendDataDir }) },
  );
  assert.notEqual(wrongModRun.status, 0);
  assert.match(wrongModRun.stderr, /egdesk-chat-store\.mjs/);

  // Symlinked EGDESK_DATA_DIR rejected
  const dataDirLink = path.join(canonicalTempRoot(), `egdesk-u3-data-link-${process.pid}-${Date.now()}`);
  fs.symlinkSync(backendDataDir, dataDirLink);
  t.after(() => fs.rmSync(dataDirLink, { force: true }));
  const storeMod = path.resolve(HERE, '../helper/egdesk-chat-store.mjs');
  const symEnvRun = spawnSync(
    process.execPath,
    [path.join(HERE, 'seed-chat-history-pagination.mjs'), '--profile', profile, '--store-module', storeMod, '--owner-scope', 'local-desktop-v1'],
    { encoding: 'utf8', env: cleanChildEnv({ EGDESK_DATA_DIR: dataDirLink }) },
  );
  assert.notEqual(symEnvRun.status, 0);
  assert.match(symEnvRun.stderr, /EGDESK_DATA_DIR/);

  // Dangling symlink at pagination seed checkpoint rejected BEFORE any SQLite DB is written
  fs.symlinkSync(path.join(backendDataDir, 'nonexistent-seed.json'), path.join(backendDataDir, PAGINATION_SEED_FILE));
  const danglingRun = spawnSync(
    process.execPath,
    [path.join(HERE, 'seed-chat-history-pagination.mjs'), '--profile', profile, '--store-module', storeMod, '--owner-scope', 'local-desktop-v1'],
    { encoding: 'utf8', env: cleanChildEnv({ EGDESK_DATA_DIR: backendDataDir }) },
  );
  assert.notEqual(danglingRun.status, 0);
  assert.match(danglingRun.stderr, /already exists/);
  assert.equal(fs.existsSync(path.join(backendDataDir, 'chat')), false, 'must fail before creating chat SQLite');
});

// ============================================================================
// 10. egdesk-board-world.support.mjs
// ============================================================================

test('10. egdesk-board-world.support: double remove() preserves siblings, removeEventListener works, attrs/classList resist prototype/empty bugs, manualMove rejects NaN', async () => {
  const WorkbenchArrange = await import('../overlay/resources/EGDeskWorkbenchArrange.sys.mjs');
  const w = boardWorld({ WorkbenchArrange, http: async () => ({ status: 200, body: {} }), grant: () => true });

  // Double remove() on first child must NOT splice the last unrelated sibling
  const parent = w.doc.createElementNS('', 'div');
  const a = w.doc.createElementNS('', 'div');
  const b = w.doc.createElementNS('', 'div');
  parent.append(a, b);
  a.remove();
  a.remove();
  assert.deepEqual(parent.kids, [b], 'second remove() must not delete sibling b');
  assert.equal(a.parentNode, null);

  // removeEventListener actually removes listener
  let clicks = 0;
  const onClick = () => { clicks++; };
  b.addEventListener('click', onClick);
  b.fire('click');
  b.removeEventListener('click', onClick);
  b.fire('click');
  assert.equal(clicks, 1);

  // classList on empty class and prototype attrs
  assert.equal(b.classList.contains(''), false);
  assert.equal(b.hasAttribute('toString'), false);
  assert.equal(b.getAttribute('toString'), null);

  // manualMove rejects NaN dx and unknown card ID
  assert.throws(() => w.manualMove('vA', Number.NaN), /finite/);
  assert.throws(() => w.manualMove('nonexistent-card', 10), /unknown card/);
});

// ============================================================================
// 11. egdesk-real-engine-journey.support.mjs
// ============================================================================

test('11. egdesk-real-engine-journey.support: validates fastScript/ruleJudge/commandMs, fixes byFamily prototype collision and concurrent command kill attribution', async (t) => {
  const dummyScript = { set: 's', conversations: [{ id: 'c1', turns: [{ say: 'hi', whileRunning: { afterMs: 5000 } }] }] };
  for (const bad of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
    assert.throws(() => fastScript(dummyScript, { afterMs: bad }), RangeError);
  }
  assert.throws(() => ruleJudge('not-a-fn'), TypeError);

  const w = journeyWorld(t, { turns: [] }, { virtualClock: false, commandMs: () => 5000 });
  assert.throws(() => runJourneyConversation(w, dummyScript, 'missing-id'), /Unknown journey conversation/);

  // byFamily resists Object.prototype collisions (toString, constructor, __proto__)
  w.decisionRows.push(
    { names: ['toString_1'], est: 10 },
    { names: ['constructor_2'], est: 10 },
    { names: ['__proto__'], est: 10 },
  );
  const cost = costOf(w, { turns: [] });
  assert.equal(cost.byFamily.toString, 1);
  assert.equal(cost.byFamily.constructor, 1);
  assert.equal(Object.getOwnPropertyDescriptor(cost.byFamily, '__proto__')?.value, 1);
  assert.equal(Object.getPrototypeOf(cost.byFamily), Object.prototype);

  // Concurrent runnerSpawn commands: killing cmd1 must record killedAfterMs on commands[0], not commands[1]
  const c1 = w.deps.runnerSpawn('/bin/sh', ['-c', 'sleep 10 && echo one']);
  const c2 = w.deps.runnerSpawn('/bin/sh', ['-c', 'sleep 10 && echo two']);
  let c1StderrEnded = false;
  c1.stderr.on('end', () => { c1StderrEnded = true; });
  c1.stderr.resume();
  c1.kill('SIGTERM');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof w.commands[0].killedAfterMs, 'number', 'first command must receive its own kill timestamp');
  assert.equal(w.commands[1].killedAfterMs, null, 'second command must remain unkilled');
  assert.equal(c1StderrEnded, true, 'stderr must close when command ends');
  c2.kill('SIGTERM');

  // Invalid commandMs return value rejected cleanly
  const badW = journeyWorld(t, { turns: [] }, { virtualClock: false, commandMs: () => Number.NaN });
  assert.throws(() => badW.deps.runnerSpawn('/bin/sh', ['-c', 'sleep 1']), RangeError);
});

// ============================================================================
// 12. egdesk-perf-camera-harness.support.mjs
// ============================================================================

test('12. egdesk-perf-camera-harness.support: blocks code injection via `on` arg and rejects zero/NaN/negative hz, reverse, and jumpZoom', () => {
  delete globalThis.__u3CameraInjected;
  try {
    runCameraHarness(SURFACE_SRC, 'true } }); globalThis.__u3CameraInjected = 1; ({ a: { b: false', { reverse: [0.1, 0.9] });
    assert.equal(globalThis.__u3CameraInjected, undefined, 'non-boolean `on` must be coerced via Boolean(on), never interpolated raw');
  } finally {
    delete globalThis.__u3CameraInjected;
  }

  for (const badHz of [0, -60, Number.NaN, Number.POSITIVE_INFINITY, '120']) {
    assert.throws(() => runCameraHarness(SURFACE_SRC, false, { hz: badHz }), RangeError);
  }
  for (const badRev of [[Number.NaN, 1], [1], [0, 1], 'bad']) {
    assert.throws(() => runCameraHarness(SURFACE_SRC, false, { reverse: badRev }), RangeError);
  }
  for (const badJump of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
    assert.throws(() => runCameraHarness(SURFACE_SRC, false, { jumpZoom: badJump }), RangeError);
  }
  assert.throws(() => harnessSection(null, 'a', 'b'));
  assert.throws(() => harnessSection('abc', 'a', 'c', -1));
});

// ============================================================================
// 13. egdesk-decision-compare.mjs
// ============================================================================

test('13. egdesk-decision-compare: blocks prototype pollution, symlink key/out/module access, empty int/only values, and env secret leaks in --dry', async (t) => {
  // parseArgs blocks forbidden keys, empty numeric values, hex numbers, and empty --only
  assert.throws(() => parseDecisionCompareArgs(['--key-file', 'constructor=/tmp/k']), /--key-file/);
  assert.throws(() => parseDecisionCompareArgs(['--key-file', 'prototype=/tmp/k']), /--key-file/);
  assert.throws(() => parseDecisionCompareArgs(['--providers', '__proto__']), /forbidden/);
  assert.throws(() => parseDecisionCompareArgs(['--pause-ms', '']), /needs a value/);
  assert.throws(() => parseDecisionCompareArgs(['--pause-ms', '0x10']), /--pause-ms/);
  assert.throws(() => parseDecisionCompareArgs(['--only', ',,,']), /--only/);

  // readProviderKey resists prototype names (toString/constructor) and symlinked key/dataDir files
  assert.equal(readProviderKey('toString', { env: {} }), null);
  assert.equal(readProviderKey('constructor', { env: {} }), null);

  const dir = makeTempDir(t, 'egdesk-u3-dec-');
  const realKey = path.join(dir, 'real.env');
  const linkKey = path.join(dir, 'link.env');
  const secretVal = 'sk-u3audit-SECRETKEY1234567890ABCDEF';
  fs.writeFileSync(realKey, `OPENAI_API_KEY=${secretVal}\n`, { mode: 0o600 });
  fs.symlinkSync(realKey, linkKey);
  assert.equal(readProviderKey('openai', { env: {}, keyFiles: { openai: realKey } })?.key, secretVal);
  assert.equal(readProviderKey('openai', { env: {}, keyFiles: { openai: linkKey } }), null, 'symlinked --key-file must be refused');

  // Symlinked --out target must NEVER be overwritten
  const victim = path.join(dir, 'victim.txt');
  const outLink = path.join(dir, 'out-link.json');
  fs.writeFileSync(victim, 'DO_NOT_OVERWRITE', { mode: 0o600 });
  fs.symlinkSync(victim, outLink);
  await assert.rejects(
    decisionCompareMain(['--dry', '--only', 'S1', '--out', outLink], { env: {}, print() {}, printError() {} }),
    /symlink/,
  );
  assert.equal(fs.readFileSync(victim, 'utf8'), 'DO_NOT_OVERWRITE');

  // Normal --out creates file with mode 0o600
  const safeOut = path.join(dir, 'dry-out.json');
  assert.equal(await decisionCompareMain(['--dry', '--only', 'S1', '--out', safeOut], { env: {}, print() {}, printError() {} }), 0);
  assert.equal(fs.lstatSync(safeOut).mode & 0o777, 0o600);

  // Symlinked --provider-module refused by default loader
  const realMod = path.join(dir, 'real-mod.mjs');
  const linkMod = path.join(dir, 'link-mod.mjs');
  fs.writeFileSync(realMod, 'export function createCompareProvider() { return null; }\n', { mode: 0o600 });
  fs.symlinkSync(realMod, linkMod);
  await assert.rejects(
    buildProviders(parseDecisionCompareArgs(['--providers', 'none', '--provider-module', linkMod]), { env: {} }),
    /symlink/,
  );

  // --dry refuses to output if an env secret appears in the result (previously emit(result, []) skipped env secrets!)
  const leakyScenarios = path.join(dir, 'leaky-scenarios.json');
  fs.writeFileSync(leakyScenarios, JSON.stringify([{
    id: `L1-${secretVal}`, state: 'seed', text: 'check', tasks: ['context'],
    expect: { context: { answerType: ['general'], timeIntent: ['any'] } },
  }]), { mode: 0o600 });
  await assert.rejects(
    decisionCompareMain(['--dry', '--scenarios', leakyScenarios], { env: { OPENAI_API_KEY: secretVal }, print() {}, printError() {} }),
    /credential value/,
  );

  // --provider-module reading env directly (without calling readKey) still has its env secret caught by assertNoSecrets
  const leakyBuilt = await buildProviders(
    parseDecisionCompareArgs(['--providers', 'none', '--provider-module', 'virtual.mjs']),
    {
      env: { CUSTOM_PROVIDER_TOKEN: secretVal },
      importModule: async () => ({
        createCompareProvider: () => ({
          name: 'custom-mod',
          keySource: `leaked ${secretVal}`,
          client: { async decide() { return { answers: {}, latencyMs: 1 }; } },
        }),
      }),
    },
  );
  assert.ok(leakyBuilt.secrets.includes(secretVal), 'buildProviders must collect env secrets even if module skips readKey');

  // loadScreenInputs handles null map JSON and __proto__ JSONL without raw TypeError
  const evalOk = path.join(dir, 'eval.jsonl');
  const mapNull = path.join(dir, 'null-map.json');
  fs.writeFileSync(evalOk, JSON.stringify({ id: 'c1', text: 'hi' }) + '\n', { mode: 0o600 });
  fs.writeFileSync(mapNull, 'null', { mode: 0o600 });
  assert.throws(() => loadScreenInputs({ screenEval: evalOk, screenMap: mapNull }), /--screen-map has no elements/);
  const evalProto = path.join(dir, 'eval-proto.jsonl');
  fs.writeFileSync(evalProto, '{"id":"c1","text":"hi","__proto__":{"polluted":1}}\n', { mode: 0o600 });
  assert.throws(() => loadScreenInputs({ screenEval: evalProto, screenMap: mapNull }), /not readable JSON lines/);
});

// ============================================================================
// 14. egdesk-ontology-compare.mjs
// ============================================================================

test('14. egdesk-ontology-compare: fixes subjectMap prototype collision, __proto__ relations, circular stableJson, duplicate structure bypass, and dangling parentRef', () => {
  // 1. subjectId === 'toString' with default subjectMap: {} must NOT return Object.prototype.toString
  const gA = structuredClone(ONTOLOGY_SEED);
  for (const s of gA.snapshots) s.subjectId = 'toString';
  for (const n of gA.nodes) if (n.subjectId) n.subjectId = 'toString';
  for (const o of gA.occurrences) o.subjectId = 'toString';
  const gB = structuredClone(gA);
  const toStringRes = compareSemantics(gA, gB);
  assert.equal(toStringRes.verdict, 'pass', JSON.stringify(toStringRes.diffs));

  // 2. documentCanon preserves __proto__ relation key as own property without prototype mutation
  const protoNode = {
    id: 'n1', label: 'N1',
    relations: JSON.parse('{"__proto__":["target-a"],"uses":["target-b"]}'),
    abbreviations: JSON.parse('{"__proto__":["X"]}'),
  };
  const canon = documentCanon(protoNode);
  assert.equal(Object.getPrototypeOf(canon.relations), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(canon.relations, '__proto__')?.value, ['target-a']);
  assert.notEqual(documentHash(protoNode), documentHash({ ...protoNode, relations: { uses: ['target-b'] } }));

  // 3. stableJson throws TypeError on cycles, allows shared DAG objects, and works in Array.prototype.map
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => stableJson(cyclic), /Circular reference/);
  const shared = { x: 1 };
  assert.equal(stableJson({ a: shared, b: shared }), '{"a":{"x":1},"b":{"x":1}}');
  assert.deepEqual([{ b: 2, a: 1 }, { d: 4, c: 3 }].map(stableJson), ['{"a":1,"b":2}', '{"c":3,"d":4}']);

  // 4. compareStructure catches duplicate corrupted node instead of false-green pass
  const dupB = structuredClone(ONTOLOGY_SEED);
  const corruptedFirst = { ...structuredClone(dupB.nodes[0]), body: 'CORRUPTED_DUPLICATE' };
  dupB.nodes.unshift(corruptedFirst);
  const dupRes = compareStructure(ONTOLOGY_SEED, dupB);
  assert.equal(dupRes.verdict, 'fail', 'duplicate node must fail structure comparison');
  assert.ok(dupRes.diffs.some(d => d.kind === 'node.duplicateB'), JSON.stringify(dupRes.diffs));

  // 5. compareSemantics catches dangling parentRef instead of silently treating it as root (parent: null)
  const danglingA = structuredClone(ONTOLOGY_SEED);
  const danglingB = structuredClone(ONTOLOGY_SEED);
  const targetOccA = danglingA.snapshots[0].occurrences.find(o => !o.parentRef);
  const targetOccB = danglingB.snapshots[0].occurrences.find(o => !o.parentRef);
  assert.ok(targetOccA && targetOccB);
  targetOccA.parentRef = 'nonexistent-parent-ref';
  const danglingRes = compareGraphs(danglingA, danglingB);
  assert.notEqual(danglingRes.semantics.verdict, 'pass', 'dangling parentRef must not pass semantics');
  assert.ok(danglingRes.semantics.dangling.some(d => d.includes('parentRef nonexistent-parent-ref')));
});

// ============================================================================
// 15. benchmark-windows-terminal.mjs
// ============================================================================

test('15. benchmark-windows-terminal: blocks UNC/device/drive-relative/traversal paths, sparse array NaN distribution, and numeric/sparse validateMemory bypasses', () => {
  for (const badExe of [
    '\\drive-relative\\worker.exe',
    '\\\\evil-server\\share\\worker.exe',
    '\\\\?\\C:\\worker.exe',
    'C:\\owned\\..\\Windows\\worker.exe',
    'C:\\owned\\bad\0.exe',
    'C:\\owned\\bad\n.exe',
  ]) {
    assert.throws(() => parseBenchmarkOptions(['--run', '--rust', badExe]), `must reject --rust ${badExe}`);
  }
  for (const badOut of ['\\rel.json', '\\\\evil\\share\\out.json', 'C:\\out\\..\\escape.json']) {
    assert.throws(
      () => parseBenchmarkOptions(['--run', '--rust', 'C:\\owned\\worker.exe', '--output', badOut]),
      `must reject --output ${badOut}`,
    );
  }
  for (const badSamples of ['0x2', ' 2 ', '1e0', '0', '6']) {
    assert.throws(
      () => parseBenchmarkOptions(['--run', '--rust', 'C:\\owned\\worker.exe', '--samples', badSamples]),
      `must reject --samples ${badSamples}`,
    );
  }
  assert.throws(() => parseBenchmarkOptions(['--run', '--rust']), /incomplete/);

  // Sparse array [1, , 3] previously passed .every() and returned { p95: NaN, max: undefined }!
  const sparse = new Array(3);
  sparse[0] = 1;
  sparse[2] = 3;
  assert.throws(() => distribution(sparse), /invalid measurement distribution/);
  assert.throws(() => distribution([]), /invalid measurement distribution/);
  assert.throws(() => distribution({ length: 1, every: () => true }), /invalid measurement distribution/);

  // validateMemory rejects invalid rootPid, sparse samples, numeric createdTicks, bad priorIdentity, and safe-int overflow
  const root = { pid: 100, parentPid: 1, createdTicks: '1000000', privateBytes: 10, workingSetBytes: 30 };
  const validSamples = () => Array.from({ length: 3 }, () => ({ nodes: [{ ...root }] }));
  assert.throws(() => validateMemory(validSamples(), Number.NaN), /rootPid/);
  assert.throws(() => validateMemory(validSamples(), 0), /rootPid/);

  const sparseSamples = new Array(3);
  sparseSamples[0] = { nodes: [{ ...root }] };
  sparseSamples[2] = { nodes: [{ ...root }] };
  assert.throws(() => validateMemory(sparseSamples, 100), /sparse/);

  const numericTicks = validSamples();
  numericTicks[0].nodes[0].createdTicks = 1000000;
  assert.throws(() => validateMemory(numericTicks, 100), /birth identity/);

  assert.throws(() => validateMemory(validSamples(), 100, { notAPid: '1000000' }), /priorIdentity/);

  const overflowSamples = validSamples();
  overflowSamples[0].nodes.push({ pid: 200, parentPid: 100, createdTicks: '1000001', privateBytes: Number.MAX_SAFE_INTEGER, workingSetBytes: 1 });
  assert.throws(() => validateMemory(overflowSamples, 100), /overflow/);

  // verifyBulkPayload rejects non-string raw; assertDriverExit rejects unsafe exitCode
  assert.throws(() => verifyBulkPayload(null, '0123456789abcdef', 1), /must be text/);
  assert.throws(() => assertDriverExit('node', {
    exitCode: 1e25, exitSource: 'conpty-worker.native-onExit',
    nativeExitConfirmed: true, workerCloseConfirmed: true, workerExitCode: 0, workerExitSignal: null,
  }, false), /native shell exit/);
});
