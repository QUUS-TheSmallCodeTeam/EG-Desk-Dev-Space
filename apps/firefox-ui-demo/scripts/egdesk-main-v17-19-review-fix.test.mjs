// Main-v-17..19 independent review fix regression tests: 5 defects (2 Medium, 3 Low), all fixed behind
// existing default-off flags (no new flags, so helper/egdesk-real-engine-check.mjs BRIDGE_COMPOSITION is unchanged).
//   M1 Zoom Tile/Rail Craft: off must not import the chrome:// module.
//   M2 Progressive Disclosure (S11): off branch must not touch DOM it does not own (W12 calm data-egd-engine-error).
//   L1 landmark favicon block list: .lan .corp .intranet .private.
//   L2 EGDeskDebugInspector isSensitiveKey: plural keys (tokens, secrets, passwords, refreshTokens).
//   L3 Zoom landmark location change: a detached card still gets enforceAgentNavigationGuard.
// Includes the V9 hook scope check and the git show off-path proof against base commit B
// (b4a3997aa9f0d78a9cf57769afb10e9d44cda35f) versus the pinned implementation commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ZoomTileRailCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');

const BASE_COMMIT = 'b4a3997aa9f0d78a9cf57769afb10e9d44cda35f';
// Pinned right after the implementation commit (second commit of the two-step flow).
const CANDIDATE_COMMIT = '2055b09f289b9f0d10063d34a1385483ed07132d';

const SURFACE_JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const surfaceJsSrc = fs.readFileSync(path.join(APP_DIR, SURFACE_JS_REL), 'utf8').replace(/\r\n/g, '\n');

class FakeNode {
  constructor(tag, props = {}, children = []) {
    this.nodeType = 1;
    this.tagName = String(tag || 'div').toUpperCase();
    this.id = '';
    this.attrs = new Map();
    this.dataset = {};
    this.classes = new Set();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.isConnected = true;
    this.hidden = false;
    this.title = '';
    this.tabIndex = 0;
    this.onclick = null;
    this.onerror = null;
    this.style = {
      _map: new Map(),
      setProperty(k, v) { this._map.set(k, String(v)); },
      getPropertyValue(k) { return this._map.get(k) || ''; },
      removeProperty(k) { this._map.delete(k); },
    };
    this.classList = {
      add: (...cs) => { for (const c of cs) if (c) this.classes.add(c); },
      remove: (...cs) => { for (const c of cs) this.classes.delete(c); },
      contains: c => this.classes.has(c),
      toggle: (c, force) => {
        if (force === true) { this.classes.add(c); return true; }
        if (force === false) { this.classes.delete(c); return false; }
        if (this.classes.has(c)) { this.classes.delete(c); return false; }
        this.classes.add(c);
        return true;
      },
    };
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class' || k === 'className') {
        for (const c of String(v).split(/\s+/).filter(Boolean)) this.classes.add(c);
      } else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv == null) continue;
          this.dataset[dk] = String(dv);
          this.attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
        }
      } else if (k === 'id') {
        this.id = String(v);
        this.attrs.set('id', String(v));
      } else if (k === 'title') {
        this.title = String(v);
      } else if (k === 'onclick') {
        this.onclick = v;
      } else if (k === 'tabindex') {
        this.tabIndex = Number(v);
      } else {
        this.setAttribute(k, v);
      }
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') {
        this.children.push({ nodeType: 3, textContent: String(ch) });
      } else {
        this.appendChild(ch);
      }
    }
  }
  get textContent() { return this.children.map(c => c.textContent || '').join(''); }
  set textContent(v) { this.children = v === '' || v == null ? [] : [{ nodeType: 3, textContent: String(v) }]; }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const elems = this.parentNode.children.filter(c => c.nodeType === 1);
    const idx = elems.indexOf(this);
    return idx > 0 ? elems[idx - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const elems = this.parentNode.children.filter(c => c.nodeType === 1);
    const idx = elems.indexOf(this);
    return idx >= 0 && idx + 1 < elems.length ? elems[idx + 1] : null;
  }
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(replacement) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) {
      replacement.parentNode = this.parentNode;
      this.parentNode.children.splice(idx, 1, replacement);
      this.parentNode = null;
    }
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }
  matches(sel) {
    return sel.split(',').map(s => s.trim()).some(part => {
      if (!part) return false;
      const simple = part.split(/\s+/).pop();
      const idMatch = simple.match(/#([A-Za-z0-9_-]+)/);
      if (idMatch && this.id !== idMatch[1]) return false;
      for (const m of simple.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
        if (!this.classes.has(m[1])) return false;
      }
      for (const m of simple.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
        if (!this.hasAttribute(m[1])) return false;
        if (m[2] !== undefined && this.getAttribute(m[1]) !== m[2]) return false;
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const ch of node.children) {
        if (ch.nodeType !== 1) continue;
        if (ch.matches(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
}

const mkEl = (tag, props = {}, ...children) => new FakeNode(tag, props, children);
function makeS11Harness({
  virtualOn = true,
  initialPrefs = {},
  initialBrowserFocus = true,
  browserCardId = null,
  cards = [],
  threads = [],
  engines = [],
  authStatus = { isLoggedIn: true },
  connected = true,
  localHistoryStatus = 'idle',
  agenda = null,
  boards = null,
  resourceGadget = null,
  recoveryOpener = null,
  recoveryCount = 0,
  railRightChildren = [],
  engineChips = [],
  dockMenu = null,
  onRovingSync = null,
} = {}) {
  const root = mkEl('html');
  const prefs = new Map(Object.entries(initialPrefs));
  const prefWrites = [];
  let lookOn = virtualOn;
  let currentDockMenu = dockMenu;
  const rovingSyncs = [];

  const rail = mkEl('header', { id: 'egd-desk-rail' });
  for (const child of railRightChildren) rail.appendChild(child);
  if (recoveryOpener) rail.appendChild(recoveryOpener);
  if (resourceGadget) rail.appendChild(resourceGadget);
  const dock = mkEl('nav', { id: 'egd-dock' });

  const state = {
    surface: { initialBrowserFocus, browserCardId },
    codex: {
      engines,
      threads,
      authStatus,
      activeThreadId: threads[0]?.id || null,
      connected,
      localHistoryStatus,
    },
    agenda: agenda || { hasSavedState: false },
    boards: boards || { projections: {} },
  };
  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => { prefWrites.push(['set', k, v]); prefs.set(k, v); },
      clearUserPref: k => { prefWrites.push(['clear', k]); prefs.delete(k); },
    },
  });
  const doc = {
    documentElement: root,
    getElementById: id => {
      if (id === 'egd-dock-menu') return currentDockMenu;
      if (id === 'egd-desk-rail') return rail;
      if (id === 'egd-dock') return dock;
      if (id === 'egd-desk-menu-open') return rail.querySelector('#egd-desk-menu-open');
      if (id === 'egd-recovery-open') return recoveryOpener || rail.querySelector('#egd-recovery-open');
      return null;
    },
    querySelector: sel => {
      if (sel.includes('egd-resource-gadget')) return resourceGadget;
      if (sel.includes('minimap')) return rail.querySelector(sel);
      return null;
    },
    querySelectorAll: sel => {
      if (sel === '.egd-canvas-card') return cards;
      if (sel === '.egd-codex-engine-chip') return engineChips;
      if (sel.includes('egd-rail-icon')) return rail.querySelectorAll('.egd-rail-icon');
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const domQueries = [];
  for (const fn of ['querySelector', 'querySelectorAll']) {
    const orig = doc[fn];
    doc[fn] = sel => { domQueries.push([fn, sel]); return orig(sel); };
  }
  const jsBlock = surfaceJsSrc.match(/\/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/)?.[0];
  assert.ok(jsBlock, 'S11 JS block present');
  const api = compileFunction(
    `${jsBlock}\nreturn { progressiveDisclosureCaptureBootPrefs, bridgeProgressiveDisclosureField, syncProgressiveDisclosureActive, progressiveDisclosureOn, progressiveDisclosureOnSignal, progressiveDisclosureOnLocalHistoryReady, progressiveDisclosureOnResourceSnapshot, progressiveDisclosureMarkEngineChip, progressiveDisclosureSyncMountedEngineChips, progressiveDisclosureSyncRecoveryAttention, progressiveDisclosureMountDockMenu, progressiveDisclosureOnUnload };`,
    ['window', 'document', 'state', 'el', 'deskIcon', 'servicesRef', 'SurfaceState', 'ChatState', 'designVirtualWatch', 'syncRovingGroupsWithin', 'recoveryStore', 'ChromeUtils', 'console', 'TAG', 'EGDESK_START_URI', 'AGENDA_STORAGE_PREF', 'SURFACE_LIFECYCLE_PREF', 'DESK_SESSION_PREF'],
  )(
    { addEventListener() {}, removeEventListener() {} },
    doc,
    state,
    mkEl,
    name => mkEl('i', { data: { icon: name } }),
    servicesRef,
    SurfaceState,
    ChatState,
    { isOn: () => lookOn },
    bar => {
      rovingSyncs.push(bar?.id || 'unknown');
      if (typeof onRovingSync === 'function') onRovingSync(bar);
    },
    () => ({ list: () => Array.from({ length: recoveryCount }, (_, i) => ({ key: `rec-${i}` })) }),
    { importESModule: () => PD },
    { warn() {} },
    'd2-rev-s11',
    'chrome://userchrome/content/egdesk-start.html',
    'egdesk.agendaState.v1',
    'egdesk.surfaceLifecycle.v1',
    'egdesk.deskSession.v1',
  );
  return {
    api,
    root,
    state,
    prefs,
    prefWrites,
    rovingSyncs,
    domQueries,
    setLookOn: v => { lookOn = Boolean(v); },
  };
}

// =========================================================================
// M1. Zoom Tile/Rail Craft: no chrome:// module import while off
// =========================================================================

function makeZoomCraftHarness() {
  const importCalls = [];
  const root = mkEl('html');
  const doc = {
    documentElement: root,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const block = surfaceJsSrc.match(/  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-END/)?.[0];
  assert.ok(block, 'ZOOMTILERAIL JS block present');
  const state = { codex: {}, refreshSemanticProjections() {} };
  const api = compileFunction(
    `${block}\nreturn { zoomTileRailCraftModule, zoomTileAndRailCraftEnabled, bridgeZoomTileAndRailCraftField, zoomTileAndRailCraftOn };`,
    ['document', 'window', 'state', 'el', 'deskIcon', 'designVirtualWatch', 'SurfaceState', 'ScreenshotMask', 'ChromeUtils', 'TAG', 'console'],
  )(
    doc,
    { addEventListener() {}, removeEventListener() {} },
    state,
    mkEl,
    name => mkEl('i', { data: { icon: name } }),
    { isOn: () => true },
    SurfaceState,
    ScreenshotMask,
    { importESModule: url => { importCalls.push(url); return ZoomTileRailCraft; } },
    'mn-v17-19-m1',
    { warn() {} },
  );
  return { api, importCalls, root, state };
}

test('M1 [Zoom Tile/Rail Craft]: while off (null/undefined/empty/false capability) no chrome:// module import happens', () => {
  const h = makeZoomCraftHarness();
  for (const bridge of [null, undefined, {}, { capabilities: {} }, { capabilities: { zoomTileAndRailCraft: false } }, { capabilities: { zoomTileAndRailCraft: 'true' } }]) {
    assert.equal(h.api.zoomTileAndRailCraftEnabled(bridge), false);
    assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField(bridge), {});
  }
  assert.equal(h.api.zoomTileAndRailCraftOn(), false);
  assert.deepEqual(h.importCalls, [], 'the chrome:// module is not imported while the capability is off');
  assert.equal(h.root.classList.contains('egd-zoom-tile-rail-craft'), false);
});

test('M1 [Zoom Tile/Rail Craft]: capability on imports once and enables; later off still reads the loaded module without another import', () => {
  const h = makeZoomCraftHarness();
  const on = { capabilities: { zoomTileAndRailCraft: true } };
  assert.equal(h.api.zoomTileAndRailCraftEnabled(on), true);
  assert.equal(h.importCalls.length, 1);
  assert.match(h.importCalls[0], /EGDeskZoomTileRailCraft\.sys\.mjs$/);
  assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField(on), { zoomTileAndRailCraftUi: true });
  assert.equal(h.api.zoomTileAndRailCraftOn(), true);
  assert.equal(h.root.classList.contains('egd-zoom-tile-rail-craft'), true, 'on behavior preserved: root class applied');
  assert.equal(h.importCalls.length, 1, 'module cached after the first load');
  // Now off: the loaded module is consulted (false) and the class is removed; no second import.
  assert.equal(h.api.zoomTileAndRailCraftEnabled({ capabilities: {} }), false);
  assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} }), {}, 'no stale key written because the Ui key was never set on state.codex in this harness');
  assert.equal(h.root.classList.contains('egd-zoom-tile-rail-craft'), false);
  assert.equal(h.importCalls.length, 1);
});

// =========================================================================
// M2. Progressive Disclosure off branch touches no DOM it does not own
// =========================================================================

test('M2 [S11]: PD never active -> bridge/sync off performs zero querySelector(All) and leaves a W12 calm data-egd-engine-error chip untouched', () => {
  const calmChip = mkEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex', egdEngineError: 'true', egdP7Fact: 'true' } });
  const gadget = mkEl('div', { class: 'egd-resource-gadget', data: { egdResourceAlert: 'true', egdResourceSeverity: 'warn' } });
  const h = makeS11Harness({ engineChips: [calmChip], resourceGadget: gadget });
  for (let i = 0; i < 3; i++) {
    h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
    h.api.syncProgressiveDisclosureActive(null);
  }
  assert.deepEqual(h.domQueries, [], 'no querySelector/querySelectorAll while PD was never active');
  assert.equal(calmChip.getAttribute('data-egd-engine-error'), 'true', 'W12 calm engine-error survives PD sync off');
  assert.equal(calmChip.getAttribute('data-egd-p7-fact'), 'true');
  assert.equal(gadget.dataset.egdResourceAlert, 'true', 'resource alert owned by someone else is untouched');
  assert.equal(h.prefWrites.length, 0);
});

test('M2 [S11]: after PD was active, turning it off clears only the engine-error PD set; calm-owned markers stay', () => {
  const pdChip = mkEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  const chips = [pdChip];
  const h = makeS11Harness({
    engineChips: chips,
    threads: [{ id: 't1', engineId: 'codex' }],
    engines: [{ id: 'codex', status: 'loginRequired' }],
    authStatus: { isLoggedIn: false },
    connected: false,
  });
  const on = { capabilities: { progressiveDisclosure: true }, engines: [{ id: 'codex', status: 'loginRequired' }], auth: { isLoggedIn: false }, connected: false };
  h.api.bridgeProgressiveDisclosureField(on);
  assert.equal(pdChip.getAttribute('data-egd-engine-error'), 'true', 'on behavior preserved: PD marks the chip');
  // A chip mounted later whose attribute comes from W12 calm (PD never set it).
  const calmChip = mkEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex', egdEngineError: 'true', egdP7Fact: 'true' } });
  chips.push(calmChip);
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(pdChip.getAttribute('data-egd-engine-error'), null, 'PD-owned attribute cleared on off');
  assert.equal(calmChip.getAttribute('data-egd-engine-error'), 'true', 'calm-owned attribute stays after PD off');
  assert.equal(calmChip.getAttribute('data-egd-p7-fact'), 'true');
});

test('M2 [S11]: PD-owned chip that W12 calm also marked (p7 fact present) keeps the attribute after PD off', () => {
  const chip = mkEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  const h = makeS11Harness({ engineChips: [chip], threads: [{ id: 't1', engineId: 'codex' }], connected: false, authStatus: { isLoggedIn: false } });
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, connected: false, engines: [] });
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true');
  chip.setAttribute('data-egd-p7-fact', 'true'); // W12 calm now also marks it
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true', 'calm fact keeps the shared attribute');
});

test('M2 [S11]: unload resets the ever-active marker so a later off sync is DOM-free again', () => {
  const h = makeS11Harness({});
  h.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [] });
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.ok(h.domQueries.length > 0, 'once active, the off sync still cleans up');
  h.api.progressiveDisclosureOnUnload();
  h.domQueries.length = 0;
  h.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.deepEqual(h.domQueries, []);
});

// =========================================================================
// L1. Landmark favicon block list: internal-network suffixes
// =========================================================================

test('L1 [W6]: landmark favicon is blocked for .lan .corp .intranet .private hosts and still allowed for public hosts', () => {
  const faviconFor = (host, url) => SurfaceState.buildCardLandmarkModel({ kind: 'browser', title: 'T', host, faviconUrl: url }).faviconUrl;
  for (const host of ['router.lan', 'nas.corp', 'wiki.intranet', 'files.private', 'ROUTER.LAN', 'router.lan.']) {
    assert.equal(faviconFor(host, `https://${host.replace(/\.$/, '')}/favicon.ico`), '', `${host} blocked`);
  }
  for (const host of ['.localhost', '.local', '.internal', '.localdomain']) {
    assert.equal(faviconFor(`x${host}`, `https://x${host}/favicon.ico`), '', `existing suffix x${host} still blocked`);
  }
  assert.equal(faviconFor('developer.mozilla.org', 'https://developer.mozilla.org/favicon.ico'), 'https://developer.mozilla.org/favicon.ico');
  assert.equal(faviconFor('lan.example.com', 'https://lan.example.com/favicon.ico'), 'https://lan.example.com/favicon.ico', 'a label named lan on a public domain is not a suffix match');
});

// =========================================================================
// L2. isSensitiveKey plural forms
// =========================================================================

test('L2 [debug inspector]: isSensitiveKey catches plural keys; counters and benign keys stay readable', () => {
  for (const sensitive of [
    'tokens', 'secrets', 'passwords', 'refreshTokens', 'accessTokens', 'authTokens', 'api_tokens', 'bearer-tokens',
    'userPasswords', 'clientSecrets', 'apiKeys_list', 'api_keys', 'privateKeys', 'passwds', 'cookies',
    // singular behavior preserved
    'token', 'secret', 'password', 'refreshToken', 'authToken', 'x-api-key',
  ]) {
    assert.equal(Inspector.isSensitiveKey(sensitive), true, `must flag ${sensitive}`);
  }
  for (const benign of [
    'inputTokens', 'outputTokens', 'totalTokens', 'maxTokens', 'promptTokens', 'completion_tokens', 'cachedTokens',
    'status', 'keys', 'keyboardHint', 'itemKey', 'class', 'process', 'address', 'items', 'authFailed',
  ]) {
    assert.equal(Inspector.isSensitiveKey(benign), false, `must not flag ${benign}`);
  }
  const sanitized = Inspector.sanitizeDebugValue({ tokens: ['a'], refreshTokens: 'r', secrets: { x: 1 }, passwords: 'p', inputTokens: 12, name: 'ok' });
  const dump = JSON.stringify(sanitized);
  assert.equal(/"(?:tokens|refreshTokens|secrets|passwords)"/.test(dump), false, dump);
  assert.match(dump, /inputTokens/);
  assert.match(dump, /"name":"ok"/);
});

// =========================================================================
// L3. Detached Zoom landmark card still gets the agent navigation guard
// =========================================================================

function extractLocationListenerSource(src) {
  const start = src.indexOf('    const scrubCredentialPage = (spec) => {');
  assert.ok(start > 0, 'scrubCredentialPage found');
  const stateChange = src.indexOf('      onStateChange(webProgress, _request, stateFlags) {', start);
  assert.ok(stateChange > start, 'onStateChange found after onLocationChange');
  return `${src.slice(start, stateChange)}    };\n    return browserLocationListener;`;
}

function runLocationChange(src, { zoomOn, connected, signin = false, spec = 'https://evil.example.test/x' }) {
  const calls = [];
  const card = { id: 'card-l3', isConnected: connected, _signinSessionId: signin ? 'sess-1' : null };
  const browserState = { history: ['https://a.example.test'], title: 'x', uri: spec };
  const make = compileFunction(extractLocationListenerSource(src), [
    'ChromeUtils', 'SurfaceState', 'browserState', 'xulBrowser', 'navigateBrowser', 'syncBrowserChrome',
    'card', 'reportBrowserLocation', 'zoomLandmarksOnLocationChange', 'zoomContentLandmarksOn', 'signinGuardOn',
    'enforceAgentNavigationGuard', 'syncBrowserStateFromBrowser', 'TAG', 'console',
  ]);
  const listener = make(
    { generateQI: () => ({}) },
    { credentialBearingUrl: u => /callback\?code=/.test(String(u)) },
    browserState,
    { browsingContext: null },
    (...a) => calls.push(['navigateBrowser', ...a.map(x => (typeof x === 'object' ? JSON.stringify(x) : x))]),
    () => calls.push(['syncBrowserChrome']),
    card,
    s => calls.push(['reportBrowserLocation', s]),
    (c, s) => calls.push(['zoomLandmarksOnLocationChange', c.id, s]),
    () => zoomOn,
    () => false,
    s => calls.push(['enforceAgentNavigationGuard', s]),
    () => calls.push(['syncBrowserStateFromBrowser']),
    'mn-l3',
    { warn() {} },
  );
  listener.onLocationChange({ isTopLevel: true }, null, { spec });
  return calls;
}

test('L3 [Zoom landmarks]: with the flag on, a detached card still runs enforceAgentNavigationGuard, then stops', () => {
  const calls = runLocationChange(surfaceJsSrc, { zoomOn: true, connected: false });
  const names = calls.map(c => c[0]);
  assert.ok(names.includes('enforceAgentNavigationGuard'), 'guard runs for a detached card');
  assert.deepEqual(calls.find(c => c[0] === 'enforceAgentNavigationGuard'), ['enforceAgentNavigationGuard', 'https://evil.example.test/x']);
  assert.equal(names.includes('syncBrowserStateFromBrowser'), false, 'the detached card still stops before the rest of the sync');
});

test('L3 [Zoom landmarks]: with the flag on, a detached sign-in card is scrubbed and still guarded; a connected card keeps its full path', () => {
  const calls = runLocationChange(surfaceJsSrc, { zoomOn: true, connected: false, signin: true, spec: 'https://app.example.test/callback?code=abc' });
  const names = calls.map(c => c[0]);
  assert.ok(names.includes('navigateBrowser'), 'credential page scrubbed');
  assert.ok(names.includes('enforceAgentNavigationGuard'));
  const connectedCalls = runLocationChange(surfaceJsSrc, { zoomOn: true, connected: true });
  assert.deepEqual(connectedCalls.map(c => c[0]), ['reportBrowserLocation', 'zoomLandmarksOnLocationChange', 'enforceAgentNavigationGuard', 'syncBrowserStateFromBrowser']);
});

// =========================================================================
// V9 hook scope
// =========================================================================

test('V9 hook scope check passes cleanly after the Main-v-17..19 review fixes', () => {
  const { problems } = scopeProblems(surfaceJsSrc);
  assert.deepEqual(problems, []);
});

// =========================================================================
// Off-path identity (git show BASE_COMMIT vs pinned CANDIDATE_COMMIT)
// =========================================================================

function isGuardError(err) {
  return /EGUARD|EPERM|EACCES|not permitted|blocked/i.test(`${err?.message || ''} ${err?.stderr || ''}`);
}

function gitShow(ref, relPath) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${relPath}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }).replace(/\r\n/g, '\n');
}

function materializeWithDeps(ref, workDir, subDir, entries) {
  const seen = new Set();
  const copy = rel => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = gitShow(ref, rel);
    const dest = path.join(workDir, subDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, 'utf8');
    for (const m of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
      copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
    }
  };
  for (const e of entries) copy(e);
  return path.join(workDir, subDir);
}

// The intended edits, reversed: candidate source minus these hunks must equal B byte for byte.
function revertIntendedSurfaceEdits(src) {
  const swaps = [
    [
      "    // Off with the module never loaded: do not import the chrome:// module just to learn it is off.\n    if (bridgeState?.capabilities?.zoomTileAndRailCraft !== true && !zoomTileRailCraftMod) return false;\n",
      '',
    ],
    [
      "  let progressiveDisclosureEverActive = false; // set once PD was active; until then the off branch touches no DOM it does not own\n  const progressiveDisclosureOwnedErrorChips = new WeakSet(); // chips whose data-egd-engine-error PD set itself (W12 calm sets the same attribute with data-egd-p7-fact)\n",
      '',
    ],
    [
      "        chip.setAttribute('data-egd-engine-error', 'true');\n        progressiveDisclosureOwnedErrorChips.add(chip);\n      } else {\n        chip.removeAttribute('data-egd-engine-error');\n        progressiveDisclosureOwnedErrorChips.delete(chip);\n",
      "        chip.setAttribute('data-egd-engine-error', 'true');\n      } else {\n        chip.removeAttribute('data-egd-engine-error');\n",
    ],
    [
      "          if (progressiveDisclosureOwnedErrorChips.has(chip)) {\n            progressiveDisclosureOwnedErrorChips.delete(chip);\n            if (!chip.hasAttribute?.('data-egd-p7-fact') && chip.hasAttribute?.('data-egd-engine-error')) chip.removeAttribute('data-egd-engine-error');\n          }\n",
      "          if (chip.hasAttribute?.('data-egd-engine-error')) chip.removeAttribute('data-egd-engine-error');\n",
    ],
    ["      progressiveDisclosureEverActive = true;\n", ''],
    [
      "      if (progressiveDisclosureEverActive) {\n        progressiveDisclosureSyncMinimapTag(mod, false);\n        progressiveDisclosureSyncResourceAlert();\n        progressiveDisclosureSyncMountedEngineChips(false);\n      }\n",
      "      progressiveDisclosureSyncMinimapTag(mod, false);\n      progressiveDisclosureSyncResourceAlert();\n      progressiveDisclosureSyncMountedEngineChips(false);\n",
    ],
    ["    progressiveDisclosureEverActive = false;\n", ''],
    [
      "        if (typeof zoomContentLandmarksOn === 'function' && zoomContentLandmarksOn() && !card.isConnected) enforceAgentNavigationGuard(location?.spec || ''); // EGDESK_ZOOM_CONTENT_LANDMARKS (default off); a detached card still gets the agent navigation guard\n",
      '',
    ],
  ];
  let out = src;
  for (const [from, to] of swaps) {
    assert.ok(out.includes(from), `intended hunk present: ${from.slice(0, 60)}`);
    out = out.replace(from, to);
  }
  return out;
}

test('off-path identity (git show BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after the implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only the three expected production files changed (zero new flags, zero CSS/bridge/registration changes)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  assert.deepEqual(changed.filter(f => !f.endsWith('.test.mjs')).sort(), [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskDebugInspector.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);
  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
    'overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} byte-identical to B`);
  }

  // 2. The surface JS differs from B only by the intended hunks, outside the touched functions byte for byte.
  assert.equal(revertIntendedSurfaceEdits(gitShow(CANDIDATE_COMMIT, SURFACE_JS_REL)), gitShow(BASE_COMMIT, SURFACE_JS_REL));

  // 3. Flag-off runtime outputs of the touched modules match B
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mn-v17-19-off-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const entries = ['overlay/resources/EGDeskSurfaceState.sys.mjs', 'overlay/resources/EGDeskDebugInspector.sys.mjs'];
  const baseDir = materializeWithDeps(BASE_COMMIT, tmpDir, 'base', entries);
  const candDir = materializeWithDeps(CANDIDATE_COMMIT, tmpDir, 'cand', entries);
  const load = (dir, rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const [baseSurface, candSurface] = await Promise.all([load(baseDir, entries[0]), load(candDir, entries[0])]);
  const [baseInsp, candInsp] = await Promise.all([load(baseDir, entries[1]), load(candDir, entries[1])]);
  assert.equal(candSurface.zoomContentLandmarksEnabled({ capabilities: {} }), baseSurface.zoomContentLandmarksEnabled({ capabilities: {} }));
  for (const host of ['developer.mozilla.org', 'docs.example.com', 'example.org']) {
    const input = { kind: 'browser', title: 'MDN', host, faviconUrl: `https://${host}/favicon.ico` };
    assert.equal(JSON.stringify(candSurface.buildCardLandmarkModel(input)), JSON.stringify(baseSurface.buildCardLandmarkModel(input)));
  }
  assert.equal(candInsp.unifiedDebugDrawerEnabled({ capabilities: {} }), baseInsp.unifiedDebugDrawerEnabled({ capabilities: {} }));
  for (const key of ['status', 'version', 'authToken', 'refreshToken', 'x-api-key', 'inputTokens', 'itemKey', 'password', 'roomName']) {
    assert.equal(candInsp.isSensitiveKey(key), baseInsp.isSensitiveKey(key), `isSensitiveKey(${key}) unchanged for non-plural keys`);
  }
  const sample = { status: 'ok', inputTokens: 3, authToken: 'x', nested: { version: 2 } };
  assert.equal(JSON.stringify(candInsp.sanitizeDebugValue(sample)), JSON.stringify(baseInsp.sanitizeDebugValue(sample)));

  // 4. Location-change listener trace with the flag off is identical to B for connected and detached cards
  const baseSrc = gitShow(BASE_COMMIT, SURFACE_JS_REL);
  const candSrc = gitShow(CANDIDATE_COMMIT, SURFACE_JS_REL);
  for (const connected of [true, false]) {
    for (const signin of [false, true]) {
      assert.deepEqual(
        runLocationChange(candSrc, { zoomOn: false, connected, signin }),
        runLocationChange(baseSrc, { zoomOn: false, connected, signin }),
        `flag-off location trace identical (connected=${connected}, signin=${signin})`,
      );
    }
  }
});
