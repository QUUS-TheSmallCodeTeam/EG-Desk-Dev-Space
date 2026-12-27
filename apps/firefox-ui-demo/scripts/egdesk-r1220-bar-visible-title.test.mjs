import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const surfaceSrc = fs.readFileSync(path.join(ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function makeNode(tag, { id = '', classes = [], attrs = {}, dataset = {} } = {}) {
  const cls = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    dataset: { ...dataset },
    style: {},
    isConnected: true,
    parentNode: null,
    get parentElement() { return el.parentNode; },
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 400,
    offsetHeight: 300,
    children,
    classList: {
      add: (...ns) => ns.forEach((n) => cls.add(n)),
      remove: (...ns) => ns.forEach((n) => cls.delete(n)),
      contains: (n) => cls.has(n),
    },
    get className() { return [...cls].join(' '); },
    set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((n) => cls.add(n)); },
    appendChild(ch) { children.push(ch); ch.parentNode = el; return ch; },
    removeChild(ch) {
      const i = children.indexOf(ch);
      if (i >= 0) children.splice(i, 1);
      ch.parentNode = null;
      return ch;
    },
    remove() { if (el.parentNode) el.parentNode.removeChild(el); el.isConnected = false; },
    contains(other) {
      if (other === el) return true;
      for (const ch of children) if (ch.contains?.(other)) return true;
      return false;
    },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    hasAttribute(k) { return attrMap.has(k); },
    removeAttribute(k) { attrMap.delete(k); },
    matches(sel) {
      return sel.split(',').some((part) => {
        const s = part.trim();
        if (s.startsWith('.')) return cls.has(s.slice(1));
        if (s.startsWith('#')) return el.id === s.slice(1);
        if (s === '[data-no-window-drag]') return attrMap.has('data-no-window-drag');
        if (s === '[contenteditable]') return attrMap.has('contenteditable');
        if (s === '[role="button"]') return attrMap.get('role') === 'button';
        return el.tagName.toLowerCase() === s.toLowerCase();
      });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect() {
      const left = Number.parseFloat(el.style.left) || el.offsetLeft || 0;
      const top = Number.parseFloat(el.style.top) || el.offsetTop || 0;
      return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight, width: el.offsetWidth, height: el.offsetHeight };
    },
    _listeners: listeners,
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      const list = listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(ev) {
      const event = {
        target: el,
        defaultPrevented: false,
        _stopped: false,
        _immediateStopped: false,
        preventDefault() { event.defaultPrevented = true; },
        stopPropagation() { event._stopped = true; },
        stopImmediatePropagation() { event._immediateStopped = true; event._stopped = true; },
        ...ev,
      };
      const chain = [];
      let cur = el;
      while (cur) { chain.unshift(cur); cur = cur.parentNode; }
      for (const node of chain) {
        const list = node._listeners?.get(`${event.type}:c`) || [];
        for (const fn of list.slice()) {
          fn(event);
          if (event._immediateStopped) break;
        }
        if (event._stopped) return event;
      }
      for (const node of chain.slice().reverse()) {
        const list = node._listeners?.get(`${event.type}:b`) || [];
        for (const fn of list.slice()) {
          fn(event);
          if (event._immediateStopped) break;
        }
        if (event._stopped) return event;
      }
      return event;
    },
  };
  return el;
}

function makeEnv({ edgeBar = '1', zoom = 1 } = {}) {
  const root = makeNode('html', { classes: ['egd-design-virtual'], attrs: { 'data-egd-card-chrome-layer': '1' } });
  if (edgeBar !== null) root.setAttribute('data-egd-edge-context-bar', edgeBar);
  const body = makeNode('body');
  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  root.appendChild(body);
  body.appendChild(viewport);
  viewport.appendChild(layer);

  const byId = new Map();
  const winListeners = new Map();
  const doc = {
    documentElement: root,
    body,
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || (id === 'egd-canvas-layer' ? layer : id === 'egd-canvas-viewport' ? viewport : null),
    register(node) { if (node.id) byId.set(node.id, node); return node; },
  };
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1440,
    innerHeight: 900,
    getComputedStyle: () => ({ position: 'absolute', left: '0px', top: '0px', width: '400px', height: '300px' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchWindow(type, ev = {}) {
      const list = winListeners.get(type) || [];
      for (const fn of list.slice()) fn({ type, ...ev });
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  const camera = { pan: { x: 0, y: 0 }, zoom };
  const state = { pan: camera.pan, zoom, activeEntityId: null, cardFullscreen: null };
  return { doc, win, root, viewport, layer, camera, state };
}

function makeWindowCard(doc, { id = 'card-1', left = 100, top = 120 } = {}) {
  const card = makeNode('div', { id, classes: ['egd-canvas-card', 'egd-widget-card'] });
  card.offsetLeft = left;
  card.offsetTop = top;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  const header = makeNode('div', { classes: ['egd-card-header'] });
  const titlebar = makeNode('div', { classes: ['egd-desk-window-titlebar'] });
  const titleText = makeNode('strong', { classes: ['egd-widget-card-title'] });
  const closeBtn = makeNode('button', { classes: ['egd-card-dot', 'egd-card-dot-close'] });
  titlebar.appendChild(titleText);
  titlebar.appendChild(closeBtn);
  header.appendChild(titlebar);
  card.appendChild(header);
  const body = makeNode('div', { classes: ['egd-card-body'] });
  const innerFakeTitle = makeNode('div', { classes: ['egd-desk-window-titlebar'] });
  body.appendChild(innerFakeTitle);
  card.appendChild(body);
  doc.register(card);
  return { card, header, titlebar, titleText, closeBtn, innerFakeTitle };
}

test('r1220 visible-title: predicate accepts only Option 1 direct title row and rejects buttons/body/legacy mode', () => {
  assert.equal(typeof CardChromeLayer.isOption1VisibleTitleTarget, 'function', 'must export isOption1VisibleTitleTarget');
  const envOn = makeEnv({ edgeBar: '1' });
  const w1 = makeWindowCard(envOn.doc, { id: 'w-1' });
  envOn.layer.appendChild(w1.card);

  assert.equal(CardChromeLayer.isOption1VisibleTitleTarget(w1.titlebar, envOn.doc), true);
  assert.equal(CardChromeLayer.isOption1VisibleTitleTarget(w1.titleText, envOn.doc), true);
  assert.equal(CardChromeLayer.isOption1VisibleTitleTarget(w1.closeBtn, envOn.doc), false);
  assert.equal(CardChromeLayer.isOption1VisibleTitleTarget(w1.innerFakeTitle, envOn.doc), false);

  const envOff = makeEnv({ edgeBar: '0' });
  const w2 = makeWindowCard(envOff.doc, { id: 'w-2' });
  envOff.layer.appendChild(w2.card);
  assert.equal(CardChromeLayer.isOption1VisibleTitleTarget(w2.titlebar, envOff.doc), false, 'must stay false outside Option 1');
});

test('r1220 visible-title: dragging visible Option 1 titlebar is owned solely by chrome layer at 1x and 0.55x zoom, and dblclick toggles focus once while widget title text dblclick still edits', () => {
  const env = makeEnv({ edgeBar: '1', zoom: 0.55 });
  const w = makeWindowCard(env.doc, { id: 'w-opt1', left: 100, top: 120 });
  env.layer.appendChild(w.card);

  let legacyDragStarts = 0;
  let focusToggles = 0;
  let widgetEdits = 0;
  w.header.addEventListener('mousedown', () => { legacyDragStarts += 1; });
  w.titleText.addEventListener('dblclick', () => { widgetEdits += 1; });

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state: env.state,
    getCamera: () => env.camera,
    toggleFullscreen: () => { focusToggles += 1; },
  });
  ctrl.syncNow();

  // Drag visible titlebar 55 screen px right, 22 screen px down at zoom=0.55 -> +100, +40 world px.
  w.titlebar.dispatch({ type: 'mousedown', button: 0, clientX: 200, clientY: 140 });
  assert.equal(legacyDragStarts, 0, 'legacy shell drag must NOT run when chrome layer owns Option 1 visible title');
  env.win.dispatchWindow('mousemove', { clientX: 255, clientY: 162 });
  env.win.dispatchWindow('mouseup', { clientX: 255, clientY: 162 });
  assert.equal(Math.abs(Number.parseFloat(w.card.style.left) - 200) < 0.01, true, `expected left 200, got ${w.card.style.left}`);
  assert.equal(Math.abs(Number.parseFloat(w.card.style.top) - 160) < 0.01, true, `expected top 160, got ${w.card.style.top}`);

  // dblclick on widget title text must open inline editor, NOT toggle fullscreen!
  w.titleText.dispatch({ type: 'dblclick', button: 0 });
  assert.equal(widgetEdits, 1, 'widget title text dblclick must reach inline editor');
  assert.equal(focusToggles, 0, 'widget title text dblclick must not toggle fullscreen');

  // dblclick on empty visible titlebar toggles fullscreen exactly once.
  w.titlebar.dispatch({ type: 'dblclick', button: 0 });
  assert.equal(focusToggles, 1, 'non-editing visible titlebar dblclick must toggle fullscreen once');

  ctrl.destroy();
});

test('r1220 visible-title: surface placement gesture and dragSnap share isOption1VisibleTitleTarget', () => {
  const matches = surfaceSrc.match(/isOption1VisibleTitleTarget/g) || [];
  assert.ok(matches.length >= 2, `expected placement and dragSnap to check isOption1VisibleTitleTarget, found ${matches.length}`);
});
