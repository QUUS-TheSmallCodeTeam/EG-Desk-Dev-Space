// 임시 이름 (승인 대기): Cycle F Part 1 — eg-desk-surface.uc.js Zones 1-5 functional security,
// race-condition, leak, and crash regression suite.
// Extracts and executes the actual functions from overlay/JS/eg-desk-surface.uc.js
// (no shallow regex-only assertions).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as LongPref from '../overlay/resources/EGDeskLongPref.sys.mjs';
import * as AgentCameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const DEFAULT_SURFACE_PATH = fileURLToPath(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url));
const SURFACE_PATH = process.env.EGDESK_TEST_SURFACE_PATH || DEFAULT_SURFACE_PATH;
const SURFACE_SRC = fs.readFileSync(SURFACE_PATH, 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `Missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `Missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function extractBalancedBlock(src, anchor) {
  const start = src.indexOf(anchor);
  assert.ok(start >= 0, `Missing anchor: ${anchor}`);
  const openParen = src.indexOf('(', start);
  let scanFrom = start;
  if (openParen > start) {
    let pDepth = 0;
    for (let i = openParen; i < src.length; i += 1) {
      if (src[i] === '(') pDepth += 1;
      else if (src[i] === ')') {
        pDepth -= 1;
        if (pDepth === 0) { scanFrom = i + 1; break; }
      }
    }
  }
  const openBrace = src.indexOf('{', scanFrom);
  assert.ok(openBrace > start, `Missing opening brace for: ${anchor}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const semi = src[i + 1] === ';' ? i + 2 : i + 1;
        return src.slice(start, semi);
      }
    }
  }
  throw new Error(`Unbalanced block for anchor: ${anchor}`);
}

function makeSimpleElement(tag, id = '') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    localName: String(tag || 'div').toLowerCase(),
    id,
    hidden: false,
    isConnected: true,
    parentElement: null,
    parentNode: null,
    style: {
      left: '0px',
      top: '0px',
      width: '320px',
      height: '240px',
      zIndex: '2',
      setProperty(k, v) { this[k] = v; },
      getPropertyValue(k) { return this[k] || ''; },
    },
    dataset: {},
    textContent: '',
    title: '',
    children,
    classList: {
      add(...names) { for (const n of names) if (n) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      contains(n) { return classes.has(n); },
      toggle(n, force) {
        const on = force === undefined ? !classes.has(n) : Boolean(force);
        if (on) classes.add(n);
        else classes.delete(n);
        return on;
      },
    },
    get className() { return [...classes].join(' '); },
    set className(val) {
      classes.clear();
      for (const n of String(val || '').split(/\s+/).filter(Boolean)) classes.add(n);
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') node.id = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    appendChild(child) {
      if (child) {
        child.parentElement = node;
        child.parentNode = node;
        child.isConnected = node.isConnected;
        children.push(child);
      }
      return child;
    },
    replaceChildren(...next) {
      children.length = 0;
      for (const child of next) if (child) node.appendChild(child);
    },
    remove() {
      node.isConnected = false;
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = null;
      node.parentNode = null;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains(target) { return target === node || children.some(c => c === target || c.contains?.(target)); },
    focus() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 240, right: 320, bottom: 240 }; },
  };
  return node;
}

function makeFakeWindow() {
  const listeners = new Map();
  let nextTimerId = 1;
  const timers = new Map();
  const win = {
    AbortController,
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn, opts) {
      const key = `${type}:${opts === true || opts?.capture === true ? 'c' : 'b'}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
    },
    removeEventListener(type, fn, opts) {
      const key = `${type}:${opts === true || opts?.capture === true ? 'c' : 'b'}`;
      listeners.get(key)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const phase of ['c', 'b']) {
        const set = listeners.get(`${ev.type}:${phase}`);
        if (!set) continue;
        for (const fn of [...set]) fn(ev);
      }
    },
    listenerCount(type) {
      return (listeners.get(`${type}:c`)?.size || 0) + (listeners.get(`${type}:b`)?.size || 0);
    },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    _timers: timers,
  };
  return win;
}

// =========================================================================
// ZONE 1: installNativeGestureHelperBridge & installCodexBridge
// =========================================================================

test('Zone 1A: installNativeGestureHelperBridge ignores stale EventSource events and refuses NaN/non-object gesture payloads', () => {
  const bridgeSrc = sliceBetween(
    SURFACE_SRC,
    '  function installNativeGestureHelperBridge() {',
    '  function createCodexMessage(',
  );
  const win = makeFakeWindow();
  const root = makeSimpleElement('html');
  root.dataset.egdRuntimeDiagnostics = 'true';
  const doc = {
    documentElement: root,
    addEventListener() {},
    removeEventListener() {},
  };
  const sources = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      sources.push(this);
    }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() { this.closed = true; }
    emit(name, ev = {}) { this.listeners.get(name)?.(ev); }
  }
  const hooks = [];
  const state = { nativeGestureHook: (payload) => hooks.push(payload) };
  const ctx = {
    TAG: '[test]',
    state,
    EventSource: FakeEventSource,
    document: doc,
    window: win,
    el: (tag, attrs = {}, text = '') => {
      const node = makeSimpleElement(tag, attrs.id || '');
      node.textContent = text;
      return node;
    },
    Date: class FakeDate extends Date { static now() { return 10000; } },
    console: { warn() {} },
  };
  runInNewContext(`${bridgeSrc}\ninstallNativeGestureHelperBridge();`, ctx);

  assert.equal(sources.length, 1);
  const statusEl = root.children.find(n => n.id === 'egd-input-helper-status');
  assert.ok(statusEl);

  // Valid gesture establishes finite latency
  sources[0].emit('gesture', { data: JSON.stringify({ type: 'pinch', tsMs: 9985 }) });
  assert.equal(statusEl.textContent, '입력 보조: 동작 중 (15ms)');
  assert.equal(hooks.length, 1);

  // Malformed gesture missing tsMs or non-numeric tsMs MUST NOT poison latency to NaN
  sources[0].emit('gesture', { data: JSON.stringify({ type: 'pinch' }) });
  assert.equal(statusEl.textContent.includes('NaN'), false, `status must never show NaN: ${statusEl.textContent}`);
  sources[0].emit('gesture', { data: JSON.stringify({ type: 'pinch', tsMs: 'not-a-number' }) });
  assert.equal(statusEl.textContent.includes('NaN'), false, `status must never show NaN: ${statusEl.textContent}`);

  // Non-object / array primitive payloads MUST NOT be forwarded to nativeGestureHook
  const hooksBeforeBad = hooks.length;
  sources[0].emit('gesture', { data: '123' });
  sources[0].emit('gesture', { data: '["bad"]' });
  sources[0].emit('gesture', { data: 'null' });
  assert.equal(hooks.length, hooksBeforeBad, 'primitive/array/null payloads must not reach nativeGestureHook');

  // Reconnect creates source[1]; stale source[0].onerror MUST NOT close source[1] or spawn duplicate timers
  sources[0].onerror();
  assert.equal(win._timers.size, 1);
  const [tid, timerEntry] = [...win._timers.entries()][0];
  win._timers.delete(tid);
  timerEntry.fn();
  assert.equal(sources.length, 2);
  assert.equal(sources[1].closed, false);

  // Stale EventSource firing onerror or gesture must be completely ignored
  sources[0].onerror();
  assert.equal(sources[1].closed, false, 'stale EventSource.onerror must NOT close the live EventSource');
  assert.equal(win._timers.size, 0, 'stale EventSource.onerror must NOT schedule a reconnect');
  const hooksBeforeStale = hooks.length;
  sources[0].emit('gesture', { data: JSON.stringify({ type: 'stale', tsMs: 9990 }) });
  assert.equal(hooks.length, hooksBeforeStale, 'stale EventSource gesture must be ignored');
});

test('Zone 1B: installCodexBridge prevents overlapping connect() race, guards unload cleanup, and rejects bad paths/payloads', async () => {
  const codexBridgeSrc = sliceBetween(SURFACE_SRC, '  function installCodexBridge(', '  function toggleHUD(');
  const syncRunSrc = sliceBetween(codexBridgeSrc, '    function syncProtocolRun(', '    async function requireClaudeContext(');
  const fetchJsonSrc = sliceBetween(codexBridgeSrc, '    const fetchJson = async (', '    // Round m (L162):');
  const scheduleSrc = sliceBetween(codexBridgeSrc, '    const scheduleReconnect = () => {', '    // SSE engine.status');
  const handleEventSrc = sliceBetween(codexBridgeSrc, '    const handleEvent = (event) => {', '    // A task owns display state only.');
  const connectBody = sliceBetween(codexBridgeSrc, '    const connect = async () => {', '\n    connect();\n\n    return {');
  const reconnectNowSrc = sliceBetween(codexBridgeSrc, '      reconnectNow() {', '      async reconcileRequest(');

  const win = makeFakeWindow();
  const sources = [];
  class FakeEventSource {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.readyState = 1;
      this.listeners = new Map();
      sources.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    close() { this.closed = true; this.readyState = 2; }
  }
  win.EventSource = FakeEventSource;

  const pendingFetches = [];
  const fetchCalls = [];
  const fakeFetch = (url, init = {}) => {
    fetchCalls.push({ url, init });
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const rec = { url, init, resolve, reject, aborted: false };
    init.signal?.addEventListener?.('abort', () => { rec.aborted = true; });
    pendingFetches.push(rec);
    return promise;
  };

  const state = {
    codex: {
      connected: false,
      bridgeFailures: 0,
      liveRevision: 0,
      authStatus: null,
      provider: 'codex',
      protocolVersion: 0,
      threads: [
        { id: 'thread-pristine', type: 'dm', conversationId: null, messages: [] },
        { id: 'thread-bound', type: 'dm', conversationId: 'conv-real', clientBindingId: 'bind-real', messages: [] },
      ],
      messageThreadMap: {},
      engines: [],
    },
  };

  let forgetCalled = 0;
  let clearTransportCalls = 0;
  const ctx = {
    TAG: '[test]',
    URL,
    window: win,
    document: { querySelectorAll: () => [], getElementById: () => null },
    EventSource: FakeEventSource,
    fetch: fakeFetch,
    bridgeUrl: u => u,
    ChatState,
    state,
    protocol: { runs: {}, requests: {}, connection: 'offline' },
    epochScope: ChatState.createChatEpochScope({ makeController: () => new AbortController() }),
    engineStatus: { cancel() {}, push() {} },
    deskStoreSync: () => ({ markOffline() {} }),
    bridgeStateHeaders: async () => ({}),
    buildCodexVerificationUrl: () => null,
    ensureCodexAuthBrowserCard() {},
    ForgetQueue: () => ({ resume() { forgetCalled += 1; } }),
    bridgeConnectionFields: () => ({}),
    bridgeEngineFields: () => ({}),
    bridgeSessionFields: () => ({}),
    bridgeBrowserStepsField: () => ({}),
    bridgeNativeContextField: () => ({}),
    bridgeProceduresField: () => ({}),
    bridgeProcedureTalkField: () => ({}),
    bridgeBoardMembershipTalkField: () => ({}),
    bridgeDesignVirtualField: () => ({}),
    bridgeBoardDrawField: () => ({}),
    bridgeBoardAgentsField: () => ({}),
    bridgePlaceContextField: () => ({}),
    bridgePlaceTopicsField: () => ({}),
    bridgeBoardConsentField: () => ({}),
    bridgeScreenMapField: () => ({}),
    bridgeMembrainOntologyField: () => ({}),
    bridgeBoardThreadBindField: () => ({}),
    bridgeMemoAskTalkField: () => ({}),
    bridgeBoardChatRestoreField: () => ({}),
    bridgeLooseGridField: () => ({}),
    bridgeArrangeGapField: () => ({}),
    bridgeQuietEmptyField: () => ({}),
    bridgeStructHeaderOneField: () => ({}),
    bridgeDeskCodeWrapField: () => ({}),
    bridgeDeskWideTableClipField: () => ({}),
    syncPristineDefaultRoomTitle() {},
    portableBridgeObserved() {},
    deskStoreBridgeObserved() {},
    loadProfileCatalog() {},
    loadLocalHistory() {},
    readTaskGraphs() {},
    loadTaskPlans() {},
    attachBrowserToolTransport: () => () => {},
    clearBrowserToolTransport() { clearTransportCalls += 1; },
    forgetContextSuggestions() {},
    resumedNativeBindings: new Set(),
    getCodexThreadById: (codex, id) => codex.threads.find(t => t.id === id) || null,
    updateThreadById: (id, updater) => {
      const idx = state.codex.threads.findIndex(t => t.id === id);
      if (idx < 0) return null;
      state.codex.threads[idx] = updater(state.codex.threads[idx]);
      return state.codex.threads[idx];
    },
    bindMessageToThread: (mid, tid) => { state.codex.messageThreadMap[mid] = tid; },
    markUserMessagesReadBy() {},
    attachMemoRepliesFromRun() {},
    update: (patch) => Object.assign(state.codex, patch),
    emit() {},
    console: { warn() {} },
  };

  const script = `
    let streamReady = false, source = null, reconnectTimer = null, localRetryTimer = null;
    let bridgeDisposed = false, connectSeq = 0, activeConnectToken = null;
    let browserTransportId = null, browserTransportSource = null, detachBrowserToolTransport = null, browserTransportAbort = null;
    let localAutoRetryEligible = false, localRetryBudget = 1, hiddenBrowserStops = false;
    ${syncRunSrc}
    ${fetchJsonSrc}
    ${scheduleSrc}
    ${handleEventSrc}
    ${connectBody}
    const bridgeApi = { ${reconnectNowSrc} };
    ({ connect, reconnectNow: bridgeApi.reconnectNow, syncProtocolRun, fetchJson, handleEvent, getSource: () => source });
  `;
  const api = runInNewContext(script, ctx);

  // 1) fetchJson rejects traversal, backslash, control chars, spaces, and non-strings
  for (const badPath of [null, 123, '@evil.example/x', '//evil.example/x', '/\\evil.example', '/v1/../secret', '/v1/%2e%2e/secret', '/v1/state\r\nX:1', '/v1/state bad']) {
    await assert.rejects(() => api.fetchJson(badPath), /Invalid bridge path/, `fetchJson must reject: ${String(badPath)}`);
  }
  assert.equal(fetchCalls.length, 0, 'invalid paths must fail before fetch()');

  // 2) handleEvent survives null, non-string type, and missing status objects without TypeError
  assert.doesNotThrow(() => api.handleEvent(null));
  assert.doesNotThrow(() => api.handleEvent({ type: 42 }));
  assert.doesNotThrow(() => api.handleEvent({ type: 'auth.status', status: null }));
  assert.doesNotThrow(() => api.handleEvent({ type: 'auth-status', status: null }));
  assert.doesNotThrow(() => api.handleEvent({ type: 'login-finished', status: null, success: false }));

  // 3) syncProtocolRun MUST NOT match null === null onto thread-pristine and survives non-array messages
  api.syncProtocolRun({ runId: 'r-orphan', conversationId: null, clientThreadId: null, messages: [{ id: 'm-1' }] });
  assert.equal(state.codex.threads[0].conversationId, null);
  assert.equal(state.codex.messageThreadMap['m-1'], undefined, 'null conversationId must NOT bind onto pristine thread');
  assert.doesNotThrow(() => api.syncProtocolRun({ runId: 'r-no-msgs', localThreadId: 'thread-bound', conversationId: 'conv-real', messages: null }));

  // 4) Overlapping connect() race: slow attempt #1 vs fast reconnectNow() attempt #2
  const p1 = api.connect();
  // Yield microtask for bridgeStateHeaders() -> fetchJson('/v1/state')
  await new Promise(r => setImmediate(r));
  assert.equal(pendingFetches.length, 1);
  const req1 = pendingFetches[0];

  // User clicks Retry while attempt #1 is still pending
  assert.equal(api.reconnectNow(), true);
  await new Promise(r => setImmediate(r));
  assert.equal(pendingFetches.length, 2);
  assert.equal(req1.aborted, true, 'starting attempt #2 must abort stale attempt #1 signal');

  // Attempt #2 succeeds fast with null auth (also verifies no TypeError on status?.loginInProgress)
  pendingFetches[1].resolve({
    ok: true,
    json: async () => ({ provider: 'codex', protocolVersion: 2, auth: null }),
  });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(state.codex.connected, true);
  assert.equal(sources.length, 1);
  const liveSource = sources[0];

  // Now stale attempt #1 rejects; MUST NOT downgrade state.codex.connected or schedule reconnect!
  req1.reject(new Error('network timeout'));
  await p1;
  assert.equal(state.codex.connected, true, 'stale connect() failure must NOT flip connected to false');
  assert.equal(win._timers.size, 0, 'stale connect() failure must NOT schedule reconnect');
  assert.equal(liveSource.closed, false, 'stale connect() must NOT close live EventSource');
  assert.equal(forgetCalled, 1);

  // 5) window unload tears down EventSource cleanly and blocks further reconnects
  win.dispatchEvent({ type: 'unload' });
  assert.equal(liveSource.closed, true, 'unload must close live EventSource');
  assert.equal(api.getSource(), null);
  assert.ok(clearTransportCalls >= 1);
  await api.connect();
  assert.equal(sources.length, 1, 'connect() after unload must be a no-op');
});

// =========================================================================
// ZONE 2: handleVisualBriefBridgeEvent, sanitizeInspectText,
//         buildLiveDeskInspectSnapshot, executeDeskToolCommand
// =========================================================================

test('Zone 2A: sanitizeInspectText redacts secrets/paths even when TextSanitizer throws or is absent; snapshot guards NaN geometry', () => {
  const zone2Src = sliceBetween(
    SURFACE_SRC,
    '  function isDeskCanvasCard(',
    '  function executeDeskToolCommand(',
  );
  const throwingSanitizer = {
    sanitizeChatDropFileLabel() { throw new Error('boom'); },
    sanitizeChatDropText() { throw new Error('boom'); },
    redactLocalPathsInSnippet() { throw new Error('boom'); },
    redactSensitiveText() { throw new Error('boom'); },
  };
  const card = makeSimpleElement('article', 'card-nan');
  card.classList.add('egd-canvas-card');
  card.setAttribute('aria-label', 'Bearer superSecretToken12345 from file://localhost/etc/passwd');
  const ctx = {
    TextSanitizer: throwingSanitizer,
    document: { querySelectorAll: () => [card] },
    window: { innerWidth: 1280, innerHeight: 800 },
    state: {
      pan: { x: 0, y: 0 },
      zoom: 1,
      entityFrames: {
        listFrames: () => [
          { frameId: 'f1', label: 'ok', bounds: { x: NaN, y: 10, width: 100, height: 100 } },
          { frameId: 'f2', label: 'C:/Users/alice/secret.txt', bounds: { x: 10, y: 20, width: 300, height: 200, extraLeaked: 'secret' } },
        ],
      },
      canvasConnectors: { list: () => [] },
    },
    persistentEntityGeometry: () => ({ x: NaN, y: 0, width: Infinity, height: 200 }),
    cardKindForPersistence: () => 'file',
    safeViewportRect: () => ({ left: 0, top: 44, width: 1280, height: 756 }),
  };
  const api = runInNewContext(`${zone2Src}\n({ sanitizeInspectText, buildLiveDeskInspectSnapshot })`, ctx);

  const secretSample = 'key sk-projAbCdEf1234567890 user https://alice:hunter2@corp.test/app?token=topsecret999 mail alice@corp.test path /private/tmp/leak.txt and C:/Users/alice/doc.pdf and file://localhost/etc/hosts';
  const cleaned = api.sanitizeInspectText(secretSample, { kind: 'file' });
  for (const leak of ['sk-projAbCdEf1234567890', 'hunter2', 'topsecret999', 'alice@corp.test', '/private/tmp/leak.txt', 'C:/Users/alice/doc.pdf', 'file://localhost/etc/hosts']) {
    assert.equal(cleaned.includes(leak), false, `sanitizeInspectText must redact "${leak}", got: ${cleaned}`);
  }

  // Also test with real TextSanitizer for file://localhost and /private/tmp
  const ctxReal = { ...ctx, TextSanitizer };
  const apiReal = runInNewContext(`${zone2Src}\n({ sanitizeInspectText })`, ctxReal);
  const cleanedReal = apiReal.sanitizeInspectText('open file://localhost/etc/passwd and /private/tmp/token.json');
  assert.equal(cleanedReal.includes('/etc/passwd'), false);
  assert.equal(cleanedReal.includes('/private/tmp/token.json'), false);

  const snap = api.buildLiveDeskInspectSnapshot();
  assert.equal(Number.isFinite(snap.suggestedFreeAnchor.x), true, 'suggestedFreeAnchor.x must stay finite even with NaN card geometry');
  assert.equal(snap.frames[0].bounds, null, 'non-finite frame bounds must become null');
  assert.deepEqual(JSON.parse(JSON.stringify(snap.frames[1].bounds)), { x: 10, y: 20, width: 300, height: 200 });
  assert.equal('extraLeaked' in snap.frames[1].bounds, false);
});

test('Zone 2B: executeDeskToolCommand blocks unsafe URLs, zIndex/NaN geometry injection, prototype pollution, reserved DOM IDs, and null payloads', () => {
  const zone2Src = sliceBetween(
    SURFACE_SRC,
    '  function isDeskCanvasCard(',
    '  async function handleDeskCommandBridgeEvent(',
  );
  const applyGeomSrc = extractBalancedBlock(SURFACE_SRC, '  function applyPersistentEntityGeometry(');
  const updateShapeSrc = extractBalancedBlock(SURFACE_SRC, '  function updateCanvasShapeGeometry(');

  const canvasLayer = makeSimpleElement('div', 'egd-canvas-layer');
  const existingCards = new Map();
  const openedBrowsers = [];
  const createdMemos = [];
  const connectorPatches = [];
  const connectorAdds = [];
  const frameCalls = [];
  let seq = 1;

  const doc = {
    getElementById: (id) => (id === 'egd-canvas-layer' ? canvasLayer : existingCards.get(id) || null),
    querySelectorAll: () => [],
  };
  const ctx = {
    URL,
    document: doc,
    window: { innerWidth: 1280, innerHeight: 800 },
    TextSanitizer,
    CanvasConnectors,
    cardZ: 10,
    state: {
      pan: { x: 0, y: 0 },
      zoom: 1,
      entityFrames: {
        serialize: () => [],
        promoteSubject: (opts) => { frameCalls.push(opts); return { frameId: opts.frameId || 'ef-1' }; },
        getFrame: () => null,
        bindCard: (fid, cid) => frameCalls.push({ bind: [fid, cid] }),
        unbindCard() {},
        toggleCollapse() {},
        removeFrame() {},
      },
      canvasConnectors: {
        serialize: () => [],
        remove: () => true,
        update: (id, patch) => { connectorPatches.push({ id, patch }); return { ok: true, connector: { id } }; },
        add: (spec) => { connectorAdds.push(spec); return { ok: true, connector: spec }; },
        syncAll() {},
      },
      spatialStoryline: { register: () => ({ ok: true, storyline: { id: 's1', steps: [] }, entryChipLabel: 'ok' }) },
      recordAtomicUndoGroup: (id) => ({ undoGroupId: id }),
    },
    spawnBrowserCard: (url) => {
      const card = makeSimpleElement('article', `browser-${seq++}`);
      card.classList.add('egd-canvas-card', 'egd-browser-card');
      canvasLayer.appendChild(card);
      existingCards.set(card.id, card);
      openedBrowsers.push({ url, card });
      return card;
    },
    spawnMemoCard: ({ text, point }) => {
      const card = makeSimpleElement('article', `memo-${seq++}`);
      card.classList.add('egd-canvas-card', 'egd-memo-card');
      canvasLayer.appendChild(card);
      existingCards.set(card.id, card);
      createdMemos.push({ text, point, card });
      return card;
    },
    createCanvasShape: (kind) => {
      const shape = makeSimpleElement('div', `shape-${seq++}`);
      shape.dataset.shapeType = kind;
      return shape;
    },
    serializeShapeState: (shape) => ({ id: shape.id, left: shape.style.left, top: shape.style.top, width: shape.style.width, height: shape.style.height, transform: shape.style.transform }),
    retargetRestoredEntityId: (entity, id) => { entity.id = id; },
    persistentEntityGeometry: (el) => ({
      x: Number.parseFloat(el.style.left) || 0,
      y: Number.parseFloat(el.style.top) || 0,
      width: Number.parseFloat(el.style.width) || 320,
      height: Number.parseFloat(el.style.height) || 240,
      zIndex: Number.parseFloat(el.style.zIndex) || 2,
    }),
    cardKindForPersistence: () => 'card',
    isCardFullscreen: () => false,
    markAgendaDirty() {},
    refreshDeskMinimap() {},
    cloneJson: (v) => JSON.parse(JSON.stringify(v)),
    VisualWidgets: null,
  };

  const api = runInNewContext(`${applyGeomSrc}\n${updateShapeSrc}\n${zone2Src}\n({ executeDeskToolCommand, getCardZ: () => cardZ })`, ctx);

  // 1) Null / non-array payloads do not throw
  assert.equal(api.executeDeskToolCommand('arrange', null).ok, true);
  assert.equal(api.executeDeskToolCommand('arrange', { openCards: 'bad', placements: 123, frames: {} }).ok, true);

  // 2) Dangerous/malformed browser URLs rejected; valid HTTPS accepted
  api.executeDeskToolCommand('arrange', {
    openCards: [
      { kind: 'browser', url: 'javascript:alert(1)' },
      { kind: 'browser', url: 'data:text/html,<script>alert(1)</script>' },
      { kind: 'browser', url: 'file:///etc/passwd' },
      { kind: 'browser', url: 'https://user:pass@evil.test/' },
      { kind: 'browser', url: 'https://@evil.test/' },
      { kind: 'browser', url: 'https://a..b.test/' },
      { kind: 'browser', url: 'https://./' },
      { kind: 'browser', url: 'https://evil.test\\@good.test/' },
      { kind: 'browser', url: 'http://' },
      { kind: 'browser', url: 'https://example.test/ok\r\n' },
      { kind: 'browser', url: 'https://example.test/good', geometry: { x: 999999, y: -999999, width: 999999, height: 999999, zIndex: 2147483647 } },
      { kind: 'memo', text: 'note', geometry: { x: 999999, y: -999999, width: 50000, height: 50000, zIndex: 999999 } },
    ],
  });
  assert.equal(openedBrowsers.length, 1, 'only clean https://example.test/good should open');
  assert.equal(openedBrowsers[0].url, 'https://example.test/good');
  assert.equal(openedBrowsers[0].card.style.left, '20000px');
  assert.equal(openedBrowsers[0].card.style.top, '-20000px');
  assert.equal(openedBrowsers[0].card.style.width, '2400px');
  assert.equal(openedBrowsers[0].card.style.height, '2000px');
  assert.equal(api.getCardZ(), 10, 'untrusted geometry.zIndex must NEVER hijack global cardZ');
  assert.equal(createdMemos[0].point.x, 20000);
  assert.equal(createdMemos[0].point.y, -20000);

  // 3) annotate(highlight/arrow) with NaN/Infinity geometry never writes NaNpx / Infinitypx / rotate(NaNdeg)
  const arrowRes = api.executeDeskToolCommand('annotate', {
    kind: 'arrow',
    id: 'egd-desk-rail', // reserved chrome ID must be rejected!
    geometry: { x: NaN, y: Infinity, width: NaN, height: -Infinity },
  });
  assert.equal(arrowRes.ok, true);
  assert.notEqual(arrowRes.result.createdId, 'egd-desk-rail', 'reserved chrome DOM ID must never be assigned to shape');
  const createdShape = canvasLayer.children.find(n => n.id === arrowRes.result.createdId);
  assert.ok(createdShape);
  assert.equal(createdShape.style.left.includes('NaN') || createdShape.style.left.includes('Infinity'), false);
  assert.equal(createdShape.style.top.includes('NaN') || createdShape.style.top.includes('Infinity'), false);
  assert.equal(createdShape.style.width.includes('NaN') || createdShape.style.width.includes('Infinity'), false);
  assert.equal(createdShape.style.transform.includes('NaN'), false);

  // 4) Prototype-pollution keys stripped on connect update & __proto__ IDs blocked
  const protoPatch = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"label":"정상"}');
  const updRes = api.executeDeskToolCommand('connect', { action: 'update', id: 'conn-1', patch: protoPatch });
  assert.equal(updRes.ok, true);
  assert.equal(Object.hasOwn(connectorPatches[0].patch, '__proto__'), false);
  assert.equal(Object.hasOwn(connectorPatches[0].patch, 'constructor'), false);
  assert.equal(connectorPatches[0].patch.label, '정상');
  assert.equal(({}).polluted, undefined);

  const protoIdRes = api.executeDeskToolCommand('connect', { action: 'update', id: '__proto__', patch: { label: 'x' } });
  assert.equal(protoIdRes.ok, false, '__proto__ connector id must be rejected');

  api.executeDeskToolCommand('arrange', { frames: [{ action: 'create', frameId: '__proto__', subjectId: 'constructor', cardIds: [] }] });
  assert.equal(frameCalls[0].frameId, null, '__proto__ frameId must be rejected');
  assert.notEqual(frameCalls[0].subjectId, 'constructor', 'constructor subjectId must be rejected');
});

// =========================================================================
// ZONE 3: browserPopupSource, browserPopupExternalAllowed, spawnBrowserPopup
// =========================================================================

test('Zone 3: browserPopupExternalAllowed & spawnBrowserPopup block DNS/userinfo/proto/TOCTOU bypasses and fail closed', () => {
  const zone3Src = sliceBetween(
    SURFACE_SRC,
    '  function browserPopupSource(',
    '\n  function popupRestrictionPlan(',
  );
  const constants = { OPEN_DEFAULTWINDOW: 0, OPEN_EXTERNAL: 1, OPEN_NO_OPENER: 4, OPEN_NO_REFERRER: 8 };
  const attrs = { userContextId: 0, privateBrowsingId: 0 };
  const principal = { isSystemPrincipal: true, originAttributes: attrs };
  const extReq = { where: 0, flags: 1, principal, csp: null };

  const spawns = [];
  let noticeThrows = false;
  let cancelCount = 0;

  const openerBrowser = {
    isConnected: true,
    browsingContext: { originAttributes: { userContextId: 0 } }, // missing privateBrowsingId!
  };
  const openerCard = makeSimpleElement('article', 'card-opener');
  openerCard.classList.add('egd-browser-card');
  openerCard._xulBrowser = openerBrowser;

  const ctx = {
    URL,
    state: {},
    window: {},
    document: { querySelectorAll: () => [openerCard] },
    Ci: { nsIBrowserDOMWindow: constants },
    ChromeUtils: { importESModule: () => ({ PrivateBrowsingUtils: { isWindowPrivate: () => false } }) },
    browserIdentityModule: () => ({ browserUserContextId: () => 0 }),
    browserIdentityUsable: () => true,
    boardNotice: () => { if (noticeThrows) throw new Error('DOM unavailable'); },
    spawnBrowserCard: (url, opts) => { spawns.push({ url, opts }); return { id: 'pop-1' }; },
  };
  const api = runInNewContext(`${zone3Src}\n({ browserPopupSource, browserPopupExternalAllowed, spawnBrowserPopup })`, ctx);

  // 1) Empty DNS labels, empty userinfo @, backslash authority, control chars, non-http schemes
  const bypassUrls = [
    'https://./',
    'https://../',
    'https://a..b.test/',
    'https://.example.test/',
    'https://example.test./',
    'https://@example.test/',
    'https://:@example.test/',
    'https://evil.test\\@good.test/',
    'https://example.test/\r\nfoo',
    '\thttps://example.test/',
    'blob:https://example.test/uuid',
    'view-source:https://example.test/',
    'javascript:alert(1)',
    'data:text/html,hi',
  ];
  for (const spec of bypassUrls) {
    assert.equal(
      api.spawnBrowserPopup({ spec }, null, null, { externalRequest: extReq }),
      null,
      `external popup must reject: ${JSON.stringify(spec)}`,
    );
  }

  // 2) Prototype-inherited WebIDL originAttributes bypass (e.g. partitionKey on prototype)
  const protoAttrs = Object.assign(
    Object.create({ partitionKey: '(https,evil.test)', firstPartyDomain: 'evil.test' }),
    { userContextId: 0, privateBrowsingId: 0 },
  );
  assert.equal(
    api.spawnBrowserPopup({ spec: 'https://example.test/' }, null, null, {
      externalRequest: { ...extReq, principal: { isSystemPrincipal: true, originAttributes: protoAttrs } },
    }),
    null,
    'prototype-inherited partitionKey/firstPartyDomain must be rejected',
  );

  // 3) Hostile uri.spec TOCTOU getter (returns https first, javascript: second)
  let reads = 0;
  const toctouUri = {
    get spec() {
      reads += 1;
      return reads === 1 ? 'https://example.test/safe' : 'javascript:alert(1)';
    },
  };
  const spawned = api.spawnBrowserPopup(toctouUri, null, null, { externalRequest: extReq });
  assert.ok(spawned);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].url, 'https://example.test/safe', 'TOCTOU getter must be read once and never switch to javascript:');

  // 4) null options & throwing boardNotice must still fail closed (cancel openWindowInfo, return null, never throw)
  noticeThrows = true;
  const fakeInfo = { cancel: () => { cancelCount += 1; } };
  assert.equal(api.spawnBrowserPopup({ spec: 'javascript:alert(1)' }, fakeInfo, null, null), null);
  assert.equal(cancelCount, 1);

  // 5) browserPopupSource rejects incomplete originAttributes missing integer privateBrowsingId
  assert.equal(
    api.browserPopupSource({ parent: { top: openerBrowser.browsingContext }, originAttributes: { userContextId: 0 } }),
    null,
    'browserPopupSource must require integer privateBrowsingId',
  );
});

// =========================================================================
// ZONE 4: writeSurfacePref, recoveryStore, deskStoreRequest, revealPortableFile, deskHistory race
// =========================================================================

test('Zone 4A: deskStoreRequest blocks external-origin escape & traversal, sanitizes timeoutMs, and leaks zero timers/listeners', async () => {
  const zone4Src = sliceBetween(
    SURFACE_SRC,
    '  function readSurfacePref(',
    '  // L6 c18, idle warm-up',
  );
  const win = makeFakeWindow();
  const fetchCalls = [];
  const timeoutDelays = [];
  const origSetTimeout = win.setTimeout.bind(win);
  win.setTimeout = (fn, delay) => { timeoutDelays.push(delay); return origSetTimeout(fn, delay); };

  const prefsData = new Map([['egdesk.deskRecovery.v1.corrupt', '__CORRUPT_TYPE__']]);
  const ctx = {
    TAG: '[test]',
    URL,
    AbortController,
    window: win,
    RecoveryState,
    LongPref,
    DESK_SESSION_PREF: 'egdesk.deskSession.v1',
    bridgeUrl: u => u,
    rawDeskRecord: () => null,
    coerceAgendaStore: () => ({ agendas: {}, meta: {} }),
    boardNotice() {},
    syncDeskHistoryOpener() {},
    syncBoardCanvasExport() {},
    console: { warn() {} },
    servicesRef: () => ({
      prefs: {
        prefHasUserValue: (k) => prefsData.has(k),
        getStringPref: (k, def) => {
          if (prefsData.get(k) === '__CORRUPT_TYPE__') throw new Error('NS_ERROR_UNEXPECTED');
          return prefsData.has(k) ? prefsData.get(k) : def;
        },
        setStringPref: (k, v) => {
          if (typeof v !== 'string') throw new Error('non-string pref write');
          prefsData.set(k, v);
        },
        getChildList: () => ['egdesk.deskRecovery.v1.corrupt'],
      },
    }),
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return { status: 200, json: async () => ({ ok: true }) };
    },
  };

  const api = runInNewContext(`${zone4Src}\n({ readSurfacePref, writeSurfacePref, recoveryStore, deskStoreRequest })`, ctx);

  // 1) External-origin SSRF & path traversal MUST be rejected before fetch() and leave 0 timers
  const badPaths = [
    '@evil.example/steal',
    '//evil.example/steal',
    '/\\evil.example/steal',
    '/v1/boards/../../admin',
    '/v1/boards/%2e%2e/secret',
    '/v1/boards/%2f..%2fsecret',
    '/v1/desk\r\nX-Evil: 1',
    '/v1/desk bad',
    null,
    123,
  ];
  for (const bad of badPaths) {
    await assert.rejects(() => api.deskStoreRequest('GET', bad), /Invalid bridge path/, `deskStoreRequest must reject: ${String(bad)}`);
  }
  await assert.rejects(() => api.deskStoreRequest('GET\r\nEvil', '/v1/desk/current'), /Invalid bridge method/);
  assert.equal(fetchCalls.length, 0, 'rejected paths must never invoke fetch()');
  assert.equal(win._timers.size, 0, 'rejected paths must leave 0 timers');

  // 2) Invalid timeoutMs (NaN / -1 / Infinity) falls back safely to 10000ms and clears timer + abort listener on settle
  const extCtrl = new AbortController();
  let removedAbort = 0;
  const origRemove = extCtrl.signal.removeEventListener.bind(extCtrl.signal);
  extCtrl.signal.removeEventListener = (t, fn) => { if (t === 'abort') removedAbort += 1; return origRemove(t, fn); };

  const res1 = await api.deskStoreRequest('GET', '/v1/desk/current', undefined, { timeoutMs: NaN, signal: extCtrl.signal });
  assert.equal(res1.status, 200);
  assert.equal(timeoutDelays.at(-1), 10000, 'NaN timeoutMs must fall back to 10000ms instead of 0ms immediate abort');
  assert.equal(win._timers.size, 0, 'timer must be cleared on settle');
  assert.equal(removedAbort, 1, 'abort listener must be removed on settle');

  await api.deskStoreRequest('GET', '/v1/desk/current', undefined, { timeoutMs: Infinity });
  assert.equal(timeoutDelays.at(-1), 10000, 'Infinity timeoutMs must fall back to 10000ms instead of overflowing');
  await api.deskStoreRequest('GET', '/v1/desk/current', undefined, null);
  assert.equal(win._timers.size, 0);

  // 3) recoveryStore survives corrupt pref type without throwing in list() or preserve()
  const store = api.recoveryStore();
  assert.deepEqual(store.list(), []);
  const preserved = store.preserve('{"cards":[]}', 'test-backup');
  assert.equal(preserved.raw, '{"cards":[]}');
});

test('Zone 4B: revealPortableFile blocks home-root/backslash/dot paths and deskHistory fences stale overlapping page fetches', async () => {
  const revealSrc = sliceBetween(
    SURFACE_SRC,
    '  function revealPortableFile(',
    '  function renderPortableDialog(',
  );
  const historySrc = sliceBetween(
    SURFACE_SRC,
    '  const deskHistory = ',
    '  // One row per saved point;',
  );

  // 1) revealPortableFile security checks
  const revealed = [];
  const notices = [];
  const revealCtx = {
    Ci: { nsIFile: {} },
    boardNotice: (m) => notices.push(m),
    servicesRef: () => ({
      dirsvc: {
        get: () => {
          const parts = [];
          return {
            append: (p) => parts.push(p),
            reveal: () => revealed.push(parts.join('/')),
          };
        },
      },
    }),
  };
  const { revealPortableFile } = runInNewContext(`${revealSrc}\n({ revealPortableFile })`, revealCtx);
  for (const bad of ['~/', '~/   ', '~/a\\b', '~/./file.egdesk', '~/../etc/passwd', '~/a\0b']) {
    if (bad === '~/   ') continue;
    revealPortableFile(bad);
  }
  assert.equal(revealed.length, 0, 'invalid displayPath must never call file.reveal()');
  revealPortableFile('~/Downloads/EG-Desk/backup.egdesk');
  assert.deepEqual(revealed, ['Downloads/EG-Desk/backup.egdesk']);

  // 2) deskHistory concurrent close + reopen race
  const root = makeSimpleElement('html');
  const doc = {
    documentElement: root,
    getElementById: (id) => root.children.find(n => n.id === id) || null,
  };
  const pendingGens = [];
  const historyCtx = {
    document: doc,
    RecoveryState,
    el: (tag, attrs = {}) => makeSimpleElement(tag, attrs.id || ''),
    deskStoreSync: () => ({
      generations: () => new Promise(resolve => pendingGens.push(resolve)),
    }),
    renderDeskHistoryPanel() {},
  };
  const h = runInNewContext(`${historySrc}\n({ deskHistory, openDeskHistoryPanel, closeDeskHistoryPanel, requestDeskHistoryPage })`, historyCtx);

  const open1 = h.openDeskHistoryPanel();
  assert.equal(pendingGens.length, 1);
  assert.equal(h.deskHistory.loading, true);

  // Close panel & immediately reopen while fetch #1 is still in flight
  h.closeDeskHistoryPanel();
  const open2 = h.openDeskHistoryPanel();
  assert.equal(pendingGens.length, 2);
  assert.equal(h.deskHistory.loading, true);

  // Stale fetch #1 resolves first -> MUST NOT overwrite session #2 or clear loading!
  pendingGens[0]({ head: 1, generations: [{ generation: 1, createdAt: 1000, reason: 'autosave', cardCount: 1, shapeCount: 0 }] });
  await open1;
  assert.equal(h.deskHistory.loading, true, 'stale fetch #1 must NOT clear loading while fetch #2 is still in flight');
  assert.equal(h.deskHistory.generations.length, 0, 'stale fetch #1 must NOT overwrite session #2 generations');

  // Fresh fetch #2 resolves -> populates cleanly and clears loading
  pendingGens[1]({ head: 9, generations: [{ generation: 9, createdAt: 2000, reason: 'explicit', cardCount: 5, shapeCount: 2 }] });
  await open2;
  assert.equal(h.deskHistory.loading, false);
  assert.deepEqual(h.deskHistory.generations.map(g => g.generation), [9]);
});

// =========================================================================
// ZONE 5: AgentCameraFollow, SpatialStoryline, teardownWave34Runtimes
// =========================================================================

test('Zone 5: Zone 5 guards NaN/Infinity camera & scroll targets, collapsed null-bounds frames, and nulls singletons on teardown', () => {
  const zone5Src = sliceBetween(
    SURFACE_SRC,
    '  function toggleAgentCameraFollow(',
    '  function boot() {',
  );
  const win = makeFakeWindow();
  const root = makeSimpleElement('html');
  const canvasLayer = makeSimpleElement('div', 'egd-canvas-layer');
  const browserCard = makeSimpleElement('article', 'card-br-1');
  browserCard.classList.add('egd-canvas-card', 'egd-browser-card');
  canvasLayer.appendChild(browserCard);

  const nonBrowserEl = makeSimpleElement('div', 'egd-desk-rail');
  const detachedFrameEl = makeSimpleElement('div', 'frame-el');
  detachedFrameEl.isConnected = false;

  const viewport = makeSimpleElement('div', 'egd-canvas-viewport');
  const doc = {
    documentElement: root,
    body: root,
    createElement: (tag) => makeSimpleElement(tag),
    getElementById: (id) => {
      if (id === 'card-br-1') return browserCard;
      if (id === 'egd-desk-rail') return nonBrowserEl;
      return root.children.find(n => n.id === id) || null;
    },
    querySelector: () => detachedFrameEl,
    querySelectorAll: () => [],
  };

  const cameraTargets = [];
  const state = {
    pan: { x: NaN, y: Infinity },
    zoom: -5,
    cardFullscreen: null,
    codex: null,
    setCanvasViewportTarget: (cam) => cameraTargets.push(cam),
    entityFrames: {
      getFrame: (id) => {
        if (id === 'frame-null-bounds') return { frameId: 'frame-null-bounds', collapsed: true, collapsedSize: { width: 120, height: 40 }, bounds: null };
        if (id === 'frame-detached') return { frameId: 'frame-detached', collapsed: false, bounds: { x: 10, y: 20, width: 300, height: 200 } };
        return null;
      },
    },
  };

  let capturedFollowOpts = null;
  let capturedStorylineOpts = null;
  const wrappedFollow = {
    createAgentCameraFollowController(opts) {
      capturedFollowOpts = opts;
      return AgentCameraFollow.createAgentCameraFollowController(opts);
    },
  };
  const wrappedStoryline = {
    createStorylineController(opts) {
      capturedStorylineOpts = opts;
      return SpatialTour.createStorylineController(opts);
    },
  };

  const ctx = {
    window: win,
    document: doc,
    state,
    PreziTour: null,
    AgentCameraFollow: wrappedFollow,
    SpatialTour: wrappedStoryline,
    ChatState,
    safeViewportRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    prefersReducedMotion: () => true,
    persistentEntityGeometry: (node) => (node === browserCard ? { x: 100, y: 100, width: 400, height: 300 } : { x: NaN, y: 0, width: 0, height: 0 }),
    isDeskCanvasCard: (node) => Boolean(node?.isConnected && node.classList?.contains?.('egd-canvas-card')),
    syncWorkingBubbleFollowState() {},
    refreshDeskMinimap() {},
    syncEmptyCanvasHint() {},
    preziArcPlayerInstance: { cancel() {} },
    spatialBriefControllerInstance: { clear() {} },
    canvasConnectorsRuntime: { dispose() {} },
    entityFramesRuntime: { destroy() {} },
    cardDragSnapRuntime: { destroy() {} },
    spatialCardEdgeRefreshRaf: 0,
    lastSyncedOntologyGraphRef: null,
    lastSyncedOntologyFrameCount: 0,
    screenLabelsUnwatch: null,
    resourceGadgetHud: null,
    // Intentionally omit CSS global to prove resolveTarget doesn't crash without CSS.escape!
  };

  const api = runInNewContext(`
    let agentCameraFollowInstance = null;
    ${zone5Src}
    ({
      toggleAgentCameraFollow,
      routeBrowserAgentActionToFollow,
      installAgentCameraFollow,
      installSpatialStoryline,
      teardownWave34Runtimes,
      getFollowInstance: () => agentCameraFollowInstance,
      getStorylineInstance: () => spatialStorylineInstance,
    })
  `, ctx);

  const follow1 = api.installAgentCameraFollow(viewport);
  const story1 = api.installSpatialStoryline();
  assert.ok(follow1 && story1);

  // 1) toggleAgentCameraFollow(null) must not throw
  assert.doesNotThrow(() => api.toggleAgentCameraFollow(null));
  // Ensure follow is off before testing Infinity scroll
  if (follow1.isFollowing()) api.toggleAgentCameraFollow();

  // 2) getCamera sanitizes corrupt state.pan/state.zoom, and setCameraTarget drops NaN/Infinity/<=0 targets
  const safeCam = capturedFollowOpts.getCamera();
  assert.deepEqual(JSON.parse(JSON.stringify(safeCam)), { pan: { x: 0, y: 0 }, zoom: 1 });
  capturedFollowOpts.setCameraTarget({ pan: { x: NaN, y: 10 }, zoom: 1 });
  capturedFollowOpts.setCameraTarget({ pan: { x: 10, y: 10 }, zoom: 0 });
  capturedFollowOpts.setCameraTarget({ pan: { x: 10, y: 10 }, zoom: Infinity });
  assert.equal(cameraTargets.length, 0, 'NaN/Infinity/<=0 camera targets must be rejected');

  // 3) resolveCardRect rejects non-browser elements
  assert.equal(capturedFollowOpts.resolveCardRect('egd-desk-rail'), null, 'resolveCardRect must reject non-browser chrome nodes');
  assert.deepEqual(JSON.parse(JSON.stringify(capturedFollowOpts.resolveCardRect('card-br-1'))), { x: 100, y: 100, width: 400, height: 300 });

  // 4) routeBrowserAgentActionToFollow coerces Infinity deltaY to 0 (never produces scroll-card with Infinity)
  const stepRes = api.routeBrowserAgentActionToFollow({
    cardId: 'card-br-1',
    action: { type: 'scroll', deltaY: Infinity },
  });
  assert.equal(stepRes?.step?.type, 'focus-card', 'Infinity deltaY without direction must not emit scroll-card');
  assert.equal(stepRes?.step?.scrollDeltaY, 0);

  // 5) SpatialStoryline resolveTarget survives collapsed frame with bounds:null and detached frameEl without CSS global
  assert.equal(capturedStorylineOpts.resolveTarget('frame-null-bounds', 'frame'), null, 'null bounds collapsed frame must return null instead of throwing');
  const detachedRes = capturedStorylineOpts.resolveTarget('frame-detached', 'frame');
  assert.ok(detachedRes && detachedRes.kind === 'frame');
  assert.equal(detachedRes.element, null, 'detached frame element must not be returned for highlighting');

  // SpatialStoryline applyCamera rejects completely non-finite targets (does not propagate Infinity state.pan!)
  capturedStorylineOpts.applyCamera({ pan: { x: NaN, y: NaN }, zoom: NaN });
  assert.equal(cameraTargets.length, 0);

  // 6) teardownWave34Runtimes nulls out singletons & state handles, removes listeners, and allows clean re-install
  assert.equal(win.listenerCount('keydown'), 1);
  assert.equal(win.listenerCount('egdesk:browser-agent-action'), 1);
  api.teardownWave34Runtimes();
  assert.equal(win.listenerCount('keydown'), 0);
  assert.equal(win.listenerCount('egdesk:browser-agent-action'), 0);
  assert.equal(api.getFollowInstance(), null, 'teardown must null agentCameraFollowInstance');
  assert.equal(state.agentCameraFollow, null, 'teardown must null state.agentCameraFollow');
  assert.equal(api.getStorylineInstance(), null, 'teardown must null spatialStorylineInstance');
  assert.equal(state.spatialStoryline, null, 'teardown must null state.spatialStoryline');
  assert.equal(api.toggleAgentCameraFollow({ runId: 'r1' }), false, 'post-teardown toggle must be a safe no-op');
  assert.equal(api.routeBrowserAgentActionToFollow({ cardId: 'card-br-1', action: { type: 'click' } }), null);

  // Re-installing after teardown creates fresh live instances (not dead/disposed singletons)
  const follow2 = api.installAgentCameraFollow(viewport);
  const story2 = api.installSpatialStoryline();
  assert.notEqual(follow2, follow1);
  assert.notEqual(story2, story1);
  assert.equal(win.listenerCount('keydown'), 1);
  assert.equal(story2.register({ title: 'After Teardown', steps: [{ targetId: 'card-br-1' }] }).ok, true);
  api.teardownWave34Runtimes();
  assert.equal(win.listenerCount('keydown'), 0);
  assert.equal(win.listenerCount('egdesk:browser-agent-action'), 0);
});
