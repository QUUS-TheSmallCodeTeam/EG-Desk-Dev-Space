// 임시 이름(승인 대기): Pure-Node security & correctness regression tests for the
// 8 largest Firefox-MCP verification harnesses (Round 20261216).
// Imports exported helpers directly; never launches Firefox or touches live ports/profiles.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  installQaSendWitness,
  assertBrowserFixtureServerReady,
  parseResumeSourceOptions,
  nativeReadCommand,
  assertQaExecutionMode,
  browserViewportChanged,
} from './verify-firefox-mcp-native-tool-flow.mjs';
import {
  sandboxPolicy,
  inspectPortListeners,
  assertSafeRuntimeAllowlist,
  assertRuntimePathSyntax,
  sameCardGeometry,
  sameFullscreenCamera,
  cleanupOwnedResources,
  IsolatedMcp,
} from './verify-firefox-mcp-browser-import-flow.mjs';
import {
  assertProjectEnvironment,
  assertProjectWatchEnvironment,
  boardRowFitIssues,
  assertRunKeptView,
  textFragmentsVisible,
  captureSubjectsVisible,
  assertLongCommandNavigation,
  longCommandForNavigation,
  nativeCommandNavigationKeys,
  projectWatchJson,
} from './verify-firefox-mcp-project-file-flow.mjs';
import {
  contextQaJson,
  runLegacyContextBriefing,
  runContextSourceChange,
  runBriefingComments,
} from './verify-firefox-mcp-context-briefing.mjs';
import {
  assertPortableEnvironment,
  navigatePortableSettings,
  portableTextVisible,
} from './verify-firefox-mcp-portable-transfer-flow.mjs';
import {
  stopOwnedChild,
} from './verify-firefox-mcp-browser-cookie-import.mjs';
import {
  browserPresentationIssues,
  initialFirstUseIssues,
  firstUseIssues,
  chatLastLineReachable,
  nextChatLoginWheel,
} from './verify-firefox-mcp-headless-ui-regression.mjs';
import {
  assertContextSourceChangePanel,
  planBriefingPanelWheel,
  fingerprintQaBytes,
} from './egdesk-context-qa-contract.mjs';
import { fileURLToPath } from 'node:url';
import { bootstrapQaProfile, LOADER_FILES, QA_STAGE1_MODULES } from './egdesk-chat-qa-profile.mjs';
import { materializeQaFixtureIsolation } from './egdesk-qa-fixture-isolation.mjs';

const OVERLAY_DIR = fileURLToPath(new URL('../overlay/', import.meta.url));
const PROFILE_OVERLAY_FILES = [
  'JS/eg-desk-surface.uc.js', 'CSS/eg-desk-surface.uc.css',
  'resources/EGDeskSurfaceState.sys.mjs', 'resources/EGDeskRecoveryState.sys.mjs',
  'resources/EGDeskChatState.sys.mjs', 'resources/EGDeskTerminalState.sys.mjs', 'resources/terminal.html',
  'resources/egdesk-terminal-init.js', 'resources/EGDeskMarkdown.sys.mjs',
  'resources/EGDeskInputContext.sys.mjs', 'resources/EGDeskBriefingState.sys.mjs',
  'resources/EGDeskBrowserAgentRuntimeParent.sys.mjs', 'resources/EGDeskBrowserAgentRuntimeChild.sys.mjs',
  ...QA_STAGE1_MODULES,
  'resources/surface/EGDeskSurfaceOntologyReader.mjs',
];

function makeIsolatedQaProfile({ env = null } = {}) {
  const loaderDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'egdesk-audit-loader-'));
  let profile = null;
  try {
    fs.chmodSync(loaderDir, 0o700);
    for (const name of LOADER_FILES) {
      fs.writeFileSync(path.join(loaderDir, name), `// qa audit dummy ${name}\n`, { mode: 0o600 });
    }
    const bootstrapped = bootstrapQaProfile({ loaderSource: loaderDir });
    profile = bootstrapped.profile;
    if (env) {
      for (const rel of PROFILE_OVERLAY_FILES) {
        const src = path.join(OVERLAY_DIR, rel);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(profile, 'chrome', rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
        fs.chmodSync(path.dirname(dst), 0o700);
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(dst, 0o600);
      }
      materializeQaFixtureIsolation(profile, { env });
    }
    return {
      profile,
      cleanup() {
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(loaderDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(loaderDir, { recursive: true, force: true });
    throw error;
  }
}

function makeOversizedStream(totalBytes, chunkBytes = 65536) {
  let remaining = totalBytes;
  return new ReadableStream({
    pull(controller) {
      if (remaining <= 0) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, remaining);
      remaining -= size;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
}

// ============================================================================
// 1. verify-firefox-mcp-native-tool-flow.mjs
// ============================================================================

test('1a. native-tool-flow: installQaSendWitness rejects live bridge port 39219 in fixture mode', () => {
  const hadWindow = Object.hasOwn(globalThis, 'window');
  const oldWindow = globalThis.window;
  try {
    globalThis.window = { fetch() { throw new Error('must not call fetch'); } };
    assert.throws(
      () => installQaSendWitness({
        bridge: { fixture: true, host: '127.0.0.1', port: 39219, origin: 'http://127.0.0.1:39219' },
      }),
      /Invalid.*endpoint/i,
    );
  } finally {
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
});

test('1b. native-tool-flow: assertBrowserFixtureServerReady refuses live ports before fetch and caps oversized bodies', async () => {
  for (const livePort of [39218, 39219, 2828, 6000]) {
    let calls = 0;
    const fixture = {
      url: `http://127.0.0.1:${livePort}/egdesk-qa/QA_URL_0123456789abcdef`,
      marker: 'QA_DOM_0123456789abcdef',
    };
    await assert.rejects(
      assertBrowserFixtureServerReady(fixture, async () => {
        calls++;
        throw new Error('fetch must never be invoked for live port');
      }),
      /leased|reserved|live|port/i,
    );
    assert.equal(calls, 0, `fetchImpl must not be called for live port ${livePort}`);
  }

  const safeFixture = {
    url: 'http://127.0.0.1:49321/egdesk-qa/QA_URL_0123456789abcdef',
    marker: 'QA_DOM_0123456789abcdef',
  };
  await assert.rejects(
    assertBrowserFixtureServerReady(safeFixture, async () => ({
      status: 200,
      url: safeFixture.url,
      headers: { get: () => 'text/html; charset=utf-8' },
      body: makeOversizedStream(512 * 1024),
      text: async () => 'x'.repeat(512 * 1024),
    })),
    /size|exceeded|large|bounded/i,
  );
});

test('1c. native-tool-flow: parseResumeSourceOptions and nativeReadCommand reject .. traversal and control bytes', () => {
  const base = {
    threadId: 'thread-dm-abcdef1',
    root: '/private/tmp/qa/lane-c-abcdef',
    sourceId: '6bf7d32f-cbc0-455c-9918-b9dcf1f146eb',
    originalHash: 'a'.repeat(64),
  };
  assert.throws(
    () => parseResumeSourceOptions({ ...base, root: '/private/tmp/qa/../../etc' }, ['source']),
    /normalized|canonical|absolute|resume-source-root/i,
  );
  assert.throws(
    () => parseResumeSourceOptions({ ...base, root: '/private/tmp/qa\0evil' }, ['source']),
    /normalized|canonical|absolute|resume-source-root/i,
  );
  assert.throws(
    () => nativeReadCommand('/private/tmp/qa/../../etc/passwd'),
    /canonical|normalized|traversal|shell-safe/i,
  );
});

test('1d. native-tool-flow: assertQaExecutionMode rejects EGDESK_QA_REAL_TURN=1 for model-free browser cases', () => {
  const base = {
    EGDESK_QA_BROWSER_NEGATIVE: '1',
    EGDESK_QA_BROWSER_RELAY: '1',
    EGDESK_QA_BROWSER_NEGATIVE_HEADLESS: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_FIXTURE_PORT: '49318',
    EGDESK_QA_FIXTURE_TOKEN: 'QA_PUBLIC_TOKEN_0123456789',
    EGDESK_QA_REAL_TURN: '1',
  };
  assert.throws(() => assertQaExecutionMode(['browser-negative'], base), /real.?turn|model-free/i);
  assert.throws(() => assertQaExecutionMode(['browser-relay'], base), /real.?turn|model-free/i);
});

test('1e. native-tool-flow: browserViewportChanged rejects NaN and missing viewport metrics', () => {
  const valid = { width: 1280, height: 800, devicePixelRatio: 1 };
  assert.equal(browserViewportChanged({ width: NaN, height: 800, devicePixelRatio: 1 }, { width: NaN, height: 800, devicePixelRatio: 1 }), false);
  assert.equal(browserViewportChanged(valid, { width: undefined, height: 800, devicePixelRatio: 1 }), false);
  assert.equal(browserViewportChanged(valid, { width: Infinity, height: 800, devicePixelRatio: 1 }), false);
  assert.equal(browserViewportChanged(valid, { width: 0, height: 800, devicePixelRatio: 1 }), false);
});

// ============================================================================
// 2. verify-firefox-mcp-browser-import-flow.mjs
// ============================================================================

test('2a. browser-import-flow: sandboxPolicy and inspectPortListeners reject live ports 39219, 2828, 6000', () => {
  const paths = {
    home: '/Users/fixture',
    firefoxApp: '/Users/fixture/Applications/Firefox.app',
    nodeDir: '/Users/fixture/node',
    mcpDir: '/Users/fixture/mcp',
    geckoDir: '/Users/fixture/gecko',
  };
  for (const livePort of [39219, 2828, 6000]) {
    assert.throws(() => sandboxPolicy({ ...paths, fixturePort: livePort }), /unsafe sandbox fixture port/);
    assert.throws(() => sandboxPolicy({ ...paths, fixturePort: 49153, driverPort: livePort }), /unsafe sandbox driver port/);
    assert.throws(() => inspectPortListeners(livePort, () => ''), /unsafe diagnostic port/);
  }
});

test('2b. browser-import-flow: assertSafeRuntimeAllowlist rejects ~/Library/Application Support/eg-desk', () => {
  assert.throws(
    () => assertSafeRuntimeAllowlist('/Users/fixture', {
      firefoxApp: '/Users/fixture/Library/Application Support/eg-desk/Firefox.app',
      mcpDir: '/opt/mcp',
      geckodriver: '/opt/bin/geckodriver',
      node: '/opt/bin/node',
    }),
    /runtime allowlist/,
  );
  assert.throws(
    () => assertSafeRuntimeAllowlist('/Users/fixture', {
      firefoxApp: '/opt/Firefox.app',
      mcpDir: '/Users/fixture/Library/Application Support/eg-desk',
      geckodriver: '/opt/bin/geckodriver',
      node: '/opt/bin/node',
    }),
    /runtime allowlist/,
  );
});

test('2c. browser-import-flow: sandboxPolicy and assertRuntimePathSyntax reject .. traversal and NUL bytes', () => {
  const paths = {
    home: '/Users/fixture',
    firefoxApp: '/opt/Firefox.app',
    nodeDir: '/opt/node',
    mcpDir: '/opt/mcp',
    geckoDir: '/opt/gecko',
    fixturePort: 49153,
  };
  assert.throws(() => sandboxPolicy({ ...paths, firefoxApp: '/Users/fixture/apps/../../etc' }), /unsafe sandbox path/);
  assert.throws(() => sandboxPolicy({ ...paths, firefoxApp: '/opt/Firefox.app\0/evil' }), /unsafe sandbox path/);
  assert.throws(() => assertRuntimePathSyntax('/opt/geckodriver\0evil'), /runtime path/);
});

test('2d. browser-import-flow: sameCardGeometry and sameFullscreenCamera reject null/missing/Infinity geometry', () => {
  assert.equal(
    sameCardGeometry(
      { id: 'c1', rect: { left: null, top: null, right: null, bottom: null } },
      { id: 'c1', rect: { left: 0, top: 0, right: 0, bottom: 0 } },
    ),
    false,
  );
  assert.equal(sameCardGeometry({ id: 'c1' }, { id: 'c1' }), false);

  const cam = {
    cardId: 'c1', fullscreenCardId: 'c1', activeCardId: 'c1',
    rect: { left: 0, top: 0, right: 800, bottom: 600 },
    pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 },
    zoom: 1, zoomTarget: 1,
    viewport: { width: Infinity, height: Infinity },
  };
  assert.equal(sameFullscreenCamera(cam, structuredClone(cam)), false);
  const zeroVp = { ...cam, viewport: { width: 0, height: 0 } };
  assert.equal(sameFullscreenCamera(zeroVp, structuredClone(zeroVp)), false);
});

test('2e. browser-import-flow: cleanupOwnedResources closes HTTP fixture server despite active open socket', async (t) => {
  let receivedRequest;
  const server = http.createServer((_req, _res) => {
    // Intentionally hold response open (simulates stalled browser/client connection during shutdown)
    receivedRequest?.();
  });
  await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const { port } = server.address();
  const socket = net.createConnection({ port, host: '127.0.0.1' });
  t.after(() => {
    try { socket.destroy(); } catch {}
    try { server.closeAllConnections?.(); server.close(); } catch {}
  });
  await new Promise((resolve, reject) => {
    receivedRequest = resolve;
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write('GET /v1/state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    });
  });
  socket.on('error', () => {});
  const startedAt = Date.now();
  const cleaned = await cleanupOwnedResources({ fixtureServer: server });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(cleaned.fixtureServerClosed, true);
  assert.deepEqual(cleaned.errors, []);
  assert.ok(elapsedMs < 2000, `fixture server close hung (${elapsedMs}ms)`);
});

test('2f. browser-import-flow: IsolatedMcp bounds stdout buffer and rejects pending RPCs on overflow', async () => {
  assert.equal(typeof IsolatedMcp.prototype._consumeStdoutChunk, 'function',
    'IsolatedMcp must expose bounded stdout framing handler');
  const fake = Object.create(IsolatedMcp.prototype);
  fake.buffer = '';
  fake.pending = new Map();
  let destroyed = false;
  fake.proc = { stdout: { destroy() { destroyed = true; } } };
  let rejected = null;
  fake.pending.set(1, {
    resolve() { assert.fail('must not resolve on buffer overflow'); },
    reject(err) { rejected = err; },
  });
  // Feed > 32 MiB without newline in chunks
  const chunk = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < 34 && !rejected; i++) {
    fake._consumeStdoutChunk(chunk);
  }
  assert.ok(rejected instanceof Error, 'pending RPC must be rejected on stdout overflow');
  assert.match(rejected.message, /stdout|buffer|limit|exceeded/i);
  assert.equal(fake.buffer, '');
  assert.equal(fake.pending.size, 0);
  assert.equal(destroyed, true);
});

// ============================================================================
// 3. verify-firefox-mcp-project-file-flow.mjs
// ============================================================================

test('3a. project-file-flow: environment gates reject live ports and non-normalized .. paths', () => {
  const baseEnv = {
    EGDESK_QA_PROJECT_FILE_FIXTURE: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_TOKEN: 'unit-project-token-no-credentials',
  };
  for (const livePort of ['39218', '39219']) {
    assert.throws(() => assertProjectEnvironment({ ...baseEnv, EGDESK_QA_FIXTURE_PORT: livePort }), /39218|39219|port/i);
  }
  const watchEnv = {
    ...baseEnv,
    EGDESK_QA_PROJECT_FILE_WATCH: '1',
    EGDESK_MARIONETTE_PORT: '2829',
    EGDESK_QA_FIXTURE_PORT: '49318',
    EGDESK_QA_MCP_ENTRY: '/opt/mcp/index.js',
    EGDESK_QA_GECKODRIVER: '/opt/bin/geckodriver',
  };
  for (const liveMarionette of ['2828', '39218', '39219', '6000']) {
    assert.throws(
      () => assertProjectWatchEnvironment({ ...watchEnv, EGDESK_MARIONETTE_PORT: liveMarionette }),
      /port|isolated|live|reserved/i,
    );
  }
  assert.throws(
    () => assertProjectWatchEnvironment({ ...watchEnv, EGDESK_QA_MCP_ENTRY: '/opt/mcp/../../etc/passwd' }),
    /normalized|absolute|path/i,
  );
  assert.throws(
    () => assertProjectWatchEnvironment({ ...watchEnv, EGDESK_QA_GECKODRIVER: '/opt/bin/geckodriver\0evil' }),
    /normalized|absolute|path/i,
  );
});

test('3b. project-file-flow: geometry & numeric assertions reject NaN, null, and Infinity', () => {
  const goodRow = {
    count: 1, primaryCount: 1,
    primaryContainsSecondary: false, primaryInsideSecondary: false,
    row: { left: 10, top: 10, right: 200, bottom: 50, width: 190, height: 40 },
    clip: { left: 0, top: 0, right: 300, bottom: 300 },
    listOverflowX: 0,
  };
  assert.deepEqual(boardRowFitIssues(goodRow), []);
  assert.ok(boardRowFitIssues({ ...goodRow, row: { ...goodRow.row, left: NaN } }).length > 0);
  assert.ok(boardRowFitIssues({ ...goodRow, clip: { ...goodRow.clip, right: NaN } }).length > 0);
  assert.ok(boardRowFitIssues({ ...goodRow, row: { ...goodRow.row, width: Infinity } }).length > 0);
  assert.ok(boardRowFitIssues({ ...goodRow, listOverflowX: NaN }).length > 0);

  const beforeView = {
    cardId: 'file-1', activeEntityId: 'file-1',
    camera: { zoom: 1, zoomTarget: 1, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 } },
  };
  const nullAfterView = {
    ...beforeView,
    camera: { zoom: 1, zoomTarget: 1, pan: { x: null, y: 0 }, panTarget: { x: 0, y: 0 } },
  };
  assert.throws(() => assertRunKeptView(beforeView, nullAfterView));

  assert.equal(textFragmentsVisible({
    text: 'ok', styleVisible: true, textNodeCount: 1, missingTextRects: 0,
    fragments: [{ inside: true, clipped: false, hitCount: 3, rect: { width: Infinity, height: 14 } }],
  }, 'ok'), false);

  assert.equal(captureSubjectsVisible('terminal-output', {
    terminals: [{
      level: 'detail',
      renderedOutput: [
        { text: 'OUT_M', fullyVisible: true, projectedFontPx: Infinity },
        { text: '[egdesk-run:n1:exit=0]', fullyVisible: true, projectedFontPx: 12 },
      ],
    }],
  }, 'OUT_M', 'n1'), false);

  const cmd = 'echo ok';
  const expectedLong = longCommandForNavigation(cmd);
  const badNav = {
    platform: 'darwin',
    keys: nativeCommandNavigationKeys('darwin'),
    home: {
      width: 600, height: 600, scriptCommand: expectedLong,
      scriptCommandBox: { visible: true, inside: true, clipped: false },
      commandNavigation: { focused: true, selectionStart: 0, selectionEnd: 0, scrollLeft: -Infinity, scrollWidth: 800, clientWidth: 200 },
    },
    end: {
      width: 600, height: 600, scriptCommand: expectedLong,
      scriptCommandBox: { visible: true, inside: true, clipped: false },
      commandNavigation: { focused: true, selectionStart: expectedLong.length, selectionEnd: expectedLong.length, scrollLeft: 600, scrollWidth: 800, clientWidth: 200 },
    },
    restored: { scriptCommand: cmd },
    beforeStore: { terminalRequests: [], fileRequests: [] },
    afterStore: { terminalRequests: [], fileRequests: [] },
  };
  assert.throws(() => assertLongCommandNavigation(badNav, cmd));
});

test('3c. project-file-flow: projectWatchJson rejects .. route traversal, handles null error JSON, and caps stream bytes', async () => {
  const env = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_FIXTURE_PORT: '49318',
  };
  const deadlineMs = Date.now() + 5000;
  let calls = 0;
  await assert.rejects(
    projectWatchJson('/__qa/../v1/state', {
      env, deadlineMs,
      fetchImpl: async () => { calls++; throw new Error('must not fetch'); },
    }),
    /route|traversal|local bridge/i,
  );
  assert.equal(calls, 0);

  await assert.rejects(
    projectWatchJson('/__qa/project-file/state', {
      env, deadlineMs,
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => null }),
    }),
    (err) => err instanceof Error && !(err instanceof TypeError) && /request failed/.test(err.message),
  );

  await assert.rejects(
    projectWatchJson('/__qa/project-file/state', {
      env, deadlineMs,
      fetchImpl: async () => ({
        ok: true, status: 200,
        body: makeOversizedStream(17 * 1024 * 1024, 1024 * 1024),
        json: async () => ({}),
      }),
    }),
    /size|exceeded|limit|bounded/i,
  );
});

// ============================================================================
// 4. verify-firefox-mcp-context-briefing.mjs
// ============================================================================

test('4a. context-briefing: runLegacyContextBriefing passes env to /health instead of leaking to live :39218', async () => {
  const oldFetch = globalThis.fetch;
  const seenUrls = [];
  const isolatedPort = 49327;
  const env = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_STATE_FIXTURES: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_TOKEN: '0123456789abcdef',
    EGDESK_QA_FIXTURE_PORT: String(isolatedPort),
  };
  const { profile, cleanup } = makeIsolatedQaProfile();
  try {
    globalThis.fetch = async (url) => {
      seenUrls.push(String(url));
      throw new Error('STOP_AFTER_FIRST_FETCH');
    };
    await assert.rejects(
      runLegacyContextBriefing(
        { profile, deadlineMs: Date.now() + 60_000, phase: 'core' },
        {
          env,
          run: async (_kind, cb) => cb({
            harness: { profile },
            check() {},
            capture: async () => {},
            result: {},
          }),
        },
      ),
      /STOP_AFTER_FIRST_FETCH/,
    );
    assert.ok(seenUrls.length >= 1, 'expected /health fetch to be attempted');
    assert.equal(seenUrls[0], `http://127.0.0.1:${isolatedPort}/health`,
      `runLegacyContextBriefing leaked to wrong bridge URL: ${seenUrls[0]}`);
  } finally {
    globalThis.fetch = oldFetch;
    cleanup();
  }
});

test('4b. context-briefing: contextQaJson rejects .. route traversal, handles null error JSON, and caps stream bytes', async () => {
  const env = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_STATE_FIXTURES: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_TOKEN: '0123456789abcdef',
    EGDESK_QA_FIXTURE_PORT: '49328',
  };
  const deadlineMs = Date.now() + 5000;
  let calls = 0;
  await assert.rejects(
    contextQaJson('/__qa/../v1/state', deadlineMs, {
      env,
      fetchImpl: async () => { calls++; throw new Error('must not fetch'); },
    }),
    /route|traversal|local bridge/i,
  );
  assert.equal(calls, 0);

  await assert.rejects(
    contextQaJson('/__qa/state', deadlineMs, {
      env,
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => null }),
    }),
    (err) => err instanceof Error && !(err instanceof TypeError) && /request failed/.test(err.message),
  );

  await assert.rejects(
    contextQaJson('/__qa/state', deadlineMs, {
      env,
      fetchImpl: async () => ({
        ok: true, status: 200,
        body: makeOversizedStream(17 * 1024 * 1024, 1024 * 1024),
        json: async () => ({}),
      }),
    }),
    /size|exceeded|limit|bounded/i,
  );
});

test('4c. context-briefing: runContextSourceChange and runBriefingComments preserve result if evidenceFile write fails', async () => {
  const env = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_STATE_FIXTURES: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_TOKEN: '0123456789abcdef',
    EGDESK_QA_FIXTURE_PORT: '49329',
  };
  const { profile, cleanup } = makeIsolatedQaProfile({ env });
  const evidenceDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'egdesk-audit-ev-'));
  fs.chmodSync(evidenceDir, 0o700);
  // Pre-create result.json so flag:'wx' triggers EEXIST
  fs.writeFileSync(path.join(evidenceDir, 'result.json'), '{"preexisting":true}\n', { mode: 0o600 });
  const fakeHarness = () => ({
    evidenceDir,
    async connect() { throw new Error('synthetic connect error'); },
    async close() {},
  });
  try {
    const srcResult = await runContextSourceChange(
      { profile, deadlineMs: Date.now() + 60_000, phase: 'source-change' },
      { env: { ...env, EGDESK_QA_CONTEXT_SOURCE_CHANGE_SEED: '1' }, createHarness: fakeHarness },
    );
    assert.equal(srcResult.automatedAssertionsPassed, false);
    assert.ok(srcResult.evidenceError, 'runContextSourceChange must record evidenceError instead of throwing from finally');

    const cmtResult = await runBriefingComments(
      { profile, deadlineMs: Date.now() + 60_000, phase: 'comments' },
      { env: { ...env, EGDESK_QA_BRIEFING_COMMENTS_SEED: '1' }, createHarness: fakeHarness },
    );
    assert.equal(cmtResult.automatedAssertionsPassed, false);
    assert.ok(cmtResult.evidenceError, 'runBriefingComments must record evidenceError instead of throwing from finally');
  } finally {
    fs.rmSync(evidenceDir, { recursive: true, force: true });
    cleanup();
  }
});

// ============================================================================
// 5. verify-firefox-mcp-portable-transfer-flow.mjs
// ============================================================================

test('5a. portable-transfer-flow: assertPortableEnvironment rejects live ports 39218/39219 and missing port', () => {
  const base = {
    EGDESK_QA_PORTABLE_TRANSFER_FIXTURE: '1',
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_TOKEN: 'portable-verifier-unit-only-token',
  };
  assert.throws(() => assertPortableEnvironment(base), /FIXTURE_PORT/);
  assert.throws(() => assertPortableEnvironment({ ...base, EGDESK_QA_FIXTURE_PORT: '39218' }), /39218|39219|port/);
  assert.throws(() => assertPortableEnvironment({ ...base, EGDESK_QA_FIXTURE_PORT: '39219' }), /39218|39219|port/);
});

test('5b. portable-transfer-flow: navigatePortableSettings and portableTextVisible reject non-finite geometry/counts', async () => {
  assert.equal(portableTextVisible({
    count: 1, text: 'hello', needle: null, matches: Infinity, missing: 0, visible: true,
    fragments: [{ inside: true, hits: [true, true, true] }],
  }, 'hello'), false);

  const sample = {
    owned: true, cards: 1, contents: 1, count: 1,
    contentVisible: true, targetVisible: true, disabled: false,
    settingsId: 'settings-1', selector: '[data-testid="x"]', transferState: 'idle',
    scrollTop: 0, scrollHeight: 800, clientHeight: 400,
    targetReady: false, focused: false, activeTestid: null,
    targetRect: { left: 10, top: -Infinity, right: 100, bottom: 20, width: 90, height: 30 },
    targetClip: { left: 0, top: 0, right: 400, bottom: 400 },
    bounds: { left: 0, top: 0, right: 400, bottom: 400 },
    viewport: { left: 0, top: 0, right: Infinity, bottom: Infinity },
    point: { x: 50, y: 10 },
    wheelPoint: { x: 20, y: 200 },
  };
  let wheeled = 0;
  await assert.rejects(
    navigatePortableSettings({
      read: async () => structuredClone(sample),
      wheelAt: async () => { wheeled++; },
      clickPoint: async () => {},
      pause: async () => {},
      assertDeadline: () => {},
    }),
  );
  assert.equal(wheeled, 0, 'corrupt non-finite viewport/targetRect must reject before dispatching wheelAt');
});

// ============================================================================
// 6. verify-firefox-mcp-browser-cookie-import.mjs
// ============================================================================

test('6a. browser-cookie-import: stopOwnedChild returns promptly when unspawned child kill returns false', async () => {
  const unspawned = new EventEmitter();
  unspawned.pid = undefined;
  unspawned.exitCode = null;
  unspawned.signalCode = null;
  unspawned.kill = () => false;
  const startedAt = Date.now();
  await stopOwnedChild(unspawned, [unspawned]);
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 1000, `stopOwnedChild hung on unspawned child (${elapsedMs}ms)`);
});

// ============================================================================
// 7. verify-firefox-mcp-headless-ui-regression.mjs
// ============================================================================

test('7a. headless-ui-regression: browserPresentationIssues rejects NaN/undefined control dims and Infinity font sizes', () => {
  const before = {
    cardId: 'egd-browser-card-1', contextId: 10, innerWindowId: 20,
    logicalWidth: 1200, logicalHeight: 600, pageZoom: 1,
    world: { x: 0, y: 0, width: 1200, height: 640 },
  };
  const after = {
    ...before, level: 'detail', contentFontPx: 12,
    titleFontPx: 12, addressFontPx: 12,
    controls: [{ width: 32, height: 32, hits: 9 }],
  };
  assert.deepEqual(browserPresentationIssues(before, after), []);
  assert.ok(browserPresentationIssues(before, { ...after, controls: [{ width: NaN, height: 32, hits: 9 }] })
    .includes('two-row-bar-target-unusable'));
  assert.ok(browserPresentationIssues(before, { ...after, controls: [{ width: undefined, height: 32, hits: 9 }] })
    .includes('two-row-bar-target-unusable'));
  assert.ok(browserPresentationIssues(before, { ...after, contentFontPx: Infinity })
    .includes('readable-content-not-detail'));
  assert.ok(browserPresentationIssues(before, { ...after, titleFontPx: Infinity })
    .includes('two-row-bar-font-too-small'));
});

test('7b. headless-ui-regression: initialFirstUseIssues and firstUseIssues reject NaN/undefined/Infinity', () => {
  const before = {
    mode: 'desk', initialBrowserFocus: true, fullscreen: true, browserCount: 1,
    cardId: 'card-1', browserContextId: 1, innerWindowId: 2, uri: 'about:blank', sourceUri: 'about:blank',
    logicalWidth: 800, logicalHeight: 600, world: { x: 0, y: 0, width: 800, height: 600 },
    screen: { width: 800, height: 600 }, zoom: 1,
    shellVisible: [false, false, false], separateFirstUse: false,
  };
  const after = {
    ...before, initialBrowserFocus: false, fullscreen: false,
    shellVisible: [true, true, true], screen: { width: 640, height: 480 }, zoom: 0.7,
  };
  assert.deepEqual(initialFirstUseIssues(before), []);
  assert.ok(initialFirstUseIssues({ ...before, logicalWidth: NaN }).includes('not-fresh-live-first-use-browser'));
  assert.ok(initialFirstUseIssues({ ...before, logicalHeight: undefined }).includes('not-fresh-live-first-use-browser'));
  assert.ok(initialFirstUseIssues({ ...before, logicalWidth: Infinity }).includes('not-fresh-live-first-use-browser'));
  assert.ok(firstUseIssues({ ...before, zoom: Infinity }, after).includes('zoomout-geometry-not-observed'));
  assert.ok(firstUseIssues(before, { ...after, zoom: -Infinity }).includes('zoomout-geometry-not-observed'));
});

test('7c. headless-ui-regression: chatLastLineReachable and nextChatLoginWheel reject non-finite/negative geometry', () => {
  const goodInput = {
    fullyVisible: true, hitCount: 9, disabled: false, readOnly: false,
    lineHeight: 20, contentHeight: 24, projectedFontPx: 14,
    scrollTop: 0, scrollHeight: 24, clientHeight: 24,
    focused: true, value: 'abc', selectionStart: 3, selectionEnd: 3,
  };
  assert.equal(chatLastLineReachable({ input: goodInput }), true);
  assert.equal(chatLastLineReachable({ input: { ...goodInput, contentHeight: Infinity } }), false);
  assert.equal(chatLastLineReachable({ input: { ...goodInput, scrollHeight: -10, clientHeight: -10 } }), false);

  assert.throws(
    () => nextChatLoginWheel({
      login: { box: { rect: { top: NaN, bottom: 20, height: 20 }, clip: { top: 0, bottom: 100 } } },
      messages: { scaleY: 1, shown: true, wheelPoint: { x: 10, y: 10 }, scrollTop: 0, scrollHeight: 200, clientHeight: 100 },
    }),
    /geometry/i,
  );
  assert.throws(
    () => nextChatLoginWheel({
      login: { box: { rect: { top: -Infinity, bottom: 20, height: 20 }, clip: { top: 0, bottom: 100 } } },
      messages: { scaleY: 1, shown: true, wheelPoint: { x: 10, y: 10 }, scrollTop: 10, scrollHeight: 200, clientHeight: 100 },
    }),
    /geometry/i,
  );
});

// ============================================================================
// 8. egdesk-context-qa-contract.mjs
// ============================================================================

test('8a. context-qa-contract: assertContextSourceChangePanel rejects prototype property names as stale reason', () => {
  const text = 'line1';
  const hash = fingerprintQaBytes(text).sha256;
  const scope = {
    owner: 'codex:acc-1', engineId: 'codex', engineProfileId: 'codex-default',
    clientThreadId: 'thread-1', conversationId: 'conv-1', sourceId: 'src-1',
  };
  const snapshot = {
    capture: {
      id: 'att-1', sourceId: 'src-1', snapshotId: 'src-1', hash,
      capturedAt: 1700000000000, captureScope: { type: 'file' }, truncated: false,
      shape: { mime: 'text/plain' }, sourceRef: { kind: 'file', path: '/tmp/a.txt' },
    },
    source: {
      role: 'source', mime: 'text/plain', hash,
      range: { startLine: 1, endLine: 1, totalLines: 1 },
      text, rangeHash: hash, nextLine: null,
    },
    bindings: [],
    delivered: null,
  };
  const panel = {
    scope, exists: true, statusCount: 1, state: 'stale', reason: 'toString',
    statusSourceId: 'src-1', statusConversationId: 'conv-1', sourceId: 'src-1',
    placedBetweenSourceAndDelivery: true, statusReadable: true,
    statusText: 'anything', changedAt: null,
    sourceText: text, sourceLabel: '원문 캡처 · 1–1 / 1행',
    sourceHashes: [hash], rangeHashes: [hash],
    packetId: null, packetText: null, packetMetadataValues: [],
  };
  assert.throws(
    () => assertContextSourceChangePanel(panel, { scope, state: 'stale', reason: 'toString', snapshot }),
    /Unknown expected stale reason/,
  );
});

test('8b. context-qa-contract: planBriefingPanelWheel rejects non-positive clientHeight and non-finite scroll/viewport', () => {
  const base = {
    exists: true, cameraSettled: true,
    viewport: { width: 800, height: 600 },
    panel: {
      id: 'egd-answer-briefing',
      client: { left: 100, top: 100, right: 500, bottom: 400 },
      clientHeight: 300, scrollTop: 10, scrollHeight: 1000,
    },
    access: {
      count: 1, insidePanel: true, visible: true,
      rect: { left: 120, right: 450, top: 450, bottom: 550 },
      wheelPoint: { x: 130, y: 200, hits: 9, scrollTarget: 'egd-answer-briefing' },
    },
  };
  // Sanity check valid input
  assert.equal(planBriefingPanelWheel(base).deltaY > 0, true);
  // Negative clientHeight used to invert deltaY sign (-65) and pass!
  const negClient = structuredClone(base); negClient.panel.clientHeight = -100;
  assert.throws(() => planBriefingPanelWheel(negClient));
  // Zero clientHeight used to return deltaY = 0 and pass!
  const zeroClient = structuredClone(base); zeroClient.panel.clientHeight = 0;
  assert.throws(() => planBriefingPanelWheel(zeroClient));
  // Infinity scrollHeight / viewport used to pass!
  const infScroll = structuredClone(base); infScroll.panel.scrollHeight = Infinity;
  assert.throws(() => planBriefingPanelWheel(infScroll));
  const infViewport = structuredClone(base); infViewport.viewport.width = Infinity;
  assert.throws(() => planBriefingPanelWheel(infViewport));
});
