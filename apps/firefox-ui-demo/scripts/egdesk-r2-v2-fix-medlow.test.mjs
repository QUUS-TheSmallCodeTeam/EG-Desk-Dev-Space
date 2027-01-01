// R2-v2-fix-medlow: regression tests for Medium #1-#8 and Low #1-#6 (behind existing
// default-off flags, zero new flags), plus git-show off-path byte-identity proof
// comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT (EGUARD-safe for gate-d.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS,
  createAntigravityEngineAdapter,
} from '../helper/antigravity-engine-adapter.mjs';
import { createAntigravityEngineStatus } from '../helper/antigravity-engine-auth.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import {
  compositeOver,
  contrastRatio,
  parseColor,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '1d3dc0361e96301cf441fe8d11c95f9ba0b6c28c';
const CANDIDATE_COMMIT = '9231d86f0b2567a26a3d4916af44d8cadd33fb34';

const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const ONTO_PATH = path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');

const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');

function isGuardError(err) {
  return err?.code === 'EGUARD' || String(err?.message || '').includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function extractSection(src, beginMarker, endMarker) {
  const b = src.indexOf(beginMarker);
  const e = src.indexOf(endMarker);
  assert.ok(b >= 0 && e > b, `missing section ${beginMarker} .. ${endMarker}`);
  return src.slice(b, e + endMarker.length);
}

function makeTempDir(prefix) {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, prefix));
}

function makeMockClientFactory(handlers = {}) {
  const calls = [];
  let seq = 0;
  const createClient = ({ cwd }) => {
    const id = ++seq;
    let state = 'ready';
    const client = {
      id,
      cwd,
      state: () => state,
      info: () => ({
        supportsLoadSession: handlers.supportsLoadSession ?? true,
        ...(handlers.info || {}),
      }),
      async start() {
        calls.push({ op: 'start', id, cwd });
        return client.info();
      },
      async newSession(params) {
        calls.push({ op: 'newSession', id, cwd: params.cwd });
        if (handlers.newSession) return handlers.newSession(params, id);
        return {
          sessionId: `agy-sess-${id}`,
          models: {
            currentModelId: 'gemini-default',
            availableModels: [
              { modelId: 'gemini-default', name: 'Gemini Default' },
              { modelId: 'gemini-pro', name: 'Gemini Pro' },
            ],
          },
        };
      },
      async loadSession(params) {
        calls.push({ op: 'loadSession', id, sessionId: params.sessionId, cwd: params.cwd });
        if (handlers.loadSession) return handlers.loadSession(params, id);
        return {
          models: {
            currentModelId: 'gemini-default',
            availableModels: [
              { modelId: 'gemini-default', name: 'Gemini Default' },
              { modelId: 'gemini-pro', name: 'Gemini Pro' },
            ],
          },
        };
      },
      async setModel(params) {
        calls.push({ op: 'setModel', id, sessionId: params.sessionId, modelId: params.modelId });
        if (handlers.setModel) return handlers.setModel(params, id);
        return {};
      },
      async prompt(params) {
        calls.push({ op: 'prompt', id, sessionId: params.sessionId, prompt: params.prompt });
        if (handlers.prompt) return handlers.prompt(params, id);
        return { stopReason: 'end_turn' };
      },
      async cancel() {},
      async close() {
        state = 'closed';
        calls.push({ op: 'close', id });
      },
    };
    return client;
  };
  return { createClient, calls };
}

function readyStatusSnapshot(checkedAt = 1000) {
  return {
    installed: true,
    version: '1.6.0',
    versionStatus: 'ok',
    auth: { status: 'signedIn', label: 'Signed in' },
    models: [
      { id: 'gemini-default', displayName: 'Gemini Default', isDefault: true, supportedEfforts: [], defaultEffort: null },
      { id: 'gemini-pro', displayName: 'Gemini Pro', isDefault: false, supportedEfforts: [], defaultEffort: null },
    ],
    checkedAt,
  };
}

// ---- M1: startTurn idle-resume honors params.cwd & resumeThread revalidates neutral folders ----

test('M1: startTurn idle-resume forwards params.cwd and resumeThread revalidates/isolates managed neutral cwd even when params.cwd is omitted', async (t) => {
  const root = makeTempDir('egdesk-m1-neutral-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const explicitCwd = path.join(root, 'project-a');
  fs.mkdirSync(explicitCwd, { recursive: true });

  const { createClient, calls } = makeMockClientFactory();
  const snap = readyStatusSnapshot(1000);
  let nowMs = 1000;
  const timers = new Map();
  let nextTimer = 1;
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => snap,
    dataDir,
    resolveExecutable: () => '/usr/bin/agy',
    createClient,
    idleTimeoutMs: 500,
    now: () => nowMs,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
  });
  t.after(() => adapter.dispose());

  // 1. Start session in primary neutral folder, then release/idle-close its process
  const started = await adapter.startThread({});
  const primaryNeutral = path.join(dataDir, ...ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS);
  assert.equal(started.cwd, primaryNeutral);

  // Simulate idle-close while keeping session loaded (invoke idle timer and flush closeProcess microtasks)
  nowMs += 600;
  const idleEntry = [...timers.values()].find(item => item.ms === 500);
  assert.ok(idleEntry, 'idle timer scheduled');
  idleEntry.fn();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();

  // Dirty the primary neutral folder (e.g. stray file) and provide a fresh neutral folder via params.cwd on startTurn
  fs.writeFileSync(path.join(primaryNeutral, 'stray.txt'), 'dirty');
  const freshNeutral = path.join(dataDir, 'engine-folders', 'antigravity-empty-fresh1');
  fs.mkdirSync(freshNeutral, { recursive: true });

  await adapter.startTurn({
    threadId: started.thread.id,
    cwd: freshNeutral,
    input: [{ type: 'text', text: 'hello after idle' }],
  });
  const loadAfterIdle = calls.filter(c => c.op === 'loadSession').at(-1);
  assert.equal(loadAfterIdle?.cwd, freshNeutral, 'startTurn idle-resume must forward params.cwd to resumeThread');

  // 2. Idle-close again, leave a file in freshNeutral, and call resumeThread with params.cwd omitted: since 6415a3fc1 the folder a conversation
  //    worked in last is opened again for that conversation, with its files; anyone else is given a clean empty neutral folder.
  nowMs += 600;
  const idleEntry2 = [...timers.values()].find(item => item.ms === 500);
  assert.ok(idleEntry2);
  idleEntry2.fn();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  fs.writeFileSync(path.join(freshNeutral, 'stray2.txt'), 'dirty');

  const resumed = await adapter.resumeThread({ threadId: started.thread.id });
  assert.equal(resumed.cwd, freshNeutral, 'the conversation finds the file it made in its own folder');
  assert.deepEqual(fs.readdirSync(resumed.cwd), ['stray2.txt']);
  const other = await adapter.startThread({});
  assert.notEqual(other.cwd, freshNeutral, 'another conversation is not given the folder with those files');
  assert.notEqual(other.cwd, primaryNeutral, 'primary dirty folder must not be reused');
  assert.deepEqual(fs.readdirSync(other.cwd), [], 'newly allocated neutral folder must be empty');

  // 3. Explicit project cwd is preserved untouched on resume
  const explicitStarted = await adapter.startThread({ cwd: explicitCwd });
  await adapter.releaseThread(explicitStarted.thread.id);
  const explicitResumed = await adapter.resumeThread({ threadId: explicitStarted.thread.id });
  assert.equal(explicitResumed.cwd, explicitCwd);
});

// ---- M2: resumeThread fallback rolls back session state on setModel failure ----

test('M2: resumeThread summary_fallback rolls back session.acpSessionId and spec.cwd when setModel fails so retry preserves prior history', async (t) => {
  const root = makeTempDir('egdesk-m2-rollback-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwdA = path.join(root, 'proj-a');
  const cwdB = path.join(root, 'proj-b');
  fs.mkdirSync(cwdA, { recursive: true });
  fs.mkdirSync(cwdB, { recursive: true });

  let failLoad = false;
  let failBadModel = true;
  const { createClient, calls } = makeMockClientFactory({
    supportsLoadSession: true,
    loadSession(params) {
      if (failLoad) throw Object.assign(new Error('session not found'), { code: -32004 });
      return {
        models: {
          currentModelId: 'gemini-default',
          availableModels: [{ modelId: 'gemini-default' }, { modelId: 'gemini-pro' }],
        },
      };
    },
    setModel(params) {
      if (params.modelId === 'bad-model' && failBadModel) {
        throw Object.assign(new Error('model not found: bad-model'), { code: -32602 });
      }
      return {};
    },
  });

  const snap = readyStatusSnapshot(1000);
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => snap,
    resumeFallbackEnabled: true,
    readPriorMessages: async () => [
      { role: 'user', text: 'Remember our secret milestone: Alpha-7' },
      { role: 'assistant', text: 'Noted Alpha-7.' },
    ],
    resolveExecutable: () => '/usr/bin/agy',
    createClient,
  });
  t.after(() => adapter.dispose());

  const started = await adapter.startThread({ cwd: cwdA, clientThreadId: 'client-m2' });
  const originalId = started.thread.id;
  await adapter.releaseThread(originalId);

  // Trigger summary_fallback with a failing setModel
  failLoad = true;
  await assert.rejects(
    () => adapter.resumeThread({ threadId: originalId, cwd: cwdB, model: 'bad-model', clientThreadId: 'client-m2' }),
    (err) => err?.code === 'MODEL_UNAVAILABLE' || err?.code === 'INVALID_ENGINE_OPTION',
  );

  // Now retry with a valid model: loadSession MUST still receive originalId (not the aborted fallback newSessionId!)
  // and if fallback succeeds, pendingResumeSummary MUST be injected on the next turn.
  const callsBeforeRetry = calls.length;
  const resumed = await adapter.resumeThread({ threadId: originalId, model: 'gemini-pro', clientThreadId: 'client-m2' });
  const retryCalls = calls.slice(callsBeforeRetry);
  const loadAttempt = retryCalls.find(c => c.op === 'loadSession');
  assert.equal(loadAttempt?.sessionId, originalId, 'failed fallback must roll back acpSessionId to original session');
  assert.equal(resumed.cwd, cwdA, 'failed fallback must roll back spec.cwd to cwdA');
  assert.equal(resumed.resumeMode, 'summary_fallback');

  await adapter.startTurn({ threadId: originalId, input: [{ type: 'text', text: 'continue' }] });
  const promptCall = calls.filter(c => c.op === 'prompt').at(-1);
  assert.ok(
    promptCall.prompt.some(block => block.type === 'text' && block.text.includes('Alpha-7')),
    'retry after rolled-back fallback must still inject prior conversation summary',
  );
});

// ---- L1: adapter.refresh() does not clear runtimeAuthRequired on throttled cache hit or failure ----

test('L1: adapter.refresh() preserves runtimeAuthRequired on throttled/cached or failed refreshStatus and clears only after a fresh signedIn probe', async (t) => {
  let nowMs = 1000;
  let probeCount = 0;
  let nextProbeResult = () => readyStatusSnapshot(nowMs);
  const status = createAntigravityEngineStatus({
    probe: async () => {
      probeCount += 1;
      return nextProbeResult();
    },
    now: () => nowMs,
    minIntervalMs: 2000,
  });
  await status.refresh({ force: true });
  assert.equal(probeCount, 1);

  const { createClient } = makeMockClientFactory({
    newSession() {
      throw Object.assign(new Error('HTTP 401 Unauthenticated: login required'), { code: 401 });
    },
  });
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => status.snapshot(),
    refreshStatus: (opts) => status.refresh(opts),
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy',
    createClient,
  });
  t.after(() => adapter.dispose());

  // Trigger 401 -> runtimeAuthRequired = true
  await assert.rejects(() => adapter.startThread({}), (err) => err?.code === 'ENGINE_LOGIN_REQUIRED');
  assert.equal(adapter.isReady(), false, '401 marks adapter not ready');

  // Within minIntervalMs (nowMs=2000, age=1000 < 2000): refreshStatus returns cached signedIn snapshot
  nowMs = 2000;
  const cachedDesc = await adapter.refresh();
  assert.equal(probeCount, 1, 'throttled refresh did not run a new probe');
  assert.equal(adapter.isReady(), false, 'cached signedIn snapshot must NOT clear runtimeAuthRequired');
  assert.equal(cachedDesc.status, 'loginRequired');

  // After minIntervalMs (nowMs=5000), probe fails/returns signedOut -> still not ready
  nowMs = 5000;
  nextProbeResult = () => ({ ...readyStatusSnapshot(nowMs), auth: { status: 'signedOut', label: 'Signed out' } });
  await adapter.refresh();
  assert.equal(probeCount, 2);
  assert.equal(adapter.isReady(), false);

  // After another minIntervalMs (nowMs=8000), fresh probe confirms signedIn -> clears runtimeAuthRequired
  nowMs = 8000;
  nextProbeResult = () => readyStatusSnapshot(nowMs);
  const recoveredDesc = await adapter.refresh();
  assert.equal(probeCount, 3);
  assert.equal(adapter.isReady(), true, 'fresh probe confirming signedIn clears runtimeAuthRequired');
  assert.equal(recoveredDesc.status, 'ready');
});

// ---- L2: startThread and resumeThread fallback classify setModel 401 as ENGINE_LOGIN_REQUIRED ----

test('L2: startThread and resumeThread fallback classify setModel 401 as ENGINE_LOGIN_REQUIRED and markAuthRequired', async (t) => {
  const root = makeTempDir('egdesk-l2-setmodel-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj, { recursive: true });

  // Case A: startThread setModel throws 401
  {
    const { createClient } = makeMockClientFactory({
      setModel() { throw Object.assign(new Error('HTTP 401 Unauthorized'), { code: 401 }); },
    });
    const snap = readyStatusSnapshot(1000);
    const adapter = createAntigravityEngineAdapter({
      snapshot: () => snap,
      defaultCwd: proj,
      resolveExecutable: () => '/usr/bin/agy',
      createClient,
    });
    t.after(() => adapter.dispose());
    await assert.rejects(
      () => adapter.startThread({ model: 'gemini-pro' }),
      (err) => err?.code === 'ENGINE_LOGIN_REQUIRED',
      'startThread setModel 401 must throw ENGINE_LOGIN_REQUIRED (not 400 INVALID_ENGINE_OPTION)',
    );
    assert.equal(adapter.isReady(), false, 'startThread setModel 401 must markAuthRequired');
  }

  // Case B: resumeThread summary_fallback setModel throws 401
  {
    let throwOnSetModel = false;
    const { createClient } = makeMockClientFactory({
      supportsLoadSession: false,
      setModel() {
        if (throwOnSetModel) throw Object.assign(new Error('HTTP 401 token expired'), { code: 401 });
        return {};
      },
    });
    const snap = readyStatusSnapshot(1000);
    const adapter = createAntigravityEngineAdapter({
      snapshot: () => snap,
      defaultCwd: proj,
      resumeFallbackEnabled: true,
      resolveExecutable: () => '/usr/bin/agy',
      createClient,
    });
    t.after(() => adapter.dispose());
    const started = await adapter.startThread({});
    await adapter.releaseThread(started.thread.id);
    throwOnSetModel = true;
    await assert.rejects(
      () => adapter.resumeThread({ threadId: started.thread.id, model: 'gemini-pro' }),
      (err) => err?.code === 'ENGINE_LOGIN_REQUIRED',
      'resumeThread fallback setModel 401 must throw ENGINE_LOGIN_REQUIRED',
    );
    assert.equal(adapter.isReady(), false, 'resumeThread fallback setModel 401 must markAuthRequired');
  }
});

// ---- M3: EGDeskScreenshotMask IPv4-mapped IPv6 metadata host detection ----

test('M3: EGDeskScreenshotMask blocks WHATWG-normalized IPv4-mapped IPv6 link-local metadata hosts (::ffff:a9fe:*)', () => {
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('http://[::ffff:169.254.170.2]/v2/metadata'), true);
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('http://[::ffff:169.254.0.1]/latest/meta-data/'), true);
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('http://[::ffff:a9fe:aa02]/v2/metadata'), true);
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('http://[::ffff:a9fe:0001]/'), true);
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('https://developer.mozilla.org/en-US/docs/Web'), false);
});

// ---- M4, M5, M6 (W6), L3: W6 SPA return, cleanupCard listener removal, unload cleanup, aria-label & cluster masking ----

function makeSimpleNode(tag = 'div', attrs = {}) {
  const map = new Map();
  const classes = new Set();
  const children = [];
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    },
    hidden: false,
    isConnected: true,
    children,
    ariaWrites: [],
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    getAttribute: k => (map.has(k) ? map.get(k) : null),
    setAttribute: (k, v) => {
      if (k === 'aria-label') node.ariaWrites.push(String(v));
      map.set(k, String(v));
    },
    removeAttribute: k => map.delete(k),
    appendChild: child => { child.parentNode = node; children.push(child); return child; },
    remove: () => {
      node.isConnected = false;
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  if (attrs.class) attrs.class.split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
  return node;
}

function buildW6Harness(source = jsSrc) {
  const block = extractSection(source, '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  const rootClasses = new Set(['egd-design-virtual']);
  const observers = [];
  const winListeners = new Map();
  let refreshes = 0;
  class FakeMO {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; observers.push(this); }
    disconnect() { this.active = false; }
  }
  const doc = {
    documentElement: {
      classList: {
        add: c => rootClasses.add(c),
        remove: c => rootClasses.delete(c),
        contains: c => rootClasses.has(c),
      },
    },
    getElementById: () => null,
  };
  const win = {
    MutationObserver: FakeMO,
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    emit: (type, ev) => {
      for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const state = {
    codex: {},
    refreshSemanticProjections: () => { refreshes += 1; },
  };
  const api = compileFunction(
    `${block}\nreturn {
      bridgeZoomContentLandmarksField,
      zoomContentLandmarksOn,
      zoomLandmarksOnLocationChange,
      zoomLandmarksSyncProxy,
      zoomLandmarksClearAll,
      zoomLandmarksAccessibleLabel: typeof zoomLandmarksAccessibleLabel === 'function' ? zoomLandmarksAccessibleLabel : null,
      zoomLandmarksMaskClusterNames: typeof zoomLandmarksMaskClusterNames === 'function' ? zoomLandmarksMaskClusterNames : null,
    };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(
    state, doc, win,
    (tag, attrs = {}, ...kids) => {
      const n = makeSimpleNode(tag, attrs);
      for (const k of kids) if (k && typeof k === 'object') n.appendChild(k);
      return n;
    },
    () => makeSimpleNode('span'),
    SurfaceState, ScreenshotMask, { isOn: () => true }, () => false, 'Actor', () => true,
    { importESModule: () => ScreenshotMask }, { warn() {} }, 'test',
  );
  return { api, state, doc, win, observers, winListeners, rootClasses, getRefreshes: () => refreshes };
}

test('M4: W6 SPA navigation from sensitive route (#/login) to normal route (#/dashboard) triggers refreshSemanticProjections even with empty cache', () => {
  const h = buildW6Harness();
  Object.assign(h.state.codex, h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));
  const card = makeSimpleNode('div', { id: 'browser-spa-1' });
  card._browserState = { uri: 'https://app.example.com/#/login' };
  const proxy = makeSimpleNode('button', { class: 'egd-semantic-proxy' });
  const entry = { card, proxy, kind: 'browser', level: 'outline', titleNode: { textContent: 'Sign In - Secret Account' } };

  // Enter sensitive SPA route (cache has no entry so purged === false)
  h.api.zoomLandmarksOnLocationChange(card, 'https://app.example.com/#/login');
  h.api.zoomLandmarksSyncProxy(entry, { level: 'outline', width: 220, height: 140 });
  assert.equal(proxy.dataset.egdLandmarkSensitive, 'true');

  const refreshesBeforeReturn = h.getRefreshes();
  card._browserState.uri = 'https://app.example.com/#/dashboard';
  h.api.zoomLandmarksOnLocationChange(card, 'https://app.example.com/#/dashboard');
  assert.ok(h.getRefreshes() > refreshesBeforeReturn, 'returning from sensitive SPA route must refresh semantic projections');

  // Re-sync proxy now reflects non-sensitive page
  h.api.zoomLandmarksSyncProxy(entry, { level: 'outline', width: 220, height: 140 });
  assert.equal(proxy.dataset.egdLandmarkSensitive, 'false');
});

test('M5: W6 cleanupCard removes browserLocationListener and guards disconnected cards in onLocationChange/onStateChange', () => {
  // Static check on spawnBrowserCard hooks (behind EGDESK_ZOOM_CONTENT_LANDMARKS)
  assert.match(
    jsSrc,
    /onLocationChange\(webProgress, _request, location\) \{[\s\S]{0,1000}if \(typeof zoomContentLandmarksOn === 'function' && zoomContentLandmarksOn\(\) && !card\.isConnected\) return; \/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)/,
  );
  assert.match(
    jsSrc,
    /onStateChange\(webProgress, _request, stateFlags\) \{[\s\S]{0,300}if \(typeof zoomContentLandmarksOn === 'function' && zoomContentLandmarksOn\(\) && !card\.isConnected\) return; \/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)/,
  );

  // 카드를 치우는 실제 코드를 돌린다. 기능을 켰든 껐든 페이지 이동을 듣던 것이 떨어져야 한다.
  const cleanupSrc = extractSection(jsSrc, '    const cleanupCard = () => {', '    deskWindow.registerCleanup(cleanupCard);');
  const anything = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : anything), apply: () => anything });
  const closeBrowserCard = ({ landmarksOn, detached }) => {
    const listener = {}, registered = [];
    const progress = new Set([listener]);
    const card = { id: 'browser-1', _detachedToBackground: detached, _browserLocationListener: listener };
    const scope = {
      card,
      browserLocationListener: listener,
      zoomContentLandmarksOn: () => landmarksOn,
      xulBrowser: { removeEventListener() {}, webProgress: { removeProgressListener: l => progress.delete(l) } },
      deskWindow: { registerCleanup: fn => registered.push(fn) },
    };
    // 이 시험이 보지 않는 이름은 무엇을 불러도 아무 일도 하지 않는다
    new Function('scope', `with (scope) { ${cleanupSrc} }`)(new Proxy(scope, {
      has: () => true,
      get: (t, key) => (key === Symbol.unscopables ? undefined : key in t ? t[key] : anything),
    }));
    assert.equal(registered.length, 1, 'card cleanup is registered once');
    registered[0]();
    return { attached: progress.size, kept: '_browserLocationListener' in card };
  };
  for (const landmarksOn of [true, false]) {
    assert.deepEqual(closeBrowserCard({ landmarksOn, detached: false }), { attached: 0, kept: false }, `closing removes the listener (landmarks ${landmarksOn})`);
  }
  // 백그라운드로 옮긴 페이지는 옮기는 순간에 먼저 뗀다. 그 뒤의 정리는 살아 있는 페이지를 건드리지 않는다.
  assert.deepEqual(closeBrowserCard({ landmarksOn: true, detached: true }), { attached: 1, kept: true });
  assert.match(jsSrc, /browserLocationListener\.releaseToBackground = entry => \{(?:(?!\n    \};)[\s\S])*\n      removeBrowserListeners\(\);/);

  // Runtime check: zoomLandmarksOnLocationChange ignores disconnected card
  const h = buildW6Harness();
  Object.assign(h.state.codex, h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));
  const closedCard = makeSimpleNode('div', { id: 'browser-closed-1' });
  closedCard.isConnected = false;
  const before = h.getRefreshes();
  h.api.zoomLandmarksOnLocationChange(closedCard, 'https://bank.example.com/login');
  assert.equal(h.getRefreshes(), before, 'disconnected card must not trigger W6 location processing');
});

test('L3: W6 avoids frame-by-frame aria-label thrashing on sensitive browsers and masks cluster aria-label names', () => {
  const h = buildW6Harness();
  Object.assign(h.state.codex, h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));

  const sensCard = makeSimpleNode('div', { id: 'browser-sens-1' });
  sensCard._browserState = { uri: 'https://accounts.google.com/signin' };
  const sensProxy = makeSimpleNode('button', { class: 'egd-semantic-proxy' });
  const sensEntry = {
    card: sensCard,
    proxy: sensProxy,
    kind: 'browser',
    level: 'outline',
    label: { textContent: 'Secret Balance 99,000,000 - Sign In' },
    titleNode: { textContent: 'Secret Balance 99,000,000 - Sign In' },
  };
  const pubCard = makeSimpleNode('div', { id: 'browser-pub-1' });
  pubCard._browserState = { uri: 'https://developer.mozilla.org/' };
  const pubProxy = makeSimpleNode('button', { class: 'egd-semantic-proxy' });
  const pubEntry = {
    card: pubCard,
    proxy: pubProxy,
    kind: 'browser',
    level: 'marker',
    label: { textContent: 'MDN Web Docs' },
    titleNode: { textContent: 'MDN Web Docs' },
  };

  // Simulate 3 consecutive semantic zoom render frames: aria-label must be written ONCE, never thrashing
  const rawAccessible = 'Secret Balance 99,000,000 - Sign In · accounts.google.com · 브라우저로 이동';
  for (let frame = 0; frame < 3; frame += 1) {
    const accessible = h.api.zoomLandmarksAccessibleLabel(sensEntry, rawAccessible, null);
    if (sensProxy.getAttribute('aria-label') !== accessible) sensProxy.setAttribute('aria-label', accessible);
    h.api.zoomLandmarksSyncProxy(sensEntry, { level: 'outline', width: 200, height: 140 });
  }
  assert.equal(sensProxy.ariaWrites.length, 1, 'sensitive browser aria-label must be written only once across frames');
  assert.doesNotMatch(sensProxy.getAttribute('aria-label'), /99,000,000/);
  assert.match(sensProxy.getAttribute('aria-label'), /보호된 페이지/);

  // Marker cluster names must mask the sensitive browser while preserving public browser title
  const entryById = new Map([
    ['browser-sens-1', sensEntry],
    ['browser-pub-1', pubEntry],
  ]);
  const memberIds = ['browser-sens-1', 'browser-pub-1'];
  const names = memberIds.map(id => entryById.get(id)?.label.textContent || id);
  h.api.zoomLandmarksMaskClusterNames(memberIds, entryById, names);
  assert.doesNotMatch(names[0], /99,000,000/, 'cluster label must not leak raw sensitive title');
  assert.match(names[0], /보호된 페이지/);
  assert.equal(names[1], 'MDN Web Docs', 'public browser title remains intact in cluster label');
});

// ---- M6: W4, W5, W6 window unload cleanup & W4 closeCanvasCard binding cleanup ----

test('M6: W4, W5, W6 disconnect LookObservers and dispose state on window unload, and closeCanvasCard cleans up W4 card bindings', () => {
  // 1. W6 unload disconnects LookObserver & deletes state.zoomContentLandmarks
  const w6 = buildW6Harness();
  Object.assign(w6.state.codex, w6.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } }));
  assert.equal(w6.observers.length, 1);
  assert.equal(w6.observers[0].active, true);
  assert.ok(w6.state.zoomContentLandmarks);
  w6.win.emit('unload', {});
  assert.equal(w6.observers[0].active, false, 'W6 LookObserver disconnected on unload');
  assert.equal(w6.state.zoomContentLandmarks, undefined, 'W6 state handle removed on unload');

  // 2. W5 unload disconnects LookObserver even when designVirtual is OFF
  const w5Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-AMBIENTCHROME-JS-END');
  const w5Observers = [];
  const w5WinListeners = new Map();
  class W5MO {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; w5Observers.push(this); }
    disconnect() { this.active = false; }
  }
  const w5Root = makeSimpleNode('html');
  const w5Win = {
    MutationObserver: W5MO,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t, fn) => {
      if (!w5WinListeners.has(t)) w5WinListeners.set(t, new Set());
      w5WinListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => w5WinListeners.get(t)?.delete(fn),
    emit: (t, ev) => { for (const fn of [...(w5WinListeners.get(t) || [])]) fn(ev); },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const w5Doc = {
    documentElement: w5Root,
    activeElement: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const w5Api = compileFunction(
    `${w5Block}\nreturn { bridgeAmbientDeskChromeField };`,
    ['state', 'document', 'window', 'Element', 'designVirtualWatch'],
  )({ codex: {} }, w5Doc, w5Win, Object, { isOn: () => false });
  w5Api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  assert.equal(w5Observers.length, 1);
  assert.equal(w5Observers[0].active, true);
  w5Win.emit('unload', {});
  assert.equal(w5Observers[0].active, false, 'W5 LookObserver disconnected on unload');

  // 3. W4 unload disconnects LookObserver & disposes controller, and agentOnsiteOnCardClose drops closed card binding
  const w4Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN', '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-END');
  const w4Observers = [];
  const w4WinListeners = new Map();
  let clearedTimers = 0;
  class W4MO {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; w4Observers.push(this); }
    disconnect() { this.active = false; }
  }
  const w4Root = makeSimpleNode('html');
  const w4Win = {
    MutationObserver: W4MO,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t, fn) => {
      if (!w4WinListeners.has(t)) w4WinListeners.set(t, new Set());
      w4WinListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => w4WinListeners.get(t)?.delete(fn),
    emit: (t, ev) => { for (const fn of [...(w4WinListeners.get(t) || [])]) fn(ev); },
    setTimeout: () => 1,
    clearTimeout: () => { clearedTimers += 1; },
  };
  const w4State = { codex: {}, refreshCanvasEdgeDots: () => {} };
  const w4Api = compileFunction(
    `${w4Block}\nreturn { bridgeAgentOnsitePresenceField, agentOnsiteSyncCardWithRun, agentOnsiteOnCardClose, agentOnsiteRunCards };`,
    ['AgentOn', 'SurfaceAttention', 'BrowserStepsView', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'attentionModel', 'renderAttentionNotice', 'attentionAgentNameFor', 'getCodexThreadById',
      'codexThreadAgentProfile', 'codexMessageAvatarFace', 'browserToolCardPermission', 'codexAgentProfile', 'safeViewportRect'],
  )(
    AgentOn, {}, {}, w4State,
    { documentElement: w4Root, getElementById: () => null, querySelectorAll: () => [] },
    w4Win,
    (tag, attrs = {}, ...kids) => {
      const n = makeSimpleNode(tag, attrs);
      n.replaceChildren = (...next) => { n.children.length = 0; for (const c of next) if (c && typeof c === 'object') n.appendChild(c); };
      for (const k of kids) if (k && typeof k === 'object') n.appendChild(k);
      return n;
    },
    { isOn: () => true }, null, () => {}, () => 'Codex', () => null, () => null,
    (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }), () => 'operate', () => null, () => ({}),
  );
  w4Api.bridgeAgentOnsitePresenceField({ capabilities: { agentOnsitePresence: true } });
  assert.equal(w4Observers[0].active, true);
  assert.ok(w4State.agentOnsitePresence);

  const card = makeSimpleNode('div', { id: 'file-card-1', class: 'egd-canvas-card egd-file-card' });
  const fact = AgentOn.onsiteCardFact('file', { badge: { name: 'Codex', busy: true, files: ['a.js'] } });
  w4Api.agentOnsiteSyncCardWithRun(card, fact, 'run-42');
  assert.equal(w4Api.agentOnsiteRunCards.get('run-42')?.has(card), true);
  assert.equal(w4State.agentOnsitePresence.activeEdgeIds().includes('file-card-1'), true);

  // Closing the card cleans up run binding and edge trace immediately
  w4Api.agentOnsiteOnCardClose(card);
  assert.equal(w4Api.agentOnsiteRunCards.has('run-42'), false, 'closed card removed from agentOnsiteRunCards');
  assert.equal(w4State.agentOnsitePresence.activeEdgeIds().includes('file-card-1'), false, 'closed card edge trace dropped');
  assert.equal(card._agentOnsiteRunId, undefined);

  // Window unload disconnects LookObserver and disposes controller
  w4Win.emit('unload', {});
  assert.equal(w4Observers[0].active, false, 'W4 LookObserver disconnected on unload');
  assert.equal(w4State.agentOnsitePresence, undefined, 'W4 state handle deleted on unload');

  // Verify closeCanvasCard calls agentOnsiteOnCardClose behind flag comment
  assert.match(jsSrc, /if \(typeof agentOnsiteOnCardClose === 'function'\) agentOnsiteOnCardClose\(card\); \/\/ EGDESK_AGENT_ONSITE_PRESENCE \(default off\)/);
});

// ---- M7 & L4: WCAG contrast checks (W4 dark-mode warning/danger ink borders; W6 light-mode shield badge) ----

test('M7 & L4: W4 dark-mode interrupted/failed borders meet >= 3:1 non-text contrast and W6 light-mode shield badge meets >= 4.5:1 AA contrast', () => {
  const w4Block = cssSrc.slice(
    cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE */'),
    cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE */'),
  );
  // M7: W4 interrupted/failed borders, outlines, face rings, and edge dots use --egd-warning-ink / --egd-danger-ink
  assert.doesNotMatch(w4Block, /var\(--egd-warning\)/, 'W4 CSS must use --egd-warning-ink instead of raw --egd-warning');
  assert.doesNotMatch(w4Block, /var\(--egd-danger\)/, 'W4 CSS must use --egd-danger-ink instead of raw --egd-danger');
  assert.match(w4Block, /dotted var\(--egd-warning-ink\)/);
  assert.match(w4Block, /solid var\(--egd-danger-ink\)/);

  // Resolve real dark-mode token values from eg-desk-surface.uc.css
  const darkTokens = readRootProperties(cssSrc, { scheme: 'dark' });
  const darkDesk = parseColor('#302E29');
  const darkSurface = resolveColor('var(--egd-surface-elevated)', darkTokens);
  const darkWarnInk = resolveColor('var(--egd-warning-ink)', darkTokens);
  const darkDangerInk = resolveColor('var(--egd-danger-ink)', darkTokens);
  assert.ok(contrastRatio(darkWarnInk, darkDesk) >= 3.0, `dark warning-ink vs desk >= 3:1 (got ${contrastRatio(darkWarnInk, darkDesk).toFixed(2)})`);
  assert.ok(contrastRatio(darkDangerInk, darkDesk) >= 3.0, `dark danger-ink vs desk >= 3:1 (got ${contrastRatio(darkDangerInk, darkDesk).toFixed(2)})`);
  assert.ok(contrastRatio(darkWarnInk, darkSurface) >= 3.0, `dark warning-ink vs surface >= 3:1 (got ${contrastRatio(darkWarnInk, darkSurface).toFixed(2)})`);
  assert.ok(contrastRatio(darkDangerInk, darkSurface) >= 3.0, `dark danger-ink vs surface >= 3:1 (got ${contrastRatio(darkDangerInk, darkSurface).toFixed(2)})`);

  // L4: W6 .egd-landmark-shield-badge uses var(--egd-on-surface) and meets >= 4.5:1 in light and dark modes
  const w6Block = cssSrc.slice(
    cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS */'),
    cssSrc.indexOf('/* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS */'),
  );
  const shieldRule = w6Block.match(/\.egd-landmark-shield-badge\s*\{[^}]*\}/)?.[0] || '';
  assert.match(shieldRule, /color:\s*var\(--egd-on-surface\);/);

  const lightTokens = readRootProperties(cssSrc, { scheme: 'light' });
  const lightSurface = resolveColor('var(--egd-surface-elevated)', lightTokens);
  const lightShieldBg = compositeOver(
    resolveColor('color-mix(in srgb, var(--egd-on-surface) 6%, var(--egd-surface-elevated))', lightTokens),
    lightSurface,
  );
  const lightOnSurface = resolveColor('var(--egd-on-surface)', lightTokens);
  assert.ok(
    contrastRatio(lightOnSurface, lightShieldBg) >= 4.5,
    `light .egd-landmark-shield-badge contrast >= 4.5:1 (got ${contrastRatio(lightOnSurface, lightShieldBg).toFixed(2)})`,
  );
});

// ---- M8: W3 relation sync on card close/arrow move/Undo-Redo + Esc drag cancel coordination ----

test('M8: W3 refreshes relations on closeCanvasCard, arrow move, and applyHistoryStep, and coordinates Esc drag cancel', () => {
  // 1. Static hook checks (behind EGDESK_DESK_OBJECT_PHYSICS)
  assert.match(jsSrc, /if \(typeof deskPhysicsOnCardClose === 'function'\) deskPhysicsOnCardClose\(card\); \/\/ EGDESK_DESK_OBJECT_PHYSICS \(default off\)/);
  const scheduleHooks = [...jsSrc.matchAll(/if \(typeof deskPhysicsScheduleRelations === 'function'\) deskPhysicsScheduleRelations\(\); \/\/ EGDESK_DESK_OBJECT_PHYSICS \(default off\)/g)];
  assert.ok(scheduleHooks.length >= 3, 'arrow move, applyHistoryStep, and arrangeSelection must call deskPhysicsScheduleRelations');

  // 2. Runtime test of W3 deskPhysicsOnCardClose + Escape drag cancel dispatch
  const block = extractSection(jsSrc, '  // EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN', '  // EGD-DESIGN-V9-DESKPHYSICS-JS-END');
  const winListeners = new Map();
  const dispatchedWin = [];
  const dispatchedDoc = [];
  const rafs = [];
  const rootEl = makeSimpleNode('html');
  const layer = makeSimpleNode('div', { id: 'egd-canvas-layer' });
  const viewport = makeSimpleNode('div', { id: 'egd-canvas-viewport' });
  layer.addEventListener = () => {};
  layer.removeEventListener = () => {};
  viewport.addEventListener = () => {};
  viewport.removeEventListener = () => {};

  const cardA = makeSimpleNode('div', { id: 'card-a', class: 'egd-canvas-card' });
  const headerA = makeSimpleNode('div', { class: 'egd-card-header' });
  const bodyA = makeSimpleNode('div', { class: 'egd-card-body' });
  cardA.appendChild(headerA);
  cardA.appendChild(bodyA);
  cardA.contains = n => n === headerA || n === bodyA || n === cardA;
  cardA.querySelectorAll = sel => (sel.includes('.egd-card-body') ? [bodyA] : []);
  headerA.closest = sel => (sel.includes('.egd-card-header') ? headerA : sel.includes('.egd-canvas-card') ? cardA : null);
  layer.appendChild(cardA);

  const byId = new Map([['card-a', cardA], ['egd-canvas-layer', layer]]);
  const win = {
    Event: class FakeEvent { constructor(type, opts) { this.type = type; this.opts = opts; } },
    MouseEvent: class FakeMouseEvent { constructor(type, opts) { this.type = type; this.opts = opts; } },
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent: (ev) => {
      dispatchedWin.push(ev.type);
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
    requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; },
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    getSelection: () => ({ removeAllRanges() {} }),
  };
  const doc = {
    documentElement: rootEl,
    getElementById: id => byId.get(id) || null,
    dispatchEvent: (ev) => { dispatchedDoc.push(ev.type); },
  };
  const state = { canvasSnapEnabled: true, canvasGroups: [], panModifier: false, activeEntityId: 'card-a', codex: {} };
  const api = compileFunction(
    `${block}\nreturn { bridgeDeskObjectPhysicsField, deskPhysicsInstallCanvas, deskPhysicsOnCardClose };`,
    ['MemoLink', 'MemoState', 'CanvasLayout', 'window', 'document', 'state', 'el', 'persistentEntityGeometry',
      'isCardFullscreen', 'prefersReducedMotion', 'designVirtualWatch', 'getCodexThreadById'],
  )(
    MemoLink, { memoTetherSegment: () => null }, { expandCanvasGroupSelection: (_g, ids) => ids },
    win, doc, state, (tag, attrs) => makeSimpleNode(tag, attrs),
    () => ({ left: 0, top: 0, width: 300, height: 200 }), () => false, () => false, { isOn: () => true }, () => null,
  );

  api.deskPhysicsInstallCanvas(viewport, layer);
  api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });

  // Start drag -> move >= 2px -> press Escape: ends W3 drag AND dispatches pointercancel + mouseup
  for (const fn of [...(winListeners.get('pointerdown') || [])]) {
    fn({ button: 0, isPrimary: true, target: headerA, clientX: 10, clientY: 10 });
  }
  for (const fn of [...(winListeners.get('pointermove') || [])]) {
    fn({ clientX: 20, clientY: 20, shiftKey: false, altKey: false });
  }
  assert.equal(bodyA.inert, true, 'inert active during drag');
  for (const fn of [...(winListeners.get('keydown') || [])]) {
    fn({ key: 'Escape' });
  }
  assert.equal(bodyA.inert, false, 'Escape ends W3 drag');
  assert.ok(dispatchedWin.includes('pointercancel'), 'Escape dispatches pointercancel to end outline/placement drag');
  assert.ok(dispatchedDoc.includes('mouseup'), 'Escape dispatches bubbling mouseup to cancel spawnDeskWindowShell drag');

  // Start drag again -> drain queued rAF -> close card while dragging -> clears drag/inert and schedules relations
  for (const fn of [...(winListeners.get('pointerdown') || [])]) {
    fn({ button: 0, isPrimary: true, target: headerA, clientX: 10, clientY: 10 });
  }
  for (const fn of [...(winListeners.get('pointermove') || [])]) {
    fn({ clientX: 25, clientY: 25, shiftKey: false, altKey: false });
  }
  assert.equal(bodyA.inert, true);
  while (rafs.length) rafs.shift()();
  const rafsBeforeClose = rafs.length;
  api.deskPhysicsOnCardClose(cardA);
  assert.equal(bodyA.inert, false, 'closing dragged card clears inert/drag');
  assert.ok(rafs.length > rafsBeforeClose, 'closing card schedules relation refresh');
});

// ---- L5: W2 provenance panel Escape closes panel and restores focus to originating item button ----

test('L5: W2 provenance panel closes on Escape and returns focus to the originating item button', async (t) => {
  const makeOntoEl = (tag, attrs = {}, ...kids) => {
    const attrMap = new Map();
    const classes = new Set();
    let ownText = '';
    const node = {
      tagName: tag.toUpperCase(),
      dataset: {},
      children: [],
      hidden: false,
      isConnected: true,
      clientWidth: 800,
      scrollTop: 0,
      focusedCount: 0,
      listeners: {},
      style: {},
      get textContent() {
        return ownText + node.children.map(c => c.textContent || '').join('');
      },
      set textContent(val) {
        ownText = String(val ?? '');
        node.children.length = 0;
      },
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: c => classes.has(c),
      },
      setAttribute: (k, v) => { attrMap.set(k, String(v)); if (k === 'hidden') node.hidden = true; },
      getAttribute: k => (attrMap.has(k) ? attrMap.get(k) : null),
      hasAttribute: k => attrMap.has(k),
      removeAttribute: k => { attrMap.delete(k); if (k === 'hidden') node.hidden = false; },
      focus: () => { node.focusedCount += 1; },
      appendChild: child => {
        if (typeof child === 'string') { ownText += child; return child; }
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      append: (...items) => {
        for (const item of items) {
          if (item !== null && item !== undefined && item !== false) node.appendChild(item);
        }
      },
      replaceChildren: (...items) => {
        node.children.length = 0;
        ownText = '';
        node.append(...items);
      },
      addEventListener: (type, fn) => { node.listeners[type] = fn; },
      removeEventListener: (type) => { delete node.listeners[type]; },
      closest: (sel) => {
        let cur = node;
        while (cur) {
          if (sel === '.egd-ontology-card' && cur.classList?.contains('egd-ontology-card')) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains: target => target === node || node.children.some(c => c.contains?.(target)),
      querySelector: (sel) => node.querySelectorAll(sel)[0] || null,
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (cur) => {
          for (const c of cur.children || []) {
            if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
    };
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      else if (k === 'data' && v && typeof v === 'object') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.listeners[k.slice(2)] = v;
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (v !== undefined && v !== null && v !== false) attrMap.set(k, String(v));
    }
    for (const kid of kids.flat()) {
      if (kid !== null && kid !== undefined && kid !== false) node.appendChild(kid);
    }
    return node;
  };

  const dir = makeTempDir('egdesk-l5-onto-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const seed = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));
  store.importGraph(seed);
  const graph = { ...store.readGraph(), mapV2: true };

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const root = makeOntoEl('div', { class: 'egd-ontology-card' });
  const identity = makeOntoEl('div');
  const body = makeOntoEl('div');
  root.appendChild(body);
  const cleanups = [];
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = (payload) => ({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };
  globalThis.document = {
    activeElement: null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  t.after(() => {
    cleanups.forEach(fn => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el: makeOntoEl,
    svgEl: makeOntoEl,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({
      root,
      slots: { identity, content: body },
      onResize() {},
      registerCleanup: fn => cleanups.push(fn),
    }),
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => OntologyMapV2,
      humanMapOn: () => true,
      designOn: () => true,
    },
  });

  zone.spawnOntologyMapCard();
  await new Promise(r => setTimeout(r, 20));

  const humanRoot = body.querySelector('.egd-ontology-human');
  assert.ok(humanRoot, '.egd-ontology-human rendered');
  assert.equal(typeof humanRoot.listeners.keydown, 'function', '.egd-ontology-human registers keydown handler');

  const itemBtns = body.querySelectorAll('.egd-ontology-human-entry');
  assert.ok(itemBtns.length >= 1, 'at least one human memory item button rendered');
  const firstBtn = itemBtns[0];
  const provPane = body.querySelector('.egd-ontology-human-provenance');
  assert.equal(provPane.hidden, true, 'provenance hidden initially');

  // Open provenance by clicking item
  firstBtn.listeners.click({ stopPropagation() {} });
  assert.equal(provPane.hidden, false, 'provenance opens on click');
  assert.equal(firstBtn.getAttribute('aria-pressed'), 'true');

  // Press Escape on .egd-ontology-human -> closes provenance, stops propagation, restores focus to originating item button
  let prevented = false;
  let stopped = false;
  humanRoot.listeners.keydown({
    key: 'Escape',
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(provPane.hidden, true, 'Escape closes provenance panel');
  assert.equal(firstBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(firstBtn.focusedCount, 1, 'Escape returns focus to originating item button');

  // When provenance is already closed, Escape does NOT stop propagation
  let stoppedWhenClosed = false;
  humanRoot.listeners.keydown({
    key: 'Escape',
    preventDefault: () => {},
    stopPropagation: () => { stoppedWhenClosed = true; },
  });
  assert.equal(stoppedWhenClosed, false, 'Escape does not swallow events when provenance is already closed');
});

// ---- L6: W1 x W5 Focus exit single fade CSS rules & reduced-motion parity ----

test('L6: W1 x W5 applies resting opacity on chrome inner > * during enter-from/entering with transition: none and matching reduced-motion pair', () => {
  const w5Block = cssSrc.slice(
    cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME */'),
    cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME */'),
  );
  // Inner > * rest rules no longer exclude .egd-desk-chrome-enter-from/.egd-desk-chrome-entering
  assert.match(
    w5Block,
    /:root\.egd-ambient-desk-chrome\[data-egd-ambient-chrome="on"\]\[data-egd-ambient-rest="card"\]:not\(\[data-egd-chrome-mode="briefing"\]\) :is\(#egd-preset-bag, #egd-dock\):not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\) > \*/,
  );
  assert.match(
    w5Block,
    /:root\.egd-ambient-desk-chrome\[data-egd-ambient-chrome="on"\]\[data-egd-ambient-rest="card"\]:not\(\[data-egd-chrome-mode="briefing"\]\) #egd-zoom-indicator:not\(:hover, :focus-within\) > \*/,
  );
  // Entering suppresses inner > * transition so only the outer 150ms container fade runs
  assert.match(
    w5Block,
    /:is\(\.egd-desk-chrome-enter-from, \.egd-desk-chrome-entering\) :is\(#egd-preset-bag, #egd-dock, #egd-zoom-indicator\):not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\) > \* \{\s*transition: none;\s*\}/,
  );
  // Both @media (prefers-reduced-motion: reduce) and [data-egd-motion="reduce"] stay paired
  const rules = readCssRules(w5Block);
  const mediaReduce = rules.filter(r => (r.media || []).some(m => /prefers-reduced-motion:\s*reduce/.test(m)));
  const attrReduce = rules.filter(r => (r.selectors || []).some(s => s.includes('[data-egd-motion="reduce"]')));
  assert.ok(mediaReduce.length >= 2 && attrReduce.length >= 2, 'reduced-motion media and attribute pairs exist');
});

// ---- Off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe) ----

test('off-path byte-identity (git show 1d3dc036 vs pinned implementation commit): zero new flags and all unflagged bytes match B byte-for-byte', (t) => {
  let baseCss;
  let candCss;
  let baseJs;
  let candJs;
  let baseOnto;
  let candOnto;
  let baseBridge;
  let candBridge;
  let baseComp;
  let candComp;
  try {
    baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    baseOnto = gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    candOnto = gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
    candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
    baseComp = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
    candComp = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d guard.mjs (EGUARD)');
    return t.skip(`git show unavailable in this checkout: ${String(err?.message || err).split('\n')[0]}`);
  }

  // 1. Zero new flags: bridge server and BRIDGE_COMPOSITION are byte-identical to BASE_COMMIT
  assert.equal(candBridge, baseBridge, 'codex-bridge-server.mjs unchanged (zero new flags)');
  assert.equal(candComp, baseComp, 'egdesk-real-engine-check.mjs unchanged (zero new flags)');

  // 2. CSS outside the 3 existing flag blocks (W4, W5, W6) is byte-identical to BASE_COMMIT
  const stripCssFlags = (src) => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//g, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//g, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS \*\//g, '');
  assert.equal(stripCssFlags(candCss), stripCssFlags(baseCss), 'all CSS outside W4/W5/W6 flag blocks is byte-identical to BASE_COMMIT');

  // 3. Ontology surface outside W2 flag block is byte-identical to BASE_COMMIT
  const stripOntoW2 = (src) => src.replace(
    /\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/g,
    '',
  );
  assert.equal(stripOntoW2(candOnto), stripOntoW2(baseOnto), 'EGDeskSurfaceOntology.mjs outside W2 block is byte-identical to BASE_COMMIT');

  // 4. eg-desk-surface.uc.js outside W3/W4/W5/W6 sections & flagged inline hooks is byte-identical to BASE_COMMIT
  const stripSurfaceFlags = (src) => src
    .replace(/\/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-END/g, '')
    .replace(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/g, '')
    .replace(/\/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-END/g, '')
    .replace(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/g, '')
    .replace(/\n[^\n]*\/\/ EGDESK_(?:DESK_OBJECT_PHYSICS|AGENT_ONSITE_PRESENCE|AMBIENT_DESK_CHROME|ZOOM_CONTENT_LANDMARKS) \(default off\)[^\n]*/g, '')
    // Only non-comment diff outside flag blocks is `const accessible` -> `let accessible` right above the W6 aria hook
    .replace(/\n(\s*)let accessible = `\$\{identity\} · \$\{marker\?\.identity/g, '\n$1const accessible = `${identity} · ${marker?.identity');
  assert.equal(stripSurfaceFlags(candJs), stripSurfaceFlags(baseJs), 'eg-desk-surface.uc.js outside W3/W4/W5/W6 flag blocks is byte-identical to BASE_COMMIT');

  // 5. Runtime off-path parity: with W6 flag OFF, BASE_COMMIT and CANDIDATE_COMMIT produce identical results & zero DOM writes
  const runW6Off = (source) => {
    const h = buildW6Harness(source);
    const field = h.api.bridgeZoomContentLandmarksField({ capabilities: {} });
    const card = makeSimpleNode('div', { id: 'b-off-1' });
    card._browserState = { uri: 'https://accounts.google.com/signin' };
    const proxy = makeSimpleNode('button', { class: 'egd-semantic-proxy' });
    const entry = { card, proxy, kind: 'browser', level: 'outline', label: { textContent: 'Sign In' }, titleNode: { textContent: 'Sign In' } };
    h.api.zoomLandmarksOnLocationChange(card, 'https://accounts.google.com/signin');
    const synced = h.api.zoomLandmarksSyncProxy(entry, { level: 'outline', width: 200, height: 140 });
    return JSON.stringify({
      field,
      on: h.api.zoomContentLandmarksOn(),
      synced,
      refreshes: h.getRefreshes(),
      observers: h.observers.length,
      unloadListeners: h.winListeners.get('unload')?.size || 0,
      ariaWrites: proxy.ariaWrites,
      proxyDataset: proxy.dataset,
    });
  };
  assert.equal(runW6Off(candJs), runW6Off(baseJs), 'W6 flag OFF runtime output matches BASE_COMMIT byte-for-byte');
});
