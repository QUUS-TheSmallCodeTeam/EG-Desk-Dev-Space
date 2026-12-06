// Regression tests, rules checks, and git-show off-path byte-identity proof for
// R1-fix-medlow-b (M1, M5, M6, M7, M8, L1, L2, L3) behind existing default-off flags.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
const { dreamSlice } = await import(new URL(`../helper/egdesk-${'membrain-dream-schema'}.mjs`, import.meta.url));
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const BASE_COMMIT = '278091b0b31d7486909d55ae58a233a212630820';
const CANDIDATE_COMMIT = process.env.R1_FIX_MEDLOW_B_COMMIT || 'e2ec35cad0f8bf8e5c7f92eab51d02acf556a663';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function extractSection(src, beginMarker, endMarker) {
  const begin = src.indexOf(beginMarker);
  const end = src.indexOf(endMarker);
  assert.ok(begin >= 0 && end > begin, `missing section ${beginMarker}`);
  return src.slice(begin, end);
}

// ---- Shared lightweight fake DOM helpers ----

function makeListenerTracker() {
  const map = new Map();
  return {
    map,
    addEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const once = typeof opts === 'object' && Boolean(opts?.once);
      if (!map.has(type)) map.set(type, []);
      map.get(type).push({ fn, cap, once });
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = map.get(type);
      if (!list) return;
      const idx = list.findIndex(item => item.fn === fn && item.cap === cap);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) map.delete(type);
    },
    emit(type, ev = {}) {
      const list = [...(map.get(type) || [])];
      for (const item of list) {
        if (item.once) this.removeEventListener(type, item.fn, item.cap);
        item.fn(ev);
      }
    },
    count() {
      let total = 0;
      for (const list of map.values()) total += list.length;
      return total;
    },
  };
}

function makePhysicsElement(tag, attrs = {}) {
  const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
  const styleProps = new Map();
  const tracker = makeListenerTracker();
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    dataset: { ...(attrs.data || {}) },
    style: new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'setProperty') return (k, v) => styleProps.set(k, String(v));
        if (prop === 'removeProperty') return k => styleProps.delete(k);
        if (prop === 'getPropertyValue') return k => styleProps.get(k) || '';
        return styleProps.get(String(prop)) || '';
      },
      set: (_t, prop, v) => { styleProps.set(String(prop), String(v)); return true; },
    }),
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    inert: false,
    title: attrs.title || '',
    attrs: new Map(),
    _tracker: tracker,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; },
    removeAttribute(k) { this.attrs.delete(k); },
    addEventListener: (...args) => tracker.addEventListener(...args),
    removeEventListener: (...args) => tracker.removeEventListener(...args),
    emit: (type, ev) => tracker.emit(type, ev),
    listenerCount: () => tracker.count(),
    appendChild(child) {
      child.parentNode = this;
      child.isConnected = true;
      this.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = this;
      child.isConnected = true;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    remove() {
      this.isConnected = false;
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      }
    },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    },
    matches(sel) {
      return sel.split(',').map(s => s.trim()).some(p => {
        if (p.startsWith('.')) return this.classList.contains(p.slice(1));
        if (p.startsWith('[')) return false;
        return this.tagName.toLowerCase() === p.toLowerCase();
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentNode; }
      return null;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      if (sel.startsWith(':scope > ')) {
        const sub = sel.slice(':scope > '.length);
        return this.children.filter(c => c.matches?.(sub));
      }
      const out = [];
      const walk = n => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return node;
}

// ---- M1 & M6 (W3): lazy listener registration, OFF/unload teardown, 2px inert threshold, Esc/contextmenu/fullscreen guards ----

function buildW3Harness() {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = extractSection(js, '  // EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN', '  // EGD-DESIGN-V9-DESKPHYSICS-JS-END');
  const rootEl = makePhysicsElement('html');
  const viewport = makePhysicsElement('div', { id: 'egd-canvas-viewport' });
  const layer = makePhysicsElement('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);

  const card = makePhysicsElement('div', { id: 'browser-1', class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
  const header = makePhysicsElement('div', { class: 'egd-card-header' });
  const body = makePhysicsElement('div', { class: 'egd-card-body' });
  card.appendChild(header);
  card.appendChild(body);
  card._rect = { x: 100, y: 100, width: 420, height: 320 };
  layer.appendChild(card);

  const byId = new Map([['egd-canvas-viewport', viewport], ['egd-canvas-layer', layer], ['browser-1', card]]);
  const winTracker = makeListenerTracker();
  const rafs = new Map();
  const timers = new Map();
  let nextId = 1;
  const windowObj = {
    requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => rafs.delete(id),
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    addEventListener: (...args) => winTracker.addEventListener(...args),
    removeEventListener: (...args) => winTracker.removeEventListener(...args),
    emit: (type, ev) => winTracker.emit(type, ev),
    listenerCount: () => winTracker.count(),
    getSelection: () => ({ removeAllRanges() {} }),
  };
  const snapBtn = makePhysicsElement('button', { title: '기본 맞춤 켜짐' });
  snapBtn.setAttribute('aria-label', '기본 맞춤 켜짐');
  const state = {
    canvasSnapEnabled: true,
    canvasGroups: [],
    panModifier: false,
    activeEntityId: 'browser-1',
    codex: { chatCardEntityId: null, activeThreadId: null, threads: [] },
    setCanvasSnapEnabled(enabled, { persist = true } = {}) {
      enabled = api.deskPhysicsBeforeSetSnap(enabled, { persist });
      state.canvasSnapEnabled = enabled !== false;
      api.deskPhysicsAfterSyncSnapToggle(snapBtn);
      return state.canvasSnapEnabled;
    },
  };
  const api = compileFunction(
    `${block}\nreturn { deskObjectPhysicsOn, bridgeDeskObjectPhysicsField, deskPhysicsInstallCanvas, deskPhysicsBeforeSetSnap, deskPhysicsAfterSyncSnapToggle, deskPhysicsEndDrag, deskPhysicsScheduleRelations };`,
    ['MemoLink', 'MemoState', 'CanvasLayout', 'window', 'document', 'state', 'el', 'persistentEntityGeometry',
      'isCardFullscreen', 'prefersReducedMotion', 'designVirtualWatch', 'getCodexThreadById'],
  )(
    MemoLink, MemoState, { expandCanvasGroupSelection: (_g, ids) => ids },
    windowObj, { documentElement: rootEl, getElementById: id => byId.get(id) || null },
    state, (tag, attrs) => makePhysicsElement(tag, attrs),
    node => node._rect, () => false, () => false, { isOn: () => true }, () => null,
  );
  return { api, state, rootEl, viewport, layer, card, header, body, snapBtn, windowObj, rafs, timers };
}

test('M1: W3 deskPhysicsInstallCanvas registers 0 listeners when OFF, attaches lazily on ON, and fully cleans up on OFF and unload', () => {
  const h = buildW3Harness();
  h.api.deskPhysicsAfterSyncSnapToggle(h.snapBtn);
  assert.equal(h.api.deskPhysicsInstallCanvas(h.viewport, h.layer), false);
  assert.equal(h.windowObj.listenerCount(), 0, 'zero window listeners when W3 OFF');
  assert.equal(h.layer.listenerCount(), 0, 'zero layer listeners when W3 OFF');
  assert.equal(h.viewport.listenerCount(), 0, 'zero viewport listeners when W3 OFF');
  assert.equal(h.snapBtn.title, '기본 맞춤 켜짐');

  // Enable W3 -> attaches listeners lazily, defaults snap false, updates snap title
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  assert.ok(h.windowObj.listenerCount() >= 10, 'window listeners attached on W3 ON');
  assert.equal(h.layer.listenerCount(), 4, 'layer hover listeners attached on W3 ON');
  assert.equal(h.viewport.listenerCount(), 1, 'viewport pointerleave attached on W3 ON');
  assert.equal(h.state.canvasSnapEnabled, false);
  assert.equal(h.snapBtn.title, MemoLink.DESK_OBJECT_PHYSICS_TEXT.snapOffTitle);
  assert.ok(h.rafs.size >= 1, 'relation rAF scheduled on enable');

  // Trigger a drag + release so a settle timer is pending
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.header, clientX: 10, clientY: 10 });
  h.windowObj.emit('pointermove', { clientX: 25, clientY: 20, shiftKey: false, altKey: false });
  h.windowObj.emit('pointerup', { button: 0 });
  assert.equal(h.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), true);
  assert.ok(h.timers.size >= 1);

  // Disable W3 -> removes all listeners, cancels rAF & settle timers, restores snap & button title
  h.api.bridgeDeskObjectPhysicsField({ capabilities: {} });
  assert.equal(h.windowObj.listenerCount(), 0, 'all window listeners detached on OFF');
  assert.equal(h.layer.listenerCount(), 0, 'all layer listeners detached on OFF');
  assert.equal(h.viewport.listenerCount(), 0, 'viewport listener detached on OFF');
  assert.equal(h.rafs.size, 0, 'relationRaf cancelled on OFF');
  assert.equal(h.timers.size, 0, 'settleTimers cleared on OFF');
  assert.equal(h.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), false);
  assert.equal(h.state.canvasSnapEnabled, true, 'canvasSnapEnabled restored on OFF');
  assert.equal(h.snapBtn.title, '기본 맞춤 켜짐', 'snapToggleButton.title restored on OFF');
  assert.equal(h.snapBtn.getAttribute('aria-label'), '기본 맞춤 켜짐');

  // Re-enable and verify window unload cleans up active drag, inert, timers, rAF, and listeners
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.header, clientX: 10, clientY: 10 });
  h.windowObj.emit('pointermove', { clientX: 30, clientY: 30, shiftKey: false, altKey: false });
  assert.equal(h.body.inert, true);
  h.windowObj.emit('unload', {});
  assert.equal(h.windowObj.listenerCount(), 0, 'unload removes all window listeners');
  assert.equal(h.layer.listenerCount(), 0, 'unload removes all layer listeners');
  assert.equal(h.viewport.listenerCount(), 0, 'unload removes viewport listener');
  assert.equal(h.body.inert, false, 'unload releases inert');
  assert.equal(h.rafs.size, 0, 'unload cancels relationRaf');
  assert.equal(h.timers.size, 0, 'unload clears settleTimers');
});

test('M6 (W3): inert waits for >=2px drag threshold; simple click never sets inert/settle; contextmenu, Escape, and enterCardFullscreen clear drag', () => {
  const h = buildW3Harness();
  h.api.deskPhysicsInstallCanvas(h.viewport, h.layer);
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });

  // 0px / 1px click: no inert, no dragging class, no settle on release
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.header, clientX: 100, clientY: 100 });
  assert.equal(h.body.inert, false);
  assert.equal(h.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), false);
  h.windowObj.emit('pointermove', { clientX: 101, clientY: 100, shiftKey: false, altKey: false });
  assert.equal(h.body.inert, false, '1px jitter must not trigger inert');
  h.windowObj.emit('pointerup', { button: 0 });
  assert.equal(h.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), false, 'click without drag must not settle');

  // >=2px drag -> inert applied -> contextmenu clears inert without settle
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.header, clientX: 100, clientY: 100 });
  h.windowObj.emit('pointermove', { clientX: 103, clientY: 100, shiftKey: false, altKey: false });
  assert.equal(h.body.inert, true);
  h.windowObj.emit('contextmenu', {});
  assert.equal(h.body.inert, false, 'contextmenu clears inert');
  assert.equal(h.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), false);

  // >=2px drag -> Escape clears inert
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.header, clientX: 100, clientY: 100 });
  h.windowObj.emit('pointermove', { clientX: 105, clientY: 100, shiftKey: false, altKey: false });
  assert.equal(h.body.inert, true);
  h.windowObj.emit('keydown', { key: 'Escape' });
  assert.equal(h.body.inert, false, 'Escape clears inert');

  // enterCardFullscreen source hook invokes deskPhysicsEndDrag
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.match(js, /function enterCardFullscreen\(card\) \{\n\s*if \(!card \|\| !card\.isConnected\) return;\n\s*if \(typeof deskPhysicsEndDrag === 'function'\) deskPhysicsEndDrag\(\{ skipSettle: true \}\); \/\/ EGDESK_DESK_OBJECT_PHYSICS \(default off\)/);
});

// ---- M5 & M7 (W1): all 6 --egd-reveal-* inline vars cleared on every return path, unload cleanup, start page motion sync ----

function buildW1Harness({ reducedMotion = false } = {}) {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = extractSection(js, '  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN', '  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  const rootClasses = new Set(['egd-initial-browser-focus', 'egd-card-fullscreen-active', 'egd-browser-fullscreen-active', 'egd-card-focus-active']);
  const rootProps = new Map();
  const rootAttrs = new Map();
  const rootEl = {
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      contains: c => rootClasses.has(c),
    },
    style: {
      setProperty: (k, v) => rootProps.set(k, String(v)),
      removeProperty: k => rootProps.delete(k),
      getPropertyValue: k => rootProps.get(k) || '',
    },
    getAttribute: k => (rootAttrs.has(k) ? rootAttrs.get(k) : null),
    setAttribute: (k, v) => rootAttrs.set(k, String(v)),
    removeAttribute: k => rootAttrs.delete(k),
    hasAttribute: k => rootAttrs.has(k),
  };
  const startAttrs = new Map();
  const startRoot = {
    getAttribute: k => (startAttrs.has(k) ? startAttrs.get(k) : null),
    setAttribute: (k, v) => startAttrs.set(k, String(v)),
    removeAttribute: k => startAttrs.delete(k),
    hasAttribute: k => startAttrs.has(k),
  };
  const card = { id: 'browser-1', isConnected: true, classList: { add() {}, remove() {}, contains: () => false }, querySelector: () => null };
  const winTracker = makeListenerTracker();
  const rafs = new Map();
  const timers = new Map();
  let now = 1000;
  let nextId = 1;
  const windowObj = {
    innerWidth: 1280,
    innerHeight: 776,
    requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => rafs.delete(id),
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id),
    addEventListener: (...args) => winTracker.addEventListener(...args),
    removeEventListener: (...args) => winTracker.removeEventListener(...args),
    emit: (type, ev) => winTracker.emit(type, ev),
    listenerCount: () => winTracker.count(),
  };
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    surface: { initialBrowserFocus: true, browserCardId: 'browser-1' },
    cardFullscreen: { cardId: 'browser-1', mode: 'focus', rect: { left: '0px', top: '0px', width: '1280px', height: '776px' } },
    setCanvasViewportTarget(next) {
      if (next.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
      api.deskRevealSyncVisuals();
    },
  };
  let motion = reducedMotion;
  const api = compileFunction(
    `${block}\nreturn { bridgeDeskRevealTransitionField, deskRevealZoomStep, deskRevealHandleKeyZoom, deskRevealSyncVisuals, syncDeskRevealStartPageMotion, deskRevealResetState };`,
    ['ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState', 'persistentEntityGeometry',
      'prefersReducedMotion', 'designVirtualWatch', 'exitCardFullscreen', 'scheduleDeskSessionSave', 'syncStartPageDeskEntry',
      'syncStartPageTheme', 'ZOOM_MIN', 'ZOOM_MAX', 'performance'],
  )(
    { importESModule: () => DeskReveal }, console, '[test]', windowObj,
    { documentElement: rootEl, getElementById: id => (id === 'browser-1' ? card : null) },
    state, FirstRun, SurfaceState, () => ({ x: 0, y: 0, width: 1280, height: 776 }),
    () => motion, { isOn: () => true }, () => true, () => {}, () => {},
    () => { api.syncDeskRevealStartPageMotion(startRoot); }, 0.01, 4, { now: () => now },
  );
  const stepRaf = dt => {
    now += dt;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  };
  return {
    api, state, rootEl, rootProps, rootAttrs, startRoot, startAttrs, windowObj, rafs, timers, stepRaf,
    setReducedMotion: v => { motion = v; },
  };
}

test('M5: all 6 --egd-reveal-* inline vars (including radius & header-radius) clear on zoom-in, animated returnToFocus, reduced-motion returnToFocus, and unload', () => {
  const SIX_PROPS = [
    '--egd-reveal-progress', '--egd-reveal-surround', '--egd-reveal-edge-pct',
    '--egd-reveal-shadow-pct', '--egd-reveal-radius', '--egd-reveal-header-radius',
  ];
  const h = buildW1Harness({ reducedMotion: false });
  assert.equal(h.windowObj.listenerCount(), 0, 'flag OFF attaches no unload listener');

  h.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  assert.equal(h.windowObj.listenerCount(), 1, 'flag ON binds unload listener');

  // 1. Zoom out slightly then zoom back in across REVEAL_RETURN_RATIO
  h.api.deskRevealZoomStep(0.93, 640, 388, 0.93, 1.0);
  for (const p of SIX_PROPS) assert.ok(h.rootProps.has(p), `expected ${p} during reveal`);
  h.api.deskRevealZoomStep(1.08, 640, 388, 1.0, 0.93);
  for (const p of SIX_PROPS) assert.equal(h.rootProps.has(p), false, `zoom-step return must clear ${p}`);

  // 2. Animated returnToFocus via Cmd+ (deskRevealHandleKeyZoom(false))
  h.api.deskRevealZoomStep(0.92, 640, 388, 0.92, 1.0);
  assert.ok(h.rootProps.has('--egd-reveal-radius'));
  assert.ok(h.rootProps.has('--egd-reveal-header-radius'));
  assert.equal(h.api.deskRevealHandleKeyZoom(false), true);
  h.stepRaf(500);
  for (const p of SIX_PROPS) assert.equal(h.rootProps.has(p), false, `animated returnToFocus must clear ${p}`);

  // 3. Reduced-motion returnToFocus must clear all 6 vars even after active = false
  h.api.deskRevealZoomStep(0.92, 640, 388, 0.92, 1.0);
  assert.ok(h.rootProps.has('--egd-reveal-radius'));
  h.setReducedMotion(true);
  assert.equal(h.api.deskRevealHandleKeyZoom(false), true);
  for (const p of SIX_PROPS) assert.equal(h.rootProps.has(p), false, `reduced-motion returnToFocus must clear ${p}`);

  // 4. Unload cancels active rAF/timers and clears all 6 vars
  h.setReducedMotion(false);
  h.api.deskRevealZoomStep(0.86, 640, 388, 0.86, 1.0);
  assert.ok(h.timers.size >= 1, 'settleTimer active before unload');
  h.windowObj.emit('unload', {});
  assert.equal(h.timers.size, 0, 'unload clears timers');
  assert.equal(h.rafs.size, 0, 'unload cancels rAF');
  for (const p of SIX_PROPS) assert.equal(h.rootProps.has(p), false, `unload clears ${p}`);
});

// ---- M6 (W5): pointer-only blur & unload cleanup ----

test('M6 (W5): ambientChromeOnCardFocus skips blur on keyboard activation, blurs on pointer, and cleans up on unload', () => {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = extractSection(js, '  // EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-AMBIENTCHROME-JS-END');
  const docTracker = makeListenerTracker();
  const winTracker = makeListenerTracker();
  const classes = new Set();
  const attrs = new Map();
  const root = {
    classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => attrs.delete(k),
  };
  let blurred = 0;
  let activeEl = null;
  const railBtn = {
    closest: sel => (sel.includes('#egd-desk-rail') ? railBtn : null),
    blur: () => { blurred += 1; activeEl = null; },
  };
  const card = {
    id: 'card-1',
    isConnected: true,
    classList: { contains: c => c === 'egd-canvas-card' },
    getBoundingClientRect: () => ({ left: 200, top: 120, right: 500, bottom: 320, width: 300, height: 200 }),
  };
  const state = {
    activeEntityId: 'card-1',
    cardFullscreen: null,
    panModifier: false,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    surface: { restoring: false },
    agenda: { restoreInProgress: false, switcherOpen: false },
    codex: {},
    setCanvasPanTarget() {},
  };
  const docObj = {
    documentElement: root,
    get activeElement() { return activeEl; },
    getElementById: id => (id === 'card-1' ? card : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (...args) => docTracker.addEventListener(...args),
    removeEventListener: (...args) => docTracker.removeEventListener(...args),
  };
  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (...args) => winTracker.addEventListener(...args),
    removeEventListener: (...args) => winTracker.removeEventListener(...args),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const api = compileFunction(
    `${block}\nreturn { bridgeAmbientDeskChromeField, ambientChromeOnCardFocus };`,
    ['state', 'document', 'window', 'Element', 'designVirtualWatch'],
  )(state, docObj, winObj, Object, { isOn: () => true });

  const onField = api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  Object.assign(state.codex, onField);
  assert.ok(winTracker.count() >= 5 && docTracker.count() === 2);

  // Keyboard activation must NOT blur focus in topbar/dock
  activeEl = railBtn;
  winTracker.emit('keydown', { key: 'Enter' });
  api.ambientChromeOnCardFocus(card);
  assert.equal(blurred, 0, 'keyboard focus in chrome must not be blurred');
  assert.equal(activeEl, railBtn);

  // Pointer click on card DOES blur stale chrome focus
  winTracker.emit('pointerdown', { button: 0 });
  api.ambientChromeOnCardFocus(card);
  assert.equal(blurred, 1, 'pointer card focus clears stale chrome focus');
  assert.equal(activeEl, null);

  // Unload removes all window and document listeners
  winTracker.emit('unload', {});
  assert.equal(winTracker.count(), 0, 'unload removes all W5 window listeners');
  assert.equal(docTracker.count(), 0, 'unload removes all W5 document listeners');
});

// ---- M6 (W2) & L3 (W2): tablist roving tabindex + arrows, focus restoration, ResizeObserver, detached stage guard ----

class FakeDomNode {
  constructor(tag, props = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.isConnected = true;
    this.hidden = false;
    this.scrollTop = 0;
    this.clientWidth = 0;
    this.className = '';
    this.classList = {
      add: (...cs) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cs.forEach(c => set.add(c));
        this.className = [...set].join(' ');
      },
      remove: (...cs) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cs.forEach(c => set.delete(c));
        this.className = [...set].join(' ');
      },
      contains: c => this.className.split(/\s+/).includes(c),
    };
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data') Object.assign(this.dataset, v);
      else if (k === 'id') { this.id = String(v); this.attrs.set('id', String(v)); }
      else if (k.startsWith('on') && typeof v === 'function') this[k] = v;
      else this.attrs.set(k, String(v));
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      if (typeof c === 'string' || typeof c === 'number') this.children.push({ nodeType: 3, textContent: String(c) });
      else this.appendChild(c);
    }
  }
  get textContent() { return this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = v ? [{ nodeType: 3, textContent: String(v) }] : []; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { for (const c of cs) if (c != null && c !== false) this.appendChild(typeof c === 'string' ? { nodeType: 3, textContent: c } : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener() {}
  removeEventListener() {}
  contains(other) {
    let cur = other;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  closest(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    let cur = this;
    while (cur) {
      if (cls && cur.classList?.contains?.(cls)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const out = [];
    const walk = n => {
      for (const c of n.children || []) {
        if (c.nodeType === 3) continue;
        if (cls && c.classList?.contains?.(cls)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  focus() {
    if (globalThis.document) globalThis.document.activeElement = this;
  }
}

function findByTestId(node, id, out = []) {
  if (!node || node.nodeType === 3) return out;
  if (node.dataset?.testid === id) out.push(node);
  for (const c of node.children || []) findByTestId(c, id, out);
  return out;
}

test('M6 (W2) & L3 (W2): tablist roving tabindex + arrow keys, focus restoration, ResizeObserver layout switch, and detached stage refresh guard', async (t) => {
  const oldDoc = globalThis.document;
  const oldFetch = globalThis.fetch;
  const oldRO = globalThis.ResizeObserver;
  const roInstances = [];
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; roInstances.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
    trigger(width) { if (!this.disconnected) this.cb([{ contentRect: { width } }]); }
  }
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'r1-medlow-b-onto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const seedGraph = JSON.parse(readApp('overlay/resources/ontology/graph.json'));
  store.importGraph(seedGraph);
  const convUuid = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
  const turnUuid = '01a2413d-7355-71e0-bc29-67ee96efba54';
  const t1 = { id: turnUuid, answerId: `${convUuid}/${turnUuid}`, text: '오늘 맥북 RAM은 64GB로 올렸어.' };
  store.applyDream({
    op: {
      kind: 'fact',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      occurrenceId: 'present.server.computer.macbook.ram',
      timeSlice: 'present',
      attribute: '용량',
      value: '64GB',
      time: '오늘',
      evidence: [{ turnId: t1.id, start: 0, end: t1.text.length, quote: t1.text, mood: 'statement' }],
    },
    turns: [t1],
    freshIds: [turnUuid],
    conversationId: convUuid,
    profile: null,
    allowed: dreamSlice(store.readGraph(), [t1], null),
    reportedScopes: [],
  });
  const t2 = { id: '01a2413d-8888-71e0-bc29-67ee96efba99', answerId: `${convUuid}/01a2413d-8888-71e0-bc29-67ee96efba99`, text: '이 세션의 모델은 지금 opus 5.5야.' };
  store.applyDream({
    op: {
      kind: 'world_observation',
      topic: '이 세션의 모델',
      statement: t2.text,
      timeSlice: 'present',
      temporalBasis: 'ongoing',
      layer: 'virtual',
      evidence: [{ turnId: t2.id, start: 0, end: t2.text.length, quote: t2.text, mood: 'statement' }],
    },
    turns: [t2],
    freshIds: [t2.id],
    conversationId: convUuid,
    profile: null,
    allowed: dreamSlice(store.readGraph(), [t2], null),
    reportedScopes: [],
  });
  const graph = { ...store.readGraph(), mapV2: true };
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = payload => ({
    ok: true,
    status: 200,
    json: async () => payload,
    headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });

  let reloadResolver = null;
  let fetchCount = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) {
      return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    fetchCount += 1;
    if (fetchCount === 1) return okRes(graph);
    return new Promise(resolve => { reloadResolver = () => resolve({ ok: false, status: 503, json: async () => ({}), headers: { get: () => null } }); });
  };

  const cleanup = [];
  const root = new FakeDomNode('div', { id: 'onto-card-1', class: 'egd-ontology-card' });
  const body = new FakeDomNode('div', { class: 'egd-ontology-body' });
  body.clientWidth = 680;
  root.clientWidth = 680;
  root.appendChild(body);
  let stageNode = null;
  const el = (tag, props = {}, ...children) => {
    const n = new FakeDomNode(tag, props, children);
    if (n.className === 'egd-ontology-stage') { n.clientWidth = 680; stageNode = n; }
    return n;
  };
  t.after(() => {
    cleanup.forEach(fn => fn());
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    globalThis.ResizeObserver = oldRO;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      roomNameFor: () => '업무 대화',
      openSource: () => false,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity: new FakeDomNode('div'), content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  zone.spawnOntologyMapCard();
  await new Promise(r => setTimeout(r, 20));

  // 1. Roving tabindex & tabpanel linkage
  const tabs0 = findByTestId(body, 'ontology-human-topic');
  assert.equal(tabs0.length, 2);
  assert.equal(tabs0[0].getAttribute('tabindex'), '0');
  assert.equal(tabs0[1].getAttribute('tabindex'), '-1');
  const panel0 = findByTestId(body, 'ontology-human-main')[0];
  assert.equal(panel0.getAttribute('role'), 'tabpanel');
  assert.equal(tabs0[0].getAttribute('aria-controls'), panel0.id);
  assert.equal(panel0.getAttribute('aria-labelledby'), tabs0[0].id);

  // 2. ArrowRight moves to second topic and restores focus to new active tab
  tabs0[0].focus();
  tabs0[0].onkeydown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} });
  const tabs1 = findByTestId(body, 'ontology-human-topic');
  assert.equal(tabs1[1].getAttribute('aria-selected'), 'true');
  assert.equal(tabs1[1].getAttribute('tabindex'), '0');
  assert.equal(tabs1[0].getAttribute('tabindex'), '-1');
  assert.equal(globalThis.document.activeElement, tabs1[1], 'focus restored to active tab after ArrowRight');

  // 3. Home wraps back to first topic and restores focus
  tabs1[1].onkeydown({ key: 'Home', preventDefault() {}, stopPropagation() {} });
  const tabs2 = findByTestId(body, 'ontology-human-topic');
  assert.equal(tabs2[0].getAttribute('aria-selected'), 'true');
  assert.equal(globalThis.document.activeElement, tabs2[0], 'focus restored to first tab after Home');

  // 4. Open provenance, jump fails -> focus stays on jump button; close provenance -> focus returns to item button
  const entryBtn = findByTestId(body, 'ontology-human-entry')[0];
  entryBtn.focus();
  entryBtn.onclick({ stopPropagation() {} });
  const jumpBtn = findByTestId(body, 'ontology-human-jump-source')[0];
  jumpBtn.focus();
  jumpBtn.onclick({ stopPropagation() {} });
  const jumpBtnAfter = findByTestId(body, 'ontology-human-jump-source')[0];
  assert.equal(globalThis.document.activeElement, jumpBtnAfter, 'focus restored to jump button after missing-source notice');
  const closeBtn = findByTestId(body, 'ontology-human-provenance-close')[0];
  closeBtn.focus();
  closeBtn.onclick({ stopPropagation() {} });
  assert.equal(globalThis.document.activeElement, entryBtn, 'focus restored to trigger item on provenance close');

  // 5. Debug toggle round-trip restores focus on both directions
  const debugBtn = findByTestId(body, 'ontology-human-debug-toggle')[0];
  debugBtn.focus();
  debugBtn.onclick({ stopPropagation() {} });
  const returnBtn = findByTestId(body, 'ontology-human-debug-toggle')[0];
  assert.equal(globalThis.document.activeElement, returnBtn, 'focus restored to debug return button');
  returnBtn.onclick({ stopPropagation() {} });
  const debugBtnBack = findByTestId(body, 'ontology-human-debug-toggle')[0];
  assert.equal(globalThis.document.activeElement, debugBtnBack, 'focus restored to human debug button');

  // 6. L3: ResizeObserver switches vertical <-> horizontal when crossing ONTOLOGY_HUMAN_NARROW_MAX_WIDTH
  assert.equal(roInstances.length, 1);
  assert.equal(findByTestId(body, 'ontology-human-map')[0].dataset.layout, 'vertical');
  stageNode.clientWidth = 960;
  roInstances[0].trigger(960);
  assert.equal(findByTestId(body, 'ontology-human-map')[0].dataset.layout, 'horizontal');
  stageNode.clientWidth = 620;
  roInstances[0].trigger(620);
  assert.equal(findByTestId(body, 'ontology-human-map')[0].dataset.layout, 'vertical');

  // 7. L3: triggerRefresh finally skips render when stage.isConnected === false
  findByTestId(body, 'ontology-human-debug-toggle')[0].onclick({ stopPropagation() {} });
  const refreshBtn = findByTestId(body, 'ontology-map-v2-refresh')[0];
  refreshBtn.onclick({ stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(typeof reloadResolver, 'function', 'refresh fetch is in flight');
  stageNode.isConnected = false;
  stageNode.textContent = 'detached-sentinel';
  reloadResolver();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(stageNode.textContent, 'detached-sentinel', 'detached stage must not be re-rendered in finally');

  // Cleanup disconnects ResizeObserver
  cleanup.forEach(fn => fn());
  cleanup.length = 0;
  assert.equal(roInstances[0].disconnected, true, 'ResizeObserver disconnected on card cleanup');
});

// ---- M7 & M8: CSS specificity & start page reduced-motion checks ----

test('M7: egdesk-start.html has :root[data-egd-motion="reduce"] pair, syncStartPageTheme syncs motion when W1 ON, and W3/W5 reduced-motion rules match transition specificity', () => {
  const startHtml = readApp('overlay/resources/egdesk-start.html');
  const startFlagBlock = extractSection(startHtml, '/* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION */', '/* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION */');
  assert.match(startFlagBlock, /:root\[data-egd-motion="reduce"\] #start-desk \{ transition: none; \}/);

  // Runtime check: start page data-egd-motion synced only when W1 is ON
  const h = buildW1Harness();
  h.rootAttrs.set('data-egd-motion', 'reduce');
  h.api.syncDeskRevealStartPageMotion(h.startRoot);
  assert.equal(h.startRoot.getAttribute('data-egd-motion'), null, 'W1 OFF leaves start page motion attr untouched');
  h.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  assert.equal(h.startRoot.getAttribute('data-egd-motion'), 'reduce', 'W1 ON copies data-egd-motion to start page');
  h.api.bridgeDeskRevealTransitionField({ capabilities: {} });
  assert.equal(h.startRoot.getAttribute('data-egd-motion'), null, 'W1 OFF removes data-egd-motion from start page');

  // W3 and W5 reduced-motion rules match visible/rest transition selectors
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const rules = readCssRules(css);
  const w3Reduced = rules.find(r => r.media[0] === '(prefers-reduced-motion: reduce)'
    && r.selectors.includes(':root.egd-desk-object-physics #egd-canvas-layer .egd-memo-tether[data-relation-visible="true"]'));
  assert.ok(w3Reduced, 'W3 @media reduced-motion includes [data-relation-visible="true"]');
  assert.ok(w3Reduced.selectors.includes(':root.egd-desk-object-physics #egd-relation-layer .egd-relation-line[data-visible="true"]'));

  const w5Reduced = rules.find(r => r.media[0] === '(prefers-reduced-motion: reduce)'
    && r.selectors.some(s => s.includes('[data-egd-ambient-rest="card"]') && s.includes('#egd-preset-bag, #egd-dock')));
  assert.ok(w5Reduced, 'W5 @media reduced-motion includes [data-egd-ambient-rest="card"] specificity selectors');
  assert.ok(w5Reduced.selectors.some(s => s.includes('#egd-zoom-indicator:not(:hover, :focus-within)')));
});

test('M8: W5 .egd-codex-result-chip:hover guards disabled without !important and lowers #egd-recovery-open with :where()', () => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const w5Block = extractSection(css, '/* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME */', '/* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME */');
  const rules = readCssRules(w5Block);

  const chipHover = rules.find(r => r.selectors.some(s => s.includes('.egd-codex-result-chip:hover')));
  assert.ok(chipHover, 'W5 result-chip hover rule exists');
  assert.match(chipHover.selectors[0], /\.egd-codex-result-chip:hover:not\(:disabled, \[disabled\], \[aria-disabled="true"\]\)/);
  for (const [, val] of chipHover.declarations) {
    assert.doesNotMatch(val, /!important/, 'W5 result-chip hover must not use !important');
  }

  // Every #egd-recovery-open in W5 must be wrapped in :where(#egd-recovery-open)
  const recoveryRules = rules.filter(r => r.selectors.some(s => s.includes('#egd-recovery-open')));
  assert.equal(recoveryRules.length, 3, 'all 3 W5 recovery icon rules present');
  for (const r of recoveryRules) {
    for (const sel of r.selectors) {
      if (sel.includes('#egd-recovery-open')) {
        assert.match(sel, /:where\(#egd-recovery-open\)/, `expected :where(#egd-recovery-open) in ${sel}`);
      }
    }
  }
});

// ---- L1: W6 multi-chat isolation, sensitive proxy aria-label, drag-time capture skip ----

test('L1: W6 isolates multi-chat message fallback, strips sensitive title from proxy aria-label, and skips capture during drag', async () => {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = extractSection(js, '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  const state = {
    codex: {
      zoomContentLandmarksUi: true,
      chatCardEntityId: 'chat-primary',
      activeThreadId: 'thread-a',
      threads: [
        { id: 'thread-a', messages: [{ role: 'user', text: '주요 스레드 비밀 내용' }] },
        { id: 'thread-b', messages: [{ role: 'assistant', text: '보조 스레드 자체 메시지' }] },
      ],
    },
    refreshSemanticProjections() {},
  };
  const rootClasses = new Set();
  const makeNode = (tag, props = {}, ...children) => {
    const attrs = new Map();
    const classes = new Set((props.class || '').split(/\s+/).filter(Boolean));
    const node = {
      tagName: tag.toUpperCase(),
      id: props.id || '',
      dataset: { ...(props.data || {}) },
      attrs,
      children: [],
      parentNode: null,
      isConnected: true,
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { if (c && typeof c === 'object') { c.parentNode = this; this.children.push(c); } return c; },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this); },
      querySelectorAll(sel) {
        if (sel === '.egd-codex-message-row') return [];
        if (sel.includes('.egd-codex-messages')) return this.children.filter(c => c.classList?.contains?.('egd-codex-messages'));
        if (sel === ':scope > .egd-landmark-shell') return this.children.filter(c => c.classList?.contains?.('egd-landmark-shell'));
        return [];
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    for (const c of children.flat()) if (c != null && c !== false) node.appendChild(typeof c === 'string' ? { textContent: c } : c);
    return node;
  };
  const api = compileFunction(
    `${block}\nreturn { bridgeZoomContentLandmarksField, zoomLandmarksExtractChatMessages, zoomLandmarksSyncProxy, zoomLandmarksDetachProxy, zoomLandmarksCaptureBrowser };`,
    ['state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch', 'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG'],
  )(
    state,
    { documentElement: { classList: { add: c => rootClasses.add(c), remove: c => rootClasses.delete(c), contains: c => rootClasses.has(c) } } },
    { setTimeout: () => 1, clearTimeout() {} },
    makeNode, () => makeNode('i'), SurfaceState, ScreenshotMask, { isOn: () => true }, () => false,
    'EGDeskBrowserAgentRuntime', () => true, { importESModule: () => ScreenshotMask }, console, '[test]',
  );
  api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });

  // Secondary chat card with no DOM rows and no threadId must NOT inherit activeThreadId
  const secondaryEmpty = makeNode('div', { id: 'chat-secondary', class: 'egd-chat-card' });
  assert.deepEqual(api.zoomLandmarksExtractChatMessages(secondaryEmpty), []);

  // Secondary chat card bound to thread-b reads only thread-b
  const secondaryBound = makeNode('div', { id: 'chat-secondary-b', class: 'egd-chat-card', data: { threadId: 'thread-b' } });
  assert.deepEqual(api.zoomLandmarksExtractChatMessages(secondaryBound), [{ role: 'assistant', text: '보조 스레드 자체 메시지' }]);

  // Primary chat card reads activeThreadId
  const primary = makeNode('div', { id: 'chat-primary', class: 'egd-chat-card' });
  assert.deepEqual(api.zoomLandmarksExtractChatMessages(primary), [{ role: 'user', text: '주요 스레드 비밀 내용' }]);

  // Sensitive browser card proxy aria-label must NOT keep original page title
  const bCard = makeNode('div', { id: 'b-sens', class: 'egd-browser-card' });
  bCard._browserState = { uri: 'https://accounts.google.com/v3/signin', title: '내 비밀 계정 로그인' };
  const bProxy = makeNode('button', { class: 'egd-semantic-proxy' });
  bProxy.setAttribute('aria-label', '내 비밀 계정 로그인 · accounts.google.com · 브라우저로 이동');
  const bEntry = { card: bCard, proxy: bProxy, kind: 'browser', level: 'outline', titleNode: { textContent: '내 비밀 계정 로그인' } };
  assert.equal(api.zoomLandmarksSyncProxy(bEntry, { level: 'outline', width: 220, height: 150 }), true);
  const safeLabel = bProxy.getAttribute('aria-label');
  assert.doesNotMatch(safeLabel, /내 비밀 계정/, 'sensitive proxy aria-label must not leak original title');
  assert.match(safeLabel, /보호된 페이지/);
  api.zoomLandmarksDetachProxy(bEntry);
  assert.equal(bProxy.getAttribute('aria-label'), '내 비밀 계정 로그인 · accounts.google.com · 브라우저로 이동', 'detach restores original aria-label');

  // Capture skipped while dragging
  const dragCard = makeNode('div', { id: 'b-drag', class: 'egd-browser-card egd-card-dragging' });
  dragCard._browserState = { uri: 'https://example.org/docs', loading: false };
  assert.equal(await api.zoomLandmarksCaptureBrowser({ card: dragCard, kind: 'browser' }), false);
});

// ---- L2: EGDeskAgentOn.sys.mjs empty initial live-region mount + deferred text update ----

test('L2: createOnsitePresence mounts empty role="status" aria-live="polite" node first and populates text on next tick', () => {
  const timers = new Map();
  let nextId = 1;
  const events = [];
  const makeFake = id => {
    const attrs = new Map();
    const classes = new Set();
    const node = {
      id,
      attrs,
      children: [],
      parentNode: null,
      text: '',
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        events.push({ type: 'append', role: child.getAttribute('role'), live: child.getAttribute('aria-live'), textAtMount: child.text });
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter(c => c !== this);
          this.parentNode = null;
        }
      },
    };
    return node;
  };
  const ctrl = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => timers.delete(id),
    face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
    make: () => {
      const n = makeFake('');
      n.classList.add(AgentOn.AGENT_ONSITE_CLASS);
      return n;
    },
    update: (node, payload) => {
      node.text = `${payload.name} · ${payload.statusText}`;
      events.push({ type: 'update', text: node.text });
    },
  });

  const card = makeFake('c1');
  const fact = AgentOn.onsiteCardFact('chat', { name: 'Codex', run: { status: 'running' }, connected: true });
  assert.equal(ctrl.sync(card, fact), true);
  assert.equal(events.length, 1, 'initial mount appends empty live region before text update');
  assert.deepEqual(events[0], { type: 'append', role: 'status', live: 'polite', textAtMount: '' });
  assert.equal(card.children[0].text, '', 'text is empty at initial mount');
  assert.equal(timers.size, 1, '0ms timer scheduled for live-region text population');

  // Flush the 0ms timer -> populates text on already-mounted live region
  const [[tid, entry]] = [...timers.entries()];
  assert.equal(entry.ms, 0);
  timers.delete(tid);
  entry.fn();
  assert.equal(events.length, 2);
  assert.equal(events[1].type, 'update');
  assert.match(card.children[0].text, /Codex/);

  // Clear cancels pending live timer cleanly on a fresh card
  const card2 = makeFake('c2');
  assert.equal(ctrl.sync(card2, fact), true);
  assert.equal(timers.size, 1);
  ctrl.clearAll();
  assert.equal(timers.size, 0, 'clearAll cancels pending initial live-mount timer');

  // Verify eg-desk-surface.uc.js make returns empty container without pre-rendering children
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const onsiteBlock = extractSection(js, '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN', '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-END');
  assert.match(onsiteBlock, /make:\s*\(\)\s*=>\s*el\('div',\s*\{\s*class:\s*AgentOn\.AGENT_ONSITE_CLASS,\s*role:\s*'status',\s*'aria-live':\s*'polite'/);
});

// ---- Rules & git show off-path byte-identity proof ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function commitExists(ref) {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('rules check: V9 hook scope clean, onCodexChange pinned first line intact, zero new flags, CSS invariants clean', () => {
  const surface = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(surface).problems, []);
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const preLook = css.slice(0, css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='));
  assert.doesNotMatch(preLook, /egd-design-virtual|egdv-/);
});

test('off-path byte-identity (git show 278091b0 vs pinned implementation commit): all unflagged bytes and flag-off runtime match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    return t.skip(`commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Zero new flags: bridge server and BRIDGE_COMPOSITION are byte-identical to B
  assert.equal(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs'), gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));
  assert.equal(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs'), gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 2. eg-desk-surface.uc.css outside existing W2/W3/W5 EGD-FLAG blocks is byte-identical to B
  const stripCssFlags = src => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//g, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS \*\//g, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//g, '');
  assert.equal(
    stripCssFlags(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssFlags(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside existing W2/W3/W5 flag blocks must be byte-identical to B',
  );

  // 3. egdesk-start.html outside existing EGDESK_DESK_REVEAL_TRANSITION block is byte-identical to B
  const stripStartFlag = src => src.replace(/\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//g, '');
  assert.equal(
    stripStartFlag(gitShow(CANDIDATE_COMMIT, 'overlay/resources/egdesk-start.html')),
    stripStartFlag(gitShow(BASE_COMMIT, 'overlay/resources/egdesk-start.html')),
    'egdesk-start.html outside W1 flag block must be byte-identical to B',
  );

  // 4. eg-desk-surface.uc.js outside existing W1/W3/W4/W5/W6 V9 sections and flagged hook lines is byte-identical to B
  const stripSurfaceJs = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_(?:DESK_REVEAL_TRANSITION|DESK_OBJECT_PHYSICS|AGENT_ONSITE_PRESENCE|AMBIENT_DESK_CHROME|ZOOM_CONTENT_LANDMARKS) \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurfaceJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfaceJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside existing W1/W3/W4/W5/W6 flag sections must be byte-identical to B',
  );

  // 5. EGDeskSurfaceOntology.mjs outside existing ONTOMAPV2 block is byte-identical to B
  const stripOnto = src => src.replace(/\n  \/\/ EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOMAPV2-JS-END/, '');
  assert.equal(
    stripOnto(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    stripOnto(gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    'EGDeskSurfaceOntology.mjs outside existing ONTOMAPV2 block must be byte-identical to B',
  );

  // 6. EGDeskAgentOn.sys.mjs outside existing EGDESK_AGENT_ONSITE_PRESENCE block is byte-identical to B
  const stripAgentOn = src => src.replace(/\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '');
  assert.equal(
    stripAgentOn(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    stripAgentOn(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    'EGDeskAgentOn.sys.mjs outside existing W4 flag block must be byte-identical to B',
  );

  // 7. Runtime off-path comparison: EGDeskAgentOn flag OFF matches B byte-for-byte
  const tmpDir = fs.mkdtempSync(path.join(TMP_ROOT, 'r1-medlow-b-off-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const writeFrom = (ref, name) => {
    const filePath = path.join(tmpDir, `${name}.mjs`);
    fs.writeFileSync(filePath, gitShow(ref, 'overlay/resources/EGDeskAgentOn.sys.mjs'), 'utf8');
    return filePath;
  };
  const baseMod = await import(pathToFileURL(writeFrom(BASE_COMMIT, 'base')));
  const candMod = await import(pathToFileURL(writeFrom(CANDIDATE_COMMIT, 'cand')));
  const runOff = mod => {
    const writes = [];
    const timers = [];
    const card = { id: 'c-off', children: [], appendChild: () => writes.push('append') };
    const ctrl = mod.createOnsitePresence({
      isOn: () => false,
      setTimer: (fn, ms) => { timers.push(ms); return 1; },
      clearTimer() {},
      face: (_a, n) => ({ text: n[0], photo: null, toneClass: '' }),
      make: () => ({ setAttribute() {} }),
      update: () => writes.push('update'),
    });
    const synced = ctrl.sync(card, mod.onsiteCardFact('chat', { name: 'Codex', run: { status: 'running' } }));
    return JSON.stringify({ synced, writes, timers, edges: ctrl.activeEdgeIds() });
  };
  assert.equal(runOff(candMod), runOff(baseMod));
});
