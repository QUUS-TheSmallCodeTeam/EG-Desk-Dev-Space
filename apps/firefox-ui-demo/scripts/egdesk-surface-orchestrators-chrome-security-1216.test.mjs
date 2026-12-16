// 임시 이름(승인 대기): Round 2026-12-16 Cycle AX Privileged Chrome-Context Overlay Surface Orchestrators
// Security & Reliability E2E Regression Suite (pure-Node, deterministic).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as TerminalState from '../overlay/resources/EGDeskTerminalState.sys.mjs';
import * as RunResult from '../overlay/resources/EGDeskRunResult.sys.mjs';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as AnnotationState from '../overlay/resources/EGDeskAnnotationState.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

import { createTerminalZone } from '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { createAnnotationZone } from '../overlay/resources/surface/EGDeskSurfaceAnnotation.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as SurfaceAttention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RES_DIR = path.resolve(__dirname, '../overlay/resources');
const readRes = (rel) => fs.readFileSync(path.join(RES_DIR, rel), 'utf8');

const SECRET_AIZA_UPPER = 'AIzaSyD1234567890abcdefghijkLMNOPQ';
const SECRET_AIZA_LOWER = 'aizaSyD1234567890abcdefghijkLMNOPQ';
const SECRET_YA29 = 'ya29.a0ARrdaM1234567890abcdefghij';
const SECRET_SK = 'sk-proj-secret1234567890abcdef';
const SECRET_COOKIE = 'Cookie: session_id=supersecret999';
const SECRET_KO_NFD = `${'비밀번호'.normalize('NFD')}: topSecretPass99`;
const BENIGN_GATE120 = '13,579토큰: PG';
const SECRET_BUNDLE = `${BENIGN_GATE120} | ${SECRET_AIZA_UPPER} ${SECRET_AIZA_LOWER} ${SECRET_YA29} ${SECRET_SK} ${SECRET_KO_NFD} ${SECRET_COOKIE}`;

const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

function assertRedactedPreservingGate120(text, label) {
  const s = String(text ?? '');
  for (const leak of [SECRET_AIZA_UPPER, SECRET_AIZA_LOWER, SECRET_YA29, SECRET_SK, 'supersecret999', 'topSecretPass99']) {
    assert.equal(s.includes(leak), false, `${label}: raw secret fragment "${leak}" must be redacted`);
  }
  assert.equal(s.includes(BENIGN_GATE120), true, `${label}: Gate 120 token count "${BENIGN_GATE120}" must be preserved`);
}

function makeThrowingProxy(msg = 'getter trap') {
  return new Proxy({}, {
    get() { throw new Error(msg); },
    has() { throw new Error(msg); },
    ownKeys() { throw new Error(msg); },
  });
}

// ============================================================================
// 1. egdesk-terminal-init.js
// ============================================================================
async function bootTerminalInit({
  search = '',
  platform = 'darwin',
  transport = 'pty',
  respond = null,
  parentOverride = undefined,
  withHostRoot = false,
} = {}) {
  const initSrc = readRes('egdesk-terminal-init.js');
  class El {
    constructor(id = '') {
      this.id = id;
      this.children = [];
      this.listeners = new Map();
      this.style = { _props: new Map(), setProperty(k, v) { this._props.set(k, v); }, removeProperty(k) { this._props.delete(k); } };
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this._classes = new Set();
      this.classList = {
        add: (c) => this._classes.add(c),
        remove: (c) => this._classes.delete(c),
        contains: (c) => this._classes.has(c),
        toggle: (c, on) => (on ? this._classes.add(c) : this._classes.delete(c)),
      };
    }
    get firstChild() { return this.children[0] || null; }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }
    setAttribute(k, v) { this[k] = v; }
    get dataset() { return this._data ||= {}; }
    addEventListener(t, fn, opts) { const l = this.listeners.get(t) || []; l.push({ fn, opts }); this.listeners.set(t, l); }
    querySelector(sel) { return sel === '.xterm-helper-textarea' ? this.textarea : null; }
  }
  const ids = ['status-overlay', 'terminal-container', 'terminal-shell-select', 'terminal-shell-start', 'terminal-shell-label', 'terminal-operation-status'];
  const elements = Object.fromEntries(ids.map((id) => [id, new El(id)]));
  elements['terminal-operation-status'].classList.add('hidden');
  const requests = [], posted = [], windowOpens = [], frames = [], mutationObservers = [];
  const intervals = new Map(), timers = new Map(), winListeners = new Map();
  let intervalSeq = 0, timerSeq = 0, term = null, webLinkHandler = null;

  class FakeTerminal {
    constructor(opts) {
      term = this;
      this.ctorOptions = opts;
      this.cols = 80;
      this.rows = 24;
      this.options = { ...opts };
      this.output = [];
      this.buffer = { active: { length: 0, getLine: () => null } };
    }
    open(c) { c.textarea = new El('textarea'); }
    loadAddon() {}
    attachCustomKeyEventHandler(fn) { this.keyHandler = fn; }
    onKey(fn) { this.keyListener = fn; }
    onData(fn) { this.send = fn; }
    write(d, cb) { this.output.push(d); if (cb) cb(); }
    focus() {}
    paste(d) { this.send?.(d); }
    dispose() { this.disposed = true; }
  }
  const defaults = (route, body) => {
    if (route === '/terminal/shells') return { ok: true, platform, transport, defaultShellId: 'default', shells: [{ id: 'default', label: 'zsh', available: true }] };
    if (route === '/terminal/spawn') return { ok: true, sessionId: 'pty-1', shellId: body?.shellId || 'default', shellLabel: 'zsh', transport: 'pty', usePty: true, degraded: false };
    if (route === '/terminal/read') return { ok: true, sessionId: body?.sessionId, status: 'RUNNING', data: '', exited: false, exitConfirmed: false };
    if (route === '/terminal/kill') return { ok: true, sessionId: body?.sessionId, status: 'EXITED', exited: true, exitConfirmed: true };
    return { ok: true, resized: true, cols: body?.cols, rows: body?.rows };
  };
  const fetchFn = async (url, opts = {}) => {
    const route = new URL(url).pathname;
    const body = opts.body ? JSON.parse(opts.body) : null;
    requests.push({ route, body, method: opts.method });
    const val = respond ? await respond(route, body, defaults, opts) : defaults(route, body);
    const status = val.httpStatus || 200;
    return { ok: status >= 200 && status < 300, status, json: async () => val };
  };
  const hostEventKey = crypto.randomUUID();
  const hostRoot = new El('html');
  const win = {
    location: { search },
    crypto: { randomUUID: () => hostEventKey },
    frameElement: withHostRoot ? { ownerDocument: { documentElement: hostRoot } } : null,
    open: (...args) => { windowOpens.push(args); return {}; },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.disconnected = false; mutationObservers.push(this); }
      observe() {}
      disconnect() { this.disconnected = true; }
    },
    setTimeout: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    addEventListener: (t, fn, opts) => { const l = winListeners.get(t) || []; l.push({ fn, opts }); winListeners.set(t, l); },
    removeEventListener: (t, fn) => { const l = winListeners.get(t) || []; winListeners.set(t, l.filter((x) => x.fn !== fn)); },
  };
  win.parent = parentOverride === 'self'
    ? win
    : (parentOverride || {
      location: { protocol: 'chrome:', origin: 'chrome://browser', href: 'chrome://browser/content/browser.xhtml' },
      postMessage: (val, targetOrigin) => posted.push({ val, targetOrigin }),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    });
  const doc = { documentElement: new El('html'), getElementById: (id) => elements[id], createElement: (tag) => new El(tag) };
  const source = initSrc
    .replace("await import('chrome://userchrome/content/EGDeskTerminalState.sys.mjs')", 'TerminalState')
    .replace('(async () => {', 'return (async () => {');
  const run = compileFunction(source, [
    'TerminalState', 'Terminal', 'FitAddon', 'WebLinksAddon', 'document', 'window', 'fetch',
    'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'setTimeout', 'clearTimeout',
    'setInterval', 'clearInterval', 'AbortController', 'URLSearchParams', 'console',
  ]);
  await run(
    TerminalState, FakeTerminal, { FitAddon: class { fit() {} } },
    { WebLinksAddon: class { constructor(h) { webLinkHandler = h; } } },
    doc, win, fetchFn, (fn) => { frames.push(fn); return frames.length; }, () => {},
    class { observe() {} disconnect() {} },
    win.setTimeout, win.clearTimeout, (fn) => { const id = ++intervalSeq; intervals.set(id, fn); return id; }, (id) => { intervals.delete(id); },
    AbortController, URLSearchParams, { warn() {} },
  );
  return {
    term, webLinkHandler, api: win.terminalAPI, elements, requests, posted, windowOpens,
    winListeners, mutationObservers, intervals, timers,
    boot: async () => { while (frames.length) await frames.shift()(); await settle(); },
    dispatchWin: (t, ev = {}) => { for (const x of [...(winListeners.get(t) || [])]) x.fn(ev); },
  };
}

test('TerminalInit: OSC 8 linkHandler & WebLinksAddon block dangerous schemes/credentials, allow benign localhost/https with noopener,noreferrer', async () => {
  const h = await bootTerminalInit();
  await h.boot();
  const lh = h.term.ctorOptions?.linkHandler;
  assert.equal(lh?.allowNonHttpProtocols, false);
  assert.equal(typeof lh?.activate, 'function');
  for (const uri of [
    'javascript:alert(1)', 'file:///etc/passwd', 'chrome://browser/content/browser.xhtml',
    'resource://gre/modules/', 'data:text/html,<script>', 'https://user:pass@evil.example/',
    'https://evil.example/\r\nX', 'http://[invalid',
  ]) {
    lh.activate({ preventDefault() {} }, uri);
    h.webLinkHandler({ preventDefault() {} }, uri);
  }
  assert.equal(h.windowOpens.length, 0);
  lh.activate({ preventDefault() {} }, 'http://localhost:3000/dev');
  assert.equal(h.windowOpens.length, 1);
  assert.equal(h.windowOpens[0][0], 'http://localhost:3000/dev');
  assert.equal(h.windowOpens[0][2], 'noopener,noreferrer');
});

test('TerminalInit: notifyTerminalHost blocks non-chrome/self parents, validates resize/write/attachLocal/runScript, redacts secrets (Gate 120), cleans up on unload', async () => {
  const evilPosted = [];
  const evil = await bootTerminalInit({
    parentOverride: {
      location: { protocol: 'https:', origin: 'https://evil.example', href: 'https://evil.example/' },
      postMessage: (m) => evilPosted.push(m),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    },
  });
  await evil.boot();
  assert.equal(evilPosted.length, 0);

  const selfHost = await bootTerminalInit({ parentOverride: 'self' });
  assert.equal(selfHost.posted.length, 0);

  const h = await bootTerminalInit({
    withHostRoot: true,
    respond: (route, body, defaults) => {
      if (route === '/terminal/write' || route === '/terminal/resize') return { ok: false, error: SECRET_BUNDLE, httpStatus: 500 };
      if (route === '/v1/files/projects/open') {
        return { ok: true, result: { project: { status: 'connected', projectId: 'p1', rootId: 'r1', displayPath: '/tmp/a\u0000b', scripts: [{ id: 's1', name: 't', command: 'echo ok' }] } } };
      }
      return defaults(route, body);
    },
  });
  await h.boot();
  for (const [cols, rows] of [[NaN, 24], [80, -1], [100000, 24], ['80', 24]]) {
    assert.deepEqual(await h.api.resize(cols, rows), { ok: false, code: 'INVALID_TERMINAL_SIZE' });
  }
  assert.equal(h.requests.filter((r) => r.route === '/terminal/resize').length, 0);
  const revBefore = h.api.inputRevision();
  assert.equal((await h.api.write(null)).skipped, true);
  assert.equal((await h.api.write('x'.repeat(1_200_000))).skipped, true);
  assert.equal(h.api.inputRevision(), revBefore);
  assert.deepEqual(await h.api.attachLocal(null), { ok: false, code: 'TERMINAL_REENTRY_UNAVAILABLE' });
  await assert.rejects(() => h.api.runScript({ boardId: 'b1', projectId: 'p1', rootId: 'r1', script: { id: 's1', name: 't', command: 'echo ok' } }), { code: 'TERMINAL_PROJECT_CHANGED' });

  await assert.rejects(() => h.api.resize(80, 24));
  assertRedactedPreservingGate120(h.elements['terminal-operation-status'].textContent, 'terminal-operation-status');
  await assert.rejects(() => h.api.write('hi'));
  const detailText = h.elements['status-overlay'].children.map((d) => d.children.map((c) => c.textContent).join(' ')).join(' ');
  assertRedactedPreservingGate120(detailText, 'status-overlay detail');

  h.dispatchWin('mousedown', { target: { closest: () => null } });
  h.dispatchWin('unload');
  assert.equal(h.mutationObservers[0].disconnected, true);
  assert.equal((h.winListeners.get('mousedown') || []).length, 0);
  assert.equal((h.winListeners.get('wheel') || []).length, 0);
  assert.equal((h.winListeners.get('blur') || []).length, 0);
  assert.equal(h.intervals.size, 0);
});

// ============================================================================
// 2. EGDeskSurfaceTerminal.mjs
// ============================================================================
test('SurfaceTerminal: transport rejects spoofed URL object & header smuggling, message auth survives throwing getter, openRequestedUrls/cleanup/notices hardened', async () => {
  const notices = [], openedCards = [], fetches = [], cleanups = [];
  const winListeners = new Map(), timeouts = new Map();
  let tSeq = 0, uuidSeq = 0, transport = null, onOpenLocation = null;
  const makeNode = (tag, props = {}, ...children) => {
    const n = {
      tag, children: [], listeners: [], dataset: { ...(props.data || {}) }, style: { ...(props.style || {}) },
      className: props.class || '', hidden: props.hidden === true, textContent: '', isConnected: true,
      appendChild(c) { if (c) this.children.push(c); return c; },
      insertBefore(c) { if (c) this.children.push(c); return c; },
      replaceChildren(...xs) { this.children = xs.filter(Boolean); },
      addEventListener(t, fn) { this.listeners.push({ t, fn }); },
      removeEventListener() {}, setAttribute() {}, getAttribute() { return null; },
      querySelector() { return null; }, closest() { return null; }, contains() { return false; }, focus() {},
    };
    for (const c of children) if (typeof c === 'string') n.textContent += c; else if (c) n.appendChild(c);
    return n;
  };
  const frameWindow = { terminalAPI: { hostEventKey: 'k1', configureLocal(fn) { transport = fn; }, focus() {}, kill: async () => ({ ok: true }) } };
  const el = (tag, props = {}, ...children) => {
    const n = makeNode(tag, props, ...children);
    if (tag === 'iframe') { n.contentWindow = frameWindow; n.src = props.src; n.contentDocument = { documentURI: props.src }; }
    return n;
  };
  const prevWin = globalThis.window, prevDoc = globalThis.document, prevST = globalThis.setTimeout, prevCT = globalThis.clearTimeout;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, createElement: (t) => makeNode(t) };
  globalThis.window = {
    crypto: { randomUUID: () => `u-${++uuidSeq}` },
    addEventListener: (t, fn) => winListeners.set(t, fn),
    removeEventListener: (t) => winListeners.delete(t),
    fetch: async (u, init) => { fetches.push({ u, init }); return { ok: true }; },
  };
  globalThis.setTimeout = (fn, ms) => { const id = ++tSeq; timeouts.set(id, { fn, ms }); return id; };
  globalThis.clearTimeout = (id) => { timeouts.delete(id); };
  try {
    const zone = createTerminalZone({
      RunResult: {
        extractErrorText: ErrorText.extractErrorText,
        maskSecrets: RunResult.maskSecrets,
        summarizeRunResult: () => ({ outcome: 'failed', headline: 'fail' }),
        renderRunResultCard: ({ onOpenLocation: cb }) => { onOpenLocation = cb; return makeNode('div'); },
      },
      TAG: 't', allocCardSeq: () => 1, boardCloseRequests: new Set(), boardNotice: (m) => notices.push(m),
      bridgePortOverride: 999999, completeAgendaClose: () => {}, el, focusCanvasCard: () => {},
      makeSourceRef: (k, d) => ({ k, ...d }), openBoardProjectFileAt: async () => {}, raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 400 }), revealPlacedCanvasCard: () => {},
      setActiveEntity: () => {},
      spawnBrowserCard: (u) => { openedCards.push(u); return { isConnected: true, dataset: {}, _deskWindowShell: { requestClose() {} } }; },
      spawnDeskWindowShell: ({ id }) => ({
        root: makeNode('div', { id }),
        slots: { topbar: makeNode('div'), identity: makeNode('div'), actions: makeNode('div'), content: makeNode('div') },
        requestClose: () => { cleanups.forEach((f) => f()); return true; },
        registerCleanup: (f) => cleanups.push(f),
      }),
      state: { activeEntityId: null },
    });
    const card = zone.spawnTerminalCard();
    assert.equal(card._termBrowser.src.includes('bridgePort=999999'), false);
    const deliver = (ev) => winListeners.get('message')?.(ev);
    assert.doesNotThrow(() => deliver({ origin: 'chrome://userchrome', source: frameWindow, data: makeThrowingProxy() }));
    deliver({ origin: 'chrome://userchrome', source: frameWindow, data: { hostEventKey: 'k1', type: 'terminal-api-ready' } });
    assert.equal(typeof transport, 'function');
    assert.throws(() => transport({ startsWith: () => true, slice: () => '/terminal/read', toString: () => 'https://evil.example' }, { method: 'POST' }), /Invalid terminal transport/);
    assert.equal(fetches.length, 0);
    await transport('http://127.0.0.1:39218/terminal/read', { method: 'POST', headers: { 'x-egdesk-terminal-owner': 'spoof', 'Content-Type': 'application/json' } });
    assert.equal('x-egdesk-terminal-owner' in fetches[0].init.headers, false);
    assert.equal(fetches[0].init.headers['X-EGDesk-Terminal-Owner'], 'u-1');

    deliver({ origin: 'chrome://userchrome', source: frameWindow, data: { hostEventKey: 'k1', type: 'terminal-open-url', urls: ['https://evil.example/\r\nX', Symbol('bad')] } });
    assert.equal(openedCards.length, 0);

    deliver({ origin: 'chrome://userchrome', source: frameWindow, data: { hostEventKey: 'k1', type: 'terminal-run-result', runResult: { command: 'npm test', output: 'fail' } } });
    onOpenLocation({ inProject: false, label: SECRET_BUNDLE });
    assertRedactedPreservingGate120(notices[0], 'terminal out-of-project notice');

    card.listeners.find((l) => l.t === 'mousedown').fn({ target: { closest: () => null } });
    assert.ok(timeouts.size >= 1);
    cleanups.forEach((f) => f());
    assert.equal(timeouts.size, 0);

    Object.defineProperty(card._termBrowser, 'contentWindow', { get() { throw new Error('dead frame'); } });
    assert.equal(await card._closeOwnedRuntime(), false);
  } finally {
    globalThis.window = prevWin; globalThis.document = prevDoc; globalThis.setTimeout = prevST; globalThis.clearTimeout = prevCT;
  }
});

// ============================================================================
// 3. EGDeskSurfaceFileCard.mjs
// ============================================================================
test('SurfaceFileCard: requestLocalFilePacket header/redirect/non-JSON guards, openBoardProjectFileAt traversal+redaction, stale chooseProject & post-close runCheck', async () => {
  const src = readRes('surface/EGDeskSurfaceFileCard.mjs');
  // Critical static pin preserved verbatim
  assert.match(src, /const placement = \(runFile && options\.workPlacement\) \|\| resolveCanvasCardPlacement\('file', runFile \?/);
  const body = src.match(/  async function requestLocalFilePacket\(path, body, requestOptions = \{\}\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(body);
  const calls = [];
  const makeReq = (fetchImpl) => compileFunction(
    `return async function requestLocalFilePacket(path, body, requestOptions = {}) {${body}\n}`,
    ['window', 'fetch', 'bridgeUrl', 'FileCardState'],
  )({ AbortController, setTimeout, clearTimeout }, fetchImpl, (u) => u, FileCardState);

  const okReq = makeReq(async (u, opts) => { calls.push({ u, opts }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; });
  await assert.rejects(() => okReq('/v1/files/roots', {}, { headers: { 'X-EGDesk-Picker-Channel': 'a\r\nb' } }), /허용되지 않은 파일 채널/);
  await okReq('/v1/files/roots', {}, { headers: { 'X-EGDesk-Picker-Channel': 'valid-nonce' } });
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(calls[0].opts.credentials, 'omit');

  const nonJson = makeReq(async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected <'); } }));
  await assert.rejects(() => nonJson('/v1/files/roots', {}), (err) => !String(err.message).includes('Unexpected <'));

  // openBoardProjectFileAt + stale chooseProject + post-close runCheck
  const prevDoc = globalThis.document, prevWin = globalThis.window, prevChrome = globalThis.ChromeUtils;
  const notices = [], cleanups = [];
  let capturedChooseProject = null, capturedRunCheck = null, scriptRuns = 0, cardNode = null, resolveA;
  let currentSnap = { projectId: null, rootId: null, sourceConnection: 'connected', dirty: false, originalDirty: false };
  const projA = { source: 'board', status: 'connected', projectId: 'pA', rootId: 'rA', directoryId: 'dA', title: 'A', displayPath: '/repo/A', scripts: [{ id: 's1', name: 't', command: 'echo ok' }] };
  const projB = { source: 'board', status: 'connected', projectId: 'pB', rootId: 'rB', directoryId: 'dB', title: 'B', displayPath: '/repo/B', scripts: [{ id: 's1', name: 't', command: 'echo ok' }] };
  const makeNode = () => ({
    isConnected: true, dataset: {}, style: {}, children: [],
    setAttribute() {}, getAttribute() { return null; }, append() {}, appendChild(x) { return x; },
    replaceChildren() {}, querySelector() { return null; }, querySelectorAll() { return []; }, classList: { toggle() {} },
  });
  try {
    globalThis.document = {
      querySelectorAll: (s) => (s === '.egd-file-card' && cardNode ? [cardNode] : []),
      getElementById: (id) => (cardNode && cardNode.id === id ? cardNode : null),
    };
    globalThis.window = { AbortController, setTimeout, clearTimeout };
    globalThis.ChromeUtils = {
      importESModule: () => ({
        BOARD_PROJECT_SELECT_REQUIRED_TEXT: 'select board',
        createEGDeskFileServiceCallbacks: () => ({
          openProject: async ({ boardId }) => (boardId === 'board-A'
            ? new Promise((res) => { resolveA = () => res({ source: 'board', project: projA }); })
            : { source: 'board', project: projB }),
        }),
        createEGDeskNativeFilePickers: () => ({}),
        createEGDeskFileView: (opts) => {
          capturedChooseProject = opts.chooseProject;
          capturedRunCheck = opts.runCheck;
          return {
            element: makeNode(),
            snapshot: () => currentSnap,
            openProject: async (p) => { currentSnap = { ...currentSnap, projectId: p?.projectId ?? null, rootId: p?.rootId ?? null }; return true; },
            openAt: async () => false, setProjectScripts() {}, close: async () => true, destroySync() {},
          };
        },
      }),
    };
    const zone = createFileCardZone({
      FileCardState, allocCardSeq: () => 1, boardNotice: (m) => notices.push(m), bridgeUrl: (u) => u,
      chatBindingNonce: () => 'n1', chatInputSourceForView: () => null, cloneJson: (v) => JSON.parse(JSON.stringify(v)),
      el: makeNode, focusCanvasCard: () => {}, getCodexThreadById: () => null,
      getProjectTarget: () => ({ boardId: 'board-B', title: 'B' }), markAgendaDirty: () => {}, openChatInputPanel: () => {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 500 }), revealPlacedCanvasCard: () => {},
      spawnDeskWindowShell: ({ id }) => {
        cardNode = Object.assign(makeNode(), { id });
        return { root: cardNode, slots: { identity: makeNode(), actions: makeNode(), content: makeNode() }, registerCleanup: (f) => cleanups.push(f) };
      },
      spawnTerminalCard: () => ({
        isConnected: true,
        _termBrowser: { contentWindow: { terminalAPI: { isConnected: () => true, ptyId: 'p1', inputRevision: () => 0, runScript: async () => { scriptRuns += 1; return {}; } } } },
      }),
      state: { codex: {} },
    });
    assert.deepEqual(await zone.openBoardProjectFileAt({ relativePath: '../../etc/passwd', line: 1 }), { status: 'unavailable' });
    assert.deepEqual(await zone.openBoardProjectFileAt({ path: '/repo/a\u0000b', line: 1 }), { status: 'unavailable' });
    await zone.openBoardProjectFileAt({ path: '/repo/a.js', relativePath: 'a.js', line: 2, label: SECRET_BUNDLE });
    assertRedactedPreservingGate120(notices[0], 'openBoardProjectFileAt boardNotice');

    currentSnap = { projectId: null, rootId: null, sourceConnection: 'connected', dirty: false, originalDirty: false };
    const pA = capturedChooseProject({ boardId: 'board-A', title: 'A' });
    const pB = capturedChooseProject({ boardId: 'board-B', title: 'B' });
    assert.equal((await pB)?.projectId, 'pB');
    resolveA();
    assert.equal(await pA, null);
    assert.equal(cardNode._fileAgentScope?.projectId, 'pB');

    cleanups.forEach((f) => f());
    await assert.rejects(() => capturedRunCheck({ projectId: 'pB', rootId: 'rB', script: projB.scripts[0] }));
    assert.equal(scriptRuns, 0);
  } finally {
    globalThis.document = prevDoc; globalThis.window = prevWin; globalThis.ChromeUtils = prevChrome;
  }
});

// ============================================================================
// 4. EGDeskSurfaceOntology.mjs
// ============================================================================
function makeOntoEl(doc) {
  return (tag, props = {}, ...children) => {
    const node = {
      ...props, tagName: String(tag).toUpperCase(), className: props.class || '',
      dataset: { ...(props.data || {}) }, style: { ...(props.style || {}), setProperty(k, v) { this[k] = v; } },
      children: [], isConnected: true, ownerDocument: doc, _attrs: new Map(), _listeners: new Map(),
      classList: {
        _set: new Set(String(props.class || '').split(/\s+/).filter(Boolean)),
        add(...xs) { xs.forEach((x) => this._set.add(x)); },
        remove(...xs) { xs.forEach((x) => this._set.delete(x)); },
        toggle(x, on) { if (on) this._set.add(x); else this._set.delete(x); },
        contains(x) { return this._set.has(x); },
      },
      setAttribute(k, v) { this._attrs.set(k, String(v)); }, getAttribute(k) { return this._attrs.get(k) ?? null; },
      hasAttribute(k) { return this._attrs.has(k); }, removeAttribute(k) { this._attrs.delete(k); },
      addEventListener(t, fn) { const l = this._listeners.get(t) || []; l.push(fn); this._listeners.set(t, l); },
      removeEventListener(t, fn) { this._listeners.set(t, (this._listeners.get(t) || []).filter((x) => x !== fn)); },
      appendChild(c) { if (c && typeof c === 'object') c.parentNode = this; if (c != null) this.children.push(c); return c; },
      append(...xs) { xs.flat().forEach((c) => this.appendChild(c)); },
      replaceChildren(...xs) { this.children = []; this.append(...xs); },
      remove() { this.isConnected = false; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); },
      closest(sel) { let c = this; while (c) { if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) return c; c = c.parentNode; } return null; },
      focus() {},
      *walk() { yield this; for (const c of this.children) if (c && typeof c === 'object' && c.walk) yield* c.walk(); },
      contains(other) { return [...this.walk()].includes(other); },
      querySelectorAll(sel) {
        const out = [];
        for (const n of this.walk()) {
          if (n === this) continue;
          if (sel.startsWith('[data-testid="') && sel.endsWith('"]')) { if (n.dataset?.testid === sel.slice(14, -2)) out.push(n); }
          else if (sel.startsWith('.')) { if (n.classList?.contains(sel.slice(1))) out.push(n); }
        }
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(v) { this.children = v ? [String(v)] : []; },
    };
    node.append(...children);
    return node;
  };
}

test('SurfaceOntology: clipboard copy redaction (Gate 120), wiki cache null-proto+cap, tombstone windowLogRows, fetch path guards, and timer cleanup', async () => {
  const src = readRes('surface/EGDeskSurfaceOntology.mjs');
  // Critical static pin preserved
  assert.ok(src.includes('v2._lastGraphClickAt || 0'));

  // windowLogRows tombstone + secret redaction + null-item resilience
  const wlBlock = src.split('// window-log:begin')[1].split('// window-log:end')[0];
  const { windowLogRows } = new Function(`${wlBlock}\nreturn { windowLogRows }`)();
  const wlRows = windowLogRows({
    schemaVersion: 3, windowLog: true,
    nodes: [{ id: 'subj-t', label: '기밀', type: 'world_subject' }, { id: 'subj-o', label: '공개', type: 'world_subject' }],
    tombstones: [{ subjectId: 'subj-t' }],
    membrainLog: [
      { changeId: 'c1', kind: 'fact_record', at: '2026-12-16T01:00:00Z', subjectId: 'subj-t', added: [null], provenance: { roomName: '비밀방', messageSnippet: '유출금지' } },
      { changeId: 'c2', kind: 'fact_record', at: '2026-12-16T02:00:00Z', subjectId: 'subj-o', added: [null], provenance: { roomName: '일반방', messageSnippet: SECRET_BUNDLE } },
    ],
  }, Date.parse('2026-12-16T03:00:00Z'));
  const tRow = wlRows.find((r) => r.changeId === 'c1');
  assert.equal(tRow.target, '');
  assert.equal(tRow.snippet, '');
  assertRedactedPreservingGate120(wlRows.find((r) => r.changeId === 'c2')?.snippet, 'windowLogRows snippet');

  // postOntologyAction & agentWikiBridgeFetch path guards
  const postFnSrc = src.match(/^  async function postOntologyAction\(pathSuffix, payload = \{\}\) \{[\s\S]*?^  \}/m)?.[0];
  const postCalls = [];
  const postAction = compileFunction(`${postFnSrc}\nreturn postOntologyAction;`, ['fetch', 'ontologyBridgeGraph', 'AbortController', 'setTimeout', 'clearTimeout'])(
    async (u, opts) => {
      postCalls.push({ u, opts });
      if (String(u).endsWith('egdesk-ontology-binding.json')) return { ok: true, status: 200, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    () => 'http://127.0.0.1:39218/ontology/graph', AbortController, setTimeout, clearTimeout,
  );
  await assert.rejects(() => postAction('../chat/send', {}), /Invalid ontology action path/);
  assert.equal(postCalls.length, 0);
  await postAction('fact/forbid', { factId: 'f1' });
  assert.equal(postCalls[1].opts.redirect, 'error');
  assert.ok(postCalls[1].opts.signal);

  const wikiFetchMatch = src.match(/const agentWikiBridgeFetch = async \(routePath, options = \{\}\) => \{[\s\S]*?\n        \};/);
  const wikiCalls = [];
  const wikiFetch = compileFunction(`${wikiFetchMatch[0]}\nreturn agentWikiBridgeFetch;`, ['deps', 'ontologyBridgeGraph', 'fetch', 'AbortController', 'setTimeout', 'clearTimeout'])(
    {}, () => 'http://127.0.0.1:39218/ontology/graph',
    async (u, opts) => { wikiCalls.push({ u, opts }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
    AbortController, setTimeout, clearTimeout,
  );
  await assert.rejects(() => wikiFetch('/v1/agent-wiki/../../chat/send'), /Invalid agent-wiki route/);
  assert.equal(wikiCalls.length, 0);
  await wikiFetch('/v1/agent-wiki/health');
  assert.equal(wikiCalls[0].opts.redirect, 'error');
  assert.equal(wikiCalls[0].opts.credentials, 'omit');
  assert.ok(wikiCalls[0].opts.signal);

  // Full live zone: 3 clipboard copy paths + wiki cache prototype/bound + cleanup timer clearance
  const prevDoc = globalThis.document, prevFetch = globalThis.fetch, prevST = globalThis.setTimeout, prevCT = globalThis.clearTimeout;
  const activeTimers = new Map();
  let tSeq = 0;
  globalThis.setTimeout = (fn, ms) => { const id = ++tSeq; activeTimers.set(id, { fn, ms }); return id; };
  globalThis.clearTimeout = (id) => { activeTimers.delete(id); };
  const doc = Object.assign(new EventTarget(), { documentElement: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] });
  const el = makeOntoEl(doc);
  doc.documentElement = el('html');
  globalThis.document = doc;
  const copied = [], cleanups = [];
  const profileId = 'a'.repeat(64);
  const graph = {
    schemaVersion: 3, mapV2: true, windowLog: true,
    nodes: [
      { id: 'subj-1', type: 'world_subject', label: '인증 정책', layer: 'virtual' },
      { id: 'fact-1', type: 'fact', subjectId: 'subj-1', label: '자격 정보', value: SECRET_BUNDLE, timeSlice: 'present', layer: 'virtual' },
    ],
    edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [],
  };
  globalThis.fetch = async (u) => ({
    ok: true, status: 200, headers: { get: () => profileId },
    json: async () => (String(u).endsWith('egdesk-ontology-binding.json') ? { version: 1, profileId, token: 'b'.repeat(64) } : graph),
  });
  const wikiItems = [
    { id: '__proto__', itemType: 'page', title: 'P', summary: 'P', revision: 1 },
    { id: 'toString', itemType: 'page', title: 'T', summary: 'T', revision: 1 },
    ...Array.from({ length: 70 }, (_, i) => ({ id: `pg-${i}`, itemType: 'page', title: `Page ${i}`, summary: `S${i}`, revision: 1 })),
  ];
  try {
    const content = el('div');
    const root = el('div', { class: 'egd-ontology-card' }, content);
    const zone = createOntologyZone({
      el, svgEl: el, allocCardSeq: () => 1, focusOpenSourceCard: () => null,
      fetchAgentWiki: async (route) => {
        if (route.startsWith('/v1/agent-wiki/index')) return { ok: true, status: 200, data: { ok: true, agentId: 'a1', aclEpoch: 1, stateEpoch: 1, items: wikiItems } };
        if (route.startsWith('/v1/agent-wiki/health')) return { ok: true, status: 200, data: { ok: true, agentId: 'a1', aclEpoch: 1, stateEpoch: 1, health: {} } };
        const id = new URL(route, 'http://127.0.0.1').searchParams.get('id');
        return { ok: true, status: 200, data: { ok: true, aclEpoch: 1, stateEpoch: 1, entry: { id, body: `Body ${id}` } } };
      },
      singletonSourceRef: () => ({}), resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
      raiseCardZ: () => 1, focusCanvasCard() {}, revealPlacedCanvasCard() {}, syncOntologyPresentationState() {},
      spawnDeskWindowShell: () => ({ root, slots: { identity: el('div'), content }, onResize() {}, registerCleanup: (f) => cleanups.push(f) }),
      ontologyRecordLinks: {
        mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true,
        copyText: (txt) => { copied.push(txt); return Promise.reject(new Error('denied')); },
      },
    });
    const card = zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-1' });
    await settle();
    root.querySelector('[data-testid="ontology-human-copy-summary"]').onclick({ stopPropagation() {} });
    root.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
    root.querySelector('[data-testid="ontology-human-export-md"]').onclick({ stopPropagation() {} });
    root.querySelectorAll('.egd-ontology-human-entry').find((n) => n.dataset?.itemKey?.includes('fact-1')).onclick({ stopPropagation() {} });
    root.querySelector('[data-testid="ontology-human-prov-copy"]').onclick({ stopPropagation() {} });
    await settle();
    assert.equal(copied.length, 3);
    copied.forEach((txt, idx) => assertRedactedPreservingGate120(txt, `ontology copy #${idx}`));

    card._setOntologyViewMode('wiki');
    await settle();
    const v2 = card._ontologyState._mapV2;
    assert.equal(Object.getPrototypeOf(v2.agentWikiDetailCache), null);
    for (const id of ['__proto__', 'toString', ...Array.from({ length: 68 }, (_, i) => `pg-${i}`)]) {
      const btn = root.querySelectorAll('[data-testid="ontology-agent-wiki-inspect"]').find((n) => n.dataset.entryId === id);
      if (btn) { btn.onclick({ stopPropagation() {} }); await settle(); }
    }
    assert.equal(Object.getPrototypeOf(v2.agentWikiDetailCache), null);
    assert.ok(Object.keys(v2.agentWikiDetailCache).length <= 64);

    cleanups.forEach((f) => f());
    assert.equal(activeTimers.size, 0);
  } finally {
    globalThis.document = prevDoc; globalThis.fetch = prevFetch; globalThis.setTimeout = prevST; globalThis.clearTimeout = prevCT;
  }
});

// ============================================================================
// 5. EGDeskSurfaceAnnotation.mjs
// ============================================================================
test('SurfaceAnnotation: ResizeObserver unobserve, dead-card trim cap, NaN guard, secret redaction (Gate 120), throwing details', () => {
  class FakeNode {
    constructor(doc, tag) {
      this.ownerDocument = doc; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
      this.attrs = new Map(); this.dataset = {}; this.style = {}; this.className = ''; this.text = '';
      this.classList = {
        add: (...xs) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...xs])].join(' '); },
        remove: (...xs) => { this.className = this.className.split(/\s+/).filter((c) => c && !xs.includes(c)).join(' '); },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    setAttribute(k, v) { if (k === 'class') this.className = String(v); else this.attrs.set(k, String(v)); }
    getAttribute(k) { return k === 'class' ? this.className : (this.attrs.get(k) ?? null); }
    appendChild(c) { if (c.isText) { this.text += c.value; return c; } c.parentNode?.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
    append(...xs) { xs.forEach((c) => this.appendChild(c)); }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; }
    remove() { this.parentNode?.removeChild(this); }
    replaceWith(n) { const p = this.parentNode; const i = p.children.indexOf(this); n.parentNode?.removeChild(n); p.children[i] = n; n.parentNode = p; this.parentNode = null; }
    get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.documentElement; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
    *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
    matches(sel) { return sel.startsWith('.') ? this.classList.contains(sel.slice(1)) : (sel.startsWith('#') ? this.id === sel.slice(1) : false); }
    querySelectorAll(sel) { return [...this.walk()].filter((n) => n.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { let n = this; while (n) { if (n.matches(sel)) return n; n = n.parentNode; } return null; }
  }
  const doc = { createElement: (t) => new FakeNode(doc, t), createElementNS: (_ns, t) => new FakeNode(doc, t), createTextNode: (v) => ({ isText: true, value: v }) };
  doc.documentElement = new FakeNode(doc, 'html');
  doc.getElementById = (id) => doc.documentElement.querySelector(`#${id}`);
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  const el = (tag, props = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'style') Object.assign(n.style, v);
      else if (k === 'data') Object.assign(n.dataset, v); else if (!k.startsWith('on')) n.setAttribute(k, v);
    }
    for (const c of children) if (c != null) n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    return n;
  };
  const prevDoc = globalThis.document, prevRO = globalThis.ResizeObserver;
  const observed = new Set();
  globalThis.document = doc;
  globalThis.ResizeObserver = class {
    observe(t) { observed.add(t); }
    unobserve(t) { observed.delete(t); }
    disconnect() { observed.clear(); }
  };
  try {
    const layer = el('div', { id: 'egd-canvas-layer' });
    doc.documentElement.appendChild(layer);
    const zone = createAnnotationZone({
      AnnotationState, el, svgEl: el,
      focusCanvasCard() {}, markAgendaDirty() {}, revealOpenCanvasCard() {}, scheduleDeskSessionSave() {},
    });
    assert.equal(zone.receivePublishedAnnotation({}, makeThrowingProxy()), null);
    const wrap = el('div', { class: 'egd-card-wrap', style: { width: '500px', height: '400px' } });
    const body = el('div', { class: 'egd-card-body' }, wrap);
    const card = el('div', { id: 'c-1', class: 'egd-canvas-card' }, body);
    layer.appendChild(card);
    zone.receivePublishedAnnotation({ answerId: 'a0' }, {
      annotation: { id: 'ann-0', space: 'card', targetCardId: 'c-1', targetKind: 'browser', createdAt: 1000, summary: `\u0000${'가'.repeat(159)}😀\uD800`, items: [{ id: 'i1', type: 'box', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, label: 'L' }] },
    });
    assert.equal(observed.has(body), true);
    assert.equal(zone.getAnnotationSet('ann-0').summary.isWellFormed(), true);
    card.remove();
    zone.refreshAnnotations();
    assert.equal(observed.has(body), false);

    // Dead-card kept sets trimmed <= 200
    for (let i = 0; i < 210; i += 1) {
      const c = el('div', { id: `cd-${i}`, class: 'egd-canvas-card' }, el('div', { class: 'egd-card-body' }, el('div', { class: 'egd-card-wrap', style: { width: '400px', height: '300px' } })));
      layer.appendChild(c);
      const id = zone.receivePublishedAnnotation({ answerId: `a-${i}` }, {
        annotation: { id: `ad-${i}`, space: 'card', targetCardId: `cd-${i}`, targetKind: 'browser', createdAt: 1000 + i, items: [{ id: 'i1', type: 'box', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, label: 'L' }] },
      });
      zone.acceptAnnotationSet(id);
      c.remove();
    }
    assert.ok(zone.listAnnotationSets({ includeDismissed: true }).length <= 200);

    // Non-finite coords & stale secret redaction
    const zone2 = createAnnotationZone({
      AnnotationState: {
        ...AnnotationState,
        projectAnnotationSet: () => ({ items: [{ id: 'b', type: 'box', status: 'proposed', visible: true, rect: { x: NaN, y: 10, width: 20, height: 20 }, label: 'B' }] }),
        acceptAnnotations: () => { throw Object.assign(new Error(SECRET_BUNDLE), { code: 'ANNOTATION_STALE' }); },
      },
      el, svgEl: el, focusCanvasCard() {}, markAgendaDirty() {}, revealOpenCanvasCard() {}, scheduleDeskSessionSave() {},
    });
    const sid = zone2.receivePublishedAnnotation({ answerId: 'a' }, {
      annotation: { id: 'ann-stale', space: 'canvas', targetKind: 'canvas-region', createdAt: 2000, items: [{ id: 'b', type: 'box', rect: { x: 1, y: 1, w: 10, h: 10 }, label: 'B' }] },
    });
    const domStr = JSON.stringify([...doc.getElementById('egd-annotation-ann-stale').walk()].map((n) => ({ a: [...n.attrs.entries()], s: n.style })));
    assert.equal(domStr.includes('NaN'), false);
    zone2.acceptAnnotationSet(sid);
    assertRedactedPreservingGate120(doc.querySelectorAll('.egd-annotation-notice')[0]?.text, 'annotation stale notice');
  } finally {
    globalThis.document = prevDoc; globalThis.ResizeObserver = prevRO;
  }
});

// ============================================================================
// 6. EGDeskSurfaceMemoLink.mjs, EGDeskSurfaceKeys.mjs, EGDeskSurfaceAttention.mjs
// ============================================================================
test('SurfaceMemoLink: Korean NFD/NFC string bindings, self-board NFD/NFC exclusion, null options & Symbol resilience', () => {
  const nfcB = '보드-기획'.normalize('NFC'), nfdB = '보드-기획'.normalize('NFD');
  const nfcP = '/Users/민수/견적서.md'.normalize('NFC'), nfdP = '/Users/민수/견적서.md'.normalize('NFD');
  const r = { x: 0, y: 0, width: 200, height: 150 };
  const lines = MemoLink.directPlaceReferenceLines(
    'c1',
    [{ id: 'c1', rect: r, projectionId: nfcB, boardId: nfcB, filePath: nfcP }],
    [
      { id: nfdB, boardId: nfdB, title: '내 보드', rect: r, bindings: [nfdP] },
      { id: 'other', boardId: 'other-b', title: '다른 보드', rect: { x: 800, y: 0, width: 200, height: 200 }, bindings: [nfdP] },
    ],
  );
  assert.deepEqual(lines.map((l) => l.toRegionId), ['other']);
  assert.deepEqual(MemoLink.memoLinkLines({ id: 'm1', links: [{ targetViewId: Symbol('x') }] }, null), []);
  assert.deepEqual(MemoLink.memoUnlinkChoices({ id: 'm1', anchor: { kind: 'card', cardId: null }, links: [{ targetViewId: undefined }] }, null), []);
  assert.equal(MemoLink.memoRelinkCandidates({ id: 'm1' }, [{ id: 'c1', label: 'A', rect: r }, { id: 'c1', label: 'A2', rect: r }], null).length, 1);
  assert.deepEqual(MemoLink.directCardRelations(Symbol('x'), [{ id: Symbol('x'), rect: r }], null), []);
});

test('SurfaceKeys: IME guards (isComposing/229/which), roving DoS cap, surrogate-safe tooltip, NaN move status & null safety', () => {
  const base = { key: 'Escape', mode: 'focus', topKind: 'focus' };
  assert.equal(SurfaceKeys.focusViewEscapeRoute({ ...base, isComposing: true }).act, false);
  assert.equal(SurfaceKeys.focusViewEscapeRoute({ ...base, keyCode: 229 }).act, false);
  assert.equal(SurfaceKeys.focusViewEscapeRoute({ ...base, which: 229 }).act, false);
  assert.equal(SurfaceKeys.focusViewEscapeRoute(null).act, false);
  assert.equal(SurfaceKeys.windowHeaderKeyAction({ key: 'ArrowLeft', which: 229 }), null);
  assert.equal(SurfaceKeys.windowHeaderKeyAction(null), null);
  assert.equal(SurfaceKeys.windowKeyMoveStatus({ x: NaN, y: 10 }), '');
  assert.ok(SurfaceKeys.rovingTabIndexes({ count: 50_000 }).length <= 10_000);
  assert.equal(SurfaceKeys.rovingStop({ count: 3, isSkipped: null }), 0);
  assert.deepEqual(SurfaceKeys.escapeCloseOrder(null), []);
  const tip = SurfaceKeys.keyboardTooltipText({ ariaLabel: `\u0000${'가'.repeat(78)}😀rest\uD800`, max: 80 });
  assert.equal(tip.isWellFormed(), true);
  assert.equal(/[\u0000-\u001f\u007f]/.test(tip), false);
});

test('SurfaceAttention: bounded queue preserving human-needed runs, null/malformed/negative-top/Object.create(null) & surrogate resilience', () => {
  let m = SurfaceAttention.emptyAttention();
  m = SurfaceAttention.noteChatEvent(m, { event: 'approval.required', runId: 'human-1' }, { agentName: '승인 에이전트' });
  for (let i = 0; i < 300; i += 1) {
    m = SurfaceAttention.noteChatEvent(m, { event: 'run.completed', runId: `done-${i}` }, { chatVisible: false, agentName: `A${i}` });
  }
  assert.ok(m.items.length <= 200);
  assert.equal(m.items.some((x) => x.runId === 'human-1'), true);
  assert.equal(SurfaceAttention.attentionAgentName(null), 'Agent');
  assert.ok(SurfaceAttention.attentionNoticeTop({ bottom: 10 }, -100) >= 0);
  assert.equal(SurfaceAttention.onsiteRunSignal({ event: 'run.completed', runId: 'r1', details: { status: Object.create(null) } })?.state, 'done');
  const notice = SurfaceAttention.attentionNotice(SurfaceAttention.noteChatEvent({ items: [null] }, { event: 'approval.required', runId: 'r2' }, { agentName: 'A\u0000\uD800B' }));
  assert.equal(notice.agentName.isWellFormed(), true);
  assert.equal(/[\u0000-\u001f\u007f]/.test(notice.agentName), false);
});
