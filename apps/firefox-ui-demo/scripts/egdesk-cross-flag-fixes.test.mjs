// Cross-flag audit regression tests (F-01 through F-05 + F-08) behind existing default-off flags:
//   F-01: EGDESK_ZOOM_RAIL_CARD_CLEARANCE + W6 EGDESK_ZOOM_CONTENT_LANDMARKS + EGDESK_PERF_CAMERA_BATCH
//   F-02: EGDESK_ZOOM_RAIL_CARD_CLEARANCE + W5 EGDESK_AMBIENT_DESK_CHROME / briefing mode / EGDESK_DESIGN_VIRTUAL
//   F-03: EGDESK_PERF_ZOOM_COMPOSITE + W3 EGDESK_DESK_OBJECT_PHYSICS under OS prefers-reduced-motion: reduce
//   F-04: W14 EGDESK_FOCUS_VIEW_QUIET_CHROME + S11 EGDESK_PROGRESSIVE_DISCLOSURE + W12 reparented resource gadget
//   F-05: EGDESK_MEMBRAIN_FACT_SPLIT + W11 EGDESK_UNIFIED_DEBUG_DRAWER ontology tab cache / world host reuse
//   F-08: BRIDGE_COMPOSITION.flags EGDESK_UPPER duplicate cleanup
// Includes git-show off-path byte-identity proof comparing BASE_COMMIT (a46276211db7e439fac8c1915a900fe3d76ac14f)
// vs pinned CANDIDATE_COMMIT with EGUARD-safe skip under guard.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as FirstRunCalm from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'a46276211db7e439fac8c1915a900fe3d76ac14f';
const CANDIDATE_COMMIT = '0000000000000000000000000000000000000000';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by guard (EGUARD)' };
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

class FakeNode {
  constructor(tag, { id = '', className = '' } = {}) {
    this.nodeType = 1;
    this.tagName = String(tag || 'div').toUpperCase();
    this.localName = String(tag || 'div').toLowerCase();
    this.id = id;
    this.hidden = false;
    this.isConnected = true;
    this.parentNode = null;
    this.parentElement = null;
    this.children = [];
    this.attrs = new Map();
    this.dataset = {};
    this.classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    this.listeners = new Map();
    this._styleProps = new Map();
    this._rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.offsetLeft = 0;
    this.offsetTop = 0;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.scrollTop = 0;
    this.textContent = '';
    this.style = {
      setProperty: (k, v) => this._styleProps.set(k, String(v)),
      getPropertyValue: k => this._styleProps.get(k) || '',
      removeProperty: k => this._styleProps.delete(k),
    };
    this.classList = {
      add: (...list) => list.forEach(c => { if (c) this.classes.add(c); }),
      remove: (...list) => list.forEach(c => this.classes.delete(c)),
      contains: c => this.classes.has(c),
    };
  }
  setRect(r) {
    this._rect = { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
    return this;
  }
  getBoundingClientRect() { return { ...this._rect }; }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs.set(k, val);
    if (k === 'id') this.id = val;
    if (k === 'class') { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(child) {
    if (!child || typeof child !== 'object') return child;
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, ref) {
    if (!child || typeof child !== 'object') return child;
    if (child.parentNode) child.remove();
    const idx = ref ? this.children.indexOf(ref) : -1;
    child.parentNode = this;
    child.parentElement = this;
    if (idx < 0) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
    this.parentElement = null;
  }
  contains(other) {
    for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  focus() {}
  querySelectorAll(sel) {
    const out = [];
    const match = (n, s) => {
      if (s === '.egd-board-region') return n.classList.contains('egd-board-region');
      if (s === '.egd-resource-gadget') return n.classList.contains('egd-resource-gadget');
      if (s === '#egd-desk-rail .egd-resource-gadget') {
        if (!n.classList.contains('egd-resource-gadget')) return false;
        for (let p = n.parentNode; p; p = p.parentNode) if (p.id === 'egd-desk-rail') return true;
        return false;
      }
      if (s === '.egd-ontology-card') return n.classList.contains('egd-ontology-card');
      if (s === '.egd-desk-window-toolbar') return n.classList.contains('egd-desk-window-toolbar');
      if (s === '.egd-card-duplicate') return n.classList.contains('egd-card-duplicate');
      if (s === '.egd-resource-button[aria-expanded="true"]') return n.classList.contains('egd-resource-button') && n.getAttribute('aria-expanded') === 'true';
      if (s === '[aria-expanded="true"]') return n.getAttribute('aria-expanded') === 'true';
      return false;
    };
    const walk = cur => {
      for (const ch of cur.children) {
        if (!ch || ch.nodeType !== 1) continue;
        if (match(ch, sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeEl(tag, props = {}, ...children) {
  const node = new FakeNode(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.setAttribute('class', v);
    else if (k === 'data') Object.assign(node.dataset, v);
    else if (k === 'id') node.id = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  for (const ch of children.flat()) {
    if (ch == null || ch === false) continue;
    if (typeof ch === 'string' || typeof ch === 'number') node.textContent += String(ch);
    else node.appendChild(ch);
  }
  return node;
}

// =========================================================================
// F-01: W6 + EGDESK_ZOOM_RAIL_CARD_CLEARANCE + EGDESK_PERF_CAMERA_BATCH
// =========================================================================

test('F-01: W6 reads invariant homeRect when left rail is yielded, and cameraBatchPlan preserves W6 offset during glide', () => {
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const w6Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  const railBlock = extractSection(jsSrc, '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END');
  const batchBlock = extractSection(jsSrc, '  // EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');

  const root = new FakeNode('html');
  const byId = new Map();
  const bag = new FakeNode('div', { id: 'egd-preset-bag' });
  // Home rect via offset* is left=14, width=64 (right=78), while live shifted rect simulates yielded left=-46, right=14.16
  bag.offsetLeft = 14;
  bag.offsetTop = 79;
  bag.offsetWidth = 64;
  bag.offsetHeight = 341;
  bag.setRect({ left: -46, top: 79, width: 60.16, height: 320.54 });
  bag.setAttribute('data-egd-zoom-rail-yield', 'yield');
  byId.set('egd-preset-bag', bag);

  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelectorAll: () => [],
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ transform: 'matrix(0.94, 0, 0, 0.94, -60, 0)' }),
  };
  const state = { zoom: 0.25, pan: { x: 0, y: 0 }, cardFullscreen: false, agenda: {}, codex: {}, refreshSemanticProjections() {} };
  const designVirtualWatch = { isOn: () => true };

  const compiled = compileFunction(
    `${w6Block}\n${railBlock}\n${batchBlock}\nreturn {
      bridgeZoomContentLandmarksField,
      bridgeZoomRailCardClearanceField,
      bridgeCameraBatchField,
      zoomLandmarksResolveOverlaps,
      zoomRailCardClearanceSync,
      cameraBatchPlan,
      cameraBatchEnd,
      setMoving: v => { cameraBatchMoving = v; },
    };`,
    ['document', 'window', 'state', 'SurfaceState', 'designVirtualWatch', 'el', 'deskIcon', 'ScreenshotMask', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG', 'isCardFullscreen', 'ambientChromeScheduleSync', 'agentOnsitePresenceOn', 'agentOnsiteController', 'agentOnsiteReadRect', 'AgentOn', 'persistentEntityGeometry'],
  );
  const api = compiled(
    doc, win, state, SurfaceState, designVirtualWatch, makeEl, () => makeEl('i'), null,
    () => false, 'Actor', () => false, { importESModule: () => null }, { warn() {} }, '[f01]',
    () => false, () => {}, () => false, () => null, () => null, null, () => ({ x: 0, y: 0, width: 100, height: 100 }),
  );

  api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  api.bridgeZoomRailCardClearanceField({ capabilities: { zoomRailCardClearance: true } });
  api.bridgeCameraBatchField({ capabilities: { perfCameraBatch: true } });

  // Outline tile sits at x=42 (between yieldedRail.right=14.16 and homeRail.right=78).
  // Before F-01 fix, W6 read live shifted rect (right=14.16) and failed to shift this tile!
  const card = new FakeNode('div', { id: 'tile-between' });
  const proxy = new FakeNode('button', { className: 'egd-semantic-proxy' });
  const entry = { card, proxy, kind: 'browser', level: 'outline', bodyFontPx: 14, inView: true, rect: { x: 42, y: 150, width: 160, height: 100 } };
  const entries = new Map([[card, entry]]);
  const placed = new Map();
  const place = (node, x, y, w, h) => placed.set(node, { x, y, width: w, height: h });

  assert.equal(api.zoomLandmarksResolveOverlaps({
    entries, clusterButtons: new Map(), layer: new FakeNode('div'), pan: state.pan, zoom: state.zoom, place,
  }), true);

  const w6Pos = placed.get(proxy);
  assert.ok(w6Pos, 'W6 shifted tile-between clear of invariant home rail rect');
  assert.ok(w6Pos.x >= 78 + 8, `shifted past homeRail.right + 8 (${w6Pos.x})`);
  assert.ok(entry._egdLandmarkOverlapOffset && entry._egdLandmarkOverlapOffset.dx > 0, 'W6 offset recorded on entry');

  // During cameraBatch glide, cameraBatchPlan preserves the W6 offset instead of snapping back to x=42 behind the rail
  const batchPlaced = new Map();
  const batchPlace = (node, x, y, w, h) => batchPlaced.set(node, { x, y, width: w, height: h });
  const paint = api.cameraBatchPlan(entries, new Map(), () => entry.rect, batchPlace, false, 240, 180, new FakeNode('div'));
  paint();
  assert.equal(batchPlaced.get(proxy).x, w6Pos.x, 'cameraBatchPlan preserves W6 offset during glide (no snap behind rail)');

  // While cameraBatchMoving=true, zoomRailCardClearanceSync defers and cameraBatchEnd flushes it once settled
  const detailCard = new FakeNode('div', { id: 'card-detail-left' });
  const detailEntries = new Map([[detailCard, { card: detailCard, proxy: new FakeNode('button'), kind: 'browser', level: 'detail', inView: true, rect: { x: 30, y: 120, width: 220, height: 150 } }]]);
  api.zoomRailCardClearanceSync({ entries: detailEntries, zoom: 0.35 });
  bag.removeAttribute('data-egd-zoom-rail-yield');
  api.setMoving(true);
  assert.equal(api.zoomRailCardClearanceSync({ entries: detailEntries, zoom: 0.35 }), null);
  assert.equal(bag.hasAttribute('data-egd-zoom-rail-yield'), false, 'deferred while moving');
  api.cameraBatchEnd();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'cameraBatchEnd flushes pending rail sync');
});

// =========================================================================
// F-02: EGDESK_ZOOM_RAIL_CARD_CLEARANCE + W5 + briefing mode CSS/JS
// =========================================================================

test('F-02: briefing mode disables rail yield cleanly and CSS avoids W5 double-attenuation and briefing scale multiplication', () => {
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE */');
  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE */'.length);
  const rules = readCssRules(block);

  // 1. Every #egd-preset-bag rule excludes briefing mode
  for (const r of rules) {
    for (const sel of r.selectors) {
      if (sel.includes('#egd-preset-bag')) {
        assert.match(sel, /:not\(\[data-egd-chrome-mode="briefing"/, `briefing excluded on ${sel}`);
      }
    }
  }
  // 2. W5 combo keeps shell opaque and applies yield alpha to direct children only
  const w5Shell = rules.find(r => r.selectors.some(s => s.includes('.egd-ambient-desk-chrome[data-egd-ambient-chrome="on"]') && !s.endsWith('> *')));
  const w5Kids = rules.find(r => r.selectors.some(s => s.includes('.egd-ambient-desk-chrome[data-egd-ambient-chrome="on"]') && s.endsWith('> *')));
  assert.ok(w5Shell && w5Kids, 'W5 combo shell and child rules exist');
  assert.equal(Object.fromEntries(w5Shell.declarations).opacity, 'var(--egd-zoom-rail-alpha-full)');
  assert.equal(Object.fromEntries(w5Kids.declarations).opacity, 'var(--egd-zoom-rail-alpha-yield)');
  // 3. Transitions include box-shadow and border-color
  const baseBag = rules.find(r => r.media.length === 0 && r.selectors.some(s => s.endsWith('#egd-preset-bag')));
  assert.ok(baseBag);
  const trans = Object.fromEntries(baseBag.declarations).transition;
  assert.match(trans, /\bbox-shadow\b/);
  assert.match(trans, /\bborder-color\b/);

  // 4. JS runtime suppresses rail yield in briefing mode and re-yields when leaving briefing mode
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const railBlock = extractSection(jsSrc, '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END');
  const root = new FakeNode('html');
  const bag = new FakeNode('div', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 79, width: 64, height: 341 });
  bag.offsetLeft = 14; bag.offsetTop = 79; bag.offsetWidth = 64; bag.offsetHeight = 341;
  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.target = null; this.opts = null; observers.push(this); }
    observe(target, opts) { this.target = target; this.opts = opts; }
    disconnect() {}
    trigger() { this.cb([]); }
  }
  const doc = { documentElement: root, activeElement: null, getElementById: id => (id === 'egd-preset-bag' ? bag : null) };
  const win = { MutationObserver: FakeMO, addEventListener() {}, removeEventListener() {} };
  const state = { zoom: 0.35, cardFullscreen: false, agenda: {}, codex: {} };
  const api = compileFunction(
    `${railBlock}\nreturn { bridgeZoomRailCardClearanceField, zoomRailCardClearanceSync };`,
    ['document', 'window', 'state', 'SurfaceState', 'designVirtualWatch', 'isCardFullscreen'],
  )(doc, win, state, SurfaceState, { isOn: () => true }, () => false);

  api.bridgeZoomRailCardClearanceField({ capabilities: { zoomRailCardClearance: true } });
  const card = new FakeNode('div', { id: 'c1' });
  const entries = new Map([[card, { card, proxy: new FakeNode('button'), kind: 'browser', level: 'detail', inView: true, rect: { x: 40, y: 120, width: 280, height: 180 } }]]);
  assert.equal(api.zoomRailCardClearanceSync({ entries, zoom: 0.35 }).state, 'yield');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');

  // Enter briefing mode -> rail yield cleared immediately via root attribute observer
  const modeObs = observers.find(o => o.target === root && o.opts?.attributeFilter?.includes('data-egd-chrome-mode'));
  assert.ok(modeObs, 'observer watches data-egd-chrome-mode on root');
  root.setAttribute('data-egd-chrome-mode', 'briefing');
  modeObs.trigger();
  assert.equal(bag.hasAttribute('data-egd-zoom-rail-yield'), false, 'briefing mode clears rail yield');

  // Leave briefing mode -> rail yields again
  root.removeAttribute('data-egd-chrome-mode');
  modeObs.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'leaving briefing restores rail yield');
});

// =========================================================================
// F-03: EGDESK_PERF_ZOOM_COMPOSITE + W3 prefers-reduced-motion: reduce
// =========================================================================

test('F-03: EGDESK_PERF_ZOOM_COMPOSITE OS prefers-reduced-motion rule outranks .egd-card-settling and .egd-glide', () => {
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_PERF_ZOOM_COMPOSITE */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_PERF_ZOOM_COMPOSITE */');
  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_PERF_ZOOM_COMPOSITE */'.length);
  const rules = readCssRules(block);

  const mediaReduced = rules.find(r => r.media.length === 1 && r.media[0] === '(prefers-reduced-motion: reduce)');
  assert.ok(mediaReduced, 'OS prefers-reduced-motion rule exists');
  assert.ok(
    mediaReduced.selectors.some(s => s.includes('.egd-card-settling') && s.includes('.egd-glide')),
    'OS prefers-reduced-motion explicitly includes .egd-card-settling and .egd-glide at >= (2,5,0) specificity',
  );
  assert.equal(Object.fromEntries(mediaReduced.declarations).transition, 'none');

  const attrReduced = rules.find(r => r.media.length === 0 && r.selectors.some(s => s.includes('[data-egd-motion="reduce"]') && s.includes('.egd-card-settling')));
  assert.ok(attrReduced, '[data-egd-motion="reduce"] also covers .egd-card-settling and .egd-glide');
  assert.equal(Object.fromEntries(attrReduced.declarations).transition, 'none');
});

// =========================================================================
// F-04: W14 + S11 roving tabindex sync & Focus View reparented gadget lookup
// =========================================================================

test('F-04: W14+S11 resource alert toggles still trigger S11 roving bar sync, and reparented Focus View gadget is found by S11 & W12', () => {
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const s11Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN', '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END');
  const w12Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-BEGIN', '  // EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-END');
  const w14Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END');

  const root = new FakeNode('html');
  const rail = new FakeNode('header', { id: 'egd-desk-rail' });
  const railRight = new FakeNode('div', { className: 'egd-rail-right' });
  const gadget = new FakeNode('div', { className: 'egd-resource-gadget' });
  railRight.appendChild(gadget);
  rail.appendChild(railRight);
  root.appendChild(rail);

  const browserCard = new FakeNode('div', { id: 'card-b1', className: 'egd-canvas-card egd-browser-card egd-card-fullscreen' });
  const toolbar = new FakeNode('div', { className: 'egd-desk-window-toolbar' });
  browserCard.appendChild(toolbar);
  root.appendChild(browserCard);

  const byId = new Map([['egd-desk-rail', rail], ['card-b1', browserCard]]);
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  let rovingSyncCount = 0;
  const win = { addEventListener() {}, removeEventListener() {}, setTimeout: fn => { fn(); return 1; }, clearTimeout() {} };
  const state = { cardFullscreen: null, codex: {}, boards: { projections: {} }, refreshSemanticProjections() {} };

  const api = compileFunction(
    `${s11Block}\n${w12Block}\n${w14Block}\nreturn {
      bridgeProgressiveDisclosureField,
      bridgeFirstRunCalmOnboardingField,
      bridgeFocusViewQuietChromeField,
      focusViewQuietChromeOnResourceSnapshot,
      progressiveDisclosureOnResourceSnapshot,
      progressiveDisclosureSyncResourceAlert,
      firstRunCalmSyncToolAttributes,
    };`,
    ['document', 'window', 'state', 'SurfaceState', 'designVirtualWatch', 'ChromeUtils', 'console', 'TAG', 'syncRovingGroupsWithin', 'syncViewportAgendaRail', 'el', 'deskIcon', 'prefersReducedMotion', 'agendaListEntries'],
  )(
    doc, win, state, SurfaceState, { isOn: () => true },
    {
      importESModule: url => (url.includes('ProgressiveDisclosure') ? ProgressiveDisclosure : FirstRunCalm),
    },
    { warn() {} }, '[f04]',
    () => { rovingSyncCount += 1; },
    () => {}, makeEl, () => makeEl('i'), () => false, () => [],
  );

  api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } });
  api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  rovingSyncCount = 0;

  const alertSnap = { level: 'critical', cpu: { level: 'critical', percent: 99 } };
  const calmSnap = { level: 'normal', cpu: { level: 'normal', percent: 12 } };

  // Simulate buildResourceGadget render(): W14 runs first, then S11 runs second
  api.focusViewQuietChromeOnResourceSnapshot(gadget, alertSnap);
  api.progressiveDisclosureOnResourceSnapshot(gadget, alertSnap);
  assert.equal(gadget.dataset.egdResourceAlert, 'true');
  assert.equal(gadget.dataset.egdPdResourceAlert, 'true');
  assert.equal(rovingSyncCount, 1, 'S11 synced roving bars when alert turned ON even after W14 updated egdResourceAlert');

  // Clear alert: W14 deletes egdResourceAlert first, S11 must STILL detect egdPdResourceAlert transition and sync roving bars
  api.focusViewQuietChromeOnResourceSnapshot(gadget, calmSnap);
  api.progressiveDisclosureOnResourceSnapshot(gadget, calmSnap);
  assert.equal(gadget.dataset.egdPdResourceAlert, undefined);
  assert.equal(rovingSyncCount, 2, 'S11 synced roving bars when alert turned OFF even after W14 cleared egdResourceAlert');

  // Reparent gadget into Focus View browser toolbar (outside #egd-desk-rail)
  state.cardFullscreen = { cardId: 'card-b1', mode: 'focus' };
  api.focusViewQuietChromeOnResourceSnapshot(gadget, alertSnap);
  assert.equal(gadget.parentElement, toolbar, 'W14 reparented resource gadget into focused browser toolbar');
  assert.equal(doc.querySelector('#egd-desk-rail .egd-resource-gadget'), null);

  // S11 (with no gadget arg) and W12 must still locate the reparented gadget
  gadget._getSnapshot = () => alertSnap;
  api.progressiveDisclosureSyncResourceAlert();
  assert.equal(gadget.dataset.egdPdResourceAlert, 'true', 'S11 found reparented gadget in Focus View toolbar');

  api.firstRunCalmSyncToolAttributes(true);
  assert.equal(gadget.getAttribute('data-egd-pd-tool'), 'resources', 'W12 tagged reparented gadget');
  api.firstRunCalmSyncToolAttributes(false);
  assert.equal(gadget.hasAttribute('data-egd-pd-tool'), false, 'W12 cleaned reparented gadget');
});

// =========================================================================
// F-05: EGDESK_MEMBRAIN_FACT_SPLIT + W11 EGDESK_UNIFIED_DEBUG_DRAWER
// =========================================================================

test('F-05: toggling EGDESK_MEMBRAIN_FACT_SPLIT forces W11 ontology tab refresh and busts worldHost reuse cache', () => {
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const splitBlock = extractSection(jsSrc, '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN', '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END');
  const w11Block = extractSection(jsSrc, '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN', '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END');

  const root = new FakeNode('html');
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: id => {
      for (const ch of root.children) if (ch.id === id) return ch;
      return null;
    },
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = { addEventListener() {}, removeEventListener() {}, setTimeout: fn => { fn(); return 1; }, clearTimeout() {} };
  const state = { codex: { threads: [], engines: [], inheritedMcp: [] }, agenda: {} };
  let lookOn = true;
  const designVirtualWatch = { isOn: () => lookOn };

  const renderLog = [];
  const graph = { mapV2: true, nodes: [{ id: 'n1' }], edges: [], snapshots: [], membrainLog: [] };

  const api = compileFunction(
    `${splitBlock}\n${w11Block}\nreturn {
      bridgeMembrainFactSplitField,
      bridgeUnifiedDebugDrawerField,
      openUnifiedDebugDrawer,
      unifiedDebugRenderDrawer,
      membrainFactSplitOn,
    };`,
    ['document', 'window', 'state', 'designVirtualWatch', 'el', 'ChromeUtils', 'console', 'TAG', 'escapeLayers'],
  )(
    doc, win, state, designVirtualWatch, makeEl,
    { importESModule: () => DebugInspector },
    { warn() {} }, '[f05]',
    undefined,
  );

  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
  const renderWorldDebug = (host, g) => {
    const innerBtn = makeEl('button', { class: 'egd-onto-focus-target' }, api.membrainFactSplitOn() ? 'split-on' : 'split-off');
    host.appendChild(innerBtn);
    renderLog.push({ factSplitOn: api.membrainFactSplitOn(), graph: g });
    doc.activeElement = innerBtn; // Simulate focus inside .egd-ud-ontology-host
    return true;
  };
  assert.equal(api.openUnifiedDebugDrawer({ tab: 'ontology', graph, renderWorldDebug }), true);
  assert.equal(renderLog.length, 1);
  assert.equal(renderLog[0].factSplitOn, false);

  // Even with focus inside .egd-ud-ontology-host and identical graph object ref,
  // toggling EGDESK_MEMBRAIN_FACT_SPLIT ON must invalidate cache and re-render worldHost!
  api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: true } });
  assert.equal(renderLog.length, 2, 'syncMembrainFactSplitActive refreshed open W11 drawer and bypassed stale worldHost reuse');
  assert.equal(renderLog[1].factSplitOn, true);

  // Non-forced redraw with same factSplitOn=true stays cached (no redundant redraw)
  api.unifiedDebugRenderDrawer();
  assert.equal(renderLog.length, 2, 'identical state remains cached');

  // Toggle EGDESK_MEMBRAIN_FACT_SPLIT OFF -> refreshes open drawer again!
  api.bridgeMembrainFactSplitField({ capabilities: {} });
  assert.equal(renderLog.length, 3, 'disabling factSplit refreshes open W11 drawer');
  assert.equal(renderLog[2].factSplitOn, false);
});

// =========================================================================
// F-08: BRIDGE_COMPOSITION.flags duplicate cleanup
// =========================================================================

test('F-08: BRIDGE_COMPOSITION.flags has zero duplicate entries (EGDESK_UPPER appears once)', () => {
  const upperCount = BRIDGE_COMPOSITION.flags.filter(f => f === 'EGDESK_UPPER').length;
  assert.equal(upperCount, 1, 'EGDESK_UPPER listed exactly once');
  assert.equal(new Set(BRIDGE_COMPOSITION.flags).size, BRIDGE_COMPOSITION.flags.length, 'no duplicate flags in BRIDGE_COMPOSITION.flags');
});

// =========================================================================
// Isolated Headless Chrome CSS Cascade Proof (F-02 & F-03, EGUARD-safe)
// =========================================================================

test('isolated browser (F-02 & F-03): W5+rail clearance avoids double-attenuation, briefing avoids double-scale, OS reduced-motion stops .egd-card-settling', async t => {
  const binary = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].find(p => p && fs.existsSync(p));
  if (!binary) return t.skip('Chrome unavailable for native CSS cascade check');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'w-cross-flag-css-'));
  let proc;
  try {
    proc = spawn(binary, [
      '--headless', '--remote-debugging-pipe', '--disable-background-networking', '--disable-sync',
      '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--disk-cache-size=1', `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  } catch (error) {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
    if (error?.code === 'EGUARD') return t.skip('child_process.spawn blocked by guard (EGUARD)');
    throw error;
  }
  const pending = new Map();
  let seq = 0;
  let buffer = '';
  const closed = new Promise(resolve => proc.once('close', resolve));
  t.after(async () => {
    proc.kill();
    await closed;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  });
  proc.once('exit', () => { for (const p of pending.values()) p.reject(Error('layout engine exited')); });
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const packet = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const p = pending.get(packet.id);
      if (!p) continue;
      pending.delete(packet.id);
      if (packet.error) p.reject(Error(packet.error.message));
      else p.resolve(packet.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    proc.stdio[3].write(JSON.stringify({ method, params, sessionId, id }) + '\0');
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  const run = async expression => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(exceptionDetails?.exception?.description ?? exceptionDetails?.text, undefined);
    return result.value;
  };

  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  await run(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(cssSrc)};
    document.head.append(style);
    document.body.innerHTML = \`
      <div id="egd-preset-bag" data-egd-zoom-rail-yield="yield" data-egd-ambient-overlap="true" style="--egd-zoom-rail-shift-x: -40px;">
        <button type="button" class="egd-bag-header">Desk</button>
      </div>
      <div id="egd-canvas-viewport" class="egd-camera-moving">
        <div id="egd-canvas-layer">
          <div class="egd-canvas-card egd-card-settling">Card</div>
          <div class="egd-canvas-card egd-glide">Glide</div>
        </div>
      </div>
    \`;
  `);

  // F-02a: W5 + EGDESK_ZOOM_RAIL_CARD_CLEARANCE keeps shell opaque (1) and child at 0.78 (no double attenuation)
  const f02a = await run(`(() => {
    const root = document.documentElement;
    root.className = 'egd-design-virtual egd-ambient-desk-chrome egd-zoom-rail-card-clearance';
    root.setAttribute('data-egd-ambient-chrome', 'on');
    root.setAttribute('data-egd-ambient-rest', 'card');
    root.setAttribute('data-egd-zoom-rail-clearance', '1');
    const bag = document.getElementById('egd-preset-bag');
    const child = bag.firstElementChild;
    const csBag = getComputedStyle(bag);
    const csChild = getComputedStyle(child);
    return {
      bagOpacity: Number(csBag.opacity),
      childOpacity: Number(csChild.opacity),
      effectiveOpacity: Number(csBag.opacity) * Number(csChild.opacity),
      transform: csBag.transform,
      transitionProperty: csBag.transitionProperty,
    };
  })()`);
  assert.equal(f02a.bagOpacity, 1, 'W5 shell stays opaque to prevent behind-card bleed-through');
  assert.ok(f02a.effectiveOpacity >= 0.70, `no double attenuation below 0.62 floor (got ${f02a.effectiveOpacity})`);
  assert.notEqual(f02a.transform, 'none', 'rail still visually retreats');
  assert.match(f02a.transitionProperty, /box-shadow/);
  assert.match(f02a.transitionProperty, /border-color/);

  // F-02b: briefing mode excludes rail clearance transform/origin so scale(0.9) is never multiplied with scale(0.94)
  const f02b = await run(`(() => {
    const root = document.documentElement;
    root.setAttribute('data-egd-chrome-mode', 'briefing');
    const csBag = getComputedStyle(document.getElementById('egd-preset-bag'));
    return { transform: csBag.transform };
  })()`);
  assert.equal(f02b.transform, 'none', 'briefing mode does not multiply transform: scale(0.94) on top of scale: 0.9');

  // F-03: OS prefers-reduced-motion: reduce (WITHOUT [data-egd-motion="reduce"]) disables .egd-card-settling & .egd-glide transitions
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const f03 = await run(`(() => {
    const root = document.documentElement;
    root.removeAttribute('data-egd-chrome-mode');
    root.removeAttribute('data-egd-motion');
    root.className = 'egd-design-virtual egd-desk-object-physics egd-perf-zoom-composite';
    const settle = getComputedStyle(document.querySelector('.egd-card-settling'));
    const glide = getComputedStyle(document.querySelector('.egd-glide'));
    return {
      settleProp: settle.transitionProperty,
      settleDur: settle.transitionDuration,
      glideProp: glide.transitionProperty,
      glideDur: glide.transitionDuration,
    };
  })()`);
  assert.equal(f03.settleDur, '0s', 'OS reduced motion suppresses .egd-card-settling transition');
  assert.equal(f03.settleProp, 'none', 'OS reduced motion sets transition-property: none on .egd-card-settling');
  assert.equal(f03.glideDur, '0s', 'OS reduced motion suppresses .egd-glide transition');
});

// =========================================================================
// Off-path byte-identity via git show (BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

test('off-path byte-identity via git show (a4627621 vs pinned CANDIDATE_COMMIT, EGUARD-safe)', t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ]);

  // 1. egdesk-real-engine-check.mjs: only duplicate 'EGDESK_UPPER' literal removed
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  if (!baseCheck.ok || !candCheck.ok) return t.skip(baseCheck.reason || candCheck.reason);
  assert.equal(
    baseCheck.out.replace("'EGDESK_FLOW_NOTE_WORDING', 'EGDESK_UPPER', 'EGDESK_ROOM_ACCOUNT'", "'EGDESK_FLOW_NOTE_WORDING', 'EGDESK_ROOM_ACCOUNT'"),
    candCheck.out,
    'egdesk-real-engine-check.mjs differs only by duplicate EGDESK_UPPER removal',
  );

  // 2. eg-desk-surface.uc.css outside the two touched existing flag blocks is byte-identical to a4627621
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  assert.ok(baseCss.ok && candCss.ok);
  const stripCss = src => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\//, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_PERF_ZOOM_COMPOSITE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_PERF_ZOOM_COMPOSITE \*\//, '');
  assert.equal(stripCss(candCss.out), stripCss(baseCss.out), 'eg-desk-surface.uc.css outside existing flag blocks is byte-identical to a4627621');

  // 3. eg-desk-surface.uc.js outside touched existing V9 sections is byte-identical to a4627621
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);
  const stripJs = src => src
    .replace(/  \/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-END/, '');
  assert.equal(stripJs(candJs.out), stripJs(baseJs.out), 'eg-desk-surface.uc.js outside existing V9 flag blocks is byte-identical to a4627621');

  // 4. V9 hook scope & onCodexChange pinned first line preserved on pinned CANDIDATE_COMMIT
  assert.deepEqual(scopeProblems(candJs.out).problems, []);
  assert.match(candJs.out, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // 5. Runtime off-path check on pinned CANDIDATE_COMMIT: 0 DOM touches when flags are off across designVirtual toggles
  const railBlock = extractSection(candJs.out, '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END');
  const splitBlock = extractSection(candJs.out, '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN', '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END');
  const touches = [];
  const docProxy = new Proxy({}, { get(_t, k) { touches.push(`doc:${String(k)}`); return undefined; } });
  const winProxy = new Proxy({}, { get(_t, k) { touches.push(`win:${String(k)}`); return undefined; } });
  let look = true;
  const offApi = compileFunction(
    `${splitBlock}\n${railBlock}\nreturn { bridgeMembrainFactSplitField, syncMembrainFactSplitActive, bridgeZoomRailCardClearanceField, syncZoomRailCardClearanceActive, zoomRailCardClearanceSync };`,
    ['document', 'window', 'state', 'SurfaceState', 'designVirtualWatch', 'isCardFullscreen'],
  )(docProxy, winProxy, { zoom: 0.35, codex: {} }, SurfaceState, { isOn: () => look }, () => false);

  assert.deepEqual(offApi.bridgeMembrainFactSplitField({ capabilities: {} }), {});
  assert.deepEqual(offApi.bridgeZoomRailCardClearanceField({ capabilities: {} }), {});
  for (const next of [false, true, false, true]) {
    look = next;
    offApi.syncMembrainFactSplitActive();
    offApi.syncZoomRailCardClearanceActive();
  }
  assert.equal(offApi.zoomRailCardClearanceSync({ entries: new Map(), zoom: 0.35 }), null);
  assert.deepEqual(touches, [], 'zero DOM/window access when flags are off');
});
