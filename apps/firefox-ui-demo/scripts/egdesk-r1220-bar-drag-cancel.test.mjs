import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const surfaceSrc = fs.readFileSync(path.join(ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractSlice(startMarker, endMarker) {
  const start = surfaceSrc.indexOf(startMarker);
  assert.ok(start >= 0, `start marker not found: ${startMarker}`);
  const end = surfaceSrc.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return surfaceSrc.slice(start, end);
}

test('r1220 drag-cancel §1: z-index mutation on press without geometry move does not snap or commit Undo', () => {
  const slice = extractSlice('    // --- the pointer gesture:', '    const endGesture = ev => {');
  const endSlice = extractSlice('    const endGesture = ev => {', "    window.addEventListener('pointerdown', ev => {");

  let observerCb = null;
  class FakeObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  let snapCalls = 0;
  let commitCount = 0;
  let rect = { x: 100, y: 120, width: 320, height: 240 };
  const card = { id: 'card-1', isConnected: true, dataset: {}, classList: { contains: () => false } };
  const ctx = {
    MutationObserver: FakeObserver,
    document: { getElementById: () => card },
    state: { canvasGroups: [], canvasSnapEnabled: true },
    canvasMarquee: null,
    CanvasLayout: {
      expandCanvasGroupSelection: (_g, ids) => ids,
      snapCanvasRect: () => {
        snapCalls += 1;
        return { x: 96, y: 120, width: 320, height: 240, guides: [] };
      },
    },
    rectOf: () => ({ ...rect }),
    mayGroup: () => true,
    isCardFullscreen: () => false,
    minCardSize: () => ({ width: 100, height: 100 }),
    liveCards: () => [card],
    liveRegions: () => [],
    canvasZoom: () => 1,
    visibleWorldBox: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    applyPersistentEntityGeometry: (_node, next) => { rect = { ...rect, ...next }; },
    renderGuides: () => {},
    fadeGuides: () => {},
    scheduleGroupFrames: () => {},
    markAgendaDirty: () => {},
    focusViewBar: () => {},
    selectedCards: () => [],
    history: {
      startGesture: () => ({
        commit: (after) => {
          const item = after[0];
          if (item && (item.rect.x !== 100 || item.rect.y !== 120)) commitCount += 1;
          return commitCount > 0;
        },
        cancel: () => {},
      }),
    },
  };
  const api = vm.runInNewContext(`(function(){ ${slice}\n${endSlice}\n return { beginGesture, applyGestureSnap, endGesture }; })()`, ctx);

  // Press only: focus changes style.zIndex, firing MutationObserver with identical rect (100, 120).
  api.beginGesture(card, 'move', { free: false });
  observerCb();
  api.endGesture({ type: 'mouseup' });
  assert.equal(snapCalls, 0, 'z-index-only mutation before any move must not trigger snap');
  assert.equal(rect.x, 100, 'card x must stay at 100 on click without move');
  assert.equal(commitCount, 0, 'click without move must not commit Undo');

  // Actual move: rect changes to x=102 -> snap runs and commits.
  api.beginGesture(card, 'move', { free: false });
  rect.x = 102;
  observerCb();
  api.endGesture({ type: 'mouseup' });
  assert.equal(snapCalls, 1, 'real move must trigger snap');
  assert.equal(rect.x, 96, 'real move snaps to 96');
  assert.equal(commitCount, 1, 'real move commits one Undo step');
});

test('r1220 drag-cancel §2: ChromeLayer closes activeDrag on pointerup when mouseup is missing', () => {
  const winListeners = new Map();
  const doc = {
    documentElement: {
      classList: { contains: (c) => c === 'egd-design-virtual' },
      getAttribute: (k) => (k === 'data-egd-card-chrome-layer' ? '1' : null),
      hasAttribute: () => true,
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    body: { appendChild: () => {}, removeChild: () => {} },
    activeElement: null,
    getElementById: (id) => (id === 'card-a' ? card : null),
    querySelectorAll: () => [],
    createElement: (tag) => makeMiniEl(tag),
  };
  const makeMiniEl = (tag) => {
    const cls = new Set();
    const attrs = new Map();
    const ch = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      style: {},
      dataset: {},
      isConnected: true,
      parentNode: null,
      get parentElement() { return el.parentNode; },
      children: ch,
      offsetLeft: 100,
      offsetTop: 120,
      offsetWidth: 300,
      offsetHeight: 200,
      classList: { add: (...ns) => ns.forEach((n) => cls.add(n)), remove: (...ns) => ns.forEach((n) => cls.delete(n)), contains: (n) => cls.has(n) },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((n) => cls.add(n)); },
      appendChild: (c) => { ch.push(c); c.parentNode = el; return c; },
      removeChild: (c) => { const i = ch.indexOf(c); if (i >= 0) ch.splice(i, 1); c.parentNode = null; return c; },
      remove: () => { if (el.parentNode) el.parentNode.removeChild(el); },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      addEventListener: (t, fn) => {
        if (!el._l) el._l = new Map();
        if (!el._l.has(t)) el._l.set(t, []);
        el._l.get(t).push(fn);
      },
      removeEventListener: () => {},
      dispatch: (t, ev = {}) => {
        const list = el._l?.get(t) || [];
        for (const fn of list) fn({ type: t, target: el, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev });
      },
      matches: (sel) => sel.split(',').some((p) => {
        const s = p.trim().replace(/^:scope\s*>\s*/, '');
        if (s.startsWith('.')) return cls.has(s.slice(1));
        if (s.startsWith('#')) return el.id === s.slice(1);
        return el.tagName.toLowerCase() === s.toLowerCase();
      }),
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches?.(sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
      closest: (sel) => {
        let cur = el;
        while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentNode; }
        return null;
      },
      contains: (o) => o === el || ch.some((c) => c.contains?.(o)),
      getBoundingClientRect: () => ({ left: 100, top: 120, right: 400, bottom: 320, width: 300, height: 200 }),
    };
    return el;
  };
  const root = makeMiniEl('html');
  root.classList.add('egd-design-virtual');
  root.setAttribute('data-egd-card-chrome-layer', '1');
  const body = makeMiniEl('body');
  const viewport = makeMiniEl('div');
  const layer = makeMiniEl('div');
  viewport.id = 'egd-canvas-viewport';
  layer.id = 'egd-canvas-layer';
  root.appendChild(body);
  body.appendChild(viewport);
  viewport.appendChild(layer);
  const card = makeMiniEl('div');
  card.id = 'card-a';
  card.classList.add('egd-canvas-card');
  card.style.left = '100px';
  card.style.top = '120px';
  const cardHeader = makeMiniEl('div');
  cardHeader.classList.add('egd-card-header');
  card.appendChild(cardHeader);
  layer.appendChild(card);
  doc.documentElement = root;
  doc.body = body;
  const origGetById = doc.getElementById;
  doc.getElementById = (id) => (id === 'egd-canvas-layer' ? layer : id === 'egd-canvas-viewport' ? viewport : origGetById(id));

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ position: 'absolute', left: '0px', top: '0px', width: '300px', height: '200px' }),
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: () => {},
    dispatchWindow: (t, ev = {}) => {
      for (const fn of winListeners.get(t) || []) fn({ type: t, ...ev });
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
  });
  ctrl.syncNow();
  const item = ctrl.getItemForCard('card-a');
  const grip = item.querySelector('.egd-card-chrome-grip');
  grip.closest = (s) => (s.includes('egd-card-chrome-bar') ? item.querySelector('.egd-card-chrome-bar') : (s.includes('grip') ? grip : null));

  item.querySelector('.egd-card-chrome-bar').dispatch('mousedown', { target: grip, button: 0, clientX: 120, clientY: 100 });
  win.dispatchWindow('mousemove', { clientX: 150, clientY: 120 });
  assert.equal(card.style.left, '130px');

  // Only pointerup fires (mouseup missing) -> subsequent mousemove MUST NOT keep dragging!
  win.dispatchWindow('pointerup', { button: 0 });
  win.dispatchWindow('mousemove', { clientX: 300, clientY: 300 });
  assert.equal(card.style.left, '130px', 'activeDrag must close on pointerup even when mouseup is missing');
  ctrl.destroy();
});

test('r1220 drag-cancel §2 & §4: pointercancel cancels placement gesture instead of committing; dragSnap expands selection and prevents stale commit on snap/chat drop', () => {
  const endGesture = extractSlice('    const endGesture = ev => {', "    window.addEventListener('pointerdown', ev => {");
  assert.match(endGesture, /willInterceptDrop/, 'endGesture must defer/cancel when dragSnap intercepts drop for snap/chat');

  const regBlock = extractSlice("    window.addEventListener('keydown', onAltKey, true);", '    // --- undo / redo');
  assert.doesNotMatch(regBlock, /\['pointerup',\s*'pointercancel',\s*'mouseup'\]/, 'pointercancel must not share committing listener array');
  assert.match(endGesture, /ev\?\.type === 'pointercancel'[\s\S]*?g\.step\.cancel\(\)/, 'pointercancel must cancel placement gesture instead of committing');

  const dragSnapSeed = extractSlice('      const selectedCardIds = card.classList?.contains?.(', '      const members = memberIds');
  assert.match(dragSnapSeed, /egd-entity-selected/, 'dragSnap member seed must include selected non-grouped cards');

  assert.ok(surfaceSrc.includes('willInterceptDrop,'), 'dragSnap must expose willInterceptDrop');
});
