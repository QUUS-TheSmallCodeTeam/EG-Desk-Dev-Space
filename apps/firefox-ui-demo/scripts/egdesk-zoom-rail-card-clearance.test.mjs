// Flag EGDESK_ZOOM_RAIL_CARD_CLEARANCE (capability zoomRailCardClearance, default off):
// Unit tests, surface runtime integration (35% zoom overlap detection, visual-only left-rail
// yield, hover/focus/drag/menu immediate restore, Desk Principle 4 0px stored card coordinate
// immutability, zero DOM reads/writes when off across designVirtual toggles), CSS/JS/V9 hook
// scope invariants, and git-show off-path byte-identity proof comparing BASE_COMMIT
// (c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43) vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const CANDIDATE_COMMIT = '59ea0137fbc1f1f6a2662d581c78f69f752b1d78';
const FIX_BASE_COMMIT = '9bccfb4fb6212c1db91d5ac35013e6a3c0b93983';
const FIX_CANDIDATE_COMMIT = '9dad2e47c03cd0c712982d61dd1a9a37c649e65b';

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

// =========================================================================
// Fake DOM helper for runtime integration and 0-DOM-touch tests
// =========================================================================

class FakeNode {
  constructor(tag, { id = '', className = '' } = {}) {
    this.nodeType = 1;
    this.tagName = String(tag || 'div').toUpperCase();
    this.id = id;
    this.hidden = false;
    this.isConnected = true;
    this.parentNode = null;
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
    this._hovered = false;
    this.style = {
      left: '',
      top: '',
      width: '',
      height: '',
      transform: '',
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
    this._rect = {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      right: r.left + r.width,
      bottom: r.top + r.height,
    };
    return this;
  }
  getBoundingClientRect() {
    const shiftRaw = this._styleProps.get('--egd-zoom-rail-shift-x') || '';
    const shift = this.attrs.get('data-egd-zoom-rail-yield') === 'yield' && shiftRaw
      ? (Number.parseFloat(shiftRaw) || 0)
      : 0;
    return {
      left: this._rect.left + shift,
      top: this._rect.top,
      width: this._rect.width,
      height: this._rect.height,
      right: this._rect.right + shift,
      bottom: this._rect.bottom,
    };
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs.set(k, val);
    if (k === 'id') this.id = val;
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  contains(other) {
    if (!other) return false;
    for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  matches(sel) {
    if (sel === ':hover') return this._hovered;
    return false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type, extra = {}) {
    const ev = { type, target: this, currentTarget: this, ...extra };
    for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
    return ev;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const ch of node.children) {
        if (ch.nodeType !== 1) continue;
        if (sel === '[aria-expanded="true"]' && ch.getAttribute('aria-expanded') === 'true') out.push(ch);
        else if (sel === '.egd-canvas-card' && ch.classList.contains('egd-canvas-card')) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function extractSection(src, beginMark, endMark) {
  const b = src.indexOf(beginMark);
  assert.ok(b >= 0, `found ${beginMark}`);
  const e = src.indexOf(endMark, b);
  assert.ok(e > b, `found ${endMark}`);
  return src.slice(b, e + endMark.length);
}

function createHarness(surfaceSrc, { initialLookOn = true, zoom = 0.35, customDoc = null, customWindow = null } = {}) {
  const rootEl = new FakeNode('html');
  const byId = new Map();
  let lookOn = initialLookOn;
  const observers = [];
  const winListeners = new Map();

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; this.target = null; this.opts = null; observers.push(this); }
    observe(target, opts) { this.target = target; this.opts = opts; }
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }

  const defaultDoc = {
    documentElement: rootEl,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
  };
  let computedTransform = 'none';
  const defaultWin = {
    MutationObserver: FakeMutationObserver,
    getComputedStyle: () => ({ transform: computedTransform }),
    setComputedTransform(v) { computedTransform = v; },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return winListeners.get(type)?.size || 0;
    },
    dispatch(type, extra = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({ type, ...extra });
    },
  };

  const doc = customDoc || defaultDoc;
  const win = customWindow || defaultWin;
  const state = {
    zoom,
    cardFullscreen: false,
    agenda: { switcherOpen: false },
    codex: {},
  };
  const designVirtualWatch = { isOn: () => lookOn };

  const block = extractSection(
    surfaceSrc,
    '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN',
    '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END',
  );
  const compiled = compileFunction(
    `${block}
    return {
      bridgeZoomRailCardClearanceField,
      syncZoomRailCardClearanceActive,
      zoomRailCardClearanceEnabled,
      zoomRailCardClearanceOn,
      zoomRailCardClearanceSync,
      ZOOM_RAIL_CLEARANCE_COPY,
    };`,
    ['document', 'window', 'state', 'SurfaceState', 'designVirtualWatch', 'isCardFullscreen'],
  );
  const api = compiled(
    doc,
    win,
    state,
    SurfaceState,
    designVirtualWatch,
    card => Boolean(card?.classList?.contains?.('egd-card-fullscreen')),
  );

  return {
    api,
    rootEl,
    byId,
    state,
    doc,
    win,
    observers,
    setLookOn(next) {
      lookOn = Boolean(next);
      for (const obs of [...observers]) obs.trigger();
    },
    triggerLookToggleViaBridgeDesignVirtual(next) {
      lookOn = Boolean(next);
      api.syncZoomRailCardClearanceActive();
    },
  };
}

// =========================================================================
// A. Pure calculation unit tests (EGDeskSurfaceState.sys.mjs)
// =========================================================================

test('zoomRailCardClearanceEnabled requires exact capability zoomRailCardClearance === true', () => {
  assert.equal(SurfaceState.zoomRailCardClearanceEnabled({ capabilities: { zoomRailCardClearance: true } }), true);
  for (const val of [undefined, null, {}, { capabilities: {} }, { capabilities: { zoomRailCardClearance: false } }, { capabilities: { zoomRailCardClearance: 'on' } }, { capabilities: { zoomRailCardClearance: 1 } }]) {
    assert.equal(SurfaceState.zoomRailCardClearanceEnabled(val), false);
  }
});

test('pure calculation: 35% zoom overlap detection, safe retreat, clear zone, 100% zoom, fullscreen, and immediate restore triggers', () => {
  const railRect = { left: 14, top: 79, width: 64, height: 341 }; // right = 78

  // 1. 35% zoom with detail card partially covered by #egd-preset-bag (left: 48 overlaps rail right 78 by 30px)
  const partial = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-left-browser', level: 'detail', x: 48, y: 110, width: 320, height: 210 }],
  });
  assert.equal(partial.active, true);
  assert.equal(partial.overlapped, true);
  assert.equal(partial.yielded, true);
  assert.equal(partial.state, 'yield');
  assert.equal(partial.reason, 'overlap-yield');
  assert.deepEqual(partial.overlappingCardIds, ['card-left-browser']);
  assert.ok(partial.shiftX < 0, `retreats left (shiftX=${partial.shiftX})`);
  assert.ok(partial.effectiveRailRight <= 48, `0px overlap after retreat (effectiveRailRight=${partial.effectiveRailRight})`);
  assert.equal(partial.clearedFully, true);

  // 2. 35% zoom with card deeply under rail (x: 4) clamps retreat to preserve slim left-edge peek (>= 14px) under CSS scale(0.94)
  const deep = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-deep', level: 'detail', x: 4, y: 90, width: 290, height: 180 }],
  });
  assert.equal(deep.yielded, true);
  assert.equal(deep.shiftX, -60); // floor((14 + 64 * 0.94) - 14) = 60px retreat
  assert.equal(deep.effectiveRailRight, 14.16);
  assert.ok(deep.effectiveRailRight >= SurfaceState.ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minVisibleEdgePx);
  // Explicit yieldScale: 1 preserves unscaled 14px exact edge
  const deepUnscaled = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-deep', level: 'detail', x: 4, y: 90, width: 290, height: 180 }],
    config: { yieldScale: 1 },
  });
  assert.equal(deepUnscaled.shiftX, -64);
  assert.equal(deepUnscaled.effectiveRailRight, 14);

  // 3. 35% zoom with landmark proxy overlapping rail also triggers yield
  const proxyOverlap = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-memo-proxy', level: 'outline', x: 24, y: 180, width: 120, height: 70 }],
  });
  assert.equal(proxyOverlap.yielded, true);
  assert.deepEqual(proxyOverlap.overlappingCardIds, ['card-memo-proxy']);
  assert.ok(proxyOverlap.effectiveRailRight <= 24);

  // 4. 35% zoom with clear card (left: 120 > rail.right + padPx) stays clear (no yield)
  const clear = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-clear', level: 'detail', x: 120, y: 110, width: 320, height: 210 }],
  });
  assert.equal(clear.active, true);
  assert.equal(clear.overlapped, false);
  assert.equal(clear.yielded, false);
  assert.equal(clear.state, 'clear');
  assert.equal(clear.shiftX, 0);

  // 5. 100% zoom (> maxZoom 0.75) stays inactive even with overlap
  const zoom100 = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 1.0,
    railRect,
    cardRects: [{ id: 'card-left-browser', level: 'detail', x: 20, y: 110, width: 320, height: 210 }],
  });
  assert.equal(zoom100.active, false);
  assert.equal(zoom100.yielded, false);
  assert.equal(zoom100.state, 'none');
  assert.equal(zoom100.reason, 'disabled-zoom');
  assert.equal(zoom100.shiftX, 0);

  // 6. Fullscreen / focusMode suppresses yield
  const fsState = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-left-browser', x: 20, y: 110, width: 320, height: 210 }],
    fullscreen: true,
  });
  assert.equal(fsState.active, false);
  assert.equal(fsState.state, 'none');
  assert.equal(fsState.reason, 'fullscreen');

  // 7. Immediate restore on hover, focus, drag, or open menu
  for (const [key, expectedReason] of [
    ['hovered', 'hover'],
    ['focused', 'focus'],
    ['dragging', 'drag'],
    ['menuOpen', 'menu-open'],
  ]) {
    const restored = SurfaceState.computeZoomRailCardClearanceState({
      zoom: 0.35,
      railRect,
      cardRects: [{ id: 'card-left-browser', x: 20, y: 110, width: 320, height: 210 }],
      [key]: true,
    });
    assert.equal(restored.active, true);
    assert.equal(restored.overlapped, true);
    assert.equal(restored.yielded, false);
    assert.equal(restored.state, 'restored');
    assert.equal(restored.reason, expectedReason);
    assert.equal(restored.shiftX, 0);
  }
});

// =========================================================================
// B. Surface JS runtime integration tests
// =========================================================================

test('runtime ON: 35% zoom overlap yields #egd-preset-bag, restores immediately on hover/focus/drag/menu, and keeps stored card coordinates 0px unchanged', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createHarness(surfaceSrc, { initialLookOn: true, zoom: 0.35 });

  const bag = new FakeNode('div', { id: 'egd-preset-bag', className: 'egd-edge egd-frosted' })
    .setRect({ left: 14, top: 79, width: 64, height: 341 });
  const deskBtn = new FakeNode('button', { className: 'egd-bag-header' });
  bag.appendChild(deskBtn);
  h.byId.set('egd-preset-bag', bag);

  const card = new FakeNode('div', { id: 'card-left-1', className: 'egd-canvas-card egd-browser-card' });
  card.style.left = '120px';
  card.style.top = '280px';
  card.style.width = '960px';
  card.style.height = '640px';
  card.style.transform = '';
  const storedBefore = {
    left: card.style.left,
    top: card.style.top,
    width: card.style.width,
    height: card.style.height,
    transform: card.style.transform,
    dataset: { ...card.dataset },
  };
  const proxy = new FakeNode('button', { className: 'egd-semantic-proxy' });
  proxy.hidden = true;
  const entry = {
    card,
    proxy,
    kind: 'browser',
    level: 'detail',
    inView: true,
    rect: { x: 42, y: 110, width: 336, height: 224 },
  };
  const entries = new Map([[card, entry]]);

  // Enable capability
  const field = h.api.bridgeZoomRailCardClearanceField({ capabilities: { zoomRailCardClearance: true } });
  assert.deepEqual(field, { zoomRailCardClearanceUi: true });
  Object.assign(h.state.codex, field);
  assert.equal(h.rootEl.classList.contains('egd-zoom-rail-card-clearance'), true);
  assert.equal(h.rootEl.getAttribute('data-egd-zoom-rail-clearance'), '1');

  // 1. Sync at 35% zoom -> rail yields cleanly
  const r1 = h.api.zoomRailCardClearanceSync({ entries, zoom: 0.35 });
  assert.equal(r1.yielded, true);
  assert.equal(r1.state, 'yield');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');
  assert.equal(bag.style.getPropertyValue('--egd-zoom-rail-shift-x'), `${r1.shiftX}px`);
  assert.ok(r1.shiftX < 0);

  // Repeated sync while yielded must NOT oscillate (uses cached home rect)
  const r1Repeat = h.api.zoomRailCardClearanceSync({ entries, zoom: 0.35 });
  assert.equal(r1Repeat.yielded, true);
  assert.equal(r1Repeat.shiftX, r1.shiftX, 'no oscillation across repeated frames while yielded');

  // 2. Hover restores immediately; pointerleave re-yields
  bag.dispatch('pointerenter');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  assert.equal(bag.style.getPropertyValue('--egd-zoom-rail-shift-x'), '0px');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'hover');
  bag.dispatch('pointerleave');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');
  assert.equal(bag.style.getPropertyValue('--egd-zoom-rail-shift-x'), `${r1.shiftX}px`);

  // 3. Keyboard focus restores immediately; focusout to outside element re-yields
  h.doc.activeElement = deskBtn;
  bag.dispatch('focusin', { target: deskBtn });
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'focus');
  h.doc.activeElement = null;
  bag.dispatch('focusout', { relatedTarget: null });
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');

  // 4. Drag / pointerdown on rail restores immediately; window pointerup re-yields
  bag.dispatch('pointerdown');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'drag');
  h.win.dispatch('pointerup');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');

  // 5. Open Board switcher menu restores immediately; closing menu re-yields
  const switcher = new FakeNode('div', { id: 'egd-agenda-switcher' });
  h.byId.set('egd-agenda-switcher', switcher);
  for (const obs of h.observers) obs.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'menu-open');
  h.byId.delete('egd-agenda-switcher');
  for (const obs of h.observers) obs.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');

  // 6. Landmark proxy at 35% zoom: overlapping proxy yields; shifted clear proxy clears rail
  const proxyCard = new FakeNode('div', { id: 'card-proxy-1', className: 'egd-canvas-card' });
  const proxyEl = new FakeNode('button', { className: 'egd-semantic-proxy' })
    .setRect({ left: 30, top: 150, width: 140, height: 90 });
  const proxyEntries = new Map([[proxyCard, {
    card: proxyCard,
    proxy: proxyEl,
    kind: 'memo',
    level: 'outline',
    inView: true,
    rect: { x: 30, y: 150, width: 140, height: 90 },
  }]]);
  const rProxyOverlap = h.api.zoomRailCardClearanceSync({ entries: proxyEntries, zoom: 0.35 });
  assert.equal(rProxyOverlap.yielded, true);
  proxyEl.setRect({ left: 96, top: 150, width: 140, height: 90 }); // shifted clear of rail
  const rProxyClear = h.api.zoomRailCardClearanceSync({ entries: proxyEntries, zoom: 0.35 });
  assert.equal(rProxyClear.yielded, false);
  assert.equal(rProxyClear.state, 'clear');
  assert.equal(bag.hasAttribute('data-egd-zoom-rail-yield'), false);

  // 7. Desk Principle 4: stored card coordinates & dataset are 100% untouched (0px change)
  assert.deepEqual({
    left: card.style.left,
    top: card.style.top,
    width: card.style.width,
    height: card.style.height,
    transform: card.style.transform,
    dataset: { ...card.dataset },
  }, storedBefore, 'Desk Principle 4: stored card coordinates changed by 0px');

  // 8. Look OFF disables & cleans up; look ON re-enables; capability OFF cleans up completely
  h.api.zoomRailCardClearanceSync({ entries, zoom: 0.35 });
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield');
  h.setLookOn(false);
  assert.equal(h.rootEl.classList.contains('egd-zoom-rail-card-clearance'), false);
  assert.equal(h.rootEl.hasAttribute('data-egd-zoom-rail-clearance'), false);
  assert.equal(bag.hasAttribute('data-egd-zoom-rail-yield'), false);
  assert.equal(bag.style.getPropertyValue('--egd-zoom-rail-shift-x'), '');
  assert.equal(h.state.zoomRailCardClearance, undefined);

  h.setLookOn(true);
  assert.equal(h.rootEl.classList.contains('egd-zoom-rail-card-clearance'), true);
  const offField = h.api.bridgeZoomRailCardClearanceField({ capabilities: {} });
  assert.deepEqual(offField, { zoomRailCardClearanceUi: false });
  assert.equal(h.rootEl.classList.contains('egd-zoom-rail-card-clearance'), false);
  assert.equal(bag.hasAttribute('data-egd-zoom-rail-yield'), false);
  assert.equal(h.state.zoomRailCardClearance, undefined);
});

test('runtime OFF: *EverActive guard guarantees 0 DOM reads/writes when flag is off, including across designVirtual toggles', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const docTouches = [];
  const winTouches = [];
  const countingDoc = new Proxy({}, {
    get(_t, k) { docTouches.push(`get:${String(k)}`); return undefined; },
    set(_t, k) { docTouches.push(`set:${String(k)}`); return true; },
  });
  const countingWin = new Proxy({}, {
    get(_t, k) { winTouches.push(`get:${String(k)}`); return undefined; },
    set(_t, k) { winTouches.push(`set:${String(k)}`); return true; },
  });

  const h = createHarness(surfaceSrc, {
    initialLookOn: true,
    zoom: 0.35,
    customDoc: countingDoc,
    customWindow: countingWin,
  });

  // Flag OFF bridge updates
  assert.deepEqual(h.api.bridgeZoomRailCardClearanceField({ capabilities: {} }), {});
  assert.deepEqual(h.api.bridgeZoomRailCardClearanceField({}), {});
  assert.deepEqual(h.api.bridgeZoomRailCardClearanceField(null), {});
  assert.equal(h.api.zoomRailCardClearanceOn(), false);

  // Toggle designVirtual OFF -> ON -> OFF via bridgeDesignVirtualField hook
  h.triggerLookToggleViaBridgeDesignVirtual(false);
  h.triggerLookToggleViaBridgeDesignVirtual(true);
  h.triggerLookToggleViaBridgeDesignVirtual(false);
  h.triggerLookToggleViaBridgeDesignVirtual(true);

  // Semantic projection render hook at 35% zoom
  assert.equal(h.api.zoomRailCardClearanceSync({ entries: new Map(), clusterButtons: new Map(), zoom: 0.35 }), null);

  assert.deepEqual(docTouches, [], '0 document queries/mutations when flag is off');
  assert.deepEqual(winTouches, [], '0 window queries/mutations when flag is off');
});

test('review regressions (w-08b): mid-transition homeRect stability, dragend/blur release, invisible entry exclusion, and bag aria-expanded observer', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createHarness(surfaceSrc, { initialLookOn: true, zoom: 0.35 });

  const bag = new FakeNode('div', { id: 'egd-preset-bag', className: 'egd-edge egd-frosted' })
    .setRect({ left: 14, top: 79, width: 64, height: 341 });
  bag.offsetLeft = 14;
  bag.offsetTop = 79;
  bag.offsetWidth = 64;
  bag.offsetHeight = 341;
  const deskBtn = new FakeNode('button', { className: 'egd-bag-header' });
  deskBtn.setAttribute('aria-expanded', 'false');
  bag.appendChild(deskBtn);
  h.byId.set('egd-preset-bag', bag);

  const card = new FakeNode('div', { id: 'card-left-48', className: 'egd-canvas-card' });
  const entry = { card, proxy: new FakeNode('button'), kind: 'browser', level: 'detail', inView: true, rect: { x: 48, y: 110, width: 320, height: 210 } };
  const entries = new Map([[card, entry]]);

  h.api.bridgeZoomRailCardClearanceField({ capabilities: { zoomRailCardClearance: true } });
  const initial = h.api.zoomRailCardClearanceSync({ entries, zoom: 0.35 });
  assert.equal(initial.state, 'yield');
  assert.ok(initial.shiftX < 0);

  // High #1a: mid-transition getBoundingClientRect() during hover graze must NOT pollute homeRect when offset* is available
  bag.getBoundingClientRect = () => ({ left: -22, top: 79, width: 60.16, height: 320.54, right: 38.16, bottom: 399.54 });
  h.win.setComputedTransform('matrix(0.94, 0, 0, 0.94, -36, 0)');
  bag.dispatch('pointerenter');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  bag.dispatch('pointerleave');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'offset* prevents mid-transition homeRect pollution on hover leave');
  assert.equal(h.state.zoomRailCardClearance.lastState().shiftX, initial.shiftX);

  // High #1b: even without offset* (fallback path), non-none computed transform mid-transition preserves cached homeRect
  bag.offsetWidth = 0;
  bag.offsetHeight = 0;
  h.doc.activeElement = deskBtn;
  bag.dispatch('focusin', { target: deskBtn });
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  h.doc.activeElement = null;
  bag.dispatch('focusout', { relatedTarget: null });
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'computed transform guard prevents mid-transition pollution on focusout');
  h.win.setComputedTransform('none');
  bag.offsetWidth = 64;
  bag.offsetHeight = 341;

  // Medium #1: dragend and window blur release dragging/hover lock cleanly
  bag.dispatch('dragenter');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'drag');
  h.win.dispatch('dragend');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'window dragend releases dragging lock');

  bag.dispatch('pointerenter');
  bag.dispatch('pointerdown');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'drag');
  h.win.dispatch('blur');
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'window blur releases dragging and hovered lock');

  // Medium #3: bag internal aria-expanded observer catches both direct toggles and switcher-close observer race
  const bagObserver = h.observers.find(o => o.target === bag && o.opts?.attributeFilter?.includes('aria-expanded'));
  assert.ok(bagObserver, 'dedicated bag aria-expanded MutationObserver attached');
  deskBtn.setAttribute('aria-expanded', 'true');
  bagObserver.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  assert.equal(h.state.zoomRailCardClearance.lastState().reason, 'menu-open');
  // Simulate observer ordering race: switcher removed while aria-expanded is still "true", then flips to "false"
  const rootMenuObserver = h.observers.find(o => o.target === h.rootEl && o.opts?.childList === true);
  assert.ok(rootMenuObserver);
  rootMenuObserver.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'restored');
  deskBtn.setAttribute('aria-expanded', 'false');
  bagObserver.trigger();
  assert.equal(bag.getAttribute('data-egd-zoom-rail-yield'), 'yield', 'bag aria-expanded flip back to false re-yields');

  // Medium #2: invisible card (entry.level === null or authorVisible === false) with stale entry.rect never triggers ghost yield
  const layer = new FakeNode('div', { id: 'egd-canvas-layer' });
  const hiddenCard = new FakeNode('div', { id: 'card-hidden', className: 'egd-canvas-card' })
    .setRect({ left: 30, top: 120, width: 220, height: 150 });
  layer.appendChild(hiddenCard);
  h.byId.set('egd-canvas-layer', layer);
  const invisibleEntries = new Map([[hiddenCard, {
    card: hiddenCard,
    proxy: new FakeNode('button'),
    kind: 'browser',
    level: null,
    authorVisible: false,
    inView: false,
    rect: { x: 30, y: 120, width: 220, height: 150 },
  }]]);
  const ghostCheck = h.api.zoomRailCardClearanceSync({ entries: invisibleEntries, zoom: 0.35 });
  assert.equal(ghostCheck.yielded, false);
  assert.equal(ghostCheck.state, 'clear');
  assert.deepEqual(ghostCheck.overlappingCardIds, []);

  // Cleanup disconnects bag observer and removes dragend/blur window listeners
  h.api.bridgeZoomRailCardClearanceField({ capabilities: {} });
  assert.equal(bagObserver.disconnected, true);
  assert.equal(h.win.listenerCount('dragend'), 0);
  assert.equal(h.win.listenerCount('blur'), 0);
});

// =========================================================================
// C. Static invariants: registration, V9 hook scope, first lines, copy, CSS
// =========================================================================

test('static invariants: BRIDGE_COMPOSITION, bridge capability, V9 hook scope, preserved first lines, single copy constant, pre-look CSS tokens & reduced-motion pair', () => {
  // 1. BRIDGE_COMPOSITION registration
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ZOOM_RAIL_CARD_CLEARANCE'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE').length, 1);

  // 2. Conditional capability in codex-bridge-server.mjs (Z-FLAG-W2 default on with explicit opt-out)
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_ZOOM_RAIL_CARD_CLEARANCE\) \? \{ zoomRailCardClearance: true \} : \{\}\),/);

  // 3. V9 hook scope rules
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const scope = scopeProblems(jsSrc);
  assert.deepEqual(scope.problems, []);
  assert.match(jsSrc, /EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN/);

  // 4. Bridge ordering: bridgeZoomRailCardClearanceField follows bridgeDesignVirtualField at both sites
  let searchFrom = 0;
  let sites = 0;
  while (true) {
    const dv = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', searchFrom);
    if (dv < 0) break;
    const hook = jsSrc.indexOf('bridgeZoomRailCardClearanceField(bridgeState)', dv);
    assert.ok(hook > dv && hook - dv < 5000, `bridgeZoomRailCardClearanceField follows bridgeDesignVirtualField at offset ${dv}`);
    sites += 1;
    searchFrom = hook + 1;
  }
  assert.equal(sites, 2, 'both bridge update sites wire bridgeZoomRailCardClearanceField after bridgeDesignVirtualField');

  // 5. Pinned first line of onCodexChange preserved
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // 6. Single frozen copy constant, zero user-facing Korean outside it
  const block = extractSection(
    jsSrc,
    '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN',
    '  // EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END',
  );
  const codeOnly = block.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
  assert.equal((codeOnly.match(/const ZOOM_RAIL_CLEARANCE_COPY/g) || []).length, 1);
  assert.equal(/[가-힣]/.test(codeOnly), false, 'no stray Korean copy outside copy constant');

  // 7. CSS pre-look invariants, token-only, reduced-motion pair
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const flagBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE */');
  const flagEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE */');
  assert.ok(flagBegin > 0 && flagEnd > flagBegin && flagEnd < lookBegin, 'CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN');

  const cssBlock = cssSrc.slice(flagBegin, flagEnd + '/* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE */'.length);
  const noComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /egd-design-virtual|--egdv-|backdrop-filter/i);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero hardcoded color literals');
  assert.doesNotMatch(noComments, /(?<![\w-])opacity\s*:\s*(?!\s*var\()/i, 'zero literal opacity values');

  const rules = readCssRules(cssBlock);
  assert.ok(rules.length >= 6);
  for (const r of rules) {
    for (const sel of r.selectors) {
      assert.match(sel, /^:root\.egd-zoom-rail-card-clearance\b/, `every selector scoped under :root.egd-zoom-rail-card-clearance (${sel})`);
    }
    for (const [prop, val] of r.declarations) {
      if (prop === 'opacity') {
        assert.match(val, /^var\(--egd-/, `opacity uses token only (${val})`);
      }
    }
  }
  assert.ok(rules.some(r => r.media.includes('(prefers-contrast: more)')), 'prefers-contrast: more pair present');
  assert.ok(rules.some(r => r.media.includes('(forced-colors: active)')), 'forced-colors: active pair present');

  const reducedMedia = rules.filter(r => r.media.length === 1 && r.media[0] === '(prefers-reduced-motion: reduce)');
  assert.ok(reducedMedia.length >= 1, 'has @media (prefers-reduced-motion: reduce) rule');
  for (const r of reducedMedia) {
    const expectedSelectors = r.selectors.map(s => s.replace(
      ':root.egd-zoom-rail-card-clearance[data-egd-zoom-rail-clearance="1"]',
      ':root.egd-zoom-rail-card-clearance[data-egd-zoom-rail-clearance="1"][data-egd-motion="reduce"]',
    ));
    const twin = rules.find(cand => cand.media.length === 0 && JSON.stringify(cand.selectors) === JSON.stringify(expectedSelectors));
    assert.ok(twin, 'matching [data-egd-motion="reduce"] twin rule exists');
    assert.deepEqual(twin.declarations, r.declarations);
  }
});

// =========================================================================
// D. git-show off-path byte-identity proof (BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

test('off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, no HEAD/branch refs)', t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!baseBridge.ok) return t.skip(baseBridge.reason);
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!candBridge.ok) return t.skip(candBridge.reason);

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. codex-bridge-server.mjs outside flag block is byte-identical to BASE_COMMIT
  const stripBridge = src => src.replace(
    /\n        \/\/ Zoom-out left rail card clearance \(EGDESK_ZOOM_RAIL_CARD_CLEARANCE[^\n]*\n        \.\.\.\(process\.env\.EGDESK_ZOOM_RAIL_CARD_CLEARANCE === 'on' \? \{ zoomRailCardClearance: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridge(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside flag is byte-identical to B');

  // 2. egdesk-real-engine-check.mjs outside BRIDGE_COMPOSITION entry is byte-identical to BASE_COMMIT
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  const stripCheck = src => src.replace(/\n           'EGDESK_ZOOM_RAIL_CARD_CLEARANCE',[^\n]*/, '');
  assert.equal(stripCheck(candCheck.out), baseCheck.out, 'egdesk-real-engine-check.mjs outside flag is byte-identical to B');

  // 3. EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to BASE_COMMIT
  const baseState = gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  const candState = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  assert.ok(baseState.ok && candState.ok);
  const stripState = src => src.replace(
    /\n\n\/\/ EGDESK_ZOOM_RAIL_CARD_CLEARANCE-BEGIN[\s\S]*?\/\/ EGDESK_ZOOM_RAIL_CARD_CLEARANCE-END/,
    '',
  );
  assert.equal(stripState(candState.out), baseState.out, 'EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to B');

  // 4. eg-desk-surface.uc.css outside EGD-FLAG block is byte-identical to BASE_COMMIT
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  assert.ok(baseCss.ok && candCss.ok);
  const stripCss = src => src.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\//,
    '',
  );
  assert.equal(stripCss(candCss.out), baseCss.out, 'eg-desk-surface.uc.css outside flag block is byte-identical to B');

  // 5. eg-desk-surface.uc.js outside V9 block and guarded call sites is byte-identical to BASE_COMMIT
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);
  const stripJs = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_RAIL_CARD_CLEARANCE \(default off\)[^\n]*/g, '');
  assert.equal(stripJs(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside V9 block and guarded hooks is byte-identical to B');

  // 6. All existing functions in B keep their exact first body line in CANDIDATE_COMMIT
  const firstLines = src => {
    const lines = src.split('\n');
    const map = new Map();
    lines.forEach((line, i) => {
      const m = /^  (?:async )?function ([A-Za-z0-9_$]+)\(.*\{\s*$/.exec(line);
      if (m && !map.has(m[1])) map.set(m[1], lines[i + 1]);
    });
    return map;
  };
  const baseFns = firstLines(baseJs.out);
  const candFns = firstLines(candJs.out);
  for (const [name, first] of baseFns) {
    if (!candFns.has(name)) continue;
    assert.equal(candFns.get(name), first, `${name} keeps its exact first body line`);
  }

  // 7. Runtime off-path proof directly on pinned CANDIDATE_COMMIT: 0 DOM touches on flag OFF + designVirtual toggle
  const docTouches = [];
  const winTouches = [];
  const h = createHarness(candJs.out, {
    initialLookOn: true,
    zoom: 0.35,
    customDoc: new Proxy({}, { get(_t, k) { docTouches.push(String(k)); return undefined; } }),
    customWindow: new Proxy({}, { get(_t, k) { winTouches.push(String(k)); return undefined; } }),
  });
  assert.deepEqual(h.api.bridgeZoomRailCardClearanceField({ capabilities: {} }), {});
  h.triggerLookToggleViaBridgeDesignVirtual(false);
  h.triggerLookToggleViaBridgeDesignVirtual(true);
  assert.equal(h.api.zoomRailCardClearanceSync({ entries: new Map(), zoom: 0.35 }), null);
  assert.deepEqual(docTouches, []);
  assert.deepEqual(winTouches, []);
});

test('review-fix off-path byte-identity via git show (FIX_BASE_COMMIT vs pinned FIX_CANDIDATE_COMMIT, EGUARD-safe)', t => {
  if (/^0+$/.test(FIX_CANDIDATE_COMMIT)) return t.skip('FIX_CANDIDATE_COMMIT pinned right after review-fix implementation commit');

  const diffFiles = safeGit(['diff', '--name-only', FIX_BASE_COMMIT, FIX_CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  const baseState = gitShow(FIX_BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  const candState = gitShow(FIX_CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  if (!baseState.ok || !candState.ok) return t.skip((baseState.reason || candState.reason));
  const stripState = src => src.replace(
    /\/\/ EGDESK_ZOOM_RAIL_CARD_CLEARANCE-BEGIN[\s\S]*?\/\/ EGDESK_ZOOM_RAIL_CARD_CLEARANCE-END/,
    '',
  );
  assert.equal(stripState(candState.out), stripState(baseState.out), 'EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to 9bccfb4f');

  const baseCss = gitShow(FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  const candCss = gitShow(FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  assert.ok(baseCss.ok && candCss.ok);
  const stripCss = src => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ACCENT_ROLE_DISCIPLINE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ACCENT_ROLE_DISCIPLINE \*\//, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\//, '');
  assert.equal(stripCss(candCss.out), stripCss(baseCss.out), 'eg-desk-surface.uc.css outside flag blocks is byte-identical to 9bccfb4f');

  const baseJs = gitShow(FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);
  const stripJs = src => src
    .replace(/  \/\/ EGD-DESIGN-V9-ACCENTROLE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ACCENTROLE-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END/, '');
  assert.equal(stripJs(candJs.out), stripJs(baseJs.out), 'eg-desk-surface.uc.js outside both V9 blocks is byte-identical to 9bccfb4f');

  const docTouches = [];
  const winTouches = [];
  const h = createHarness(candJs.out, {
    initialLookOn: true,
    zoom: 0.35,
    customDoc: new Proxy({}, { get(_t, k) { docTouches.push(String(k)); return undefined; } }),
    customWindow: new Proxy({}, { get(_t, k) { winTouches.push(String(k)); return undefined; } }),
  });
  assert.deepEqual(h.api.bridgeZoomRailCardClearanceField({ capabilities: {} }), {});
  h.triggerLookToggleViaBridgeDesignVirtual(false);
  h.triggerLookToggleViaBridgeDesignVirtual(true);
  assert.equal(h.api.zoomRailCardClearanceSync({ entries: new Map(), zoom: 0.35 }), null);
  assert.deepEqual(docTouches, []);
  assert.deepEqual(winTouches, []);
});
