// 임시 이름: egdesk-esc-race-sync.test.mjs (Lane M9 — Esc 선택 해제 동기 정리 및 집중 보기 종료 연타 경합 회귀·음성 대조 검증).
// Compiles the real production code from EGDeskCardScrollRail.sys.mjs, EGDeskCardChromeLayer.sys.mjs,
// and overlay/JS/eg-desk-surface.uc.js, and proves each fix with a negative mutation control.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';

import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';

const surfaceSrc = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const railSrc = readFileSync(new URL('../overlay/resources/EGDeskCardScrollRail.sys.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

function makeMockNode(tag, { id = '', className = '', style = {}, scrollHeight = 0, clientHeight = 0, clientWidth = 0, offsetWidth = 0, offsetHeight = 0 } = {}) {
  const classes = new Set(String(className).split(/\s+/).filter(Boolean));
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const node = {
    localName: tag,
    tagName: tag.toUpperCase(),
    id,
    parentNode: null,
    get parentElement() { return this.parentNode; },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c); },
    classList: {
      contains: c => classes.has(c),
      add: (...cs) => cs.forEach(c => { if (c) classes.add(c); }),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
    },
    dataset: {},
    style: {
      ...style,
      setProperty(k, v) { this[k] = String(v); },
      removeProperty(k) { delete this[k]; },
      getPropertyValue(k) { return this[k] || ''; },
    },
    isConnected: true,
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    clientWidth,
    offsetWidth: offsetWidth || clientWidth || parseFloat(style.width) || 0,
    offsetHeight: offsetHeight || clientHeight || parseFloat(style.height) || 0,
    textContent: '',
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      children.push(child);
      child.parentNode = node;
      return child;
    },
    append(...kids) { kids.forEach(k => node.appendChild(k)); },
    remove() {
      if (node.parentNode && Array.isArray(node.parentNode.children)) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = null;
      node.isConnected = false;
    },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === node) return true; cur = cur.parentNode; }
      return false;
    },
    closest(sel) {
      const alts = String(sel).split(',').map(s => s.trim()).filter(Boolean);
      let cur = node;
      while (cur) {
        if (alts.some(a => (a.startsWith('.') ? cur.classList?.contains?.(a.slice(1)) : a.startsWith('#') ? cur.id === a.slice(1) : cur.localName === a))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const l = listeners.get(type); if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } },
    getBoundingClientRect() {
      const l = parseFloat(node.style.left) || 0;
      const t = parseFloat(node.style.top) || 0;
      const w = parseFloat(node.style.width) || node.offsetWidth || 300;
      const h = parseFloat(node.style.height) || node.offsetHeight || 200;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    },
    querySelector(sel) {
      const alts = String(sel).split(',').map(s => s.trim()).filter(Boolean);
      const match = (n) => alts.some(a => {
        const cls = a.startsWith('.') ? a.slice(1) : null;
        return cls ? n.classList.contains(cls) : n.localName === a;
      });
      const walk = (n) => {
        for (const c of n.children) {
          if (match(c)) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(node);
    },
    querySelectorAll() {
      const out = [];
      const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(node);
      return out;
    },
  };
  return node;
}

// ---------------------------------------------------------------------------
// 1. EGDeskCardScrollRail: immediate hide on deactivation + zero stale jump
// ---------------------------------------------------------------------------

async function runScrollRailDeactivationCase(createCtrlFn) {
  const cards = new Map();
  const layer = makeMockNode('div', { id: 'egd-canvas-layer' });
  const chromeHost = makeMockNode('div', { id: 'egd-card-chrome-rail-slot' });
  const doc = {
    documentElement: makeMockNode('html', { className: 'egd-design-virtual' }),
    createElement: (tag) => makeMockNode(tag),
    getElementById: (id) => cards.get(id) || null,
  };
  const rafs = new Map();
  let rafSeq = 0;
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; this.disconnected = false; observers.push(this); }
    observe(target) { this.target = target; this.disconnected = false; }
    disconnect() { this.disconnected = true; }
    trigger(records) { if (!this.disconnected) this.cb(records); }
  }
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }),
    requestAnimationFrame: (fn) => { const id = ++rafSeq; rafs.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafs.delete(id); },
  };
  const card1 = makeMockNode('section', {
    id: 'card-af-file',
    className: 'egd-canvas-card egd-file-card egd-entity-active egd-entity-selected',
    style: { left: '60px', top: '60px', width: '400px', height: '340px', zIndex: '40010' },
  });
  card1.appendChild(makeMockNode('div', { className: 'egdesk-file-tree', scrollHeight: 1200, clientHeight: 300, clientWidth: 380 }));
  const card2 = makeMockNode('section', {
    id: 'card-af-chat',
    className: 'egd-canvas-card egd-chat-card',
    style: { left: '520px', top: '60px', width: '400px', height: '340px', zIndex: '40011' },
  });
  card2.appendChild(makeMockNode('div', { className: 'egd-codex-messages', scrollHeight: 1200, clientHeight: 300, clientWidth: 380 }));
  cards.set(card1.id, card1);
  cards.set(card2.id, card2);

  const state = { activeEntityId: 'card-af-file', zoom: 0.65, pan: { x: 40, y: 50 }, cardFullscreen: null, surface: {} };
  let geomCalls = 0;
  let currentHeight = 222;
  const ctrl = createCtrlFn({
    document: doc,
    window: win,
    layer,
    state,
    getChromeHost: () => chromeHost,
    computeChromeGeometry: (card) => {
      geomCalls += 1;
      return { cardId: card.id, left: 349, top: 89, height: currentHeight, zIndex: 40050 };
    },
  });

  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '1');
  assert.equal(ctrl.element.hidden, false);
  assert.equal(ctrl.element.style.height, '222px');

  // Simulate Esc -> setActiveEntity(null): remove active/selected class, clear activeEntityId, call ctrl.sync()
  geomCalls = 0;
  currentHeight = 224; // mimics card border/box growth after .egd-entity-active is removed
  card1.classList.remove('egd-entity-active', 'egd-entity-selected');
  state.activeEntityId = null;
  ctrl.sync();
  const afterSync = {
    visible: ctrl.element.dataset.visible,
    hidden: ctrl.element.hidden,
    height: ctrl.element.style.height,
    geomCalls,
    pendingRafs: rafs.size,
  };

  // Microtask: boundCardObserver fires on card1's class mutation BEFORE rAF
  const cardObs = observers.find(o => o.target === card1 && !o.disconnected);
  assert.ok(cardObs, 'boundCardObserver attached to card-af-file');
  cardObs.trigger([{ type: 'attributes', attributeName: 'class', target: card1 }]);
  const afterMicrotask = {
    visible: ctrl.element.dataset.visible,
    hidden: ctrl.element.hidden,
    height: ctrl.element.style.height,
    geomCalls,
  };

  // Phase 2 syncGeometry(null) firing before rail rAF
  ctrl.syncGeometry(null);
  const afterSyncGeometry = {
    visible: ctrl.element.dataset.visible,
    hidden: ctrl.element.hidden,
    height: ctrl.element.style.height,
    geomCalls,
    pendingRafs: rafs.size,
  };

  // Flush rAF -> clean teardown
  for (const [, fn] of [...rafs.entries()]) { rafs.clear(); fn(); }
  await Promise.resolve();

  // Also test switching active card card1 -> card2
  state.activeEntityId = 'card-af-file';
  card1.classList.add('egd-entity-active', 'egd-entity-selected');
  currentHeight = 222;
  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '1');
  assert.equal(ctrl.element.dataset.cardId, 'card-af-file');

  card1.classList.remove('egd-entity-active', 'egd-entity-selected');
  card2.classList.add('egd-entity-active', 'egd-entity-selected');
  state.activeEntityId = 'card-af-chat';
  ctrl.sync();
  const switchBeforeRaf = { visible: ctrl.element.dataset.visible, hidden: ctrl.element.hidden };
  for (const [, fn] of [...rafs.entries()]) { rafs.clear(); fn(); }
  await Promise.resolve();
  const switchAfterRaf = { visible: ctrl.element.dataset.visible, cardId: ctrl.element.dataset.cardId };

  ctrl.dispose();
  return { afterSync, afterMicrotask, afterSyncGeometry, switchBeforeRaf, switchAfterRaf };
}

test('1. M9 EGDeskCardScrollRail: Esc/deselection hides rail synchronously before rAF and prevents microtask 222->224px stale jump (with negative mutation control)', async () => {
  const fixed = await runScrollRailDeactivationCase(createDeskCardScrollRailController);
  assert.equal(fixed.afterSync.visible, '0', 'rail hides immediately on sync() when activeEntityId becomes null');
  assert.equal(fixed.afterSync.hidden, true, 'rail.hidden set immediately before rAF');
  assert.equal(fixed.afterSync.geomCalls, 0, 'zero layout/geometry reads on hide');
  assert.equal(fixed.afterSync.pendingRafs, 1, 'rAF still queued to detach observer and clear caches');
  assert.equal(fixed.afterMicrotask.visible, '0', 'microtask boundCardObserver keeps rail hidden');
  assert.equal(fixed.afterMicrotask.height, '222px', 'microtask never mutates dying rail to 224px');
  assert.equal(fixed.afterMicrotask.geomCalls, 0, 'microtask performs zero wasted computeChromeGeometry calls');
  assert.equal(fixed.afterSyncGeometry.visible, '0', 'syncGeometry(null) keeps rail hidden');
  assert.equal(fixed.afterSyncGeometry.geomCalls, 0, 'syncGeometry(null) performs zero layout reads');
  assert.equal(fixed.switchBeforeRaf.visible, '0', 'switching active card hides old rail immediately before rAF');
  assert.equal(fixed.switchAfterRaf.visible, '1', 'next rAF binds and shows new active card rail');
  assert.equal(fixed.switchAfterRaf.cardId, 'card-af-chat');

  // Negative mutation control: strip M9 activeEntityId guards from EGDeskCardScrollRail.sys.mjs
  const unpatchedSrc = railSrc
    .replace(/import \{ setSystemTimeout \} from '\.\/EGDeskSystemTimer\.sys\.mjs';/, '')
    .replace(/export /g, '')
    .replace(
      "if (!cardEligibleForRail(card) || (state?.activeEntityId || null) !== card.id) {\n          hide();\n          if ((state?.activeEntityId || null) !== card.id) scheduleSync();\n          return;\n        }",
      'if (!cardEligibleForRail(card)) {\n          hide();\n          return;\n        }',
    )
    .replace(
      'if (boundCard && (state?.activeEntityId || null) !== boundCard.id) {\n      hide();\n    }\n    if (rafId) return;',
      'if (rafId) return;',
    )
    .replace(
      'if (boundCard && (state?.activeEntityId || null) !== boundCard.id) {\n        hide();\n        scheduleSync();\n        return;\n      }\n      ',
      '',
    );
  assert.notEqual(unpatchedSrc, railSrc, 'negative control actually stripped the M9 rail guards');
  const unpatchedCreate = new Function('setSystemTimeout', `${unpatchedSrc}\nreturn createDeskCardScrollRailController;`)(setTimeout);
  const broken = await runScrollRailDeactivationCase(unpatchedCreate);
  assert.equal(broken.afterSync.visible, '1', 'negative control: unpatched code leaves rail visible before rAF');
  assert.equal(broken.afterMicrotask.height, '224px', 'negative control: unpatched microtask jumps dying rail to 224px');
  assert.equal(broken.afterMicrotask.geomCalls, 1, 'negative control: unpatched microtask forces a wasted geometry read');
});

// ---------------------------------------------------------------------------
// 2. EGDeskCardChromeLayer + setActiveEntity: zero-layout immediate active/selected sync
// ---------------------------------------------------------------------------

function mountChromeSelectionSync(selectionSource) {
  const layer = makeMockNode('div', { id: 'egd-canvas-layer', style: { transform: 'translate(0px, 0px) scale(1)' } });
  const viewport = makeMockNode('div', { id: 'egd-canvas-viewport', style: { width: '1280px', height: '720px' } });
  viewport.appendChild(layer);
  const docElement = makeMockNode('html', { className: 'egd-design-virtual' });
  const body = makeMockNode('body');
  docElement.appendChild(body);
  body.appendChild(viewport);

  const ids = new Map();
  let gbcrReads = 0;
  const makeCard = (id, { left, top, width, height, zIndex, active = false }) => {
    const card = makeMockNode('section', {
      id,
      className: `egd-canvas-card egd-file-card${active ? ' egd-entity-active egd-entity-selected' : ''}`,
      style: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, zIndex: String(zIndex) },
    });
    const header = makeMockNode('div', { className: 'egd-card-header' });
    const title = makeMockNode('span', { className: 'egd-card-title' });
    title.textContent = id;
    header.appendChild(title);
    card.appendChild(header);
    const origGbcr = card.getBoundingClientRect;
    card.getBoundingClientRect = () => { gbcrReads += 1; return origGbcr(); };
    ids.set(id, card);
    layer.appendChild(card);
    return card;
  };

  // Front card partially overlaps file card bar so occluded dim entry is also created!
  const fileCard = makeCard('card-af-file', { left: 100, top: 100, width: 320, height: 240, zIndex: 40010, active: true });
  const frontCard = makeCard('card-front', { left: 120, top: 60, width: 200, height: 200, zIndex: 40020, active: false });

  const doc = {
    documentElement: docElement,
    body,
    activeElement: body,
    createElement: (tag) => makeMockNode(tag),
    getElementById: (id) => ids.get(id) || null,
    querySelectorAll: (sel) => {
      const alts = String(sel).split(',').map(s => s.trim());
      return [...ids.values()].filter(n => n.isConnected && alts.some(a => a.startsWith('.') && n.classList.contains(a.slice(1))));
    },
  };
  const rafs = new Map();
  let rafSeq = 0;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => { const id = ++rafSeq; rafs.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafs.delete(id); },
    addEventListener() {},
    removeEventListener() {},
  };
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: 'card-af-file',
    canvasSelectionRevision: 0,
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    resetWheelSession() {},
    cardScrollRail: { sync() {} },
    cardChromeOverlays: { scheduleSync() {} },
  };
  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    initialEnabled: true,
    initialActiveBarHead: true,
    initialOccludedBarDim: true,
  });
  state.cardChromeLayer = chromeLayer;
  chromeLayer.syncNow();

  const compiled = new Function(
    'document', 'state', 'syncViewportAgendaRail', 'syncBrowserCardWheelLock',
    `${selectionSource}\nreturn { setActiveEntity, setSelectedEntities };`,
  )(doc, state, () => {}, () => {});

  return {
    fileCard,
    frontCard,
    state,
    chromeLayer,
    ...compiled,
    resetGbcr: () => { gbcrReads = 0; },
    getGbcr: () => gbcrReads,
  };
}

test('2. M9 EGDeskCardChromeLayer + setActiveEntity: clears Layer 2 data-active/data-selected (and dim clone) immediately with 0 layout reads before rAF (with negative mutation control)', () => {
  const selectionSlice = sliceBetween(
    surfaceSrc,
    '  function setActiveEntity(entity) {',
    '\n  function viewportToCanvasPoint(',
  );
  const env = mountChromeSelectionSync(selectionSlice);
  const item = env.chromeLayer.getItemForCard('card-af-file');
  const dimItem = env.chromeLayer.getDimItemForCard('card-af-file');
  assert.ok(item, 'chrome layer item exists');
  assert.ok(dimItem, 'occluded dim clone exists for partially covered card-af-file');
  assert.equal(item.getAttribute('data-active'), '1');
  assert.equal(dimItem.getAttribute('data-active'), '1');

  env.resetGbcr();
  env.setActiveEntity(null);
  assert.equal(env.getGbcr(), 0, 'zero getBoundingClientRect forced layouts during synchronous clear');
  assert.equal(item.getAttribute('data-active'), '0', 'chrome bar data-active cleared synchronously before rAF');
  assert.equal(item.getAttribute('data-selected'), '0', 'chrome bar data-selected cleared synchronously before rAF');
  assert.equal(dimItem.getAttribute('data-active'), '0', 'dim clone data-active cleared synchronously before rAF');
  assert.equal(dimItem.getAttribute('data-selected'), '0', 'dim clone data-selected cleared synchronously before rAF');
  assert.equal(env.chromeLayer.isPendingRaf(), true, 'full geometry/width sync still scheduled on next rAF');

  // Switch back to frontCard synchronously
  env.resetGbcr();
  env.setActiveEntity(env.frontCard);
  assert.equal(env.getGbcr(), 0);
  assert.equal(env.chromeLayer.getItemForCard('card-front').getAttribute('data-active'), '1');
  assert.equal(item.getAttribute('data-active'), '0');

  // Disabled chrome layer: syncSelectionAttrs is a safe no-op
  env.chromeLayer.setEnabled(false);
  env.setActiveEntity(null);
  env.chromeLayer.destroy();

  // Negative mutation control: remove syncSelectionAttrs call from setActiveEntity
  const unpatchedSel = selectionSlice.replace(/state\.cardChromeLayer\?\.syncSelectionAttrs\?\.\(\); /g, '');
  assert.notEqual(unpatchedSel, selectionSlice, 'negative control removed syncSelectionAttrs call');
  const broken = mountChromeSelectionSync(unpatchedSel);
  const brokenItem = broken.chromeLayer.getItemForCard('card-af-file');
  broken.setActiveEntity(null);
  assert.equal(brokenItem.getAttribute('data-active'), '1', 'negative control: without syncSelectionAttrs, data-active stays 1 before rAF');
  broken.chromeLayer.destroy();
});

// ---------------------------------------------------------------------------
// 3. DeskReveal double-Esc & double-exit idempotency (no 280ms timer restart!)
// ---------------------------------------------------------------------------

function createDoubleEscHarness({ mutateReveal = null } = {}) {
  const begin = surfaceSrc.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN');
  const end = surfaceSrc.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  assert.ok(begin > 0 && end > begin);
  let v9Block = surfaceSrc.slice(begin, end);
  if (typeof mutateReveal === 'function') v9Block = mutateReveal(v9Block);

  const selectionSlice = sliceBetween(surfaceSrc, '  function setActiveEntity(entity) {', '\n  function viewportToCanvasPoint(');
  const escHelperSlice = sliceBetween(surfaceSrc, '  const ESC_CLEAR_SELECTION_PREF =', '\n  // ---- Escape layers (UX-06) ----');
  const installEscSlice = sliceBetween(surfaceSrc, '  function installEscapeLayers() {', '\n  installEscapeLayers();');

  const root = makeMockNode('html', { className: 'egd-design-virtual egd-card-fullscreen-active egd-card-focus-active' });
  const body = makeMockNode('body');
  root.appendChild(body);
  const card = makeMockNode('section', {
    id: 'card-af-chat',
    className: 'egd-canvas-card egd-chat-card egd-card-fullscreen egd-entity-active egd-entity-selected',
    style: { left: '100px', top: '100px', width: '472px', height: '540px' },
  });
  body.appendChild(card);

  let now = 1000;
  let seq = 0;
  const rafs = new Map();
  const timers = new Map();
  const winListeners = [];
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: fn => { const id = ++seq; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => { rafs.delete(id); },
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
    addEventListener: (type, fn, capture = false) => { winListeners.push({ type, fn, capture: capture === true }); },
    removeEventListener: () => {},
  };
  const doc = {
    documentElement: root,
    body,
    activeElement: body,
    getElementById: id => (id === card.id ? card : null),
    querySelector: sel => doc.querySelectorAll(sel)[0] || null,
    querySelectorAll: sel => {
      const alts = String(sel).split(',').map(s => s.trim());
      return [card].filter(n => n.isConnected && alts.some(a => a.startsWith('.') && n.classList.contains(a.slice(1))));
    },
  };
  root.ownerDocument = doc;
  body.ownerDocument = doc;
  card.ownerDocument = doc;
  const state = {
    pan: { x: 240, y: 120 },
    panTarget: { x: 240, y: 120 },
    zoom: 1.54,
    zoomTarget: 1.54,
    activeEntityId: card.id,
    canvasSelectionRevision: 0,
    surface: { initialBrowserFocus: false, browserCardId: 'card-browser' },
    cardFullscreen: {
      cardId: card.id,
      mode: 'focus',
      rect: { left: '100px', top: '100px', width: '472px', height: '540px' },
      previousCamera: { pan: { x: 40, y: 50 }, zoom: 0.65 },
      focusCamera: { pan: { x: 240, y: 120 }, zoom: 1.54 },
      _cameraFocusZoom: true,
    },
    codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
    codexBridge: { closeMemberMenu() {}, closeThreadMenu() {}, closeEngineMenu() {}, closeMessageMenu() {}, closeAgentPeek() {} },
    railSearch: { open: false },
    agenda: { switcherOpen: false },
    resetWheelSession() {},
    cardScrollRail: { sync() {} },
    cardChromeLayer: { syncSelectionAttrs() {}, scheduleSync() {} },
    cardChromeOverlays: { scheduleSync() {} },
    setCanvasViewportTarget(next) {
      if (next?.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next?.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
      api.deskRevealSyncVisuals();
    },
  };

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const registerEscapeLayer = l => { SurfaceKeys.registeredEscapeLayer(l.id, l.kind); const id = escapeLayers.push(l); return () => escapeLayers.remove(id); };
  const commits = [];
  const exitCardFullscreen = (targetCard = null, options = {}) => {
    if (!state.cardFullscreen) return false;
    if (api.deskRevealInterceptExit(state.cardFullscreen, options)) return true;
    commits.push({ at: now, options });
    state.cardFullscreen = null;
    card.classList.remove('egd-card-fullscreen');
    root.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-active');
    api.setActiveEntity(card);
    api.deskRevealAfterExit(card, false, options);
    return true;
  };
  const prefs = {
    PREF_BOOL: 128,
    getPrefType: k => (k === 'egdesk.escClearSelection' ? 128 : 0),
    getBoolPref: (k, fb = false) => (k === 'egdesk.escClearSelection' ? true : fb),
    getStringPref: (_k, fb = '') => fb,
  };
  const api = compileFunction(
    `${v9Block}\n${selectionSlice}\n${escHelperSlice}\nlet forwardingEscape = false;\n${installEscSlice}\ninstallEscapeLayers();\nreturn { bridgeDeskRevealTransitionField, deskRevealSyncVisuals, deskRevealZoomStep, deskRevealHandleEscape, deskRevealInterceptExit, deskRevealAfterExit, setActiveEntity, hasCanvasSelectionForEsc, clearCanvasSelectionByEsc, deskReveal };`,
    [
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState',
      'EscapeLayerStack', 'escapeLayers', 'registerEscapeLayer', 'SurfaceKeys', 'servicesRef',
      'persistentEntityGeometry', 'prefersReducedMotion', 'designVirtualWatch', 'exitCardFullscreen',
      'scheduleDeskSessionSave', 'syncStartPageDeskEntry', 'syncViewportAgendaRail', 'syncBrowserCardWheelLock',
      'boardRegionMenu', 'deskMenu', 'memoRelink',
      'closeBoardRegionMenu', 'closeDeskMenu', 'closeMinimapStack', 'closeAgendaCloseGuard',
      'closeRailSearchPanel', 'closeAgendaSwitcher', 'closeBoardHistoryPanel', 'closeDeskHistoryPanel',
      'closeDeskMinimap', 'setHudPresentationHidden', 'closeMaximizeHudPeek', 'closeBoardAgentAsk', 'closeReviewDialog',
      'ZOOM_MIN', 'ZOOM_MAX', 'performance',
    ],
  )(
    { importESModule: () => DeskReveal }, console, '[test]', win, doc, state, FirstRun, SurfaceState,
    EscapeLayerStack, escapeLayers, registerEscapeLayer, SurfaceKeys, () => ({ prefs }),
    () => ({ x: 100, y: 100, width: 472, height: 540 }), () => false, { isOn: () => true }, exitCardFullscreen,
    () => {}, () => {}, () => {}, () => {},
    null, null, null,
    () => {}, () => {}, () => {}, () => {},
    () => {}, () => {}, () => {}, () => {},
    () => {}, () => {}, () => {}, () => {}, () => {},
    0.01, 4, { now: () => now },
  );
  api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });

  const pressEsc = () => {
    const ev = {
      type: 'keydown', key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
      isComposing: false, repeat: false, target: body, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    for (const l of winListeners) if (l.type === 'keydown' && l.capture) l.fn(ev);
    if (!ev.stopped) for (const l of winListeners) if (l.type === 'keydown' && !l.capture) l.fn(ev);
    return ev;
  };
  const stepRaf = (dt = 20) => {
    now += dt;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  };
  return { api, state, card, commits, pressEsc, stepRaf, exitCardFullscreen, getNow: () => now };
}

test('3. M9 DeskReveal double-Esc and double-exit do not restart the 280ms timer or leak to selection clear; pinch-out Esc and immediate exit remain intact (with negative mutation control)', () => {
  for (const delay of [20, 80, 160, 260]) {
    const h = createDoubleEscHarness();
    const t0 = h.getNow();
    const ev1 = h.pressEsc();
    assert.equal(ev1.defaultPrevented, true, `delay=${delay}: Esc #1 consumed`);
    assert.equal(h.api.deskReveal.active, true);
    assert.equal(h.api.deskReveal.exiting, true);
    assert.equal(h.commits.length, 0);

    // Advance in 20ms frames up to `delay`, then press Esc #2
    for (let elapsed = 0; elapsed < delay; elapsed += 20) h.stepRaf(20);
    const ev2 = h.pressEsc();
    assert.equal(ev2.defaultPrevented, true, `delay=${delay}: Esc #2 consumed during exit`);
    assert.equal(h.state.activeEntityId, 'card-af-chat', `delay=${delay}: Esc #2 must not clear selection mid-exit`);
    assert.equal(h.card.classList.contains('egd-entity-selected'), true);

    // Advance until t0 + 300ms (just past REVEAL_DURATION_MS = 280ms): exit MUST have committed without restart!
    while (h.getNow() < t0 + 300) h.stepRaf(20);
    assert.equal(h.commits.length, 1, `delay=${delay}: exit commits by 300ms without restarting 280ms clock`);
    assert.equal(h.commits[0].at - t0, 280, `delay=${delay}: exact 280ms commit unaffected by Esc #2`);
    assert.equal(h.state.cardFullscreen, null);
    assert.equal(h.state.activeEntityId, 'card-af-chat', `delay=${delay}: card stays active after exit`);

    // Subsequent Esc AFTER exit commits cleanly clears canvas selection
    const ev3 = h.pressEsc();
    assert.equal(ev3.defaultPrevented, true);
    assert.equal(h.state.activeEntityId, null, `delay=${delay}: Esc after commit clears selection`);
    assert.equal(h.card.classList.contains('egd-entity-selected'), false);
  }

  // Repeated exitCardFullscreen() (e.g. double-clicking exit button at 160ms) also does not restart 280ms timer
  const hBtn = createDoubleEscHarness();
  const tBtn = hBtn.getNow();
  assert.equal(hBtn.exitCardFullscreen(), true);
  for (let i = 0; i < 8; i++) hBtn.stepRaf(20); // +160ms
  assert.equal(hBtn.exitCardFullscreen(), true);
  while (hBtn.getNow() < tBtn + 300) hBtn.stepRaf(20);
  assert.equal(hBtn.commits.length, 1, 'double exit click commits at 280ms without restarting');
  assert.equal(hBtn.commits[0].at - tBtn, 280);

  // Interactive pinch-zoom-out (active=true, exiting=false) + Esc STILL triggers animated reveal exit!
  const hPinch = createDoubleEscHarness();
  assert.equal(hPinch.api.deskRevealZoomStep(0.95, 640, 360, 1.463, 1.54), true);
  assert.equal(hPinch.api.deskReveal.active, true);
  assert.equal(hPinch.api.deskReveal.exiting, false);
  const tPinchEsc = hPinch.getNow();
  assert.equal(hPinch.pressEsc().defaultPrevented, true);
  assert.equal(hPinch.api.deskReveal.exiting, true, 'Esc upgrades interactive pinch reveal to programmatic exit');
  while (hPinch.getNow() < tPinchEsc + 300) hPinch.stepRaf(20);
  assert.equal(hPinch.commits.length, 1, 'pinch + Esc commits at 280ms');

  // Immediate exit during active exit still bypasses interception synchronously
  const hImm = createDoubleEscHarness();
  hImm.pressEsc();
  assert.equal(hImm.exitCardFullscreen(null, { immediate: true }), true);
  assert.equal(hImm.commits.length, 1, 'immediate exit commits synchronously during reveal exit');
  assert.equal(hImm.state.cardFullscreen, null);

  // Negative mutation control: strip the M9 exiting guards -> pressing Esc #2 at 200ms delays commit to 480ms!
  const hBroken = createDoubleEscHarness({
    mutateReveal: (block) => {
      const next = block.replace(/    if \(deskReveal\.active && deskReveal\.exiting\) return true;\n/g, '');
      assert.notEqual(next, block, 'negative control removed M9 exiting guards');
      return next;
    },
  });
  const tB0 = hBroken.getNow();
  hBroken.pressEsc();
  for (let i = 0; i < 10; i++) hBroken.stepRaf(20); // +200ms
  hBroken.pressEsc();
  while (hBroken.getNow() < tB0 + 300) hBroken.stepRaf(20);
  assert.equal(hBroken.commits.length, 0, 'negative control: unpatched double-Esc at 200ms fails to commit by 300ms');
  while (hBroken.getNow() < tB0 + 500) hBroken.stepRaf(20);
  assert.equal(hBroken.commits.length, 1);
  assert.equal(hBroken.commits[0].at - tB0, 480, 'negative control: unpatched commit was pushed out to 480ms');
});

// ---------------------------------------------------------------------------
// 4. hasCanvasSelectionForEsc: non-DeskReveal focus exit transition guard
// ---------------------------------------------------------------------------

test('4. M9 hasCanvasSelectionForEsc: yields during _focusStageTransitionInFlight when escClearSelection ON; flag OFF untouched (with negative mutation control)', () => {
  const helperSlice = sliceBetween(surfaceSrc, '  const ESC_CLEAR_SELECTION_PREF =', '\n  // ---- Escape layers (UX-06) ----');
  const build = (src, { flagOn = true, inFlight = false } = {}) => {
    const card = makeMockNode('section', { id: 'card-af-chat', className: 'egd-canvas-card egd-entity-active egd-entity-selected' });
    const state = {
      activeEntityId: card.id,
      _focusStageTransitionInFlight: inFlight,
      surface: { initialBrowserFocus: false },
    };
    const doc = {
      documentElement: makeMockNode('html'),
      body: makeMockNode('body'),
      activeElement: null,
      querySelector: () => card,
    };
    const prefs = {
      PREF_BOOL: 128,
      getPrefType: () => 128,
      getBoolPref: (_k, fb) => (flagOn ? true : fb),
      getStringPref: (_k, fb) => fb,
    };
    const api = new Function(
      'state', 'document', 'servicesRef',
      `${src}\nreturn { escClearSelectionOn, hasCanvasSelectionForEsc };`,
    )(state, doc, () => ({ prefs }));
    return { api, state };
  };

  // Flag ON + inFlight true -> yields (returns false)
  const onInFlight = build(helperSlice, { flagOn: true, inFlight: true });
  assert.equal(onInFlight.api.escClearSelectionOn(), true);
  assert.equal(onInFlight.api.hasCanvasSelectionForEsc(), false, 'yields while FocusStage exit transition is in flight');
  // Once settled -> allows selection clear
  onInFlight.state._focusStageTransitionInFlight = false;
  assert.equal(onInFlight.api.hasCanvasSelectionForEsc(), true, 'resumes once FocusStage transition settles');

  // Flag OFF -> escClearSelectionOn is false regardless of transition flag
  const off = build(helperSlice, { flagOn: false, inFlight: false });
  assert.equal(off.api.escClearSelectionOn(), false);

  // Negative mutation control: strip _focusStageTransitionInFlight guard
  const unpatched = helperSlice.replace("    if (state._focusStageTransitionInFlight === true) return false;\n", '');
  assert.notEqual(unpatched, helperSlice, 'negative control removed _focusStageTransitionInFlight guard');
  const broken = build(unpatched, { flagOn: true, inFlight: true });
  assert.equal(broken.api.hasCanvasSelectionForEsc(), true, 'negative control: unpatched code allows Esc to clear selection mid-glide');
});
