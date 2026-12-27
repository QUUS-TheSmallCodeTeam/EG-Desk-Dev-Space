// R3-v-w14w15-fix regression suite + git-show off-path byte-identity proof
// Covers all 8 defects (High 3 + Medium 3 + Low 2) behind existing default-off flags:
// - High-1: W15 memo preview & tile text extraction sensitive protection (data-sensitive, liveSpec, privateBrowsing, tracked proxy dataset, neverSuggest)
// - High-2: W14 window pointerdown/click must not strip title outside #egd-zoom-indicator or retain external DOM nodes in Map
// - High-3: W6 !card.isConnected guard ordering in onLocationChange/onStateChange without bypassing scrubCredentialPage or breaking existing regex invariants
// - Medium-1: W14 x W6 35% board label offset double-counting & drift prevention + attribute cleanup
// - Medium-2: W15 syncZoomTileAndRailCraftActive state-change guard prevents full memo card re-render on steady-state bridge polls
// - Medium-3: W15 synchronous bridgeDesignVirtualField look sync + unload cleanup of MutationObserver when designVirtual=off
// - Low-1: antigravity-engine-adapter resumeThread validateResumeCwd checks !isProcUsable(session?.proc)
// - Low-2: W15 redactSensitiveInlineText masks unquoted multi-word secrets through end of line
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ZoomTileRailCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import { createAntigravityEngineAdapter } from '../helper/antigravity-engine-adapter.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '59bff7a8636d795992c3a313b6bcf901d468430a';
const CANDIDATE_COMMIT = 'f04e648dfb00d815acc8f71c8ef773fe5c2ef049';

const readApp = (rel) => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

function extractSection(src, beginMark, endMark) {
  const b = src.indexOf(beginMark);
  assert.ok(b >= 0, `found ${beginMark}`);
  const e = src.indexOf(endMark, b);
  assert.ok(e > b, `found ${endMark}`);
  return src.slice(b, e + endMark.length);
}

// =========================================================================
// Minimal Fake DOM helper
// =========================================================================

function makeNode(tag, props = {}, ...children) {
  const classes = new Set();
  const attrs = new Map();
  const styleProps = new Map();
  const dataset = {};
  const listeners = new Map();
  let rect = { left: 0, top: 0, width: 0, height: 0 };
  let rectFn = null;

  const style = new Proxy({
    setProperty(k, v) { styleProps.set(k, String(v)); },
    getPropertyValue(k) { return styleProps.get(k) || ''; },
    removeProperty(k) { styleProps.delete(k); },
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return styleProps.get(String(prop)) || '';
    },
    set(target, prop, value) {
      styleProps.set(String(prop), String(value));
      return true;
    },
  });

  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    tag: String(tag || 'div').toLowerCase(),
    nodeType: 1,
    id: '',
    hidden: false,
    value: '',
    isConnected: true,
    parentNode: null,
    get parentElement() { return this.parentNode; },
    children: [],
    get childNodes() { return this.children; },
    dataset,
    style,
    classList: {
      add: (...list) => list.forEach((c) => { if (c) classes.add(c); }),
      remove: (...list) => list.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      get value() { return [...classes].join(' '); },
    },
    setRect(r) { rect = { ...r }; return this; },
    setRectFn(fn) { rectFn = fn; return this; },
    getBoundingClientRect() { return rectFn ? rectFn() : { ...rect }; },
    setAttribute(k, v) {
      const val = String(v);
      attrs.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'class') { classes.clear(); val.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); }
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = val;
      }
    },
    getAttribute(k) {
      if (k === 'class') return [...classes].join(' ');
      if (k === 'id') return this.id || null;
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(dataset, camel)) return String(dataset[camel]);
      }
      return null;
    },
    hasAttribute(k) { return this.getAttribute(k) !== null; },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'string' || typeof child === 'number') {
        const txt = { nodeType: 3, nodeValue: String(child), data: String(child), textContent: String(child), parentNode: this };
        this.children.push(txt);
        return txt;
      }
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode || null;
      }
      return false;
    },
    addEventListener(type, fn, opt) {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, cap });
    },
    removeEventListener(type, fn, opt) {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      const list = listeners.get(type);
      if (list) listeners.set(type, list.filter((x) => !(x.fn === fn && x.cap === cap)));
    },
    dispatchEvent(ev) {
      for (const entry of [...(listeners.get(ev.type) || [])]) entry.fn(ev);
    },
    closest(selector) {
      let cur = this;
      const list = selector.split(',').map((s) => s.trim()).filter(Boolean);
      while (cur && cur.nodeType === 1) {
        if (list.some((sel) => cur.matchesSimple(sel))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    get textContent() {
      return this.children.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    set textContent(v) {
      this.children = [];
      if (v !== '' && v != null) this.appendChild(String(v));
    },
    all() {
      const out = [this];
      for (const c of this.children) {
        if (c && c.nodeType === 1) out.push(...c.all());
      }
      return out;
    },
    matchesSimple(sel) {
      const s = sel.trim();
      if (!s) return false;
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      const attrOnly = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
      if (attrOnly) {
        const got = this.getAttribute(attrOnly[1]);
        return attrOnly[2] === undefined ? got !== null : got === attrOnly[2];
      }
      if (s.startsWith('#')) return this.id === s.slice(1);
      if (s.startsWith('.')) {
        const parts = s.split(/(?=\[|\.)/).filter(Boolean);
        return parts.every((p) => {
          if (p.startsWith('.')) return classes.has(p.slice(1));
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p);
          if (!m) return false;
          const got = this.getAttribute(m[1]);
          return m[2] === undefined ? got !== null : got === m[2];
        });
      }
      return this.tag === s.toLowerCase();
    },
    querySelector(selector) {
      const list = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const scopeOnly = list.every((s) => s.startsWith(':scope > '));
      const pool = scopeOnly
        ? this.children.filter((c) => c && c.nodeType === 1)
        : this.all().slice(1);
      for (const cand of pool) {
        if (list.some((sel) => cand.matchesSimple(sel))) return cand;
      }
      return null;
    },
    querySelectorAll(selector) {
      const list = selector.split(',').map((s) => s.trim()).filter(Boolean);
      return this.all().slice(1).filter((cand) => list.some((sel) => cand.matchesSimple(sel)));
    },
  };

  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'data') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined) dataset[dk] = String(dv);
      }
    } else if (k === 'class') {
      node.setAttribute('class', v);
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else if (k === 'value') {
      node.value = String(v);
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function createCombinedSurfaceHarness(surfaceSrc, { initialLookOn = true } = {}) {
  const rootEl = makeNode('html');
  const byId = new Map();
  let lookOn = initialLookOn;
  let refreshCalls = 0;
  let renderMemoCalls = 0;
  const memos = [];
  const observers = [];
  const winListeners = new Map();
  const docListeners = new Map();

  const doc = {
    hidden: false,
    documentElement: rootEl,
    activeElement: null,
    getElementById: (id) => byId.get(id) || rootEl.querySelector(`#${id}`),
    querySelector: (sel) => rootEl.querySelector(sel),
    querySelectorAll: (sel) => (sel === '.egd-memo-card' ? memos : rootEl.querySelectorAll(sel)),
    createElement: (tag) => makeNode(tag),
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const list = docListeners.get(t);
      if (list) docListeners.set(t, list.filter((x) => x !== fn));
    },
  };

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }

  const win = {
    MutationObserver: FakeMutationObserver,
    addEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push({ fn, cap, once: Boolean(opt?.once) });
    },
    removeEventListener: (t, fn, opt) => {
      const cap = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      const list = winListeners.get(t);
      if (list) winListeners.set(t, list.filter((x) => !(x.fn === fn && x.cap === cap)));
    },
    dispatchEvent: (ev) => {
      const list = [...(winListeners.get(ev.type) || [])];
      for (const entry of list) {
        if (entry.once) win.removeEventListener(ev.type, entry.fn, entry.cap);
        entry.fn(ev);
      }
    },
    listenerCount: (type) => {
      if (type) return (winListeners.get(type) || []).length;
      return [...winListeners.values()].reduce((s, l) => s + l.length, 0);
    },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
  };

  const state = {
    codex: { connected: true, chatProtocol: { runs: {} }, threads: [] },
    contextSuggestSettings: { value: { neverSuggest: [] } },
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    refreshSemanticProjections() { refreshCalls += 1; },
  };

  const designVirtualWatch = {
    isOn: () => lookOn,
    setCapability(val) {
      if (val === true) lookOn = true;
      else if (val === false) lookOn = false;
    },
  };

  const deskIcon = (name) => makeNode('span', { class: 'egd-ui-icon', data: { icon: name } });
  const zoomBlock = extractSection(surfaceSrc, '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  const w14Block = extractSection(surfaceSrc, '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END');
  const w15Block = extractSection(surfaceSrc, '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-END');
  const bridgeDvStart = surfaceSrc.indexOf('  function bridgeDesignVirtualField(bridgeState) {');
  const bridgeDvEnd = surfaceSrc.indexOf('\n  }\n', bridgeDvStart);
  assert.ok(bridgeDvStart > 0 && bridgeDvEnd > bridgeDvStart);
  const bridgeDvFn = surfaceSrc.slice(bridgeDvStart, bridgeDvEnd + 4);

  const compiled = compileFunction(`
    ${zoomBlock}
    ${w14Block}
    ${w15Block}
    ${bridgeDvFn}
    return {
      bridgeDesignVirtualField,
      bridgeZoomContentLandmarksField,
      bridgeFocusViewQuietChromeField,
      bridgeZoomTileAndRailCraftField,
      zoomContentLandmarksOn,
      zoomLandmarksSyncProxy,
      zoomLandmarksResolveOverlaps,
      zoomLandmarksTrackedEntries,
      zoomLandmarksSensitiveUrls,
      focusViewQuietChromeOn,
      focusViewQuietChromeDismissZoomTooltips,
      focusViewQuietChromeResolveBoardLabels,
      focusQuietStashedTitles,
      zoomTileAndRailCraftOn,
      zoomTileRailCraftMemoSensitive,
      syncZoomTileAndRailCraftActive,
    };
  `, [
    'document', 'window', 'state', 'el', 'deskIcon', 'designVirtualWatch',
    'SurfaceState', 'ScreenshotMask', 'ZoomTileRailCraft', 'ContextSuggestSettings',
    'memoCards', 'renderMemoCard', 'syncAllDeskWindowBoardMetadata',
    'syncViewportAgendaRail', 'hideKeyboardTooltip', 'prefersReducedMotion',
    'ChromeUtils', 'TAG', 'console',
  ]);

  const api = compiled(
    doc, win, state, makeNode, deskIcon, designVirtualWatch,
    SurfaceState, ScreenshotMask, ZoomTileRailCraft, ContextSuggestSettings,
    () => memos,
    () => { renderMemoCalls += 1; },
    () => {},
    () => {},
    () => {},
    () => false,
    { importESModule: () => ZoomTileRailCraft },
    '[R3-v-w14w15-fix]',
    console,
  );

  return {
    api, rootEl, byId, state, memos, observers, win, doc,
    get refreshCalls() { return refreshCalls; },
    get renderMemoCalls() { return renderMemoCalls; },
    setLookOn(next) { lookOn = Boolean(next); },
  };
}

// =========================================================================
// High-1: W15 sensitive protection (data-sensitive, liveSpec, privateBrowsing,
// tracked proxy dataset, neverSuggest)
// =========================================================================

test('High-1: W15 extractNormalizedElementText skips [data-sensitive] and dataset.sensitive while allowing data-sensitive="false"', () => {
  const body = makeNode('div', { class: 'egd-card-body' },
    makeNode('div', {}, '일반 설정'),
    makeNode('div', { 'data-sensitive': 'true' }, '비밀 키 ALPHA-999'),
    makeNode('div', { 'data-sensitive': '' }, '민감 계좌번호 123-456'),
    makeNode('div', { 'data-sensitive': 'false' }, '공개 항목'),
    makeNode('div', { 'data-private': 'true' }, '비공개 메모'),
  );
  const text = ZoomTileRailCraft.extractNormalizedElementText(body);
  assert.equal(text, '일반 설정 공개 항목');
  assert.doesNotMatch(text, /ALPHA-999|123-456|비밀|민감|비공개/);

  // dataset-only sensitive marker without getAttribute
  const datasetOnly = {
    children: [
      { nodeType: 3, nodeValue: '안전 텍스트' },
      { nodeType: 1, tagName: 'SPAN', dataset: { sensitive: 'true' }, textContent: '숨겨야할값' },
    ],
  };
  const dsText = ZoomTileRailCraft.extractNormalizedElementText(datasetOnly);
  assert.equal(dsText, '안전 텍스트');
  assert.doesNotMatch(dsText, /숨겨야할값/);
});

test('High-1: W15 zoomTileRailCraftMemoSensitive blocks data-sensitive, liveSpec SPA, privateBrowsing with empty url, tracked proxy sensitive, and neverSuggest', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createCombinedSurfaceHarness(surfaceSrc, { initialLookOn: true });
  h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });

  const makeMemo = (id, text, anchor, extraProps = {}, extraChild = null) => {
    const card = makeNode('div', { id, class: 'egd-canvas-card egd-memo-card', ...extraProps },
      makeNode('strong', { class: 'egd-memo-title' }, `메모 ${id}`),
      makeNode('textarea', { class: 'egd-memo-text', value: text }),
      extraChild,
    );
    card._memoRecord = { id, text, anchor };
    return card;
  };

  // 1a. Memo card itself has data-sensitive
  const mDirectSens = makeMemo('m-direct-sens', '민감 본문 1', { kind: 'canvas' }, { 'data-sensitive': 'true' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mDirectSens), true);

  // 1b. Memo card has descendant [data-sensitive]
  const mChildSens = makeMemo('m-child-sens', '민감 본문 2', { kind: 'canvas' }, {}, makeNode('span', { 'data-sensitive': '' }, '비밀'));
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mChildSens), true);

  // 1c. Normal memo with explicit data-sensitive="false" is NOT falsely blocked
  const mExplicitFalse = makeMemo('m-false', '공개 메모 내용', { kind: 'canvas' }, {}, makeNode('span', { 'data-sensitive': 'false' }, '공개'));
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mExplicitFalse), false);

  // 2. Anchored target card has [data-sensitive] descendant
  const targetWithSens = makeNode('div', { id: 'card-sens-child', class: 'egd-canvas-card' },
    makeNode('div', { 'data-sensitive': 'true' }, '내부 비밀'),
  );
  h.byId.set('card-sens-child', targetWithSens);
  const mAnchoredSensChild = makeMemo('m-anc-child', '연결된 민감 메모', { kind: 'card', cardId: 'card-sens-child' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mAnchoredSensChild), true);

  // 3. Anchored browser card SPA-navigated to sensitive liveSpec while ctx.url is still old public URL
  const spaBrowser = makeNode('div', { id: 'card-spa', class: 'egd-canvas-card egd-browser-card' });
  spaBrowser._browserState = { uri: 'https://docs.example.com/overview' };
  spaBrowser._xulBrowser = {
    browsingContext: {
      currentWindowGlobal: { documentURI: { spec: 'https://accounts.google.com/signin/v2' } },
      originAttributes: { privateBrowsingId: 0 },
    },
  };
  h.byId.set('card-spa', spaBrowser);
  const mSpa = makeMemo('m-spa', 'SPA 로그인 직후 메모 비밀', { kind: 'card', cardId: 'card-spa' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mSpa), true);

  // Verify end-to-end 35% proxy preview masks it
  const spaProxy = makeNode('button', { class: 'egd-semantic-proxy' });
  h.api.zoomLandmarksSyncProxy({ card: mSpa, proxy: spaProxy, kind: 'memo', titleNode: mSpa.querySelector('strong') }, { level: 'outline', width: 84, height: 56 });
  assert.equal(spaProxy.dataset.egdLandmarkSensitive, 'true');
  assert.doesNotMatch(spaProxy.textContent, /SPA 로그인 직후 메모 비밀/);
  assert.match(spaProxy.textContent, new RegExp(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected));

  // 4. Anchored browser card in private browsing with empty ctx.url
  const privBrowser = makeNode('div', { id: 'card-priv-empty', class: 'egd-canvas-card egd-browser-card' });
  privBrowser._browserState = { uri: '' };
  privBrowser._xulBrowser = {
    browsingContext: {
      currentWindowGlobal: { documentURI: { spec: '' } },
      originAttributes: { privateBrowsingId: 1 },
    },
  };
  h.byId.set('card-priv-empty', privBrowser);
  const mPrivEmpty = makeMemo('m-priv-empty', '프라이빗 빈 URL 메모 비밀', { kind: 'card', cardId: 'card-priv-empty' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mPrivEmpty), true);

  // 5. Anchored card whose W6 tracked entry.proxy.dataset.egdLandmarkSensitive === 'true' (not on target card!)
  const trackedCard = makeNode('div', { id: 'card-tracked-sens', class: 'egd-canvas-card egd-browser-card' });
  trackedCard._browserState = { uri: 'https://public.example.com/page' };
  const trackedProxy = makeNode('button', { class: 'egd-semantic-proxy' });
  trackedProxy.dataset.egdLandmarkSensitive = 'true';
  h.api.zoomLandmarksTrackedEntries.add({ card: trackedCard, proxy: trackedProxy, kind: 'browser' });
  h.byId.set('card-tracked-sens', trackedCard);
  const mTracked = makeMemo('m-tracked', '프록시 민감 플래그 메모', { kind: 'card', cardId: 'card-tracked-sens' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mTracked), true);

  // 6. Anchored browser card on neverSuggest host
  h.state.contextSuggestSettings.value = { neverSuggest: [{ kind: 'site', host: 'secret-corp.example' }] };
  const exclBrowser = makeNode('div', { id: 'card-never-suggest', class: 'egd-canvas-card egd-browser-card' });
  exclBrowser._browserState = { uri: 'https://secret-corp.example/wiki' };
  h.byId.set('card-never-suggest', exclBrowser);
  const mNever = makeMemo('m-never', '사내 비공개 위키 메모', { kind: 'card', cardId: 'card-never-suggest' });
  assert.equal(h.api.zoomTileRailCraftMemoSensitive(mNever), true);
});

// =========================================================================
// High-2: W14 window pointerdown/click must not strip external titles or leak DOM nodes
// =========================================================================

test('High-2: W14 window pointerdown/click preserves external UI button titles and never retains detached nodes in Map', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createCombinedSurfaceHarness(surfaceSrc, { initialLookOn: true });

  const zoomOutBtn = makeNode('button', { class: 'egd-zoom-button', title: 'Canvas 축소' });
  const zoomValBtn = makeNode('button', { class: 'egd-zoom-value', title: '배율 직접 입력 (1~400%)' });
  const zoomIndicator = makeNode('div', { id: 'egd-zoom-indicator' }, zoomOutBtn, zoomValBtn);
  const keyTooltip = makeNode('div', { id: 'egd-key-tooltip', hidden: false });
  const cardCloseBtn = makeNode('button', { class: 'egd-card-close', title: '카드 닫기' });
  const railBtn = makeNode('button', { class: 'egd-rail-btn', title: '레일 열기' });

  h.rootEl.appendChild(zoomIndicator);
  h.rootEl.appendChild(keyTooltip);
  h.rootEl.appendChild(cardCloseBtn);
  h.rootEl.appendChild(railBtn);
  h.byId.set('egd-zoom-indicator', zoomIndicator);
  h.byId.set('egd-key-tooltip', keyTooltip);

  h.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  // Clicking outside #egd-zoom-indicator dismisses zoom tooltip & stashes zoom indicator titles ONLY
  h.win.dispatchEvent({ type: 'pointerdown', target: cardCloseBtn });
  h.win.dispatchEvent({ type: 'click', target: cardCloseBtn });
  h.win.dispatchEvent({ type: 'click', target: railBtn });

  assert.equal(keyTooltip.hidden, true);
  assert.equal(zoomValBtn.getAttribute('title'), null, 'zoom indicator button title stashed');
  assert.equal(cardCloseBtn.getAttribute('title'), '카드 닫기', 'external card button title must remain intact');
  assert.equal(railBtn.getAttribute('title'), '레일 열기', 'external rail button title must remain intact');
  assert.equal(h.api.focusQuietStashedTitles.has(cardCloseBtn), false, 'external card button must not leak into stashed Map');
  assert.equal(h.api.focusQuietStashedTitles.has(railBtn), false, 'external rail button must not leak into stashed Map');

  // Even a direct call with an external target must not strip or retain it
  h.api.focusViewQuietChromeDismissZoomTooltips({ target: cardCloseBtn, eventType: 'click' });
  assert.equal(cardCloseBtn.getAttribute('title'), '카드 닫기');
  assert.equal(h.api.focusQuietStashedTitles.has(cardCloseBtn), false);

  // Restoring zoom indicator title via pointerover cleans entry from Map
  zoomIndicator.dispatchEvent({ type: 'pointerover', target: zoomValBtn });
  assert.equal(zoomValBtn.getAttribute('title'), '배율 직접 입력 (1~400%)');
  assert.equal(h.api.focusQuietStashedTitles.has(zoomValBtn), false);
});

// =========================================================================
// High-3: browserLocationListener !card.isConnected guard ordering & scrubCredentialPage
// =========================================================================

test('High-3: W6 !card.isConnected guard blocks state pollution while preserving scrubCredentialPage and all regex invariants', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

  // 1. All existing static regex invariants pass simultaneously
  assert.match(surfaceSrc, /onLocationChange\(webProgress, _request, location\) \{\n        if \(webProgress && webProgress\.isTopLevel === false\) return;\n        reportBrowserLocation\(location\?\.spec \|\| ''\);/);
  assert.match(surfaceSrc, /onStateChange\(webProgress, _request, stateFlags\) \{\n        if \(webProgress && webProgress\.isTopLevel === false\) return;\n        const flags = Ci\.nsIWebProgressListener;\n        if \(\(stateFlags & flags\.STATE_STOP\) && \(stateFlags & flags\.STATE_IS_WINDOW\)\) reportBrowserLoaded\(\);/);
  assert.match(surfaceSrc, /onLocationChange\([\s\S]{0,600}zoomLandmarksOnLocationChange\(card, location\?\.spec \|\| ''\)/);
  assert.match(surfaceSrc, /onLocationChange\(webProgress, _request, location\) \{[\s\S]{0,1000}if \(typeof zoomContentLandmarksOn === 'function' && zoomContentLandmarksOn\(\) && !card\.isConnected\) return; \/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)/);
  assert.match(surfaceSrc, /onStateChange\(webProgress, _request, stateFlags\) \{[\s\S]{0,300}if \(typeof zoomContentLandmarksOn === 'function' && zoomContentLandmarksOn\(\) && !card\.isConnected\) return; \/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)/);
  assert.match(surfaceSrc, /const reportBrowserLocation = \(uri\) => \{\n      if \(card\.dataset\.codexRole === 'auth' \|\| !card\.isConnected\) return;/);
  assert.match(surfaceSrc, /const reportBrowserLoaded = \(\) => \{\n      if \(card\.dataset\.codexRole === 'auth' \|\| !card\.isConnected\) return;/);

  // 2. Runtime execution of the exact browserLocationListener object literal from eg-desk-surface.uc.js
  const start = surfaceSrc.indexOf('    const browserLocationListener = {');
  const end = surfaceSrc.indexOf('    card._browserLocationListener = browserLocationListener;', start);
  assert.ok(start > 0 && end > start);
  const listenerSrc = surfaceSrc.slice(start, end);

  const runScenario = ({ landmarksOn, isConnected, signinSessionId = null, signinGuard = false }) => {
    const calls = [];
    const card = { id: 'card-b1', isConnected, _signinSessionId: signinSessionId, dataset: {} };
    const compiled = compileFunction(`
      ${listenerSrc}
      return browserLocationListener;
    `, [
      'ChromeUtils', 'Ci', 'card', 'reportBrowserLocation', 'reportBrowserLoaded',
      'enforceAgentNavigationGuard', 'syncBrowserStateFromBrowser', 'setBrowserLoading',
      'zoomLandmarksOnLocationChange', 'zoomContentLandmarksOn', 'signinGuardOn', 'scrubCredentialPage',
    ]);
    const listener = compiled(
      { generateQI: () => () => {} },
      { nsIWebProgressListener: { STATE_STOP: 1, STATE_IS_WINDOW: 2 } },
      card,
      (uri) => { if (!card.isConnected) return; calls.push(['reportBrowserLocation', uri]); },
      () => { if (!card.isConnected) return; calls.push(['reportBrowserLoaded']); },
      (uri) => calls.push(['enforceAgentNavigationGuard', uri]),
      (opts) => calls.push(['syncBrowserStateFromBrowser', opts]),
      (loading) => calls.push(['setBrowserLoading', loading]),
      (c, uri) => { if (!landmarksOn || !c.isConnected) return; calls.push(['zoomLandmarksOnLocationChange', uri]); },
      () => landmarksOn,
      () => signinGuard,
      (uri) => calls.push(['scrubCredentialPage', uri]),
    );
    return { listener, calls };
  };

  // Disconnected sign-in card with W6 ON: scrubs credential callback and still runs the nav guard (Main-v-17..19 review L3), blocks state sync
  const discSignin = runScenario({ landmarksOn: true, isConnected: false, signinSessionId: 'signin-1' });
  discSignin.listener.onLocationChange({ isTopLevel: true }, null, { spec: 'http://127.0.0.1:1455/callback?code=xyz' });
  assert.deepEqual(discSignin.calls, [
    ['scrubCredentialPage', 'http://127.0.0.1:1455/callback?code=xyz'],
    ['enforceAgentNavigationGuard', 'http://127.0.0.1:1455/callback?code=xyz'],
  ], 'disconnected sign-in card still scrubs credential URL, still runs the nav guard, and skips state pollution');

  // Disconnected normal card with W6 ON: only the agent navigation guard runs (Main-v-17..19 review L3); zero state mutations
  const discNormal = runScenario({ landmarksOn: true, isConnected: false });
  discNormal.listener.onLocationChange({ isTopLevel: true }, null, { spec: 'https://example.com/late' });
  discNormal.listener.onStateChange({ isTopLevel: true }, null, 1 | 2);
  assert.deepEqual(discNormal.calls, [['enforceAgentNavigationGuard', 'https://example.com/late']], 'disconnected normal card runs only the nav guard, zero state pollution');

  // Connected card with W6 ON: full normal pipeline executes
  const conn = runScenario({ landmarksOn: true, isConnected: true, signinGuard: true });
  conn.listener.onLocationChange({ isTopLevel: true }, null, { spec: 'https://example.com/ok' });
  assert.deepEqual(conn.calls.map((c) => c[0]), [
    'reportBrowserLocation',
    'zoomLandmarksOnLocationChange',
    'enforceAgentNavigationGuard',
    'syncBrowserStateFromBrowser',
    'scrubCredentialPage',
  ]);
});

// =========================================================================
// Medium-1: W14 x W6 35% board label offset double-counting & drift
// =========================================================================

test('Medium-1: W14 x W6 combined 35% board label resolution has zero multi-frame drift and never leaves coexisting offset attrs', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createCombinedSurfaceHarness(surfaceSrc, { initialLookOn: true });
  h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  h.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  const zoom = 0.35;
  const naturalHead = { left: 440, top: 850, width: 172, height: 24 };
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  const boardHead = makeNode('div', { class: 'egd-board-region-head' });
  // Simulate real Firefox CSS cascade: W14 rule has higher specificity than W6 rule
  boardHead.setRectFn(() => {
    const q = boardHead.dataset.egdFocusQuietLabelOffset === 'true' ? boardHead._egdFocusQuietLabelOffset : null;
    const w6 = boardHead.dataset.egdLandmarkLabelOffset === 'true' ? boardHead._egdLandmarkLabelOffset : null;
    const active = q || w6 || { tx: 0, ty: 0 };
    return {
      left: naturalHead.left + (Number(active.tx) || 0) * zoom,
      top: naturalHead.top + (Number(active.ty) || 0) * zoom,
      width: naturalHead.width,
      height: naturalHead.height,
    };
  });
  const boardRegion = makeNode('section', { id: 'board-logistics', class: 'egd-board-region' }, boardHead)
    .setRect({ left: 440, top: 880, width: 320, height: 180 });
  layer.appendChild(boardRegion);

  // Detail terminal card (visible to W14, not in W6 outline list) + an outline card near W14's shifted spot
  const termCard = makeNode('div', { id: 'card-terminal', class: 'egd-canvas-card egd-terminal-card' });
  const termEntry = {
    card: termCard,
    proxy: makeNode('button', { class: 'egd-semantic-proxy', hidden: true }),
    kind: 'terminal',
    level: 'detail',
    inView: true,
    rect: { x: 482, y: 700, width: 280, height: 195 },
  };
  const entries = new Map([[termCard, termEntry]]);
  const place = () => {};

  const frames = [];
  for (let frame = 0; frame < 5; frame += 1) {
    h.api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer, pan: { x: 0, y: 0 }, zoom, place });
    h.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer, zoom });
    const r = boardHead.getBoundingClientRect();
    frames.push({ left: Math.round(r.left * 100) / 100, top: Math.round(r.top * 100) / 100 });
    assert.equal(boardHead.dataset.egdFocusQuietLabelOffset, 'true', `frame ${frame}: W14 offset active`);
    assert.equal(boardHead.dataset.egdLandmarkLabelOffset, undefined, `frame ${frame}: W6 offset attr must not coexist`);
    assert.equal(
      SurfaceState.landmarkRectOverlapPx({ x: r.left, y: r.top, width: r.width, height: r.height }, termEntry.rect).area,
      0,
      `frame ${frame}: 0px overlap with detail card`,
    );
  }
  // Zero drift across all 5 consecutive frames
  for (let i = 1; i < frames.length; i += 1) {
    assert.deepEqual(frames[i], frames[0], `frame ${i} must match frame 0 with zero drift`);
  }
});

// =========================================================================
// Medium-2: W15 bridgeZoomTileAndRailCraftField steady-state no-op guard
// =========================================================================

test('Medium-2: W15 steady-state bridge updates do not re-render memo cards or refresh semantic projections', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createCombinedSurfaceHarness(surfaceSrc, { initialLookOn: true });
  h.memos.push(makeNode('div', { id: 'memo-1', class: 'egd-memo-card' }));
  h.memos.push(makeNode('div', { id: 'memo-2', class: 'egd-memo-card' }));

  // First activation: renders each memo card once and refreshes once
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });
  assert.equal(h.renderMemoCalls, 2);
  assert.equal(h.refreshCalls, 1);

  // Repeated steady-state bridge polls with flag still ON: zero re-renders, zero refreshes
  for (let i = 0; i < 5; i += 1) {
    h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });
  }
  assert.equal(h.renderMemoCalls, 2, 'steady-state bridge polls must not re-render open memo cards');
  assert.equal(h.refreshCalls, 1, 'steady-state bridge polls must not redundantly refresh projections');

  // Turning flag OFF transitions cleanly once
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
  assert.equal(h.renderMemoCalls, 4);
  assert.equal(h.refreshCalls, 2);
});

// =========================================================================
// Medium-3: W15 bridgeDesignVirtualField synchronous sync + unload observer cleanup
// =========================================================================

test('Medium-3: W15 syncs synchronously on bridgeDesignVirtualField toggle and cleans MutationObserver on unload even when designVirtual=off', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

  // 1. Synchronous look toggle via bridgeDesignVirtualField (no MutationObserver trigger needed)
  const h = createCombinedSurfaceHarness(surfaceSrc, { initialLookOn: false });
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });
  assert.equal(h.api.zoomTileAndRailCraftOn(), false);
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), false);

  // Verify MutationObserver AND unload listener are BOTH registered when cap=on, designVirtual=off
  assert.equal(h.observers.length, 1);
  assert.equal(h.observers[0].disconnected, false);
  assert.equal(h.win.listenerCount('unload'), 1, 'unload listener must be bound even when designVirtual=off');

  // Flip designVirtual ON via bridgeDesignVirtualField -> W15 activates synchronously!
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });
  assert.equal(h.api.zoomTileAndRailCraftOn(), true);
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), true);

  // Flip designVirtual OFF via bridgeDesignVirtualField -> W15 deactivates synchronously!
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
  assert.equal(h.api.zoomTileAndRailCraftOn(), false);
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), false);

  // 2. Firing unload while cap=on, designVirtual=off disconnects the MutationObserver cleanly
  h.win.dispatchEvent({ type: 'unload' });
  assert.equal(h.observers[0].disconnected, true, 'unload must disconnect W15 look observer when designVirtual=off');
  assert.equal(h.win.listenerCount('unload'), 0);

  // 3. Re-enabling then disabling capability removes unload listener and disconnects observer
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });
  assert.equal(h.win.listenerCount('unload'), 1);
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
  assert.equal(h.observers.at(-1).disconnected, true);
  assert.equal(h.win.listenerCount('unload'), 0);
});

// =========================================================================
// Low-1: antigravity-engine-adapter resumeThread validateResumeCwd checks !isProcUsable
// =========================================================================

test('Low-1: antigravity-engine-adapter resumeThread revalidates neutral cwd when proc is non-exited but client state !== ready', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-r3-low1-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const spawnedCwds = [];
  let clientState = 'ready';
  let spawnIdx = 0;

  const readySnapshot = () => ({
    installed: true,
    executablePath: process.execPath,
    version: '1.20.0',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'oauth', label: 'Google', account: 'local-account', planType: 'pro' },
    models: {
      defaultModelId: 'gemini-2.5-pro',
      models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }],
    },
  });

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    resolveExecutable: () => process.execPath,
    dataDir: tmpDir,
    createClient: ({ cwd }) => {
      spawnedCwds.push(cwd);
      const idx = ++spawnIdx;
      return {
        state: () => (idx === 1 ? clientState : 'ready'),
        info: () => ({ supportsLoadSession: true, agentCapabilities: { loadSession: true } }),
        capabilities: () => ({ loadSession: true }),
        async start() { return { agentCapabilities: { loadSession: true } }; },
        async newSession() { return { sessionId: `ag-sess-${idx}`, models: { currentModelId: 'gemini-2.5-pro' }, configOptions: [] }; },
        async loadSession({ sessionId }) { return { sessionId, models: { currentModelId: 'gemini-2.5-pro' }, configOptions: [] }; },
        async setModel() {},
        async close() {},
        respond() {},
      };
    },
  });
  t.after(() => adapter.dispose());

  // 1. Start a thread -> gets a clean managed neutral folder
  const started = await adapter.startThread({});
  const firstCwd = started.cwd;
  assert.equal(spawnedCwds.length, 1);

  // 2. Simulate proc NOT exited yet, but client.state() degraded to 'closing' (so isProcUsable === false),
  //    AND the neutral folder is gone, so validateResumeCwd returns false: without the check it would work in a folder that is not there.
  //    A file the conversation made there itself is no such reason (r1224, helper/egdesk-r1224-antigravity-talk.test.mjs): its own folder is opened again.
  clientState = 'closing';
  fs.rmdirSync(firstCwd);

  const resumed = await adapter.resumeThread({ threadId: started.thread.id });
  assert.equal(spawnedCwds.length, 2, 'unusable proc triggers fresh spawn');
  assert.equal(spawnedCwds[1], resumed.cwd);
  assert.equal(fs.existsSync(resumed.cwd), true, 'a managed neutral cwd must be revalidated and replaced when !isProcUsable');
  assert.deepEqual(fs.readdirSync(resumed.cwd), [], 'replacement neutral folder is empty');
});

// =========================================================================
// Low-2: W15 redactSensitiveInlineText masks unquoted multi-word secrets
// =========================================================================

test('Low-2: W15 redactSensitiveInlineText masks unquoted multi-word secrets through end of line while preserving quoted and multi-line structure', () => {
  const multiWord = ZoomTileRailCraft.redactSensitiveInlineText('password: my secret phrase');
  assert.equal(multiWord, 'password: ***');
  assert.doesNotMatch(multiWord, /my|secret|phrase/);

  const spacedEq = ZoomTileRailCraft.redactSensitiveInlineText('API_KEY = alpha beta gamma');
  assert.equal(spacedEq, 'API_KEY = ***');
  assert.doesNotMatch(spacedEq, /alpha|beta|gamma/);

  const quoted = ZoomTileRailCraft.redactSensitiveInlineText('password: "my secret phrase" and note');
  assert.equal(quoted, 'password: *** and note');
  assert.doesNotMatch(quoted, /my|secret|phrase/);

  const memo = ZoomTileRailCraft.sanitizeMemoPreviewLines(
    '체크 항목\npassword: my secret phrase\n다음 회의 3시',
    { maxLines: 3 },
  );
  assert.deepEqual(memo.lines, ['체크 항목', 'password: ***', '다음 회의 3시']);
  assert.doesNotMatch(memo.lines.join(' '), /my|secret|phrase/);
});

// =========================================================================
// Off-path byte-identity proof (git show BASE_COMMIT vs pinned CANDIDATE_COMMIT)
// =========================================================================

test('R3-v-w14w15-fix off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  if (!baseJs.ok) return t.skip(baseJs.reason);
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  if (!candJs.ok) return t.skip(candJs.reason);

  // 1. Only the 3 existing-flag production files changed (no new flags, no CSS edits, no bridge edits)
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter((f) => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/antigravity-engine-adapter.mjs',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
  ]);

  // 2. CSS, bridge, and BRIDGE_COMPOSITION are 100% byte-identical to BASE_COMMIT
  for (const untouched of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    const b = gitShow(BASE_COMMIT, untouched);
    const c = gitShow(CANDIDATE_COMMIT, untouched);
    assert.ok(b.ok && c.ok);
    assert.equal(c.out, b.out, `${untouched} is 100% byte-identical to B`);
  }

  // 3. eg-desk-surface.uc.js outside existing W6/W14/W15 blocks & default-off hooks is byte-identical to BASE_COMMIT
  const stripExistingFlagSections = (src) => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS \(default off\)[^\n]*/g, '')
    .replace(/\n[^\n]*\/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME \(default off\)[^\n]*/g, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_TILE_AND_RAIL_CRAFT \(default off\)[^\n]*/g, '');
  assert.equal(
    stripExistingFlagSections(candJs.out),
    stripExistingFlagSections(baseJs.out),
    'eg-desk-surface.uc.js outside W6/W14/W15 existing-flag sections is byte-identical to B',
  );

  // 4. Hook scope invariant holds on CANDIDATE_COMMIT
  assert.deepEqual(scopeProblems(candJs.out).problems, []);

  // 5. Runtime flag-OFF execution on materialized CANDIDATE_COMMIT vs BASE_COMMIT matches byte-for-byte
  const runOff = (src) => {
    const h = createCombinedSurfaceHarness(src, { initialLookOn: true });
    const f6 = h.api.bridgeZoomContentLandmarksField({ capabilities: {} });
    const f14 = h.api.bridgeFocusViewQuietChromeField({ capabilities: {} });
    const f15 = h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
    return JSON.stringify({
      f6, f14, f15,
      rootClasses: h.rootEl.classList.value,
      refreshCalls: h.refreshCalls,
      renderMemoCalls: h.renderMemoCalls,
      unloadListeners: h.win.listenerCount('unload'),
      observers: h.observers.length,
    });
  };
  assert.equal(runOff(candJs.out), runOff(baseJs.out), 'runtime flag-OFF state matches B byte-for-byte');
});
