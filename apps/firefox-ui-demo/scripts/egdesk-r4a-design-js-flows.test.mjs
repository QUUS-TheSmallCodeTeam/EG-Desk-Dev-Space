// Video-audit JS/MJS visual & interaction-flow regression suite (7 fixes).
// Run: node --test apps/firefox-ui-demo/scripts/egdesk-r4a-design-js-flows.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { createSideDock } from '../overlay/resources/EGDeskSideDock.sys.mjs';
import { createVisualBriefHost, VISUAL_BRIEF_TAB_ID } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import {
  ENTITY_FRAME_SAFE_LEFT_INSET,
  clampEntityFrameBoundsToSafeLeft,
  createEntityFrameStore,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  buildOntologyVisualGraphModel,
  ONTOLOGY_GRAPH_LAYOUT_METRICS,
} from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { LOCAL_QUOTA_SETTINGS_COPY } from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import {
  createEGDeskCodeEditor,
  shouldSoftWrapLanguage,
} from '../overlay/resources/EGDeskCodeEditor.sys.mjs';

if (typeof globalThis.JSWindowActorChild !== 'function') {
  globalThis.JSWindowActorChild = class JSWindowActorChild {};
}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS_PATH = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const SURFACE_JS = fs.readFileSync(SURFACE_JS_PATH, 'utf8');

function extractFunctionSource(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `expected to find "${signature}" in eg-desk-surface.uc.js`);
  const arrowIdx = source.indexOf('=>', start);
  const bodyStartSearch = (arrowIdx >= 0 && arrowIdx < start + signature.length + 4) ? arrowIdx + 2 : start + signature.length;
  const braceStart = source.indexOf('{', bodyStartSearch);
  assert.ok(braceStart >= 0);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) { escaped = true; continue; }
    if (inSingle) { if (ch === "'") inSingle = false; continue; }
    if (inDouble) { if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '`') inTemplate = false; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function for ${signature}`);
}

class MockClassList {
  constructor(el) {
    this._el = el;
    this._set = new Set();
  }
  _sync() {
    this._el._className = [...this._set].join(' ');
  }
  setFromString(val) {
    this._set = new Set(String(val || '').trim().split(/\s+/).filter(Boolean));
    this._sync();
  }
  add(...tokens) {
    for (const t of tokens) if (t) this._set.add(t);
    this._sync();
  }
  remove(...tokens) {
    for (const t of tokens) this._set.delete(t);
    this._sync();
  }
  toggle(token, force) {
    const want = force === undefined ? !this._set.has(token) : Boolean(force);
    if (want) this._set.add(token);
    else this._set.delete(token);
    this._sync();
    return want;
  }
  contains(token) { return this._set.has(token); }
}

class MockElement {
  constructor(tag, doc, ns = null) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.localName = String(tag || 'div').toLowerCase();
    this.namespaceURI = ns;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    };
    this._className = '';
    this.classList = new MockClassList(this);
    this.listeners = new Map();
    this.hidden = false;
    this._text = '';
    this.id = '';
    this._rect = null;
  }
  get className() { return this._className; }
  set className(val) { this.classList.setFromString(val); }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(val) {
    this._text = String(val ?? '');
    for (const c of this.children) c.parentNode = null;
    this.children = [];
  }
  setAttribute(name, val) {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name === 'hidden') this.hidden = true;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name) {
    if (name === 'class') return this._className || null;
    if (name === 'id') return this.id || null;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[camel];
    }
  }
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n); }
  insertBefore(node, ref) {
    if (!node) return node;
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.children.indexOf(ref);
    node.parentNode = this;
    if (idx < 0) this.children.push(node);
    else this.children.splice(idx, 0, node);
    return node;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n);
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(ev) {
    const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    if (event.bubbles && this.parentNode) this.parentNode.dispatchEvent(event);
    return true;
  }
  matches(selector) {
    for (const part of String(selector).split(',').map(s => s.trim()).filter(Boolean)) {
      if (this._matchesSimple(part)) return true;
    }
    return false;
  }
  _matchesSimple(sel) {
    let rest = sel;
    const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
    if (tagMatch) {
      if (this.localName !== tagMatch[1].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length) {
      if (rest[0] === '#') {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || this.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !this.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/.exec(rest);
        if (!m) return false;
        const val = this.getAttribute(m[1]);
        if (m[2] === undefined ? val === null : val !== m[2]) return false;
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() {
    if (this._rect) return { ...this._rect };
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  focus() { this.ownerDocument.activeElement = this; }
}

function createMockDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    activeElement: null,
    createElement(tag) { return new MockElement(tag, doc, null); },
    createElementNS(ns, tag) { return new MockElement(tag, doc, ns); },
    createTextNode(text) {
      const n = new MockElement('#text', doc, null);
      n._text = String(text ?? '');
      return n;
    },
    getElementById(id) { return doc.documentElement.querySelector(`#${id}`); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(docListeners.get(type) || [])]) fn(event);
    },
  };
  doc.documentElement = new MockElement('html', doc);
  doc.body = new MockElement('body', doc);
  doc.documentElement.appendChild(doc.body);
  const win = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
    requestAnimationFrame(fn) { fn(); return 1; },
    cancelAnimationFrame() {},
  };
  doc.defaultView = win;
  return { doc, win };
}

// ============================================================================
// Fix 1: Live Rubber-Band Port Drag Line Visible Mid-Drag
// ============================================================================
test('Fix 1: spatial brief port drag rubber-band SVG path sets explicit visible stroke attributes and styles', () => {
  const { doc } = createMockDom();
  const worldLayer = doc.createElement('div');
  doc.body.appendChild(worldLayer);

  const targetCard = doc.createElement('div');
  targetCard.id = 'card-file-deploy';
  targetCard.className = 'egd-canvas-card egd-file-card';
  targetCard._rect = { left: 720, top: 180, right: 980, bottom: 420, width: 260, height: 240 };
  doc.body.appendChild(targetCard);

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer: worldLayer,
    clientToWorld: (x, y) => ({ x, y }),
    listOpenCanvasCards: () => [{
      id: 'card-file-deploy',
      kind: 'file',
      title: 'deploy-notes.md',
      domEl: targetCard,
      geometry: { x: 720, y: 180, width: 260, height: 240 },
    }],
  });

  ctrl.expand({
    id: 'brief-rubber-test',
    title: '고무줄 포트 연결',
    blocks: [{ id: 'b-1', type: 'hero', headline: '배포 계획', lead: '포트 드래그 검증' }],
  }, { originX: 100, originY: 100 });

  const portEl = worldLayer.querySelector('.egd-brief-spatial-port');
  assert.ok(portEl, 'spatial port dot rendered');
  portEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 360, clientY: 180 });
  doc.dispatch('pointermove', { clientX: 600, clientY: 220 });

  const rubberEl = worldLayer.querySelector('.egd-brief-spatial-rubber-edge');
  assert.ok(rubberEl, 'rubber-band SVG path mounted mid-drag');
  assert.equal(rubberEl.getAttribute('stroke'), 'var(--egd-primary, #49634F)');
  assert.equal(rubberEl.getAttribute('stroke-width'), '2.25');
  assert.equal(rubberEl.getAttribute('stroke-dasharray'), '6 5');
  assert.equal(rubberEl.getAttribute('stroke-linecap'), 'round');
  assert.equal(rubberEl.getAttribute('fill'), 'none');
  assert.equal(rubberEl.getAttribute('pointer-events'), 'none');
  assert.equal(rubberEl.style.stroke, 'var(--egd-primary, #49634F)');
  assert.equal(rubberEl.style.strokeWidth || '', '', 'no inline strokeWidth so prefers-contrast CSS 2.5px wins');
  assert.equal(rubberEl.style.strokeDasharray, '6 5');
  assert.equal(rubberEl.style.strokeLinecap, 'round');
  assert.equal(rubberEl.style.fill, 'none');
  assert.equal(rubberEl.style.pointerEvents, 'none');
  assert.ok(rubberEl.getAttribute('d').startsWith('M '), 'live Bezier d populated mid-drag');

  doc.dispatch('pointerup', { clientX: 800, clientY: 260 });
  assert.equal(worldLayer.querySelector('.egd-brief-spatial-rubber-edge'), null, 'rubber-band removed on drop');
  ctrl.dispose();
});

// ============================================================================
// Fix 2: Dark Mode Live-Switch Repaints Existing about:blank Browser Cards
// ============================================================================
test('Fix 2: live Light <-> Dark switch repaints both in-process and remote about:blank Browser cards without touching real pages', async () => {
  // 2a. Child actor handler paints only empty about:blank and rejects real pages / unsafe values
  const actor = new EGDeskBrowserAgentRuntimeChild();
  const blankDoc = {
    URL: 'about:blank',
    documentElement: { style: {} },
    body: { childNodes: [], style: {} },
  };
  Object.defineProperty(actor, 'document', { value: blankDoc, configurable: true });
  const applied = await actor.receiveMessage({
    name: 'syncBlankTheme',
    data: { background: '#363934', colorScheme: 'dark' },
  });
  assert.equal(applied, true);
  assert.equal(blankDoc.documentElement.style.backgroundColor, '#363934');
  assert.equal(blankDoc.documentElement.style.colorScheme, 'dark');
  assert.equal(blankDoc.body.style.backgroundColor, '#363934');

  // Non-empty about:blank or real URL must be left untouched
  const realPageDoc = {
    URL: 'https://example.com',
    documentElement: { style: { backgroundColor: 'white' } },
    body: { childNodes: [], style: { backgroundColor: 'white' } },
  };
  Object.defineProperty(actor, 'document', { value: realPageDoc, configurable: true });
  assert.equal(await actor.receiveMessage({ name: 'syncBlankTheme', data: { background: '#363934', colorScheme: 'dark' } }), false);
  assert.equal(realPageDoc.documentElement.style.backgroundColor, 'white');

  // 2b. Surface wiring checks: pinned #fff default kept for external sites while about:blank cards sync dynamically
  assert.ok(SURFACE_JS.includes("xulBrowser.style.cssText = 'width:100%; height:100%; background:#fff; display:block;';"), 'xulBrowser preserves pinned #fff default for external sites');
  assert.ok(SURFACE_JS.includes("xulBrowser.style.background = isBlank ? bg : '#fff';"), 'syncBlankBrowserCardTheme repaints only about:blank xulBrowser background');
  assert.ok(SURFACE_JS.includes('syncBlankBrowserCardTheme(card)'));
  assert.ok(SURFACE_JS.includes('syncAllBlankBrowserCardsTheme()'));

  // 2c. Execute actual surface functions against Light -> Dark -> Light live toggle
  const fnSrc = [
    extractFunctionSource(SURFACE_JS, 'function isDeskDarkThemeActive()'),
    extractFunctionSource(SURFACE_JS, 'function resolveBlankBrowserSurfaceBg(isDark)'),
    extractFunctionSource(SURFACE_JS, 'function isBlankBrowserCard(card)'),
    extractFunctionSource(SURFACE_JS, 'function isStartPageBrowserCard(card)'),
    extractFunctionSource(SURFACE_JS, 'function resolveBrowserSnapshotBackground(card)'),
    extractFunctionSource(SURFACE_JS, 'function resolveBlankThemeKey()'),
    extractFunctionSource(SURFACE_JS, 'function syncBlankBrowserCardTheme(card, { invalidateLandmark = true } = {})'),
    extractFunctionSource(SURFACE_JS, 'function syncAllBlankBrowserCardsTheme(options = null)'),
  ].join('\n');

  const { doc, win } = createMockDom();
  let computedSurfaceToken = '#FFFEFA';
  win.getComputedStyle = () => ({
    getPropertyValue: (name) => (name === '--egd-surface-elevated' ? computedSurfaceToken : ''),
  });
  win.matchMedia = () => ({ matches: false });

  // Card 1: in-process about:blank
  const cardInProc = doc.createElement('div');
  cardInProc.className = 'egd-canvas-card egd-browser-card';
  cardInProc._browserState = { uri: 'about:blank' };
  cardInProc._wrap = { style: {} };
  const inProcDoc = { URL: 'about:blank', documentElement: { style: {} }, body: { childNodes: [], style: {} } };
  cardInProc._xulBrowser = { style: {}, currentURI: { spec: 'about:blank' }, contentDocument: inProcDoc };
  doc.body.appendChild(cardInProc);

  // Card 2: remote about:blank
  const remoteMessages = [];
  const cardRemote = doc.createElement('div');
  cardRemote.className = 'egd-canvas-card egd-browser-card';
  cardRemote._browserState = { uri: 'about:blank' };
  cardRemote._wrap = { style: {} };
  cardRemote._xulBrowser = {
    style: {},
    currentURI: { spec: 'about:blank' },
    contentDocument: null,
    browsingContext: {
      currentWindowGlobal: {
        getActor: () => ({
          sendAsyncMessage: (name, data) => remoteMessages.push({ name, data }),
        }),
      },
    },
  };
  doc.body.appendChild(cardRemote);

  // Card 3: real website
  const cardWeb = doc.createElement('div');
  cardWeb.className = 'egd-canvas-card egd-browser-card';
  cardWeb._browserState = { uri: 'https://internal.corp' };
  cardWeb._wrap = { style: {} };
  cardWeb._xulBrowser = { style: {}, currentURI: { spec: 'https://internal.corp' }, contentDocument: null };
  doc.body.appendChild(cardWeb);

  // Card 4: EG-Desk start page
  const cardStart = doc.createElement('div');
  cardStart.className = 'egd-canvas-card egd-browser-card';
  cardStart._browserState = { uri: 'chrome://userchrome/content/egdesk-start.html' };
  cardStart._wrap = { style: {} };
  cardStart._xulBrowser = { style: {}, currentURI: { spec: 'chrome://userchrome/content/egdesk-start.html' }, contentDocument: null };
  doc.body.appendChild(cardStart);

  // Card 5: unpaintable blank card (no contentDocument, no actor, no sleepCanvas) -> returns false
  const cardUnpaintable = doc.createElement('div');
  cardUnpaintable.className = 'egd-canvas-card egd-browser-card';
  cardUnpaintable._browserState = { uri: 'about:blank' };
  cardUnpaintable._wrap = { style: {} };
  cardUnpaintable._xulBrowser = { style: {}, currentURI: { spec: 'about:blank' }, contentDocument: null };

  let landmarkThemeCalls = 0;
  const helpers = new Function(
    'document', 'window', 'FirstRun', 'ensureBrowserAgentActor', 'BROWSER_AGENT_ACTOR_NAME', 'EGDESK_START_URI', 'zoomLandmarksOnThemeChange',
    `${fnSrc}\nreturn { isDeskDarkThemeActive, resolveBlankBrowserSurfaceBg, isBlankBrowserCard, isStartPageBrowserCard, resolveBrowserSnapshotBackground, syncBlankBrowserCardTheme, syncAllBlankBrowserCardsTheme };`,
  )(
    doc,
    win,
    { START_PAGE_THEME_ATTRIBUTE: 'data-egd-theme' },
    () => true,
    'EGDeskBrowserAgentRuntime',
    'chrome://userchrome/content/egdesk-start.html',
    () => { landmarkThemeCalls += 1; return true; },
  );

  // Light -> Dark live switch
  doc.documentElement.setAttribute('data-egd-theme', 'dark');
  computedSurfaceToken = '#363934';
  assert.equal(helpers.syncAllBlankBrowserCardsTheme(), true);
  assert.equal(landmarkThemeCalls, 1, 'single theme-toggle fires zoomLandmarksOnThemeChange once');
  // Repeated call for identical theme is deduplicated (eliminates triple churn)
  assert.equal(helpers.syncAllBlankBrowserCardsTheme(), false, 'duplicate theme sync is skipped');
  assert.equal(landmarkThemeCalls, 1, 'duplicate theme sync does not re-fire zoomLandmarksOnThemeChange');

  assert.equal(inProcDoc.documentElement.style.backgroundColor, '#363934');
  assert.equal(inProcDoc.documentElement.style.colorScheme, 'dark');
  assert.equal(cardInProc.dataset.blankTheme, 'dark');
  assert.equal(cardInProc._xulBrowser.style.background, '#363934');
  assert.equal(remoteMessages.length, 1);
  assert.deepEqual(remoteMessages[0], {
    name: 'syncBlankTheme',
    data: { background: '#363934', colorScheme: 'dark' },
  });
  assert.equal(cardRemote.dataset.blankTheme, 'dark');
  assert.equal(cardWeb.dataset.blankTheme, undefined, 'real web card untouched');
  assert.equal(cardWeb._xulBrowser.style.background, '#fff', 'real web card xulBrowser keeps #fff background');

  // P1 #1: drawSnapshot backdrop strictly gated to blank/start cards; external https:// keeps 'white'
  assert.equal(helpers.resolveBrowserSnapshotBackground(cardWeb), 'white', 'external web page keeps white sleep/snapshot backdrop in dark mode');
  assert.equal(helpers.resolveBrowserSnapshotBackground(cardInProc), '#363934', 'about:blank gets dark backdrop in dark mode');
  assert.equal(helpers.resolveBrowserSnapshotBackground(cardStart), '#363934', 'EGDESK_START_URI gets dark backdrop in dark mode');

  // Accurate boolean return from syncBlankBrowserCardTheme
  assert.equal(helpers.syncBlankBrowserCardTheme(cardUnpaintable), false, 'returns false when neither contentDocument, actor, nor sleepCanvas painted');
  assert.equal(helpers.syncBlankBrowserCardTheme(cardInProc), true, 'returns true when contentDocument painted');

  // Dark -> Light live switch
  doc.documentElement.setAttribute('data-egd-theme', 'light');
  computedSurfaceToken = '#FFFEFA';
  assert.equal(helpers.syncAllBlankBrowserCardsTheme(), true);
  assert.equal(landmarkThemeCalls, 2);
  assert.equal(helpers.resolveBrowserSnapshotBackground(cardWeb), 'white', 'external web page keeps white backdrop in light mode');
  assert.equal(helpers.resolveBrowserSnapshotBackground(cardStart), '#FFFEFA', 'start page gets light backdrop in light mode');
  assert.equal(inProcDoc.documentElement.style.backgroundColor, '#FFFEFA');
  assert.equal(inProcDoc.documentElement.style.colorScheme, 'light');
  assert.equal(remoteMessages.at(-1).data.background, '#FFFEFA');
  assert.equal(remoteMessages.at(-1).data.colorScheme, 'light');

  // 2d. Sleeping about:blank Browser card (_egdSleepFrame canvas overlay) repaints synchronously Light -> Dark -> Light
  const fillOps = [];
  const sleepCanvas = {
    width: 360,
    height: 200,
    style: {},
    getContext: (kind) => (kind === '2d' ? {
      _fillStyle: '',
      set fillStyle(v) { this._fillStyle = v; },
      get fillStyle() { return this._fillStyle; },
      fillRect(x, y, w, h) { fillOps.push({ fillStyle: this._fillStyle, x, y, w, h }); },
    } : null),
  };
  cardRemote._xulBrowser._egdSleepFrame = sleepCanvas;
  doc.documentElement.setAttribute('data-egd-theme', 'dark');
  computedSurfaceToken = '#363934';
  helpers.syncAllBlankBrowserCardsTheme();
  assert.deepEqual(fillOps.at(-1), { fillStyle: '#363934', x: 0, y: 0, w: 360, h: 200 });
  assert.equal(sleepCanvas.style.background, '#363934');

  doc.documentElement.setAttribute('data-egd-theme', 'light');
  computedSurfaceToken = '#FFFEFA';
  helpers.syncAllBlankBrowserCardsTheme();
  assert.deepEqual(fillOps.at(-1), { fillStyle: '#FFFEFA', x: 0, y: 0, w: 360, h: 200 });
  assert.equal(sleepCanvas.style.background, '#FFFEFA');

  // 2e. EGDeskCardSleep.captureSleepFrame forwards theme-aware background to drawSnapshot
  const CardSleep = await import('../overlay/resources/EGDeskCardSleep.sys.mjs');
  const drawCalls = [];
  const fakeSleepingBrowser = {
    clientWidth: 1200,
    clientHeight: 800,
    getBoundingClientRect: () => ({ width: 360, height: 240 }),
    browsingContext: {
      currentWindowGlobal: {
        drawSnapshot: async (_rect, _scale, bg) => {
          drawCalls.push(bg);
          return { width: 360, height: 240, close() {} };
        },
      },
    },
  };
  const capRes = await CardSleep.captureSleepFrame(fakeSleepingBrowser, { dpr: 1, background: '#363934' });
  assert.ok(capRes.bitmap);
  assert.equal(drawCalls[0], '#363934');
});

// ============================================================================
// Fix 3: Zero Duplicate Spatial Brief Pane in Side-Dock (Tabs + Stack)
// ============================================================================
test('Fix 3: expanded spatial-canvas brief hides duplicate Side-Dock pane in BOTH Stack and Tabs modes until collapsed back', () => {
  const { doc, win } = createMockDom();
  const canvasHost = doc.createElement('div');
  const worldLayer = doc.createElement('div');
  doc.body.append(canvasHost, worldLayer);

  const chatCard = doc.createElement('div');
  chatCard.id = 'egd-chat-card-1';
  chatCard.className = 'egd-canvas-card egd-chat-card';
  canvasHost.appendChild(chatCard);

  const el = (tag, props = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          node.dataset[dk] = String(dv);
          node.setAttribute(`data-${dk.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}`, String(dv));
        }
      } else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      if (c == null) continue;
      node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    }
    return node;
  };

  const dock = createSideDock({
    document: doc,
    window: win,
    el,
    mountRoot: doc.body,
    onRequestCanvasHost: () => canvasHost,
  });

  dock.pinCard(chatCard, { kind: 'chat', label: '대화', activate: true });
  dock.setLayoutMode('stack');
  assert.equal(dock.tabCount(), 1);

  const spatialCtrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer: worldLayer,
    onCollapseToShell: (id) => host.collapseFromSpatialCanvas(id),
  });

  const host = createVisualBriefHost({
    document: doc,
    getSideDock: () => dock,
    onSpatialExpand: (brief, ctx) => {
      if (ctx?.isUpdate) spatialCtrl.update(brief, { originX: 120, originY: 100 });
      else spatialCtrl.expand(brief, { originX: 120, originY: 100 });
    },
    onSpatialCollapse: (id) => spatialCtrl.collapse(id),
  });

  const res = host.presentBrief({
    id: 'brief-no-dup-stack',
    title: '중복 없는 공간 브리프',
    displayMode: 'spatial-canvas',
    blocks: [{ id: 'b-hero', type: 'hero', headline: '요약', lead: '캔버스에만 표시' }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.spatialExpanded, true);

  // Stack mode: ONLY Chat appears (사이드 스택 · 1), ZERO brief stack item
  assert.equal(dock.tabCount(), 1, 'hidden spatial brief excluded from Side-Dock tabCount');
  assert.deepEqual(dock.listEntries().map(e => e.id), ['egd-chat-card-1']);
  const panel = dock.getElement();
  const stackItems = panel.querySelectorAll('.egd-side-dock-stack-item');
  assert.equal(stackItems.length, 1, 'only Chat pane renders in Side-Dock Stack while Spatial Brief is on Canvas');
  assert.equal(stackItems[0].dataset.kind, 'chat');
  const summaryEl = panel.querySelector('[data-testid="side-dock-stack-summary"]');
  assert.equal(summaryEl.textContent, '사이드 스택 · 1');

  // Tabs mode: ALSO ZERO duplicate brief tab
  dock.setLayoutMode('tabs');
  const tabEls = panel.querySelectorAll('[role="tab"]');
  assert.equal(tabEls.length, 1, 'Tabs mode also excludes expanded Spatial Brief');
  assert.equal(tabEls[0].dataset.tabId, 'egd-chat-card-1');

  // Switch back to stack, then collapse Spatial Brief from Canvas (⤡) -> cleanly restores Brief into Side-Dock!
  dock.setLayoutMode('stack');
  host.collapseFromSpatialCanvas('brief-no-dup-stack');
  assert.equal(host.isSpatialExpanded(), false);
  assert.equal(dock.tabCount(), 2, 'collapsing Spatial Brief restores visual-brief into Side-Dock');
  assert.equal(panel.querySelectorAll('.egd-side-dock-stack-item').length, 2);
  assert.equal(panel.querySelector('[data-testid="side-dock-stack-summary"]').textContent, '사이드 스택 · 2');
  assert.equal(dock.activeEntry()?.id, VISUAL_BRIEF_TAB_ID);

  // Re-expanding hides it again cleanly
  host.expandToSpatialCanvas();
  assert.equal(dock.tabCount(), 1);
  assert.equal(panel.querySelectorAll('.egd-side-dock-stack-item').length, 1);

  // P2 #2: pinCard(..., { preferStack: true }) counts ONLY visible tabs (not hidden Mode B brief)
  dock.setLayoutMode('tabs');
  dock.unpinCard(chatCard, { focus: false });
  assert.equal(dock.tabCount(), 0);
  dock.pinCard(chatCard, { kind: 'chat', label: '대화', activate: true, preferStack: true });
  assert.equal(dock.getLayoutMode(), 'tabs', '1 visible tab + 1 hidden brief must NOT force 1-pane stack layout');

  // Re-pinning existing visible card with preferStack: true still stays in tabs when only 1 tab is visible
  dock.pinCard(chatCard, { kind: 'chat', label: '대화', activate: true, preferStack: true });
  assert.equal(dock.getLayoutMode(), 'tabs', 're-pinning sole visible tab stays in tabs layout');

  // setTabHidden(id, true) resets collapsed = false when visible count drops to 0
  dock.unpinCard(chatCard, { focus: false });
  host.collapseFromSpatialCanvas('brief-no-dup-stack');
  assert.equal(dock.tabCount(), 1);
  dock.setCollapsed(true);
  assert.equal(dock.isCollapsed(), true);
  dock.setTabHidden(VISUAL_BRIEF_TAB_ID, true);
  assert.equal(dock.tabCount(), 0);
  assert.equal(dock.isCollapsed(), false, 'hiding last visible tab resets collapsed = false');

  host.dispose();
  spatialCtrl.dispose();
  dock.dispose();
});

// ============================================================================
// Fix 4: Precise Stacked Side-Dock Chat Drop Highlight
// ============================================================================
test('Fix 4: stacked Side-Dock Chat drop highlights ONLY the Chat .egd-side-dock-stack-item pane, not outer #egd-side-dock', () => {
  const { doc } = createMockDom();
  const worldLayer = doc.createElement('div');
  doc.body.appendChild(worldLayer);

  const sideDock = doc.createElement('aside');
  sideDock.id = 'egd-side-dock';
  sideDock.className = 'egd-side-dock egd-side-dock-stack';
  sideDock.dataset.layout = 'stack';
  sideDock._rect = { left: 1020, top: 0, right: 1440, bottom: 900, width: 420, height: 900 };

  const memoStackItem = doc.createElement('section');
  memoStackItem.className = 'egd-side-dock-stack-item';
  memoStackItem.dataset.kind = 'memo';
  memoStackItem._rect = { left: 1020, top: 44, right: 1440, bottom: 440, width: 420, height: 396 };
  const memoPane = doc.createElement('div');
  memoPane.className = 'egd-canvas-card egd-memo-card egd-side-dock-card egd-side-dock-active-pane';
  memoPane._rect = { left: 1020, top: 76, right: 1440, bottom: 440, width: 420, height: 364 };
  memoStackItem.appendChild(memoPane);

  const chatStackItem = doc.createElement('section');
  chatStackItem.className = 'egd-side-dock-stack-item';
  chatStackItem.dataset.kind = 'chat';
  chatStackItem._rect = { left: 1020, top: 448, right: 1440, bottom: 900, width: 420, height: 452 };
  const chatPane = doc.createElement('div');
  chatPane.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  chatPane._rect = { left: 1020, top: 480, right: 1440, bottom: 900, width: 420, height: 420 };
  chatStackItem.appendChild(chatPane);

  sideDock.append(memoStackItem, chatStackItem);
  doc.body.appendChild(sideDock);

  // 4a. Spatial Brief controller standalone fallback highlights ONLY chatStackItem
  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer: worldLayer,
    clientToWorld: (x, y) => ({ x, y }),
  });
  ctrl.expand({
    id: 'brief-stack-drop',
    title: '스택 드롭 테스트',
    blocks: [{ id: 'b1', type: 'hero', headline: '헤드', lead: '본문' }],
  }, { originX: 120, originY: 120 });

  const headerEl = worldLayer.querySelector('.egd-brief-spatial-frame-header');
  headerEl.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 135 });
  // Hover over top Memo stack item -> zero highlight
  doc.dispatch('mousemove', { clientX: 1200, clientY: 220 });
  assert.equal(sideDock.classList.contains('egd-chat-drop-active'), false);
  assert.equal(memoStackItem.classList.contains('egd-chat-drop-active'), false);
  assert.equal(chatStackItem.classList.contains('egd-chat-drop-active'), false);

  // Hover over bottom Chat stack item -> ONLY chatStackItem glows!
  doc.dispatch('mousemove', { clientX: 1200, clientY: 640 });
  assert.equal(chatStackItem.classList.contains('egd-chat-drop-active'), true, 'Chat stack item highlights precisely');
  assert.equal(sideDock.classList.contains('egd-chat-drop-active'), false, 'outer #egd-side-dock does NOT highlight in Stack mode');
  assert.equal(memoStackItem.classList.contains('egd-chat-drop-active'), false, 'sibling Memo stack item does NOT highlight');
  doc.dispatch('mouseup', { clientX: 1200, clientY: 640 });
  assert.equal(chatStackItem.classList.contains('egd-chat-drop-active'), false, 'highlight cleared on drop');
  ctrl.dispose();

  // 4b. Surface unified findSurfaceChatDropTarget / findCanvasChatDropTarget returns chatStackItem in Stack mode and #egd-side-dock in Tabs mode
  const sharedFinderSrc = extractFunctionSource(SURFACE_JS, 'function findSurfaceChatDropTarget({ clientX, clientY, draggedCard = null, skipCollapsed = false } = {})');
  const findCanvasChatDropTarget = new Function(
    'document', 'state',
    `${sharedFinderSrc}\nreturn ({ clientX, clientY, draggedCard = null } = {}) => findSurfaceChatDropTarget({ clientX, clientY, draggedCard, skipCollapsed: true });`,
  )(doc, { sideDock: { getElement: () => sideDock, isVisible: () => true } });

  assert.equal(findCanvasChatDropTarget({ clientX: 1200, clientY: 640 }), chatStackItem);
  assert.equal(findCanvasChatDropTarget({ clientX: 1200, clientY: 220 }), null);

  // Tabs mode (chatPane directly inside #egd-side-dock stage, no .egd-side-dock-stack-item) -> returns #egd-side-dock
  sideDock.dataset.layout = 'tabs';
  sideDock.classList.remove('egd-side-dock-stack');
  sideDock.replaceChildren(chatPane);
  assert.equal(findCanvasChatDropTarget({ clientX: 1200, clientY: 640 }), sideDock);
});

// ============================================================================
// Fix 5: Entity Frame Left-Rail Safe Inset
// ============================================================================
test('Fix 5: Entity Frame promotion and card adoption respect safe left-rail inset (x >= 112) without breaking pure math', () => {
  assert.equal(ENTITY_FRAME_SAFE_LEFT_INSET, 112);
  const clamped = clampEntityFrameBoundsToSafeLeft({ x: 46, y: 180, width: 448, height: 328 });
  assert.equal(clamped.bounds.x, 112);
  assert.equal(clamped.shiftX, 66);

  const cardRects = new Map([
    ['card-browser-1', { x: 70, y: 200, width: 400, height: 240 }],
  ]);
  const store = createEntityFrameStore({
    getSafeMinLeft: () => ENTITY_FRAME_SAFE_LEFT_INSET,
    getCardRect: (id) => cardRects.get(id) || null,
    setCardPosition: (id, x, y) => {
      const cur = cardRects.get(id);
      if (cur) cardRects.set(id, { ...cur, x, y });
    },
  });

  // Promoting an empty frame near the left rail (x=40) clamps cleanly to x >= 112
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '회사 서버',
    origin: { x: 40, y: 195 },
  });
  assert.equal(promoted.frame.bounds.x, 112, 'empty promoted frame clears floating left rail');

  // Adopting a 400px card dropped at x=70 (raw frame left would be 70-24=46) nudges frame & card right of rail!
  const adopted = store.adoptCardIntoFrame(promoted.frame.frameId, 'card-browser-1', {
    cardRect: cardRects.get('card-browser-1'),
  });
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.frame.bounds.x, 112, 'adopted frame left edge stays >= 112 clear of left rail');
  assert.equal(cardRects.get('card-browser-1').x, 136, 'adopted card shifts right in lockstep keeping 24px padX');

  // P2 #3: promoteSubjectToFrame WITH initial cardIds near the left edge (x=60 -> raw frame x=36 < 112) also clamps & shifts bound cards cleanly!
  cardRects.set('card-memo-left', { x: 60, y: 520, width: 320, height: 180 });
  const promotedWithCard = store.promoteSubjectToFrame({
    subjectId: 'subj-left-card',
    label: '왼쪽 카드 주제',
    cardIds: ['card-memo-left'],
  });
  assert.equal(promotedWithCard.created, true);
  assert.equal(promotedWithCard.frame.bounds.x, 112, 'promoted frame with initial cards clamps cleanly to x >= 112');
  assert.equal(cardRects.get('card-memo-left').x, 136, 'initial bound card shifts right in lockstep (+76px -> 136px)');

  // Multi-frame desk_arrange regression: when skipLeftNudge: true is passed for explicitly placed cards,
  // a panned viewport (getSafeMinLeft returning +972) must NOT teleport left-side cards into neighboring frames!
  const wideCardRects = new Map([
    ['card-left-1', { x: 50, y: 820, width: 415, height: 290 }],
    ['card-left-2', { x: 490, y: 820, width: 680, height: 470 }],
  ]);
  const pannedStore = createEntityFrameStore({
    getSafeMinLeft: () => 972,
    getCardRect: (id) => wideCardRects.get(id) || null,
    setCardPosition: (id, x, y) => {
      const cur = wideCardRects.get(id);
      if (cur) wideCardRects.set(id, { ...cur, x, y });
    },
  });
  const arrangedFrame = pannedStore.promoteSubjectToFrame({
    subjectId: 'subj-arranged-left',
    label: '현장 지원 및 기억',
    cardIds: ['card-left-1', 'card-left-2'],
    skipLeftNudge: true,
  });
  assert.equal(arrangedFrame.created, true);
  assert.equal(wideCardRects.get('card-left-1').x, 50, 'skipLeftNudge preserves exact placed world x without teleporting');
  assert.equal(wideCardRects.get('card-left-2').x, 490, 'skipLeftNudge preserves exact peer world x without colliding into right-side cards');
  assert.equal(arrangedFrame.frame.bounds.x, 26, 'frame wraps placed cards in place (50 - 24 pad = 26)');

  // Verify surface executeDeskToolCommand('arrange') forwards skipLeftNudge + skipCameraGlide to promoteSubject
  assert.match(
    SURFACE_JS,
    /state\.entityFrames\.promoteSubject\?\.\(\{[\s\S]{0,260}skipLeftNudge:\s*validCardIds\.length > 0,\s*skipCameraGlide:\s*true,/,
    'desk_arrange passes skipLeftNudge & skipCameraGlide so batch frame creation neither hijacks camera nor teleports frames',
  );
  assert.match(
    SURFACE_JS,
    /if\s*\(detail\.skipCameraGlide !== true && result\?\.frame\?\.bounds\)\s*\{\s*glideCameraWithPreziArc/,
    'promoteEntityFrameFromDetail honors skipCameraGlide opt-out',
  );
  assert.match(
    SURFACE_JS,
    /function spawnDeskWindowShell\(options = \{\}\)[\s\S]{0,420}if\s*\(!Number\.isFinite\(requestedZ\) \|\| requestedZ < 2\)\s*\{[\s\S]{0,120}shellStyle\.zIndex = String\(\+\+cardZ\);/,
    'spawnDeskWindowShell always assigns zIndex >= 2 so File and other newly mounted cards never paint behind #egd-entity-frames-layer (z-index: 1)',
  );
  assert.match(
    SURFACE_JS,
    /for\s*\(const member of missing\)[\s\S]{0,220}if\s*\(missing\.length > 0\)\s*\{\s*if\s*\(typeof restoreBoardEntityFrames === 'function'\) restoreBoardEntityFrames\(projection\);\s*if\s*\(typeof restoreBoardConnectors === 'function'\) restoreBoardConnectors\(projection\);\s*\}/,
    'openBoardSnapshot re-mounting missing projection members also restores board entity frames and connectors',
  );
  assert.match(
    SURFACE_JS,
    /function restoreBoardConnectors\(projection\)[\s\S]{0,900}existing\.some\(c => c\?\.from\?\.id === fromId && c\?\.to\?\.id === toId && \(c\.label \|\| ''\) === label\)/,
    'restoreBoardConnectors deduplicates existing edges so re-mount restoration is idempotent',
  );
  assert.match(
    SURFACE_JS,
    /function syncExistingBoardProjectionInPlace\(snapshot\)[\s\S]{0,600}const existing = Object\.values\(state\.boards\.projections\)\.find\(item => item\?\.boardId === snapshot\.agenda\.id\) \|\| null;[\s\S]{0,1600}const projection = Object\.assign\(existing,/,
    'syncExistingBoardProjectionInPlace updates an already-open local board projection in place when saved with explicit memberIds so .egd-board-region expands around bound cards & frames',
  );
  assert.match(
    SURFACE_JS,
    /if\s*\(result\?\.frame && typeof refreshBoardRegion === 'function'\)\s*\{[\s\S]{0,420}refreshBoardRegion\(proj\)/,
    'promoteEntityFrameFromDetail refreshes affected board regions immediately so board backdrops wrap newly created Entity Frames',
  );
});

// ============================================================================
// Fix 6: Ontology Graph Inline Fact-Node Label Repulsion
// ============================================================================
test('Fix 6: Ontology visual graph orients inline fact sub-nodes & labels away from neighboring duplicate subject circles and dashed duplicate edge', () => {
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj:srv-1', type: 'world_subject', label: '회사 서버', layer: 'physical', summary: '회사 서버', aliases: [] },
      { id: 'subj:srv-2', type: 'world_subject', label: '회사서버', layer: 'physical', summary: '회사서버', aliases: [] },
      { id: 'subj:api', type: 'world_subject', label: '배포 파이프라인', layer: 'virtual', summary: '배포 파이프라인', aliases: [] },
      { id: 'subj:db', type: 'world_subject', label: '백업 정책', layer: 'virtual', summary: '백업 정책', aliases: [] },
      { id: 'subj:sec', type: 'world_subject', label: '보안 감사', layer: 'virtual', summary: '보안 감사', aliases: [] },
      { id: 'subj:mon', type: 'world_subject', label: '모니터링', layer: 'virtual', summary: '모니터링', aliases: [] },
      { id: 'fact:pg16', type: 'fact', subjectId: 'subj:srv-1', label: '회사 서버 메인 PostgreSQL 16 운영 DB :5432', value: '회사 서버 메인 PostgreSQL 16 운영 DB :5432', status: 'active', layer: 'physical' },
      { id: 'fact:bk', type: 'fact', subjectId: 'subj:db', label: '매일 03:00 증분 백업 실행', value: '매일 03:00 증분 백업 실행', status: 'active', layer: 'virtual' },
    ],
    edges: [
      { id: 'e-1', source: 'subj:srv-1', target: 'subj:api', relation: 'uses' },
      { id: 'e-2', source: 'subj:srv-1', target: 'subj:db', relation: 'uses' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const gvm = buildOntologyVisualGraphModel(graph, {
    focusedSubjectId: 'subj:srv-1',
    selectedNodeId: 'subj:srv-1',
    width: 680,
    height: 450,
  });

  // 1. Zero overlapping circle pairs
  let overlapPairs = 0;
  for (let i = 0; i < gvm.nodes.length; i += 1) {
    for (let j = i + 1; j < gvm.nodes.length; j += 1) {
      const a = gvm.nodes[i];
      const b = gvm.nodes[j];
      if (Math.hypot(b.x - a.x, b.y - a.y) < a.radius + b.radius + 22) overlapPairs += 1;
    }
  }
  assert.equal(overlapPairs, 0, 'zero overlapping circle pairs');

  // 2. Focused hub & duplicate peer exist with a duplicate edge
  const hub = gvm.nodes.find(n => n.id === 'subj:srv-1');
  const dupPeer = gvm.nodes.find(n => n.id === 'subj:srv-2');
  const factSat = gvm.nodes.find(n => n.kind === 'fact' && n.subjectId === 'subj:srv-1');
  assert.ok(hub && dupPeer && factSat, 'hub, duplicate peer, and inline fact satellite exist');
  assert.ok(gvm.edges.some(e => e.kind === 'duplicate'));

  // 3. Outward radial invariant still holds
  const vx = factSat.x - hub.x;
  const vy = factSat.y - hub.y;
  assert.ok(vx * factSat.labelDx + vy * factSat.labelDy > 0, 'fact label stays radially outward');

  // 4. Inline fact label bounding box does NOT overlap dupPeer circle/halo or cross the duplicate edge
  const fontSize = ONTOLOGY_GRAPH_LAYOUT_METRICS.defaultFontSize;
  let lblW = 0;
  for (const ch of String(factSat.shortLabel || '')) lblW += ch.charCodeAt(0) >= 0x1100 ? fontSize * 0.92 : fontSize * 0.58;
  const lblH = Math.ceil(fontSize * 1.45);
  const lMinX = factSat.labelAnchor === 'start'
    ? factSat.x + factSat.labelDx
    : (factSat.labelAnchor === 'end' ? factSat.x + factSat.labelDx - lblW : factSat.x - lblW * 0.5);
  const lMaxX = lMinX + lblW;
  const lMinY = factSat.y + factSat.labelDy - lblH * 0.78;
  const lMaxY = lMinY + lblH;

  const nearX = Math.max(lMinX, Math.min(dupPeer.x, lMaxX));
  const nearY = Math.max(lMinY, Math.min(dupPeer.y, lMaxY));
  const distToDupCircle = Math.hypot(dupPeer.x - nearX, dupPeer.y - nearY);
  assert.ok(distToDupCircle >= dupPeer.radius + 10, `fact label must stay clear of duplicate peer circle (dist=${distToDupCircle.toFixed(1)}, r=${dupPeer.radius})`);

  const pointToSegDist = (px, py, ax, ay, bx, by) => {
    const abx = bx - ax;
    const aby = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby || 1)));
    return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
  };
  const lMidY = (lMinY + lMaxY) * 0.5;
  const minEdgeDist = Math.min(
    pointToSegDist(lMinX, lMidY, hub.x, hub.y, dupPeer.x, dupPeer.y),
    pointToSegDist((lMinX + lMaxX) * 0.5, lMidY, hub.x, hub.y, dupPeer.x, dupPeer.y),
    pointToSegDist(lMaxX, lMidY, hub.x, hub.y, dupPeer.x, dupPeer.y),
  );
  assert.ok(minEdgeDist >= 16, `fact label must not cross dashed duplicate edge (minDist=${minEdgeDist.toFixed(1)})`);
});

// ============================================================================
// Fix 7: Settings [계정] Quota Label + CodeMirror Soft Line-Wrapping
// ============================================================================
test('Fix 7: quota reset label is concise and CodeMirror enables EditorView.lineWrapping for markdown/text workcopies', async () => {
  assert.equal(LOCAL_QUOTA_SETTINGS_COPY.resetHoursLabel, '초기화까지(시간)');

  assert.equal(shouldSoftWrapLanguage('markdown'), true);
  assert.equal(shouldSoftWrapLanguage(null), true);
  assert.equal(shouldSoftWrapLanguage('javascript'), false);
  assert.equal(shouldSoftWrapLanguage('json'), false);

  const lineWrappingToken = Object.freeze({ lineWrapping: true });
  const views = [];
  class Compartment {
    of(ext) { return { slot: this, ext }; }
    reconfigure(ext) { return { reconfigure: this, ext }; }
  }
  const EditorState = {
    create: ({ doc, extensions }) => ({ doc: { toString: () => String(doc) }, extensions: extensions.flat(Infinity) }),
    readOnly: { of: v => ({ readOnly: v }) },
    phrases: { of: p => ({ phrases: p }) },
  };
  class EditorView {
    static lineWrapping = lineWrappingToken;
    static theme(s) { return { theme: s }; }
    static updateListener = { of: fn => ({ updateListener: fn }) };
    static domEventHandlers(h) { return { domEventHandlers: h }; }
    static editable = { of: v => ({ editable: v }) };
    static contentAttributes = { of: a => ({ contentAttributes: a }) };
    constructor({ state }) {
      this.state = state;
      this.slots = new Map(state.extensions.filter(e => e?.slot).map(e => [e.slot, e.ext]));
      views.push(this);
    }
    setState(state) {
      this.state = state;
      this.slots = new Map(state.extensions.filter(e => e?.slot).map(e => [e.slot, e.ext]));
    }
    dispatch(tr) {
      for (const eff of [tr.effects].flat().filter(Boolean)) {
        if (eff.reconfigure) this.slots.set(eff.reconfigure, eff.ext);
      }
    }
    slotValue(idx) { return [...this.slots.values()][idx]; }
    destroy() {}
  }
  const ext = name => (...args) => ({ ext: name, args });
  const bundle = {
    Compartment, EditorState, EditorView,
    tags: new Proxy({}, { get: () => () => ({}) }),
    keymap: { of: b => ({ keymap: b }) },
    defaultKeymap: [], historyKeymap: [], searchKeymap: [], foldKeymap: [],
    HighlightStyle: { define: s => ({ s }) },
    undo: () => true, redo: () => true, openSearchPanel: () => true,
  };
  for (const name of ['lineNumbers', 'highlightActiveLineGutter', 'highlightSpecialChars', 'history', 'foldGutter',
    'drawSelection', 'indentOnInput', 'bracketMatching', 'highlightActiveLine', 'highlightSelectionMatches',
    'search', 'syntaxHighlighting', 'javascript', 'json', 'css', 'html', 'markdown', 'python']) {
    bundle[name] = ext(name);
  }

  const { doc } = createMockDom();
  const textarea = doc.createElement('textarea');
  const host = doc.createElement('div');
  const editor = createEGDeskCodeEditor({ textarea, host, loadBundle: () => bundle });
  assert.equal(await editor.mount(), true);
  const [view] = views;

  // Initial plain text (language === null) -> lineWrapping active
  assert.equal(view.slotValue(2), lineWrappingToken, 'plain text enables soft lineWrapping');

  // Markdown workcopy -> lineWrapping active
  editor.setLanguage('release-plan.md');
  assert.equal(view.slotValue(2), lineWrappingToken, 'markdown enables soft lineWrapping');

  // Code file -> lineWrapping disabled
  editor.setLanguage('server.ts');
  assert.deepEqual(view.slotValue(2), [], 'structured TypeScript disables soft lineWrapping');

  // Text note -> lineWrapping re-enabled cleanly
  editor.setLanguage('ops-notes.txt');
  assert.equal(view.slotValue(2), lineWrappingToken, 'plain .txt re-enables soft lineWrapping');
  editor.destroy();
});
