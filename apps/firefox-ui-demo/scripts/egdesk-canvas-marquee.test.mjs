import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => { for (const n of names) if (n) set.add(n); },
    remove: (...names) => { for (const n of names) set.delete(n); },
    contains: (name) => set.has(name),
    toggle: (name, force) => (force === undefined ? (set.has(name) ? (set.delete(name), false) : (set.add(name), true)) : (force ? (set.add(name), true) : (set.delete(name), false))),
    toString: () => [...set].join(' '),
  };
}

function makeFakeNode(tag, props = {}, ...children) {
  const node = {
    tag,
    id: props.id || '',
    props,
    dataset: { ...(props.data || {}) },
    style: { ...(props.style || {}) },
    classList: makeClassList(props.class || ''),
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: Boolean(props.hidden),
    listeners: new Map(),
    _rect: props.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    getBoundingClientRect() { return this._rect; },
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    insertBefore(child) {
      if (child && typeof child === 'object') {
        child.parentNode = this;
        this.children.unshift(child);
      }
      return child;
    },
    replaceChildren(...items) {
      this.children = [];
      for (const item of items) if (item && typeof item === 'object') this.appendChild(item);
    },
    remove() { this.isConnected = false; },
    focus() {},
    setAttribute(k, v) { this.props[k] = v; },
    removeAttribute(k) { delete this.props[k]; },
    hasAttribute(k) { return Object.hasOwn(this.props, k); },
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(f => f !== fn));
    },
    fire(type, ev = {}) {
      const event = { target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev };
      this.props[`on${type}`]?.(event);
      for (const fn of this.listeners.get(type) || []) fn(event);
      return event;
    },
    matches(selector) {
      return selector.split(',').map(s => s.trim().replace(':scope > ', '')).some(part => {
        if (!part) return false;
        const classes = part.split('.').slice(1);
        return classes.length > 0 && classes.every(c => this.classList.contains(c));
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.isConnected && c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
  };
  for (const child of children) if (child && typeof child === 'object') node.appendChild(child);
  return node;
}

// =========================================================================
// 1. Pure EGDeskCanvasMarquee decision & hit-testing tests
// =========================================================================

test('resolveEmptyCanvasMouseDownAction routes select left-drag to marquee, pan gestures to pan, and Option/tools cleanly', () => {
  const left = { button: 0, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false };
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'select', panModifier: false, isShapeTool: false }), 'marquee');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ ...left, metaKey: true }, { activeTool: 'select', panModifier: false }), 'pan');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 1 }, { activeTool: 'select', panModifier: false }), 'pan');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'select', panModifier: true }), 'pan');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'hand', panModifier: false }), 'pan');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ ...left, altKey: true }, { activeTool: 'select', boardDrawHandled: true }), 'board-draw');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'label' }), 'label');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'pencil' }), 'pencil');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(left, { activeTool: 'square', isShapeTool: true }), 'shape');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 2 }, { activeTool: 'select' }), 'ignore');
});

test('collectMarqueeHits selects intersecting on-canvas cards/shapes and skips side-dock, fullscreen, zero-size, and hidden annotations', () => {
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  const sideDock = makeFakeNode('div', { id: 'egd-side-dock' });
  const c1 = makeFakeNode('div', { id: 'c1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 300, bottom: 260, width: 200, height: 160 } });
  const c2 = makeFakeNode('div', { id: 'c2', class: 'egd-canvas-card', rect: { left: 320, top: 120, right: 520, bottom: 280, width: 200, height: 160 } });
  const c3 = makeFakeNode('div', { id: 'c3', class: 'egd-canvas-card', rect: { left: 540, top: 140, right: 740, bottom: 300, width: 200, height: 160 } });
  const outside = makeFakeNode('div', { id: 'outside', class: 'egd-canvas-card', rect: { left: 900, top: 600, right: 1100, bottom: 760, width: 200, height: 160 } });
  const docked = makeFakeNode('div', { id: 'docked', class: 'egd-canvas-card egd-side-dock-card', rect: { left: 120, top: 120, right: 280, bottom: 240, width: 160, height: 120 } });
  const hiddenZero = makeFakeNode('div', { id: 'hidden-zero', class: 'egd-canvas-shape', rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } });
  const hiddenMemo = makeFakeNode('div', { id: 'hidden-memo', class: 'egd-canvas-card egd-memo-card', rect: { left: 150, top: 150, right: 250, bottom: 250, width: 100, height: 100 } });
  for (const n of [c1, c2, c3, outside, hiddenZero, hiddenMemo]) layer.appendChild(n);
  sideDock.appendChild(docked);

  const box = CanvasMarquee.computeMarqueeRect(80, 80, 600, 320);
  assert.equal(box.hasArea, true);
  const hits = CanvasMarquee.collectMarqueeHits(box, [c1, c2, c3, outside, docked, hiddenZero, hiddenMemo], {
    layer,
    isCardFullscreen: () => false,
    isHiddenAnnotation: (entity) => entity.classList.contains('egd-memo-card'),
  });
  assert.deepEqual(hits.map(n => n.id), ['c1', 'c2', 'c3']);
});

// =========================================================================
// 2. Production surface mousedown/mousemove/mouseup start-condition wiring
// =========================================================================

test('production viewport pointer handlers route select empty-drag to marquee, Cmd/middle/Space/hand to pan, Option to boardDraw, and label/pencil/shape intact', () => {
  const start = surfaceJs.indexOf('    const beginCanvasPan = (ev) => {');
  const end = surfaceJs.indexOf('\n    // Global wheel capture:', start);
  assert.ok(start > 0 && end > start, 'viewport pointer block must be locatable');
  const block = surfaceJs.slice(start, end);

  const viewport = makeFakeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  const region = makeFakeNode('section', { id: 'egd-board-1', class: 'egd-board-region' });
  layer.appendChild(region);
  viewport.appendChild(layer);

  const card1 = makeFakeNode('div', { id: 'card-1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 260, bottom: 220, width: 160, height: 120 } });
  const card2 = makeFakeNode('div', { id: 'card-2', class: 'egd-canvas-card', rect: { left: 300, top: 110, right: 460, bottom: 230, width: 160, height: 120 } });
  const card3 = makeFakeNode('div', { id: 'card-3', class: 'egd-canvas-card', rect: { left: 500, top: 120, right: 660, bottom: 240, width: 160, height: 120 } });
  const card4 = makeFakeNode('div', { id: 'card-4', class: 'egd-canvas-card', rect: { left: 900, top: 500, right: 1060, bottom: 620, width: 160, height: 120 } });
  for (const c of [card1, card2, card3, card4]) layer.appendChild(c);

  const marquee = makeFakeNode('div', { id: 'egd-selection-marquee', style: { display: 'none' } });
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    fire(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn({ preventDefault() {}, ...ev });
    },
  };
  const doc = {
    documentElement: { dataset: {} },
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
  };

  const state = {
    activeTool: 'select',
    panModifier: false,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    codex: { boardDrawUi: true },
    expandCanvasSelection: (hits) => hits,
  };

  const log = { selected: [], active: [], boardDraws: 0, labelEdits: 0, shapes: [], dirty: [] };
  const deps = {
    viewport,
    layer,
    marquee,
    window: win,
    document: doc,
    state,
    ChromeUtils: { importESModule: () => CanvasMarquee },
    SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: (pts) => pts },
    DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape, .egd-memo-card',
    dockAnnotationsHidden: () => false,
    isCardFullscreen: () => false,
    syncPanModeCursor: () => {},
    scheduleAnimate: () => {},
    finishCanvasLabelEdits: () => false,
    setActiveEntity: (entity) => { log.active.push(entity?.id || null); },
    setSelectedEntities: (entities, active) => {
      for (const c of [card1, card2, card3, card4]) c.classList.remove('egd-entity-selected', 'egd-entity-active');
      for (const e of entities) e.classList.add('egd-entity-selected');
      if (active) active.classList.add('egd-entity-active');
      log.selected.push({ ids: entities.map(e => e.id), activeId: active?.id || null });
    },
    boardDrawBegins: (ev) => {
      if (ev.altKey && state.activeTool === 'select' && !state.panModifier) {
        log.boardDraws += 1;
        return true;
      }
      return false;
    },
    activeToolIsShape: () => ['square', 'ellipse', 'line', 'arrow', 'highlight'].includes(state.activeTool),
    shapeTypeForTool: () => state.activeTool === 'square' ? 'rect' : state.activeTool,
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    createCanvasShape: (type) => {
      const s = makeFakeNode('div', { id: `shape-${log.shapes.length + 1}`, class: 'egd-canvas-shape' });
      s.shapeType = type;
      log.shapes.push(s);
      return s;
    },
    beginCanvasLabelEdit: () => { log.labelEdits += 1; },
    updateCanvasPathGeometry: () => {},
    updateCanvasShapeGeometry: () => {},
    markAgendaDirty: (reason, node) => { log.dirty.push([reason, node?.id]); },
  };

  new Function(...Object.keys(deps), block)(...Object.values(deps));

  // A) Select tool + empty viewport left-drag -> marquee selects 3 cards (card-1..3)
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 80, clientY: 80 });
  assert.equal(marquee.style.display, 'block', 'select + empty left-mousedown shows marquee');
  assert.equal(doc.documentElement.dataset.egdPanDragging, undefined, 'select left-drag must not start pan');
  win.fire('mousemove', { clientX: 680, clientY: 260 });
  assert.equal(marquee.style.width, '600px');
  assert.equal(marquee.style.height, '180px');
  win.fire('mouseup', {});
  assert.equal(marquee.style.display, 'none');
  assert.deepEqual(log.selected.at(-1), { ids: ['card-1', 'card-2', 'card-3'], activeId: 'card-1' });

  // A2) Select tool + .egd-board-region empty drag -> also starts marquee
  viewport.fire('mousedown', { target: region, button: 0, clientX: 90, clientY: 90 });
  assert.equal(marquee.style.display, 'block', 'empty board-region left-mousedown starts marquee');
  win.fire('mousemove', { clientX: 350, clientY: 240 });
  win.fire('mouseup', {});
  assert.deepEqual(log.selected.at(-1), { ids: ['card-1', 'card-2'], activeId: 'card-1' });

  // B) Cmd+drag -> canvas pan (NOT marquee)
  state.panTarget = { x: 0, y: 0 };
  viewport.fire('mousedown', { target: viewport, button: 0, metaKey: true, clientX: 200, clientY: 200 });
  assert.equal(marquee.style.display, 'none', 'Cmd+drag must not start marquee');
  assert.equal(doc.documentElement.dataset.egdPanDragging, 'true');
  win.fire('mousemove', { clientX: 240, clientY: 230 });
  assert.deepEqual(state.panTarget, { x: 40, y: 30 });
  win.fire('mouseup', {});
  assert.equal(doc.documentElement.dataset.egdPanDragging, undefined);

  // C) Middle button drag -> canvas pan (NOT marquee)
  viewport.fire('mousedown', { target: viewport, button: 1, clientX: 100, clientY: 100 });
  assert.equal(marquee.style.display, 'none');
  assert.equal(doc.documentElement.dataset.egdPanDragging, 'true');
  win.fire('mousemove', { clientX: 120, clientY: 110 });
  assert.deepEqual(state.panTarget, { x: 60, y: 40 });
  win.fire('mouseup', {});

  // D) Space (panModifier) + left drag -> canvas pan (NOT marquee)
  state.panModifier = true;
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 100, clientY: 100 });
  assert.equal(marquee.style.display, 'none');
  assert.equal(doc.documentElement.dataset.egdPanDragging, 'true');
  win.fire('mousemove', { clientX: 115, clientY: 125 });
  assert.deepEqual(state.panTarget, { x: 75, y: 65 });
  win.fire('mouseup', {});
  state.panModifier = false;

  // E) Hand tool + left drag -> canvas pan (NOT marquee)
  state.activeTool = 'hand';
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 100, clientY: 100 });
  assert.equal(marquee.style.display, 'none');
  assert.equal(doc.documentElement.dataset.egdPanDragging, 'true');
  win.fire('mousemove', { clientX: 110, clientY: 105 });
  assert.deepEqual(state.panTarget, { x: 85, y: 70 });
  win.fire('mouseup', {});
  state.activeTool = 'select';

  // F) Option+drag -> boardDrawBegins (NOT marquee, NOT pan)
  viewport.fire('mousedown', { target: viewport, button: 0, altKey: true, clientX: 120, clientY: 120 });
  assert.equal(log.boardDraws, 1);
  assert.equal(marquee.style.display, 'none');
  assert.equal(doc.documentElement.dataset.egdPanDragging, undefined);

  // G) Label, pencil, and shape tools keep their original creation paths
  state.activeTool = 'label';
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 150, clientY: 150 });
  assert.equal(log.labelEdits, 1);
  assert.equal(marquee.style.display, 'none');

  state.activeTool = 'pencil';
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 150, clientY: 150 });
  win.fire('mousemove', { clientX: 180, clientY: 180 });
  win.fire('mouseup', {});
  assert.equal(log.shapes.at(-1).shapeType, 'path');

  state.activeTool = 'square';
  viewport.fire('mousedown', { target: viewport, button: 0, clientX: 150, clientY: 150 });
  win.fire('mousemove', { clientX: 220, clientY: 210 });
  win.fire('mouseup', {});
  assert.equal(log.shapes.at(-1).shapeType, 'rect');
});

// =========================================================================
// 3. Marquee multi-selection -> group drag + placement menu end-to-end
// =========================================================================

test('marquee-selected cards move together on header drag and open multi-card placement menu', () => {
  const fnStart = surfaceJs.indexOf('  function installCanvasPlacementOps(');
  const fnEnd = surfaceJs.indexOf('\n  }', fnStart) + 4;
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const fnSrc = surfaceJs.slice(fnStart, fnEnd);

  const root = makeFakeNode('root');
  const viewport = makeFakeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  const region = makeFakeNode('section', { id: 'egd-board-region-1', class: 'egd-board-region' });
  layer.appendChild(region);
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const poses = new Map();
  const makeCard = (id, x, y) => {
    const header = makeFakeNode('div', { class: 'egd-card-header' });
    const card = makeFakeNode('div', { id, class: 'egd-canvas-card egd-memo-card egd-entity-selected' }, header);
    layer.appendChild(card);
    poses.set(id, { x, y, width: 240, height: 180 });
    return { card, header };
  };
  const a = makeCard('card-a', 100, 100);
  const b = makeCard('card-b', 400, 100);
  const c = makeCard('card-c', 700, 100);

  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
    takeRecords() { return []; }
    trigger() { if (this.target) this.cb([{ target: this.target }]); }
  }

  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter(f => f !== fn));
    },
    fire(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) {
        fn({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev });
      }
    },
    getComputedStyle: () => ({ minWidth: '320px', minHeight: '250px' }),
    requestAnimationFrame: () => 1,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => [a.card, b.card, c.card].find(n => n.id === id) || null,
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
  };

  const state = {
    boards: { projections: {} },
    canvasGroups: [],
    canvasSnapEnabled: false,
    pan: { x: 0, y: 0 },
    zoom: 1,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    panModifier: false,
    activeEntityId: 'card-a',
  };

  const dirty = [];
  const install = new Function(
    'el', 'document', 'window', 'state', 'CanvasLayout', 'ChromeUtils', 'MutationObserver',
    'registerEscapeLayer', 'isCardFullscreen', 'cardLabelForViewportRail', 'markAgendaDirty',
    'scheduleDeskSessionSave', 'boardNotice', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'viewportToCanvasPoint', 'safeViewportRect', 'canvasZoom', 'parsePxNumber', 'ViewportExtras', 'SurfaceKeys',
    `${fnSrc}\nreturn installCanvasPlacementOps;`
  )(
    makeFakeNode, doc, win, state, CanvasLayout,
    { importESModule: () => CanvasMarquee },
    FakeMutationObserver,
    () => {}, () => false, n => n.id, (reason, node) => dirty.push([reason, node?.id]),
    () => {}, () => {},
    n => ({ ...poses.get(n.id) }),
    (n, next) => { poses.set(n.id, { ...poses.get(n.id), ...next }); },
    (x, y) => ({ x, y }),
    () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    () => 1,
    (v, fallback) => Number.parseFloat(v) || fallback,
    { snapToggleView: () => ({ menuLabel: '맞춤 끄기', menuTitle: '맞춤' }) },
    { windowHeaderKeyAction: () => null }
  );

  install(viewport, layer);

  // 1) Dragging card-a's header moves all 3 marquee-selected cards together and preserves multi-selection!
  win.fire('pointerdown', { target: a.header, button: 0, isPrimary: true, pointerId: 1, clientX: 120, clientY: 110 });
  // Simulate card's own mousedown clearing other cards' selection before bubble window mousedown restores it:
  b.card.classList.remove('egd-entity-selected');
  c.card.classList.remove('egd-entity-selected');
  win.fire('mousedown', { target: a.header, button: 0 });
  assert.equal(b.card.classList.contains('egd-entity-selected'), true, 'dragged multi-selection keeps card-b selected');
  assert.equal(c.card.classList.contains('egd-entity-selected'), true, 'dragged multi-selection keeps card-c selected');

  // Card A moves by (+50, +40); gestureObserver snaps & propagates delta to B and C.
  poses.set('card-a', { ...poses.get('card-a'), x: 150, y: 140 });
  const gestureObs = observers.find(o => o.target === a.card);
  assert.ok(gestureObs, 'gesture observer must watch lead dragged card');
  gestureObs.trigger();
  assert.deepEqual({ x: poses.get('card-b').x, y: poses.get('card-b').y }, { x: 450, y: 140 }, 'card-b moves with card-a');
  assert.deepEqual({ x: poses.get('card-c').x, y: poses.get('card-c').y }, { x: 750, y: 140 }, 'card-c moves with card-a');
  win.fire('pointerup', { button: 0, pointerId: 1 });
  assert.equal(dirty.some(([reason, id]) => reason === 'move-group-member' && id === 'card-b'), true);
  assert.equal(dirty.some(([reason, id]) => reason === 'move-group-member' && id === 'card-c'), true);

  // 2) Right-clicking on empty viewport / board-region opens placement menu for all 3 selected cards!
  viewport.fire('contextmenu', { target: region, clientX: 200, clientY: 200 });
  const menu = root.children.find(n => n.id === 'egd-placement-menu');
  assert.ok(menu, 'placement menu opens for marquee-selected cards on board region');
  const arrangeBtn = menu.children.find(n => n.dataset.testid === 'placement-arrange');
  const groupBtn = menu.children.find(n => n.dataset.testid === 'placement-group');
  assert.ok(arrangeBtn, 'placement menu shows arrange action');
  assert.equal(arrangeBtn.props.disabled, null, 'arrange action is enabled for 3 selected cards');
  assert.ok(groupBtn, 'placement menu shows group action for 3 selected cards');
});
