// Cycle F Part 3 regression tests (임시 이름, 승인 대기):
// Extracts and executes production functions from overlay/JS/eg-desk-surface.uc.js
// across Zones E (Codex Auth URL/Card, Place Ontology Switcher, State Token Observer,
// mountCodexHUD/membrainController), F (Card Fullscreen/Focus, Maximize HUD, Memo Card,
// Settings Profile Transfer & Account Actions), and G (Popup Capture, Browser Presentation
// Cache, Semantic Zoom, Canvas Pan/Zoom, Edge Dots).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SURFACE_PATH = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const SURFACE_PATH = process.env.EGDESK_AUDIT_SURFACE_PATH || DEFAULT_SURFACE_PATH;
const SOURCE = fs.readFileSync(SURFACE_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractFn(name) {
  const sigs = [`  function ${name}(`, `  async function ${name}(`];
  let start = -1;
  for (const sig of sigs) {
    start = SOURCE.indexOf(sig);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `missing top-level function ${name}`);
  const end = SOURCE.indexOf('\n  }\n', start);
  assert.ok(end > start, `unterminated top-level function ${name}`);
  return SOURCE.slice(start, end + 4);
}

function extractBetween(startMarker, endMarker, from = 0) {
  const start = SOURCE.indexOf(startMarker, from);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = SOURCE.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return SOURCE.slice(start, end);
}

function makeFakeElement(tag = 'div', props = {}) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const style = {
    setProperty(k, v) { style[k] = v; },
    getPropertyValue(k) { return style[k] ?? ''; },
    removeProperty(k) { delete style[k]; },
  };
  const dataset = {};
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    id: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    value: '',
    textContent: '',
    title: '',
    parentNode: null,
    parentElement: null,
    dataset,
    style,
    children,
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 400,
    offsetHeight: 300,
    clientWidth: 400,
    clientHeight: 300,
    classList: {
      add: (...list) => { for (const c of list) if (c) classes.add(c); },
      remove: (...list) => { for (const c of list) classes.delete(c); },
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c),
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/)) if (c) classes.add(c); },
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k === 'id') node.id = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = s;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    _listeners: listeners,
    dispatch(type, ev = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ type, target: node, currentTarget: node, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev });
    },
    appendChild(child) {
      if (!child) return child;
      if (typeof child === 'string') return child;
      child.parentNode = node;
      child.parentElement = node;
      children.push(child);
      return child;
    },
    append(...items) { for (const item of items) if (item) node.appendChild(item); },
    replaceChildren(...items) {
      for (const ch of children) { ch.parentNode = null; ch.parentElement = null; }
      children.length = 0;
      for (const item of items) if (item && typeof item === 'object') node.appendChild(item);
    },
    remove() {
      node.isConnected = false;
      if (node.parentNode?.children) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = null;
      node.parentElement = null;
    },
    contains(target) {
      if (!target) return false;
      if (target === node) return true;
      for (const ch of children) if (ch.contains?.(target)) return true;
      return false;
    },
    focus() { node._focused = true; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 }; },
    getClientRects() { return node.hidden ? [] : [{ width: 400, height: 300 }]; },
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      const matchOne = (n, s) => {
        if (s.startsWith('.')) {
          const m = /^\.([A-Za-z0-9_-]+)(?:\[data-([A-Za-z0-9-]+)="([^"]*)"\])?$/.exec(s);
          if (!m) return false;
          if (!n.classList.contains(m[1])) return false;
          if (m[2]) {
            const camel = m[2].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            return n.dataset[camel] === m[3] || n.getAttribute(`data-${m[2]}`) === m[3];
          }
          return true;
        }
        if (s.startsWith('[')) {
          const m = /^\[([A-Za-z0-9_-]+)="([^"]*)"\]$/.exec(s);
          if (m) return n.getAttribute(m[1]) === m[2];
        }
        if (s === 'button') return n.tagName === 'BUTTON';
        return false;
      };
      const walk = n => {
        for (const ch of n.children) {
          if (parts.some(p => matchOne(ch, p))) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    closest(sel) {
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      let cur = node;
      while (cur) {
        for (const p of parts) {
          if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
          if (p.startsWith('.') && cur.classList?.contains(p.slice(1).split(':')[0])) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
  };
  if (props.id) node.id = props.id;
  if (props.class) node.className = props.class;
  if (props.hidden) node.hidden = Boolean(props.hidden);
  if (props.title) node.title = props.title;
  if (props.value !== undefined) node.value = props.value;
  if (props.role) node.setAttribute('role', props.role);
  if (props.style) Object.assign(node.style, props.style);
  if (props.data) {
    for (const [k, v] of Object.entries(props.data)) {
      if (v !== undefined && v !== null) {
        node.dataset[k] = String(v);
        const kebab = k.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
        attrs.set(`data-${kebab}`, String(v));
      }
    }
  }
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') {
      node[k] = v;
      node.addEventListener(k.slice(2), v);
    } else if (k.startsWith('aria-') && v != null) {
      node.setAttribute(k, v);
    }
  }
  return node;
}

function makeEl() {
  return (tag, props = {}, ...children) => {
    const n = makeFakeElement(tag, props || {});
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') n.textContent += String(ch);
      else n.appendChild(ch);
    }
    return n;
  };
}

function makeEventTargetWindow() {
  const listeners = [];
  const timers = new Map();
  let nextTimer = 1;
  let nextInterval = 1;
  const intervals = new Map();
  let nextRaf = 1;
  const rafs = new Map();
  return {
    innerWidth: 1280,
    innerHeight: 720,
    listeners,
    timers,
    intervals,
    rafs,
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const once = typeof opts === 'object' && Boolean(opts?.once);
      const signal = typeof opts === 'object' ? opts?.signal : null;
      if (signal?.aborted) return;
      const entry = { type, fn, capture, once };
      listeners.push(entry);
      if (signal) signal.addEventListener('abort', () => {
        const idx = listeners.indexOf(entry);
        if (idx >= 0) listeners.splice(idx, 1);
      }, { once: true });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = listeners.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    fire(type, ev = {}) {
      for (const entry of [...listeners]) {
        if (entry.type !== type) continue;
        if (entry.once) {
          const idx = listeners.indexOf(entry);
          if (idx >= 0) listeners.splice(idx, 1);
        }
        entry.fn({ type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev });
      }
    },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) { const id = nextInterval++; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
    requestAnimationFrame(fn) { const id = nextRaf++; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    flushRaf() {
      const list = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of list) fn();
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', fontSize: '14px', boxSizing: 'border-box' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
}

// ---------------------------------------------------------------------------
// 1. Zone E1: Timestamps, Codex Verification URL, Auth Browser Card, Clipboard
// ---------------------------------------------------------------------------
test('Zone E1: timestamps reject NaN/Infinity; Codex auth URL/card block dangerous schemes & spoofed hosts; copyPlainText rejects non-strings', () => {
  const copied = [];
  const spawned = [];
  const state = { codex: { authCardEntityId: 'detached-auth' } };
  const detachedAuth = makeFakeElement('div', { id: 'detached-auth', class: 'egd-browser-card' });
  detachedAuth.isConnected = false;
  detachedAuth._xulBrowser = { setAttribute() { throw new Error('must not update detached card'); } };
  const byId = new Map([['detached-auth', detachedAuth]]);
  const document = { getElementById: id => byId.get(id) || null };

  const api = new Function(
    'state', 'document', 'spawnBrowserCard', 'bindCardSourceRef', 'browserSourceRef',
    'setActiveEntity', 'cardZ', 'Cc', 'Ci', 'console', 'TAG',
    [
      extractFn('formatMessageTime'),
      extractFn('formatRelativeTime'),
      extractFn('buildCodexVerificationUrl'),
      extractFn('getBrowserCardById'),
      extractFn('ensureCodexAuthBrowserCard'),
      extractFn('copyPlainText'),
      'return { formatMessageTime, formatRelativeTime, buildCodexVerificationUrl, getBrowserCardById, ensureCodexAuthBrowserCard, copyPlainText };',
    ].join('\n'),
  )(
    state, document,
    (url, opts) => {
      spawned.push({ url, opts });
      if (url.includes('fail-spawn')) return null;
      const card = makeFakeElement('div', { id: 'auth-card-new', class: 'egd-browser-card' });
      byId.set(card.id, card);
      return card;
    },
    () => {},
    (u, meta) => ({ u, meta }),
    () => {},
    10,
    { '@mozilla.org/widget/clipboardhelper;1': { getService: () => ({ copyString: s => copied.push(s) }) } },
    { nsIClipboardHelper: {} },
    { warn() {} },
    '[TEST]',
  );

  // ZE-1: Invalid timestamps never format to NaN
  for (const bad of ['not-a-date', Infinity, -Infinity, 1e20, {}, true]) {
    assert.equal(api.formatMessageTime(bad), '', `formatMessageTime(${String(bad)})`);
    assert.equal(api.formatRelativeTime(bad), '', `formatRelativeTime(${String(bad)})`);
  }
  assert.notEqual(api.formatMessageTime(Date.now()), '');
  assert.equal(api.formatRelativeTime(Date.now() - 5000), '방금');

  // ZE-2: Codex auth URL validation blocks dangerous schemes, http downgrade, spoofed hosts, userinfo, backslashes, malformed URLs
  for (const badUrl of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'about:config',
    'http://auth.openai.com/codex/device',
    'https://evil.example/oauth',
    'https://auth.openai.com.evil.example/codex/device',
    'https://auth.openai.com@evil.example/codex/device',
    'https://evil.example\\@auth.openai.com/codex/device',
    'https://auth.openai.com/codex\r\n/evil',
    'not a url',
  ]) {
    assert.equal(api.buildCodexVerificationUrl({ authUrl: badUrl }), '', `authUrl blocked: ${badUrl}`);
    assert.equal(api.buildCodexVerificationUrl({ verificationUrl: badUrl, userCode: 'ABCD-1234' }), '', `verificationUrl blocked: ${badUrl}`);
    assert.equal(api.buildCodexVerificationUrl({ verificationUrl: badUrl }), '', `verificationUrl no-code blocked: ${badUrl}`);
    assert.equal(api.ensureCodexAuthBrowserCard(badUrl, 'sess-1'), null, `ensureCodexAuthBrowserCard blocked: ${badUrl}`);
  }
  assert.equal(spawned.length, 0, 'blocked URLs never spawn a browser card');

  // Legitimate OpenAI/ChatGPT HTTPS URLs succeed
  assert.equal(
    api.buildCodexVerificationUrl({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' }),
    'https://auth.openai.com/codex/device?user_code=ABCD-1234',
  );
  // Detached auth card is not reused; valid URL spawns a fresh card; null spawn returns null cleanly
  const card = api.ensureCodexAuthBrowserCard('https://auth.openai.com/oauth/authorize', null);
  assert.equal(card?.id, 'auth-card-new');
  assert.equal(card.dataset.codexAuthSessionId, '');
  state.codex.authCardEntityId = null;
  assert.equal(api.ensureCodexAuthBrowserCard('https://chatgpt.com/fail-spawn', 's2'), null);

  // copyPlainText rejects undefined/null/empty/non-string
  assert.equal(api.copyPlainText(undefined), false);
  assert.equal(api.copyPlainText(null), false);
  assert.equal(api.copyPlainText(''), false);
  assert.equal(api.copyPlainText({ toString: () => 'x' }), false);
  assert.equal(copied.length, 0);
  assert.equal(api.copyPlainText('ABCD-1234'), true);
  assert.deepEqual(copied, ['ABCD-1234']);
});

// ---------------------------------------------------------------------------
// 2. Zone E2: Place Ontology Switcher & State Token Observer/Unload
// ---------------------------------------------------------------------------
test('Zone E2: Place Ontology blocks proto parent spoofing, maps filtered rawEntry by id, cleans keydown on close; State Token cleans unload listener', () => {
  const el = makeEl();
  const win = makeEventTargetWindow();
  const root = makeFakeElement('html');
  const panel = makeFakeElement('div', { id: 'egd-agenda-switcher' });
  const archiveInputs = [];
  const state = {
    agenda: { switcherQuery: 'second', switcherFilter: 'archived' },
    codex: { boardDrawUi: false },
  };
  const entries = [
    { id: 'b-first', title: 'First', archived: false },
    { id: 'b-second"x', title: 'Second Archived', archived: true },
  ];
  const document = {
    documentElement: root,
    activeElement: null,
    getElementById: id => (id === 'egd-agenda-switcher' ? panel : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const SurfaceState = {
    PLACE_OBJECT_ONTOLOGY_COPY: {
      switcherRowMenuLabel: 'menu', switcherRename: 'ren', switcherDuplicate: 'dup', switcherDelete: 'del',
      switcherFilterAll: 'a', switcherFilterRecent: 'r', switcherFilterClosed: 'c', switcherFilterArchived: 'ar',
      switcherTrashPrefix: 't', switcherRestore: 're', switcherPurge: 'p', switcherTrashEmpty: 'e',
    },
    buildLightweightPlaceSwitcherModel: () => ({
      title: 'Places', visibleChunkCount: 1, moreOpen: false,
      primaryAction: { id: 'new', mode: 'new', title: 'new', label: '+' },
      moreToggle: { title: 'more', label: '...', expanded: false },
      search: { placeholder: 'search', ariaLabel: 'search' },
      secondaryActions: [], emptyMessage: 'empty',
      rows: [{ id: 'b-second"x', title: 'Second Archived', placeKind: 'board', placeKindLabel: 'Board', metaText: '', current: false, joint: false }],
    }),
    placeSwitcherKeyAction: () => ({ action: 'clear-query' }),
  };

  const placeApi = new Function(
    'window', 'document', 'state', 'el', 'deskIcon', 'SurfaceState', 'BoardLifecycle',
    'placeObjectOntologyOn', 'placeOntologySyncSwitcherTrigger', 'agendaListEntries', 'agendaEntryMatchesFilter',
    'closeAgendaSwitcher', 'switchAgenda', 'beginAgendaRename', 'duplicateAgenda', 'setAgendaArchived', 'deleteAgenda',
    [
      'let placeOntologySwitcherMoreOpen = false;',
      'let placeOntologyExpandedRowId = null;',
      extractFn('placeOntologyCollectEntry'),
      extractFn('placeOntologyOnSwitcherClose'),
      extractFn('placeOntologyHandlePanelEscape'),
      extractFn('placeOntologyHandleEscapeLayer'),
      extractFn('placeOntologyRenderSwitcher'),
      'return { placeOntologyCollectEntry, placeOntologyOnSwitcherClose, placeOntologyHandlePanelEscape, placeOntologyHandleEscapeLayer, placeOntologyRenderSwitcher, setExpanded: v => { placeOntologyExpandedRowId = v; } };',
    ].join('\n'),
  )(
    win, document, state, el, () => el('span'), SurfaceState,
    {
      isBoardTrashed: () => false,
      boardArchiveAction: raw => { archiveInputs.push(raw); return { archive: !raw.archived, label: raw.archived ? 'unarchive' : 'archive' }; },
    },
    () => true, () => {}, () => entries, () => true,
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
  );

  // ZE-3a: Prototype-key parentBoardId ('toString') must NOT spoof a live parent and hide the entry
  const batch = { store: { agendas: {}, meta: {} }, projections: new Map() };
  const keep = placeApi.placeOntologyCollectEntry(
    batch,
    { id: 'b-orphan', parentBoardId: 'toString' },
    [{ id: 'b-orphan', parentBoardId: 'toString' }],
  );
  assert.equal(keep, true, 'prototype property toString must not count as a live parent board');

  // ZE-3b: Filtered row[0] ('b-second"x') uses matching rawEntry (archived: true), NOT entries[0] (archived: false)
  placeApi.setExpanded('b-second"x');
  placeApi.placeOntologyRenderSwitcher(panel);
  assert.equal(archiveInputs.length, 1);
  assert.equal(archiveInputs[0].id, 'b-second"x', 'filtered row must bind its own rawEntry by id');
  assert.equal(archiveInputs[0].archived, true);
  assert.equal(typeof panel._egdPlaceKeyHandler, 'function');

  // Clicking row-more button with quote in boardId does not crash and refocuses cleanly
  const moreBtn = panel.querySelector('.egd-place-row-more');
  assert.ok(moreBtn);
  moreBtn.onclick({ stopPropagation() {} });
  assert.equal(panel.querySelector('.egd-place-row-more')._focused, true);

  // Detached panel is ignored by Escape layer
  panel.isConnected = false;
  assert.equal(placeApi.placeOntologyHandleEscapeLayer(), false, 'detached panel must not consume Escape');
  panel.isConnected = true;

  // Closing switcher removes panel._egdPlaceKeyHandler
  placeApi.placeOntologyOnSwitcherClose();
  assert.equal(panel._egdPlaceKeyHandler, undefined, 'close must detach keydown handler');
  assert.equal(panel._listeners.get('keydown')?.size || 0, 0);

  // ZE-4: stateTokenBindUnload failure does not permanently wedge, and disabling removes unload listener
  let throwAdd = true;
  const stWin = makeEventTargetWindow();
  const origAdd = stWin.addEventListener.bind(stWin);
  stWin.addEventListener = (type, fn, opts) => {
    if (throwAdd) throw new Error('temporary addEventListener error');
    return origAdd(type, fn, opts);
  };
  let disconnected = 0;
  class FakeMO {
    constructor(fn) { this.fn = fn; }
    observe() {}
    disconnect() { disconnected += 1; }
  }
  const stBlock = extractBetween('  // EGD-DESIGN-V9-STATETOKEN-JS-BEGIN', '  // EGD-DESIGN-V9-STATETOKEN-JS-END');
  const stApi = new Function(
    'window', 'document', 'state', 'MutationObserver', 'designVirtualWatch',
    `${stBlock}\nreturn { stateTokenSyncLookObserver, stateTokenBindUnload };`,
  )(stWin, document, state, FakeMO, { isOn: () => true });

  stApi.stateTokenBindUnload(); // throws, must NOT wedge stateTokenUnloadBound=true
  throwAdd = false;
  stApi.stateTokenSyncLookObserver(true);
  assert.equal(stWin.listeners.filter(l => l.type === 'unload').length, 1, 'unload listener binds after prior failure');
  stApi.stateTokenSyncLookObserver(false);
  assert.equal(disconnected, 1, 'observer disconnected on disable');
  assert.equal(stWin.listeners.filter(l => l.type === 'unload').length, 0, 'unload listener removed on disable');
});

// ---------------------------------------------------------------------------
// 3. Zone E3: mountCodexHUD remount cleanup & membrainController lifecycle
// ---------------------------------------------------------------------------
test('Zone E3: mountCodexHUD cleans prior listeners on remount and membrainController stops polling/fetch/render after cleanup', async () => {
  const win = makeEventTargetWindow();
  const docListeners = new Map();
  const body = makeFakeElement('div', { id: 'egd-hud-body' });
  const document = {
    activeElement: null,
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    querySelectorAll: () => [],
  };
  let priorCleanups = 0;
  body._codexCleanup = () => { priorCleanups += 1; };

  let capturedMembrainOpts = null;
  let fetchCalls = 0;
  let renderCalls = 0;
  const mountSrc = extractFn('mountCodexHUD');
  const hudBodyStart = mountSrc.indexOf('{\n') + 2;
  const renderIdx = mountSrc.indexOf('    const render = (codex) => {');
  const cleanupIdx = mountSrc.indexOf('    body._codexCleanup = () => {');
  const fullMount = new Function(
    'window', 'document', 'Element', 'fetch', 'membrainModule', 'createChatComposerViewport',
    'createChatTaskAnswerReveal', 'mountChatChoiceComposer', 'openChatChoiceSettings',
    'ChatState', 'BoardThread', 'el', 'console', 'TAG', 'onRender',
    [
      '  function testMount(body, codexBridge, options = {}) {',
      mountSrc.slice(hudBodyStart, renderIdx),
      '    const render = (codex) => { onRender(); membrainLastCodex = codex; };',
      '    unsubscribe = codexBridge.subscribe(render);',
      '    body._getMembrainCtrl = membrainController;',
      '    body._seedRender = render;',
      mountSrc.slice(cleanupIdx),
      '  return testMount;',
    ].join('\n'),
  )(
    win, document, Object,
    async () => { fetchCalls += 1; return { ok: true }; },
    () => ({
      createMembrainController: opts => { capturedMembrainOpts = opts; return { opts }; },
    }),
    () => ({ snapshot: () => ({}), cancel() {}, dispose() {} }),
    () => ({ beforeRender() {}, afterRender() {}, dispose() {} }),
    () => ({ sync() {}, dispose() {}, selectListRoom() {} }),
    () => {},
    { localClientThreadId: () => null },
    { isBoardRoom: () => false },
    makeEl(),
    { warn() {} },
    '[TEST]',
    () => { renderCalls += 1; },
  );

  const bridge = {
    subscribe: () => () => {},
    closeMemberMenu() {}, closeThreadMenu() {}, closeEngineMenu() {},
    closeMemoryEvidence() {}, clearTaskAnswers() {},
  };
  fullMount(body, bridge);
  assert.equal(priorCleanups, 1, 'remounting onto a body cleans up prior instance first');
  body._seedRender({ ok: true });
  body._getMembrainCtrl();
  assert.ok(capturedMembrainOpts, 'membrainController created');
  assert.equal(renderCalls, 1);

  // Start a pending sleep timer, then dispose HUD
  const sleepPromise = capturedMembrainOpts.sleep(5000);
  assert.equal(win.timers.size, 1);
  body._codexCleanup();
  assert.equal(win.timers.size, 0, 'cleanup clears pending membrain sleep timers');
  await assert.rejects(sleepPromise, { name: 'AbortError' });

  // Post-cleanup fetch rejects and never invokes network fetch; invalidate does not render
  await assert.rejects(() => capturedMembrainOpts.fetch('/v1/test'), { name: 'AbortError' });
  assert.equal(fetchCalls, 0);
  capturedMembrainOpts.invalidate();
  assert.equal(renderCalls, 1, 'post-cleanup invalidate must not render into unmounted HUD');
  assert.equal(docListeners.get('mousedown')?.size || 0, 0);
  assert.equal(win.listeners.length, 0);
});

// ---------------------------------------------------------------------------
// 4. Zone F1: Fullscreen / Focus View detach recovery, NaN rect & intent guard
// ---------------------------------------------------------------------------
test('Zone F1: syncCardFullscreenLayout restores HUD & split class on detach and guards NaN rect; enterCardFocusView clears intent on throw; exitCardFullscreen handles null options', () => {
  const root = makeFakeElement('html');
  const card = makeFakeElement('div', { id: 'card-1', class: 'egd-canvas-card egd-card-fullscreen' });
  const cards = new Map([['card-1', card]]);
  const document = {
    documentElement: root,
    body: makeFakeElement('body'),
    activeElement: null,
    getElementById: id => cards.get(id) || null,
    querySelectorAll: () => [],
  };
  let hudRestored = 0;
  let cameraTargets = [];
  const state = {
    pan: { x: 0, y: 0 }, zoom: 1, surface: { initialBrowserFocus: false },
    cardFocusIntent: null,
    cardFullscreen: { cardId: 'card-1', rect: { left: 'NaNpx', top: '0px', width: '0px', height: '-10px' }, mode: 'focus', hudMode: 'hidden', previousHudHidden: false },
    setCanvasViewportTarget: cam => cameraTargets.push(cam),
  };

  const api = new Function(
    'document', 'state', 'ensureFocusStageAnimator', 'restoreHudAfterCardFullscreen',
    'syncViewportAgendaRail', 'safeViewportRect', 'parsePxNumber', 'SurfaceState', 'ZOOM_MAX',
    'applyCardRect', 'setActiveEntity', 'isCardFullscreen', 'enterCardFullscreen',
    [
      extractFn('focusStageAnimateExit'),
      extractFn('syncCardFullscreenLayout'),
      extractFn('exitCardFullscreen'),
      extractFn('enterCardFocusView'),
      'return { focusStageAnimateExit, syncCardFullscreenLayout, exitCardFullscreen, enterCardFocusView };',
    ].join('\n'),
  )(
    document, state,
    () => ({ animate: (from, to) => ({ from, to }) }),
    () => { hudRestored += 1; },
    () => {},
    () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    { fitSurfaceCamera: (w, s) => ({ pan: { x: w.x, y: w.y }, zoom: s.width / w.width }) },
    4,
    () => {}, () => {},
    c => state.cardFullscreen?.cardId === c?.id,
    () => { throw new Error('enter boom'); },
  );

  // Reframe with invalid rect (0 / NaN / negative) must NOT poison camera with Infinity/NaN
  api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(cameraTargets.length, 0, 'invalid rect must not call setCanvasViewportTarget with Infinity/NaN');

  // Card detaches mid-fullscreen -> clears state, split class, card class, and restores HUD
  root.classList.add('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
  card.isConnected = false;
  api.syncCardFullscreenLayout({ reframe: false });
  assert.equal(state.cardFullscreen, null);
  assert.equal(root.classList.contains('egd-card-focus-split'), false);
  assert.equal(card.classList.contains('egd-card-fullscreen'), false);
  assert.equal(hudRestored, 1, 'detached fullscreen card must restore HUD');

  // focusStageAnimateExit rejects NaN/<=0 target
  assert.equal(api.focusStageAnimateExit({ pan: { x: NaN, y: 0 }, zoom: 1 }), false);
  assert.equal(api.focusStageAnimateExit({ pan: { x: 0, y: 0 }, zoom: 0 }), false);

  // enterCardFocusView clears cardFocusIntent even if enterCardFullscreen throws
  card.isConnected = true;
  assert.throws(() => api.enterCardFocusView(card), /enter boom/);
  assert.equal(state.cardFocusIntent, null, 'cardFocusIntent must not stay stuck after throw');

  // exitCardFullscreen handles null options and clears class on detached card passed explicitly
  card.classList.add('egd-card-fullscreen');
  card.isConnected = false;
  cards.clear();
  state.cardFullscreen = { cardId: 'card-1', previousCamera: { pan: { x: 0, y: 0 }, zoom: 1 }, previousHudHidden: true };
  assert.equal(api.exitCardFullscreen(card, null), true);
  assert.equal(card.classList.contains('egd-card-fullscreen'), false);
});

// ---------------------------------------------------------------------------
// 5. Zone F2: Global shortcut deduplication/unload & closeCanvasCard races
// ---------------------------------------------------------------------------
test('Zone F2: MaximizeHud/EmergencyStop/DeskClose deduplicate & clean up on unload; closeCanvasCard deduplicates async _beforeClose and double close', async () => {
  const win = makeEventTargetWindow();
  const root = makeFakeElement('html');
  const document = { documentElement: root, activeElement: null, getElementById: () => null };
  const state = { cardFullscreen: null, activeEntityId: null, codexBridge: { hostControl: () => {} } };

  const installers = new Function(
    'window', 'document', 'state', 'el', 'MaximizeHud', 'HostActivityView',
    'servicesRef', 'boardNotice', 'openMaximizeHudPeek', 'exitCardFullscreen',
    'closeMaximizeHudPeek', 'openChatForAgentChip', 'isCardFocusView', 'enterCardFocusView',
    'applyMaximizeHudEvent', 'closeCanvasCard', 'toggleHUD',
    [
      extractFn('installMaximizeHudControls'),
      extractFn('installEmergencyStopShortcut'),
      extractFn('installDeskCloseShortcut'),
      'return { installMaximizeHudControls, installEmergencyStopShortcut, installDeskCloseShortcut };',
    ].join('\n'),
  )(
    win, document, state, makeEl(),
    { MAXIMIZE_HUD_PEEK_OPEN_DELAY_MS: 100, MAXIMIZE_HUD_PEEK_CLOSE_GRACE_MS: 100, peekClosesOnPointerLeave: () => false, pointerInsidePeekZone: () => false },
    { createEmergencyStopShortcut: () => ({ keydown: () => false }) },
    () => ({ appinfo: { OS: 'Darwin' } }),
    () => {}, () => {}, () => {}, () => {}, () => {}, () => false, () => {}, () => {}, () => true, () => {},
  );

  const hud = makeFakeElement('div', { id: 'egd-hud' });
  installers.installMaximizeHudControls(hud);
  const countAfterFirst = win.listeners.length;
  installers.installMaximizeHudControls(hud);
  assert.equal(win.listeners.length, countAfterFirst, 'repeated installMaximizeHudControls must not leak duplicate listeners');

  installers.installEmergencyStopShortcut();
  const countAfterEm1 = win.listeners.length;
  installers.installEmergencyStopShortcut();
  assert.equal(win.listeners.length, countAfterEm1, 'repeated installEmergencyStopShortcut must not leak duplicate listeners');

  installers.installDeskCloseShortcut();
  const countAfterClose1 = win.listeners.length;
  installers.installDeskCloseShortcut();
  assert.equal(win.listeners.length, countAfterClose1, 'repeated installDeskCloseShortcut must not leak duplicate listeners');

  win.fire('unload');
  assert.equal(win.listeners.length, 0, 'window unload must clean up all MaximizeHud/EmergencyStop/DeskClose listeners');

  // closeCanvasCard: concurrent async _beforeClose runs once; second close after closed is no-op; clears split even without exitFocusSplit
  let beforeCalls = 0;
  let cleanupCalls = 0;
  let resolveBefore;
  const splitState = { cardFullscreen: { cardId: 'main', split: { cardId: 'split-2' } }, activeEntityId: 'split-2' };
  const closeFn = new Function(
    'document', 'state', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard',
    'setActiveEntity', 'syncOntologyPresentationState', 'markAgendaDirty', 'boardNotice',
    'ErrorText', 'console', 'TAG',
    `${extractFn('closeCanvasCard')}\nreturn closeCanvasCard;`,
  )(
    document, splitState, () => false, () => {}, () => {},
    () => {}, () => {}, () => {}, () => {},
    { extractErrorText: e => e?.message || '' }, { warn() {} }, '[TEST]',
  );

  const card = makeFakeElement('div', { id: 'split-2', class: 'egd-canvas-card' });
  card._beforeClose = () => { beforeCalls += 1; return new Promise(r => { resolveBefore = r; }); };
  card._cleanup = () => { cleanupCalls += 1; };
  root.classList.add('egd-card-focus-split');

  const p1 = closeFn(card);
  const p2 = closeFn(card);
  assert.equal(p1, p2, 'concurrent closeCanvasCard must share in-flight _beforeClose promise');
  await Promise.resolve();
  assert.equal(beforeCalls, 1);
  resolveBefore(true);
  assert.equal(await p1, true);
  assert.equal(cleanupCalls, 1);
  assert.equal(splitState.cardFullscreen.split, null);
  assert.equal(root.classList.contains('egd-card-focus-split'), false);
  assert.equal(closeFn(card), false, 'closing an already-closed card must be a no-op');
  assert.equal(cleanupCalls, 1);
});

// ---------------------------------------------------------------------------
// 6. Zone F3: Memo Card observer unload, invalid timestamps, NaN coords, relink click-swallow
// ---------------------------------------------------------------------------
test('Zone F3: Memo observer cleans interval on unload; invalid timestamps do not crash; NaN coords sanitized; relink swallow aborts on blur', () => {
  const win = makeEventTargetWindow();
  const root = makeFakeElement('html');
  const layer = makeFakeElement('div', { id: 'egd-canvas-layer' });
  const document = {
    documentElement: root,
    activeElement: null,
    getElementById: id => (id === 'egd-canvas-layer' ? layer : null),
    querySelectorAll: () => [],
  };
  let moDisconnected = 0;
  class FakeMO {
    observe() {}
    disconnect() { moDisconnected += 1; }
  }
  const spawnedStyles = [];
  const memoApi = new Function(
    'window', 'document', 'MutationObserver', 'requestAnimationFrame', 'el', 'state',
    'MemoState', 'formatMessageTime', 'codexProfileAvatar', 'codexAgentProfile',
    'memoAnchorCandidates', 'memoCards', 'spawnDeskWindowShell', 'syncMemoCardFrame',
    'syncMemoCardPosition', 'syncMemoLinkUi', 'relinkMemoTo', 'memoAgentChoices',
    'openMemoAskInChat', 'updateMemoRecord', 'askMemoAgent', 'boardNotice', 'ErrorText',
    'cardSeq', 'cardZ', 'console', 'TAG',
    [
      'let memoAnchorObserver = null;',
      'let memoRelink = null;',
      extractFn('ensureMemoAnchorObserver'),
      extractFn('toggleMemoRelink'),
      extractFn('memoReplyRow'),
      extractFn('renderMemoCard'),
      extractFn('bindMemoTextHistory'),
      extractFn('bindMemoSaveFeedback'),
      extractFn('spawnMemoCard'),
      'return { ensureMemoAnchorObserver, toggleMemoRelink, memoReplyRow, renderMemoCard, spawnMemoCard };',
    ].join('\n'),
  )(
    win, document, FakeMO, fn => win.requestAnimationFrame(fn), makeEl(),
    { codex: {} },
    {
      MEMO_LIMITS: { text: 1000, reply: 500, question: 200 },
      memoAuthorName: () => 'Agent',
      pendingMemoAsks: m => m.asks || [],
      memoWaitLabel: () => '1분째',
      nextMemoSeq: () => 1,
      createMemoRecord: () => ({ id: 'm1', seq: 1, text: '', replies: [], asks: [], anchor: { kind: 'free' }, expanded: false, resolved: false }),
      memoFrame: () => ({ width: NaN, height: -5 }),
      memoPosition: () => ({ x: NaN, y: Infinity }),
    },
    () => '', () => makeFakeElement('span'), () => null,
    () => [], () => [],
    opts => {
      spawnedStyles.push(opts.style);
      const r = makeFakeElement('div', { id: opts.id, class: 'egd-memo-card', style: opts.style });
      const shell = {
        root: r, resizeHits: [],
        slots: { identity: makeFakeElement('div'), toolbar: makeFakeElement('div'), actions: makeFakeElement('div'), content: makeFakeElement('div'), header: makeFakeElement('div') },
        registerCleanup() {},
      };
      r._deskWindowShell = shell;
      return shell;
    },
    () => {}, () => {}, () => {}, () => {}, () => [],
    () => {}, () => {}, async () => false, () => {}, { extractErrorText: e => String(e) },
    1, 1, { warn() {} }, '[TEST]',
  );

  // ensureMemoAnchorObserver cleans up interval & observer on unload
  memoApi.ensureMemoAnchorObserver();
  assert.equal(win.intervals.size, 1);
  win.fire('unload');
  assert.equal(win.intervals.size, 0, 'unload must clear memo elapsed interval');
  assert.equal(moDisconnected, 1, 'unload must disconnect memoAnchorObserver');

  // Invalid timestamps in memoReplyRow and renderMemoCard never throw RangeError
  assert.doesNotThrow(() => {
    memoApi.memoReplyRow({ id: 'r1', author: { kind: 'user' }, text: 'hi', createdAt: 'not-a-date' }, { revision: 1 });
    memoApi.memoReplyRow({ id: 'r2', author: { kind: 'user' }, text: 'hi', createdAt: 1e20 }, { revision: 1 });
  });
  const card = makeFakeElement('div', { class: 'egd-memo-card' });
  card.appendChild(makeFakeElement('div', { class: 'egd-memo-ask-status' }));
  card._deskWindowShell = { slots: {} };
  card._memoRecord = { id: 'm1', seq: 1, text: '', replies: [], asks: [{ askId: 'a1', agentId: 'ag1', askedAt: Infinity }] };
  assert.doesNotThrow(() => memoApi.renderMemoCard(card));

  // spawnMemoCard(null) + NaN position/frame never writes NaNpx
  const spawned = memoApi.spawnMemoCard(null);
  assert.ok(spawned);
  assert.equal(spawnedStyles[0].left, '0px');
  assert.equal(spawnedStyles[0].top, '0px');
  assert.equal(spawnedStyles[0].width, '240px');
  assert.equal(spawnedStyles[0].height, '160px');

  // toggleMemoRelink: click swallow aborts on blur even if mouseup never arrives
  const relinkRoot = makeFakeElement('div', { id: 'm-relink' });
  memoApi.toggleMemoRelink(relinkRoot);
  win.fire('mousedown', { button: 0, target: makeFakeElement('div') });
  const clicksBeforeBlur = win.listeners.filter(l => l.type === 'click').length;
  assert.equal(clicksBeforeBlur, 1);
  win.fire('blur');
  assert.equal(win.listeners.filter(l => l.type === 'click').length, 0, 'blur must abort relink click-swallow listener');
});

// ---------------------------------------------------------------------------
// 7. Zone F4: Settings Profile Transfer races, Account Menu Keydown, runAccountAction
// ---------------------------------------------------------------------------
test('Zone F4: ProfileTransfer blocks stale/cross-account picker read/write & aborted scopes; AccountMenu cleans unload; runAccountAction does not wedge on error', async () => {
  const ProfileTransfer = await import('../overlay/resources/EGDeskProfileTransfer.sys.mjs');
  let readResolve;
  let saveResolve;
  let beginWriteCalls = [];
  let pickerOpens = 0;
  let disposedScopes = 0;
  let visibleState = { enabled: true, key: 'acct-A', target: { profileId: 'p1', revision: 1 }, label: 'A', source: 'saved' };
  let scopeAborted = false;
  let accountKey = 'A';
  const card = makeFakeElement('div', { id: 'settings-1' });
  const noteNode = makeFakeElement('div', { data: { testid: 'transfer-export-target' } });
  const viewRoot = makeFakeElement('div');
  viewRoot.appendChild(noteNode);
  let lastViewActions = null;

  const currentBridge = {
    profileRequest: async () => ({
      profileId: 'p1', revision: 1, format: 'md', hash: 'a'.repeat(64),
      mediaType: 'text/markdown; charset=utf-8', filename: 'agent.md', text: '# Agent', omitted: [],
    }),
    createProfileTransferScope: () => {
      const ac = new AbortController();
      if (scopeAborted) ac.abort();
      return { signal: ac.signal, current: () => !ac.signal.aborted, dispose: () => { disposedScopes += 1; ac.abort(); } };
    },
  };

  const createTransfer = new Function(
    'document', 'nativeTextFilePickers', 'ProfileTransfer', 'ProfileTransferView', 'settingsProfileAccountKey',
    `${extractFn('createSettingsProfileTransfer')}\nreturn createSettingsProfileTransfer;`,
  )(
    {},
    () => ({
      readText: () => { pickerOpens += 1; return new Promise(r => { readResolve = r; }); },
      saveText: opts => {
        pickerOpens += 1;
        return new Promise(r => {
          saveResolve = () => {
            const allowed = opts.beginWrite();
            beginWriteCalls.push(allowed);
            r(allowed ? { saved: true } : { cancelled: true });
          };
        });
      },
    }),
    ProfileTransfer,
    { createEGDeskProfileTransferView: () => ({ element: viewRoot, update: ({ actions }) => { lastViewActions = actions; }, dispose() {} }) },
    () => accountKey,
  );

  // Already-aborted scope is disposed immediately without leaking
  scopeAborted = true;
  const tAborted = createTransfer({ card, bridge: () => currentBridge, readView: () => visibleState, refreshCatalog: () => {} });
  tAborted.sync();
  assert.equal(disposedScopes, 1, 'already-aborted scope must be disposed immediately');
  tAborted.dispose();

  // Cross-account switch during saveText picker MUST deny beginWrite()!
  scopeAborted = false;
  const t = createTransfer({ card, bridge: () => currentBridge, readView: () => visibleState, refreshCatalog: () => Promise.reject(new Error('ignore')) });
  t.sync();
  assert.equal(noteNode.dataset.profileId, 'p1');
  assert.ok(lastViewActions);
  const expPromise = lastViewActions.exportProfile({ profileId: 'p1', revision: 1, format: 'md' });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.equal(pickerOpens, 1);
  // Account switches to B and syncs to a NEW valid binding while Save dialog is still open
  accountKey = 'B';
  visibleState = { enabled: true, key: 'acct-B', target: { profileId: 'p2', revision: 2 }, label: 'B', source: 'saved' };
  t.sync();
  saveResolve();
  await expPromise;
  assert.deepEqual(beginWriteCalls, [false], 'old export must NEVER write after account switched to a new active binding');

  // Disabling clears stale transfer-export-target dataset attributes
  visibleState = { enabled: false, key: 'none', target: null, label: '', source: '' };
  t.sync();
  assert.equal(noteNode.dataset.profileId, undefined);
  t.dispose();

  // handleAccountMenuKeydown: unregisters on unload and ignores defaultPrevented / detached menu
  const win = makeEventTargetWindow();
  const AccountMenuFocus = await import('../overlay/resources/EGDeskFocusNavigation.sys.mjs');
  const handleSnippet = extractBetween('  function handleAccountMenuKeydown(ev) {', '  // 계정: the real ChatGPT sign-in');
  const handleKey = new Function('window', 'document', 'AccountMenuFocus', `${handleSnippet}\nreturn handleAccountMenuKeydown;`)(
    win, { activeElement: null }, AccountMenuFocus,
  );
  assert.equal(win.listeners.filter(l => l.type === 'keydown').length, 1);
  const detachedMenu = makeFakeElement('details', { class: 'egd-settings-account-menu' });
  detachedMenu.isConnected = false;
  assert.equal(handleKey({ key: 'ArrowDown', target: detachedMenu, preventDefault() {} }), false);
  win.fire('unload');
  assert.equal(win.listeners.filter(l => l.type === 'keydown').length, 0, 'unload must remove handleAccountMenuKeydown');

  // runAccountAction: rejected signOut must NOT permanently wedge accountAction.phase === 'running'
  const runAccountSnippet = extractBetween('    let accountAction = null;\n    const runAccountAction = async (action) => {', '    const refreshChatGptAccount = async () => {');
  let renders = 0;
  let shouldReject = true;
  const settingsCard = makeFakeElement('div', { id: 'set-1' });
  const runAcc = new Function(
    'card', 'bridge', 'state', 'AccountSettingsView', 'renderAccountTab',
    `${runAccountSnippet}\nreturn { runAccountAction, getState: () => accountAction };`,
  )(
    settingsCard,
    () => ({
      signOut: async () => { if (shouldReject) throw new Error('network down'); },
      startLogin: async () => {},
      refreshAuthStatus: async () => {},
    }),
    { codex: { authStatus: { isLoggedIn: true }, error: null } },
    { accountActionOutcome: (_a, _s, extra) => ({ phase: extra?.error ? 'error' : 'signedOut', text: extra?.error || 'ok' }) },
    () => { renders += 1; },
  );
  await runAcc.runAccountAction('signOut');
  assert.equal(runAcc.getState().phase, 'error', 'rejected signOut must transition to error instead of wedging running');
  shouldReject = false;
  await runAcc.runAccountAction('signOut');
  assert.equal(runAcc.getState().phase, 'signedOut', 'retry succeeds after error');
  // Post-detach does not render into closed Settings card
  const rendersBeforeDetach = renders;
  settingsCard.isConnected = false;
  await runAcc.runAccountAction('signOut');
  assert.equal(renders, rendersBeforeDetach + 1, 'only pre-await render runs; post-await skips detached card');
});

// ---------------------------------------------------------------------------
// 8. Zone G1: Popup Capture fail-closed/unload, Presentation Cache dispose, Fit & Outline Drag NaN guards
// ---------------------------------------------------------------------------
test('Zone G1: installPopupCapture catches throws & restores BDW on unload; PresentationCache clears flight on dispose; fit & outline drag block NaN', async () => {
  const win = makeEventTargetWindow();
  const prevBdw = { marker: 'original' };
  win.browserDOMWindow = prevBdw;
  let spawnMode = 'throw';
  const popupApi = new Function(
    'window', 'document', 'ChromeUtils', 'applyPopupRestrictionPlan', 'spawnBrowserPopup', 'console', 'TAG',
    `${extractFn('installPopupCapture')}\nreturn installPopupCapture;`,
  )(
    win, { querySelectorAll: () => [] }, { generateQI: () => () => {} }, () => {},
    () => {
      if (spawnMode === 'throw') throw new Error('popup boom');
      return { isConnected: false, _xulBrowser: { browsingContext: { leaked: true } } };
    },
    { warn() {}, error() {} }, '[TEST]',
  );
  popupApi();
  assert.notEqual(win.browserDOMWindow, prevBdw);
  // Throwing spawnBrowserPopup or hostile getter aParams fails closed (null) instead of throwing to Gecko
  assert.equal(win.browserDOMWindow.openURI({}, null, 0, 0, null, null), null);
  assert.equal(win.browserDOMWindow.createContentWindowInFrame({}, { get openWindowInfo() { throw new Error('hostile'); } }, 0, 0, ''), null);
  spawnMode = 'detached';
  assert.equal(win.browserDOMWindow.createContentWindow({}, null, 0, 0, null, null), null, 'detached popup card must return null');
  win.fire('unload');
  assert.equal(win.browserDOMWindow, prevBdw, 'unload restores previous browserDOMWindow');

  // createBrowserPresentationCache: dispose() clears flight & pending; font() short-circuits without touching detached browser
  const card = { isConnected: true };
  let gbcrCalls = 0;
  const browser = {
    isConnected: true, fullZoom: 1,
    browsingContext: { currentWindowGlobal: {} },
    getBoundingClientRect: () => { gbcrCalls += 1; return { width: 800 }; },
  };
  const cacheFactory = new Function(
    'window',
    `${extractFn('browserPresentationFont')}\n${extractFn('createBrowserPresentationCache')}\nreturn createBrowserPresentationCache;`,
  )(win);
  const cache = cacheFactory({
    card, browser, changed() {},
    query: () => new Promise(() => {}), // never resolves (simulates destroyed actor)
    setTimer: (fn, ms) => win.setTimeout(fn, ms),
    clearTimer: id => win.clearTimeout(id),
  });
  cache.ensure();
  for (const [, t] of [...win.timers]) { win.timers.clear(); t.fn(); }
  assert.equal(cache.diagnostics().pending, true);
  cache.dispose();
  assert.equal(cache.diagnostics().pending, false, 'dispose must clear in-flight pending state');
  assert.equal(cache.font(), null);
  assert.equal(gbcrCalls, 0, 'font() must not call getBoundingClientRect() when disposed/uncached');

  // browserPresentationFit guards logicalWidth<=0 / NaN while preserving valid height=0
  const fit = new Function(`${extractFn('browserPresentationFit')}\nreturn browserPresentationFit;`)();
  assert.deepEqual(fit({ width: 1000, height: 500, logicalWidth: 0, logicalHeight: 500 }), { scale: 0, left: 0 });
  assert.deepEqual(fit({ width: NaN, height: 500, logicalWidth: 1440, logicalHeight: 500 }), { scale: 0, left: 0 });
  assert.deepEqual(fit({ width: 1440, height: 0, logicalWidth: 1440, logicalHeight: 573 }), { scale: 0, left: 720 });

  // installSemanticOutlineDrag rejects NaN pan without poisoning card.style.left/top
  const dragState = { zoom: 1, pan: { x: NaN, y: 0 }, panModifier: false };
  const dragCard = makeFakeElement('div', { id: 'c1', style: { left: '100px', top: '200px' } });
  const dragProxy = makeFakeElement('button');
  const outlineDrag = new Function(
    'window', 'state', 'isCardFullscreen', 'focusCanvasCard', 'markAgendaDirty', 'parsePxNumber',
    `${extractFn('installSemanticOutlineDrag')}\nreturn installSemanticOutlineDrag;`,
  )(
    win, dragState, () => false, () => {}, () => {},
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
  );
  const disposeDrag = outlineDrag({ card: dragCard, proxy: dragProxy, level: 'outline' }, { focusProjection() {}, request() {} });
  dragProxy.dispatch('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 50 });
  win.fire('pointermove', { pointerId: 1, buttons: 1, clientX: 100, clientY: 100 });
  assert.equal(dragCard.style.left, '100px', 'NaN pan must not poison card.style.left');
  disposeDrag();
});

// ---------------------------------------------------------------------------
// 9. Zone G2: Semantic Zoom dispose/NaN guards & Canvas Pan/Zoom camera poisoning + unload cleanup
// ---------------------------------------------------------------------------
test('Zone G2: installSemanticZoom disposes cleanly & guards NaN camera; installCanvasPanZoom prevents NaN/<=0 camera poisoning & infinite rAF loop & cleans observers on unload', () => {
  const win = makeEventTargetWindow();
  const root = makeFakeElement('html');
  const viewport = makeFakeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeFakeElement('div', { id: 'egd-canvas-layer' });
  const card = makeFakeElement('div', { id: 'c-sem', class: 'egd-canvas-card', style: { left: '10px', top: '20px', width: '400px', height: '300px' } });
  layer.appendChild(card);
  const document = {
    documentElement: root,
    activeElement: null,
    getElementById: id => (id === 'c-sem' ? card : null),
    querySelectorAll: () => [],
  };
  let moCreated = 0, moDisconnected = 0;
  class TrackingMO {
    constructor(fn) { moCreated += 1; this.fn = fn; }
    observe() {}
    disconnect() { moDisconnected += 1; }
  }
  const semState = { pan: { x: 0, y: 0 }, zoom: 0, zoomTarget: NaN, panTarget: { x: 0, y: 0 }, surface: {}, agenda: {} };
  const installSem = new Function(
    'window', 'document', 'MutationObserver', 'Node', 'state', 'el', 'deskIcon',
    'parsePxNumber', 'SurfaceState', 'ZOOM_MIN', 'ZOOM_MAX', 'safeViewportRect',
    'isCardFullscreen', 'focusCanvasCard', 'fitCodexChatCardToReadableViewport',
    'visibleChatZoomRect', 'CHAT_ZOOM_GAP', 'installSemanticOutlineDrag', 'browserPresentationMayNeedMetrics',
    'browserDisplayHost',
    `${extractFn('installSemanticZoom')}\nreturn installSemanticZoom;`,
  )(
    win, document, TrackingMO, { ELEMENT_NODE: 1 }, semState, makeEl(), () => makeFakeElement('span'),
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    { surfaceSemanticLevel: () => 'outline', surfaceSemanticAccessibleLabel: () => 'card', surfaceProximityClusters: () => [], fitSurfaceCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }) },
    0.01, 4, () => ({ left: 0, top: 0, width: 1200, height: 700, right: 1200, bottom: 700 }),
    () => false, () => {}, () => false, () => null, 8, () => () => {}, () => false, () => '',
  );

  const sem = installSem(viewport, layer);
  assert.equal(typeof sem.dispose, 'function', 'installSemanticZoom must expose dispose()');
  // zoom === 0 must NOT poison proxy transform with scale(Infinity)
  semState.renderSemanticProjections();
  const proxy = card.querySelector('.egd-semantic-proxy');
  assert.equal(proxy.style.transform, undefined, 'zoom <= 0 must not place proxy with scale(Infinity)');
  sem.dispose();
  assert.equal(moDisconnected, moCreated, 'dispose must disconnect every semantic-zoom MutationObserver');
  assert.equal(semState.renderSemanticProjections, undefined);

  // installCanvasPanZoom: camera poisoning, infinite NaN rAF spin, detached syncReturnButton/scheduleEdgeDots, unload cleanup
  const pzWin = makeEventTargetWindow();
  const pzState = { pan: { x: NaN, y: Infinity }, zoom: -2, panTarget: { x: 0, y: 0 }, zoomTarget: 1, surface: {}, agenda: {} };
  const pzLayer = makeFakeElement('div', { id: 'egd-canvas-layer' });
  const pzViewport = makeFakeElement('div', { id: 'egd-canvas-viewport' });
  const pzRoot = makeFakeElement('html');
  const pzDoc = { documentElement: pzRoot, activeElement: null, getElementById: () => null, querySelectorAll: () => [] };
  let pzMoCreated = 0, pzMoDisconnected = 0;
  class PzMO {
    constructor(fn) { pzMoCreated += 1; this.fn = fn; }
    observe() {}
    disconnect() { pzMoDisconnected += 1; }
  }
  const pzSrc = extractBetween('  function installCanvasPanZoom(viewport, layer) {', '    installSelectionHum();');
  const pzZoomSrc = extractBetween('    const zoomCanvasByFactor = (factor, cx, cy) => {', '    const zoomAtSafeCenter = factor => {');
  const pzHarness = new Function(
    'window', 'document', 'MutationObserver', 'WheelEvent', 'state', 'el', 'deskIcon',
    'ViewportExtras', 'SurfaceState', 'CanvasLayout', 'SurfaceKeys', 'ZOOM_MIN', 'ZOOM_MAX',
    'PAN_SMOOTHING', 'ZOOM_SMOOTHING', 'WHEEL_PAN_SPEED', 'WHEEL_ZOOM_SPEED',
    'prefersReducedMotion', 'syncCardFullscreenLayout', 'refreshDeskMinimap',
    'scheduleViewportBoardSync', 'safeViewportRect', 'persistentEntityGeometry',
    'minimapEntityTitle', 'windowAttentionSets', 'markAgendaDirty', 'exitCardFullscreen',
    'enterLocalDesk', 'viewport', 'layer',
    [
      pzSrc.replace('  function installCanvasPanZoom(viewport, layer) {', ''),
      pzZoomSrc,
      'return { apply, animateToTargets, setCanvasViewportTarget, panCanvasByWheel, zoomCanvasByFactor, zoomCanvasByWheel, syncReturnButton, scheduleEdgeDots, renderEdgeDots, zoomReturnButton, edgeDotsHost };',
    ].join('\n'),
  )(
    pzWin, pzDoc, PzMO, { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 }, pzState, makeEl(), () => makeFakeElement('span'),
    {
      snapToggleView: () => ({ label: '맞춤', pressed: 'true', title: '맞춤' }),
      createReturnView: () => ({ available: () => false, rememberIfMoved: () => false, take: () => null }),
      returnButtonView: () => ({ disabled: true, title: 'back' }),
      edgeDotsVisible: () => true,
      edgeDotModel: () => [{ key: 'k1', id: 'c1', side: 'right', type: 'card', text: '1', label: 'c1', x: NaN, y: 10 }],
      edgeDotsAvoidCards: dots => dots,
      edgeDotsBesideDock: dots => dots,
      EDGE_DOT_TARGET_LIMIT: 10,
    },
    { boardRegionLabelScale: () => ({ far: false, scale: 1 }), cameraMoveImmediate: () => false },
    { edgeIndicators: () => [] },
    { windowPriorityRank: () => 2 },
    0.01, 4, 0.24, 0.22, 1, 0.002,
    () => false, () => {}, () => {}, () => {},
    () => ({ left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 }),
    () => ({ x: 0, y: 0, width: 100, height: 100 }), () => 'card', () => ({}), () => {}, () => {}, () => {},
    pzViewport, pzLayer,
  );

  // Initial invalid state was sanitized
  assert.deepEqual(pzState.pan, { x: 0, y: 0 });
  assert.equal(pzState.zoom, 1);

  // setCanvasViewportTarget rejects zoom <= 0 (does not catapult to ZOOM_MIN)
  pzHarness.setCanvasViewportTarget({ pan: { x: 10, y: 20 }, zoom: 0 });
  assert.equal(pzState.zoomTarget, 1, 'zoom <= 0 must be rejected');

  // panCanvasByWheel & zoomCanvasByWheel/Factor reject NaN / <=0
  pzHarness.panCanvasByWheel({ deltaX: NaN, deltaY: Infinity, deltaMode: 0 });
  assert.equal(Number.isFinite(pzState.panTarget.x), true);
  assert.equal(Number.isFinite(pzState.panTarget.y), true);
  pzHarness.zoomCanvasByFactor(0, 100, 100);
  pzHarness.zoomCanvasByFactor(-2, 100, 100);
  pzHarness.zoomCanvasByWheel({ deltaY: NaN, deltaMode: 0, clientX: 100, clientY: 100 });
  assert.equal(pzState.zoomTarget, 1);

  // Poisoning state directly and running animateToTargets must recover cleanly (NO infinite NaN rAF spin!)
  pzState.panTarget = { x: NaN, y: Infinity };
  pzState.zoomTarget = NaN;
  pzWin.rafs.clear();
  pzHarness.animateToTargets();
  for (let i = 0; i < 5 && pzWin.rafs.size > 0; i++) pzWin.flushRaf();
  assert.equal(pzWin.rafs.size, 0, 'animateToTargets must settle cleanly instead of spinning infinite NaN rAFs');
  assert.equal(Number.isFinite(pzState.pan.x), true);
  assert.equal(Number.isFinite(pzState.zoom) && pzState.zoom > 0, true);

  // Detached zoomReturnButton & detached edgeDotsHost are safe no-ops
  pzHarness.zoomReturnButton.isConnected = false;
  pzHarness.zoomReturnButton.disabled = false;
  pzHarness.syncReturnButton();
  assert.equal(pzHarness.zoomReturnButton.disabled, false, 'detached zoomReturnButton must not be mutated');

  // NaN dot coordinate skipped; detached layer prevents scheduling rAF
  pzHarness.renderEdgeDots();
  assert.equal(pzHarness.edgeDotsHost.children.length, 0, 'NaN dot coordinates must be skipped');
  pzLayer.isConnected = false;
  pzWin.rafs.clear();
  pzHarness.scheduleEdgeDots();
  assert.equal(pzWin.rafs.size, 0, 'detached layer must not schedule edge-dot rAF');

  // Window unload disconnects both MutationObservers and removes all window listeners
  assert.equal(pzMoCreated, 2);
  pzWin.fire('unload');
  assert.equal(pzMoDisconnected, 2, 'unload must disconnect both edge-dot MutationObservers');
  assert.equal(pzWin.listeners.length, 0, 'unload must remove all pan/zoom window listeners');
});
