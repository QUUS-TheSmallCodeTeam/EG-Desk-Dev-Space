// egdesk-marquee-shape-follow.test.mjs (임시 이름: Lane MARQUEESHAPE, 결정 '추가 28' 대안, 기본 꺼짐)
//
// Flag EGDESK_MARQUEE_SHAPE_FOLLOW / pref egdesk.marqueeShapeFollow (임시 이름, default OFF).
// - OFF: a card drag moves only cards (P3F 3fff5725 behaviour); marquee-selected shapes stay where they are,
//   Esc keeps its existing meaning (the card is not put back), undo touches cards only.
// - ON: marquee-selected shapes ride along by the dragged card's own delta, Esc puts the card, its moving card mates
//   and the shapes back where the press found them (no undo step), and the move is one undo/redo step for all of them.
// The production source of installCanvasPlacementOps and the geometry/serialize helpers is sliced from
// eg-desk-surface.uc.js and run against a small fake DOM, the same way egdesk-canvas-marquee.test.mjs does.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceTopFn(name) {
  const start = surfaceJs.indexOf(`  function ${name}(`);
  assert.ok(start > 0, `${name} must exist in eg-desk-surface.uc.js`);
  const end = surfaceJs.indexOf('\n  }\n', start) + 4;
  assert.ok(end > start, `${name} must end at two-space indentation`);
  return surfaceJs.slice(start, end);
}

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
    appendChild(child) {
      if (child && typeof child === 'object') { child.parentNode = this; this.children.push(child); }
      return child;
    },
    insertBefore(child) {
      if (child && typeof child === 'object') { child.parentNode = this; this.children.unshift(child); }
      return child;
    },
    replaceChildren(...items) {
      this.children = [];
      for (const item of items) if (item && typeof item === 'object') this.appendChild(item);
    },
    remove() { this.isConnected = false; },
    focus() {},
    setAttribute(k, v) { this.props[k] = v; },
    getAttribute(k) { return Object.hasOwn(this.props, k) ? this.props[k] : null; },
    removeAttribute(k) { delete this.props[k]; },
    hasAttribute(k) { return Object.hasOwn(this.props, k); },
    addEventListener(type, fn) { const list = this.listeners.get(type) || []; list.push(fn); this.listeners.set(type, list); },
    removeEventListener(type, fn) { const list = this.listeners.get(type) || []; this.listeners.set(type, list.filter(f => f !== fn)); },
    matches(selector) {
      return selector.split(',').map(s => s.trim().replace(':scope > ', '')).some(part => {
        if (!part) return false;
        const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const [, attrName, attrVal] = attrMatch;
          if (!Object.hasOwn(this.props, attrName)) return false;
          return attrVal === undefined ? true : String(this.props[attrName]) === attrVal;
        }
        if (/^[a-z][a-z0-9-]*$/i.test(part)) return String(this.tag).toLowerCase() === part.toLowerCase();
        const classes = part.split('.').slice(1);
        return classes.length > 0 && classes.every(c => this.classList.contains(c));
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) { if (cur.matches?.(selector)) return cur; cur = cur.parentNode; }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.isConnected && c.matches(selector)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    },
  };
  for (const child of children) if (child && typeof child === 'object') node.appendChild(child);
  return node;
}

const px = (v) => `${v}px`;
const placeStyle = (x, y, w, h) => ({ left: px(x), top: px(y), width: px(w), height: px(h), zIndex: '3' });

// Mount the real installCanvasPlacementOps on a Canvas with two marquee-selected cards and shapes.
function mount({ flagOn }) {
  const fnStart = surfaceJs.indexOf('  function installCanvasPlacementOps(');
  const fnEnd = surfaceJs.indexOf('\n  }', fnStart) + 4;
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const fnSrc = surfaceJs.slice(fnStart, fnEnd);

  const root = makeFakeNode('root');
  const viewport = makeFakeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const makeCard = (id, x, y, selected = true) => {
    const header = makeFakeNode('div', { class: 'egd-card-header' });
    const card = makeFakeNode('div', { id, class: `egd-canvas-card egd-memo-card${selected ? ' egd-entity-selected' : ''}`, style: placeStyle(x, y, 240, 180) }, header);
    card.cancelDragCalls = 0;
    card._egdCancelDrag = () => { card.cancelDragCalls += 1; };
    layer.appendChild(card);
    return { card, header };
  };
  const a = makeCard('card-a', 100, 100);
  const b = makeCard('card-b', 400, 100);
  const rect = makeFakeNode('div', { id: 'egd-shape-1', class: 'egd-canvas-shape egd-canvas-shape-rect egd-entity-selected', data: { shapeType: 'rect' }, style: placeStyle(120, 360, 140, 88) });
  // A text label sizes to its text: no inline width/height, measured extent comes from offsetWidth/offsetHeight.
  const label = makeFakeNode('div', { id: 'egd-shape-2', class: 'egd-canvas-shape egd-canvas-shape-label egd-entity-selected', data: { shapeType: 'label' }, style: { left: px(420), top: px(380), zIndex: '3' } });
  label.offsetWidth = 96; label.offsetHeight = 28; label._labelText = '메모';
  const loose = makeFakeNode('div', { id: 'egd-shape-3', class: 'egd-canvas-shape egd-canvas-shape-ellipse', data: { shapeType: 'ellipse' }, style: placeStyle(700, 360, 96, 96) });
  const inCard = makeFakeNode('div', { id: 'egd-shape-4', class: 'egd-canvas-shape egd-canvas-shape-rect egd-entity-selected', data: { shapeType: 'rect' }, style: placeStyle(10, 10, 40, 40) });
  b.card.appendChild(inCard);
  layer.appendChild(rect);
  layer.appendChild(label);
  layer.appendChild(loose);
  const all = [a.card, b.card, rect, label, loose, inCard];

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
    addEventListener(type, fn) { const list = winListeners.get(type) || []; list.push(fn); winListeners.set(type, list); },
    removeEventListener(type, fn) { const list = winListeners.get(type) || []; winListeners.set(type, list.filter(f => f !== fn)); },
    // One event object for every listener so preventDefault/stopPropagation are observable.
    fire(type, ev = {}) {
      const event = {
        type, defaultPrevented: false, propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.propagationStopped = true; },
        ...ev,
      };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
      return event;
    },
    getComputedStyle: () => ({ minWidth: '320px', minHeight: '250px' }),
    requestAnimationFrame: () => 1,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => all.find(n => n.id === id && n.isConnected) || null,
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

  // Real geometry + shape serialization from the surface source.
  const geomSrc = [sliceTopFn('parsePxNumber'), sliceTopFn('persistentEntityGeometry'), sliceTopFn('applyPersistentEntityGeometry'), sliceTopFn('serializeShapeState')].join('\n');
  const geom = new Function('state', 'SurfaceState', 'cleanSourceRef',
    `let cardZ = 0;\n${geomSrc}\nreturn { parsePxNumber, persistentEntityGeometry, applyPersistentEntityGeometry, serializeShapeState };`,
  )(state, SurfaceState, (ref) => ref ?? null);

  const dirty = [];
  const install = new Function(
    'el', 'document', 'window', 'state', 'CanvasLayout', 'ChromeUtils', 'MutationObserver',
    'registerEscapeLayer', 'isCardFullscreen', 'cardLabelForViewportRail', 'markAgendaDirty',
    'scheduleDeskSessionSave', 'boardNotice', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'viewportToCanvasPoint', 'safeViewportRect', 'canvasZoom', 'parsePxNumber', 'ViewportExtras', 'SurfaceKeys',
    `${fnSrc}\nreturn installCanvasPlacementOps;`,
  )(
    makeFakeNode, doc, win, state, CanvasLayout,
    { importESModule: () => CanvasMarquee },
    FakeMutationObserver,
    () => {}, () => false, n => n.id, (reason, node) => dirty.push([reason, node?.id]),
    () => {}, () => {},
    geom.persistentEntityGeometry,
    geom.applyPersistentEntityGeometry,
    (x, y) => ({ x, y }),
    () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    () => 1,
    geom.parsePxNumber,
    { snapToggleView: () => ({ menuLabel: '맞춤 끄기', menuTitle: '맞춤' }), shiftClickSelection: () => ({ ids: [], activeId: null }) },
    { windowHeaderKeyAction: () => null },
  );

  const prevServices = globalThis.Services;
  if (flagOn) globalThis.Services = { env: { get: (key) => (key === CanvasMarquee.MARQUEE_SHAPE_FOLLOW_FLAG ? '1' : '') } };
  else delete globalThis.Services;
  const restoreServices = () => { if (prevServices === undefined) delete globalThis.Services; else globalThis.Services = prevServices; };

  install(viewport, layer);

  const pos = (node) => ({ x: geom.parsePxNumber(node.style.left), y: geom.parsePxNumber(node.style.top) });
  const moveCardTo = (card, x, y) => {
    card.style.left = px(x);
    card.style.top = px(y);
    // Like the browser, every observer watching the dragged card's style is told, in creation order
    // (the gesture's snap observer first, then the shape ride observer when the flag is on).
    const watching = observers.filter(o => o.target === card);
    assert.ok(watching.length > 0, 'the gesture observer watches the dragged card');
    for (const o of watching) o.trigger();
  };
  // Press on card-a's header; the card's own mousedown focus clears the other selection marks, then the
  // window mousedown (bubble) restores what the gesture carries, like the browser order.
  const pressCardA = () => {
    win.fire('pointerdown', { target: a.header, button: 0, isPrimary: true, pointerId: 1, clientX: 120, clientY: 110 });
    for (const n of [b.card, rect, label]) n.classList.remove('egd-entity-selected');
    win.fire('mousedown', { target: a.header, button: 0 });
  };
  return { a, b, rect, label, loose, inCard, win, state, dirty, geom, pos, moveCardTo, pressCardA, restoreServices };
}

// -------------------------------------------------------------------------
// Pure module rules
// -------------------------------------------------------------------------

test('isMarqueeShapeFollowEnabled is off by default and reads env first, then pref (임시 이름 플래그)', () => {
  assert.equal(CanvasMarquee.MARQUEE_SHAPE_FOLLOW_FLAG, 'EGDESK_MARQUEE_SHAPE_FOLLOW');
  assert.equal(CanvasMarquee.MARQUEE_SHAPE_FOLLOW_PREF, 'egdesk.marqueeShapeFollow');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled(), false, 'no env, no pref: off');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: { get: () => '' } }), false, 'empty env: off');
  for (const on of ['1', 'on', 'true', 'yes', 'enabled', ' ON ']) {
    assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: { get: () => on } }), true, `env ${JSON.stringify(on)} turns it on`);
  }
  for (const off of ['0', 'off', 'false', 'no', 'disabled']) {
    assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: { get: () => off }, readPref: () => 'on' }), false, `env ${off} wins over pref on`);
  }
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: { get: () => 'garbage' } }), false, 'unparseable env: off');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ readPref: () => 'on' }), true, 'readPref JSON "on"');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ readPref: () => ({ unreadable: true }) }), false, 'unreadable pref: off');
  const prefs = (type, value) => ({ PREF_BOOL: 128, PREF_STRING: 32, getPrefType: () => type, getBoolPref: () => value, getStringPref: () => value });
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ prefs: prefs(128, true) }), true, 'bool pref true');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ prefs: prefs(128, false) }), false, 'bool pref false');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ prefs: prefs(32, 'on') }), true, 'string pref on');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ prefs: prefs(0, '') }), false, 'unset pref: off');
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: { get: () => { throw new Error('x'); } }, prefs: { getPrefType: () => { throw new Error('y'); } } }), false, 'throwing readers: off');
});

test('resolveFollowShapes takes only selected live on-canvas shapes, and only when the dragged card is selected', () => {
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  const card = makeFakeNode('div', { id: 'card-a', class: 'egd-canvas-card egd-entity-selected' });
  const otherCard = makeFakeNode('div', { id: 'card-b', class: 'egd-canvas-card egd-entity-selected' });
  const ok1 = makeFakeNode('div', { id: 's1', class: 'egd-canvas-shape egd-entity-selected' });
  const ok2 = makeFakeNode('div', { id: 's2', class: 'egd-canvas-shape egd-entity-selected' });
  const notSelected = makeFakeNode('div', { id: 's3', class: 'egd-canvas-shape' });
  const hidden = makeFakeNode('div', { id: 's4', class: 'egd-canvas-shape egd-entity-selected', hidden: true });
  const drawing = makeFakeNode('div', { id: 's5', class: 'egd-canvas-shape egd-canvas-shape-drawing egd-entity-selected' });
  const editing = makeFakeNode('div', { id: 's6', class: 'egd-canvas-shape egd-entity-selected', data: { editing: 'true' } });
  const disconnected = makeFakeNode('div', { id: 's7', class: 'egd-canvas-shape egd-entity-selected' });
  disconnected.isConnected = false;
  const inCard = makeFakeNode('div', { id: 's8', class: 'egd-canvas-shape egd-entity-selected' });
  otherCard.appendChild(inCard);
  const offLayer = makeFakeNode('div', { id: 's9', class: 'egd-canvas-shape egd-entity-selected' });
  for (const n of [card, otherCard, ok1, ok2, notSelected, hidden, drawing, editing, disconnected]) layer.appendChild(n);
  const candidates = [ok1, ok2, ok1, notSelected, hidden, drawing, editing, disconnected, inCard, offLayer, card];
  assert.deepEqual(CanvasMarquee.resolveFollowShapes(card, candidates, { layer }).map(n => n.id), ['s1', 's2']);
  const unselectedCard = makeFakeNode('div', { id: 'card-c', class: 'egd-canvas-card' });
  layer.appendChild(unselectedCard);
  assert.deepEqual(CanvasMarquee.resolveFollowShapes(unselectedCard, candidates, { layer }), [], 'an unselected dragged card carries nothing');
  assert.deepEqual(CanvasMarquee.resolveFollowShapes(null, candidates, { layer }), []);
  assert.deepEqual(CanvasMarquee.resolveFollowShapes(card, null, { layer }), []);
});

// -------------------------------------------------------------------------
// Production installCanvasPlacementOps: OFF (negative control) vs ON
// -------------------------------------------------------------------------

test('flag OFF (기본): card drag moves cards only; shapes stay, Esc does not put anything back, undo is cards only', () => {
  const m = mount({ flagOn: false });
  try {
    m.pressCardA();
    assert.equal(m.b.card.classList.contains('egd-entity-selected'), true, 'card mate stays selected (P3F)');
    assert.equal(m.rect.classList.contains('egd-entity-selected'), false, 'OFF: a shape cleared by the card focus is not re-marked');
    assert.equal(m.label.classList.contains('egd-entity-selected'), false);

    m.moveCardTo(m.a.card, 150, 140);
    assert.deepEqual(m.pos(m.b.card), { x: 450, y: 140 }, 'card mate moves with the card');
    assert.deepEqual(m.pos(m.rect), { x: 120, y: 360 }, 'OFF: selected rect shape does not move');
    assert.deepEqual(m.pos(m.label), { x: 420, y: 380 }, 'OFF: selected label shape does not move');

    const esc = m.win.fire('keydown', { key: 'Escape', code: 'Escape' });
    assert.equal(esc.defaultPrevented, false, 'OFF: Esc is not consumed by the placement layer');
    assert.equal(esc.propagationStopped, false);
    assert.equal(m.a.card.cancelDragCalls, 0, 'OFF: the card drag is not cancelled');
    assert.deepEqual(m.pos(m.a.card), { x: 150, y: 140 }, 'OFF: Esc leaves the card where it was dragged');

    m.win.fire('pointerup', { button: 0, pointerId: 1 });
    assert.equal(m.state.canvasLayoutHistory.size().undo, 1, 'one undo step for the card move');
    assert.equal(m.dirty.some(([reason]) => reason === 'move-shape'), false, 'OFF: no shape is marked dirty');
    assert.deepEqual(m.geom.serializeShapeState(m.rect).geometry, { x: 120, y: 360, width: 140, height: 88, zIndex: 3 }, 'OFF: saved rect stays put');

    assert.equal(m.state.undoCanvasLayout(), true);
    assert.deepEqual(m.pos(m.a.card), { x: 100, y: 100 });
    assert.deepEqual(m.pos(m.b.card), { x: 400, y: 100 });
    assert.deepEqual(m.pos(m.rect), { x: 120, y: 360 }, 'OFF: undo leaves shapes alone');
    assert.equal(m.label.style.width, undefined, 'label keeps sizing to its text');
  } finally {
    m.restoreServices();
  }
});

test('flag ON: marquee-selected shapes move by the same distance as the dragged card and are saved there', () => {
  const m = mount({ flagOn: true });
  try {
    m.pressCardA();
    assert.equal(m.rect.classList.contains('egd-entity-selected'), true, 'ON: carried shapes keep their selection mark during the drag');
    assert.equal(m.label.classList.contains('egd-entity-selected'), true);

    m.moveCardTo(m.a.card, 150, 140);
    assert.deepEqual(m.pos(m.b.card), { x: 450, y: 140 }, 'card mate moves with the card');
    assert.deepEqual(m.pos(m.rect), { x: 170, y: 400 }, 'ON: rect shape moves by (+50,+40)');
    assert.deepEqual(m.pos(m.label), { x: 470, y: 420 }, 'ON: label shape moves by (+50,+40)');
    assert.deepEqual(m.pos(m.loose), { x: 700, y: 360 }, 'an unselected shape never moves');
    assert.deepEqual(m.pos(m.inCard), { x: 10, y: 10 }, 'a shape inside a card is not carried on its own');
    m.moveCardTo(m.a.card, 80, 220);
    assert.deepEqual(m.pos(m.rect), { x: 100, y: 480 }, 'ON: the shape follows the card delta, not an accumulated one');

    m.win.fire('pointerup', { button: 0, pointerId: 1 });
    assert.equal(m.state.canvasLayoutHistory.size().undo, 1, 'ON: one undo step for card + mates + shapes');
    assert.equal(m.dirty.some(([reason, id]) => reason === 'move-shape' && id === 'egd-shape-1'), true, 'ON: rect marked dirty for saving');
    assert.equal(m.dirty.some(([reason, id]) => reason === 'move-shape' && id === 'egd-shape-2'), true, 'ON: label marked dirty for saving');
    assert.equal(m.dirty.some(([, id]) => id === 'egd-shape-3' || id === 'egd-shape-4'), false, 'shapes that did not move are not marked');
    assert.deepEqual(m.geom.serializeShapeState(m.rect).geometry, { x: 100, y: 480, width: 140, height: 88, zIndex: 3 }, 'ON: saved rect geometry is the moved place');
    const savedLabel = m.geom.serializeShapeState(m.label);
    assert.deepEqual({ x: savedLabel.geometry.x, y: savedLabel.geometry.y }, { x: 400, y: 500 }, 'ON: saved label place is the moved place');
    assert.equal(savedLabel.runtimeState.text, '메모');
    assert.equal(m.label.style.width, undefined, 'ON: moving a label does not pin its width');
  } finally {
    m.restoreServices();
  }
});

test('flag ON: one undo puts the card, its mates and the shapes back together; redo moves them all again', () => {
  const m = mount({ flagOn: true });
  try {
    m.pressCardA();
    m.moveCardTo(m.a.card, 150, 140);
    m.win.fire('pointerup', { button: 0, pointerId: 1 });

    assert.equal(m.state.undoCanvasLayout(), true, 'undo applies');
    assert.deepEqual(m.pos(m.a.card), { x: 100, y: 100 });
    assert.deepEqual(m.pos(m.b.card), { x: 400, y: 100 });
    assert.deepEqual(m.pos(m.rect), { x: 120, y: 360 }, 'undo: rect back in the same step');
    assert.deepEqual(m.pos(m.label), { x: 420, y: 380 }, 'undo: label back in the same step');
    assert.equal(m.label.style.width || '', '', 'undo puts back the label place only, it still sizes to its text');
    assert.equal(m.label.style.height || '', '');
    assert.deepEqual(m.state.canvasLayoutHistory.size(), { undo: 0, redo: 1 }, 'the whole move was a single step');
    assert.equal(m.dirty.some(([reason, id]) => reason === 'move-card' && id === 'egd-shape-1'), true, 'undo marks the shape for saving');

    assert.equal(m.state.redoCanvasLayout(), true, 'redo applies');
    assert.deepEqual(m.pos(m.a.card), { x: 150, y: 140 });
    assert.deepEqual(m.pos(m.b.card), { x: 450, y: 140 });
    assert.deepEqual(m.pos(m.rect), { x: 170, y: 400 });
    assert.deepEqual(m.pos(m.label), { x: 470, y: 420 });
    assert.equal(m.label.style.width || '', '', 'redo keeps the label sizing to its text');
    assert.deepEqual(m.state.canvasLayoutHistory.size(), { undo: 1, redo: 0 });
  } finally {
    m.restoreServices();
  }
});

test('flag ON: Esc during the drag puts card, mates and shapes back, stops the card drag and records nothing', () => {
  const m = mount({ flagOn: true });
  try {
    m.pressCardA();
    m.moveCardTo(m.a.card, 150, 140);
    assert.deepEqual(m.pos(m.rect), { x: 170, y: 400 });

    const composing = m.win.fire('keydown', { key: 'Escape', isComposing: true });
    assert.equal(composing.defaultPrevented, false, 'IME-composing Esc does not cancel');
    assert.deepEqual(m.pos(m.rect), { x: 170, y: 400 });

    const esc = m.win.fire('keydown', { key: 'Escape', code: 'Escape' });
    assert.equal(esc.defaultPrevented, true, 'ON: Esc is consumed while cancelling the move');
    assert.equal(esc.propagationStopped, true);
    assert.equal(m.a.card.cancelDragCalls, 1, "ON: the card's own drag is stopped");
    assert.deepEqual(m.pos(m.a.card), { x: 100, y: 100 }, 'Esc: card back');
    assert.deepEqual(m.pos(m.b.card), { x: 400, y: 100 }, 'Esc: card mate back');
    assert.deepEqual(m.pos(m.rect), { x: 120, y: 360 }, 'Esc: rect back');
    assert.deepEqual(m.pos(m.label), { x: 420, y: 380 }, 'Esc: label back');

    const again = m.win.fire('keydown', { key: 'Escape' });
    assert.equal(again.defaultPrevented, false, 'a second Esc after the cancel is not consumed here');
    m.win.fire('pointerup', { button: 0, pointerId: 1 });
    assert.equal(m.state.canvasLayoutHistory.size().undo, 0, 'Esc-cancelled move leaves no undo step');
    assert.equal(m.dirty.some(([reason]) => reason === 'move-shape' || reason === 'move-group-member'), false, 'nothing marked for saving');
    assert.deepEqual(m.geom.serializeShapeState(m.rect).geometry, { x: 120, y: 360, width: 140, height: 88, zIndex: 3 }, 'saved place is the original one');
  } finally {
    m.restoreServices();
  }
});

test('flag ON: an unselected dragged card carries no shapes and Esc keeps its existing meaning', () => {
  const m = mount({ flagOn: true });
  try {
    m.a.card.classList.remove('egd-entity-selected');
    m.win.fire('pointerdown', { target: m.a.header, button: 0, isPrimary: true, pointerId: 1, clientX: 120, clientY: 110 });
    m.win.fire('mousedown', { target: m.a.header, button: 0 });
    m.moveCardTo(m.a.card, 150, 140);
    assert.deepEqual(m.pos(m.b.card), { x: 400, y: 100 }, 'an unselected card moves alone (P3F)');
    assert.deepEqual(m.pos(m.rect), { x: 120, y: 360 }, 'no shape rides along');
    const esc = m.win.fire('keydown', { key: 'Escape' });
    assert.equal(esc.defaultPrevented, false, 'without carried shapes Esc is not consumed');
    assert.deepEqual(m.pos(m.a.card), { x: 150, y: 140 }, 'and the card is not put back');
    m.win.fire('pointerup', { button: 0, pointerId: 1 });
    assert.equal(m.state.canvasLayoutHistory.size().undo, 1);
  } finally {
    m.restoreServices();
  }
});
