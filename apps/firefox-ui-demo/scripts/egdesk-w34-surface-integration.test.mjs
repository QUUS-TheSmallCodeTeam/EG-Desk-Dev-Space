import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as ZoomOutControls from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as AgentCameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as PreziTour from '../overlay/resources/EGDeskPreziTour.sys.mjs';

const surfaceSource = readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

function extractDeclaration(name) {
  const re = new RegExp(`^  function ${name}\\b`, 'm');
  const m = surfaceSource.match(re);
  assert.ok(m, `expected function ${name} in eg-desk-surface.uc.js`);
  const start = m.index;
  // Skip parameter list (...) including destructured defaults `{ ... }` before finding body `{`.
  let i = surfaceSource.indexOf('(', start);
  let pDepth = 0;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (ch === '(') pDepth++;
    else if (ch === ')') {
      pDepth--;
      if (pDepth === 0) { i++; break; }
    }
  }
  i = surfaceSource.indexOf('{', i);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '/') {
      const nl = surfaceSource.indexOf('\n', i);
      i = nl < 0 ? surfaceSource.length : nl;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '*') {
      const end = surfaceSource.indexOf('*/', i + 2);
      i = end < 0 ? surfaceSource.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return surfaceSource.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) { this._set.delete(name); return false; }
        this._set.add(name); return true;
      }
      if (force) { this._set.add(name); return true; }
      this._set.delete(name); return false;
    }
    contains(name) { return this._set.has(name); }
    toString() { return Array.from(this._set).join(' '); }
  }

  class FakeStyle {
    constructor() { this._props = Object.create(null); }
    setProperty(k, v) { this._props[k] = String(v); }
    getPropertyValue(k) { return this._props[k] || ''; }
    removeProperty(k) { delete this._props[k]; }
  }

  const byId = new Map();

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this._id = '';
      this.classList = new FakeClassList(this);
      this.attrs = new Map();
      this.dataset = new Proxy({}, {
        get: (_, key) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          return this.attrs.has(attr) ? this.attrs.get(attr) : undefined;
        },
        set: (_, key, val) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          if (val === undefined) this.attrs.delete(attr);
          else this.attrs.set(attr, String(val));
          return true;
        },
        deleteProperty: (_, key) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          this.attrs.delete(attr);
          return true;
        },
      });
      this.style = new FakeStyle();
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.textContent = '';
      this.listeners = new Map();
    }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._sync(val); }
    get firstChild() { return this.children[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get offsetLeft() { return Number.parseFloat(this.style.left) || 0; }
    get offsetTop() { return Number.parseFloat(this.style.top) || 0; }
    get offsetWidth() { return Number.parseFloat(this.style.width) || 400; }
    get offsetHeight() { return Number.parseFloat(this.style.height) || 300; }
    setAttribute(k, v) {
      if (k === 'id') { this.id = v; return; }
      if (k === 'class') { this.className = v; return; }
      this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'id') return this._id || null;
      if (k === 'class') return this.className || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) { this.attrs.delete(k); }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      if (child._id) byId.set(child._id, child);
      return child;
    }
    prepend(child) {
      if (!child) return;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.unshift(child);
      if (child._id) byId.set(child._id, child);
    }
    after(sibling) {
      if (!this.parentNode || !sibling) return;
      if (sibling.parentNode) sibling.parentNode.removeChild(sibling);
      const idx = this.parentNode.children.indexOf(this);
      sibling.parentNode = this.parentNode;
      this.parentNode.children.splice(idx + 1, 0, sibling);
      if (sibling._id) byId.set(sibling._id, sibling);
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, capture: opts === true || opts?.capture === true });
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(type, arr.filter(item => item.fn !== fn));
    }
    dispatchEvent(ev) {
      const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
      if (!event.target) event.target = this;
      event.currentTarget = this;
      event.stopPropagation ||= () => { event._stopped = true; };
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const item of [...(this.listeners.get(event.type) || [])]) {
        item.fn(event);
      }
      if (event.bubbles && !event._stopped && this.parentNode) {
        this.parentNode.dispatchEvent(event);
      }
      return !event.defaultPrevented;
    }
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        if (!part) return false;
        const clean = part.replace(/^:scope\s*>\s*/, '');
        const segs = clean.split(/(?=[.#\[])/).filter(Boolean);
        if (clean.includes(' > ')) {
          const [p, c] = clean.split(' > ').map(s => s.trim());
          return this.matches(c) && Boolean(this.parentNode?.matches?.(p));
        }
        return segs.every(seg => {
          if (seg.startsWith('#')) return this._id === seg.slice(1);
          if (seg.startsWith('.')) return this.classList.contains(seg.slice(1));
          if (seg.startsWith('[')) {
            const m = seg.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (!m) return false;
            const val = this.getAttribute(m[1]);
            return m[2] === undefined ? val !== null : val === m[2];
          }
          return this.tagName === seg.toUpperCase();
        });
      });
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches?.(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => {
      const id = ++win._rafSeq;
      win._rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => { win._rafs.delete(id); },
    _rafSeq: 0,
    _rafs: new Map(),
    flushRaf(ts = 16) {
      const batch = Array.from(win._rafs.entries());
      win._rafs.clear();
      for (const [, fn] of batch) fn(ts);
    },
    addEventListener(type, fn, opts) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture: opts === true || opts?.capture === true });
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(type, arr.filter(item => item.fn !== fn));
    },
    dispatchEvent(ev) {
      const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
      event.stopPropagation ||= () => {};
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const item of [...(winListeners.get(event.type) || [])]) {
        item.fn(event);
      }
      return !event.defaultPrevented;
    },
  };

  const doc = {
    documentElement: null,
    body: null,
    defaultView: win,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    getElementById: (id) => {
      const hit = byId.get(id);
      return hit && hit.isConnected ? hit : null;
    },
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    querySelector: (sel) => doc.documentElement.querySelector(sel),
  };
  doc.documentElement = new FakeNode('html');
  doc.body = new FakeNode('body');
  doc.documentElement.appendChild(doc.body);

  const el = (tag, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined) continue;
      if (k === 'class') node.className = v;
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'hidden') {
        node.hidden = Boolean(v);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else {
        node.setAttribute(k, v);
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.textContent += String(child);
      } else {
        node.appendChild(child);
      }
    }
    return node;
  };
  const svgEl = (tag, attrs = {}, ...children) => el(tag, attrs, ...children);

  return { doc, win, el, svgEl };
}

test('1. Drag-to-Snap (focus & side-dock, Alt/Esc cancel) + StarCraft Edge Panning wired cleanly', () => {
  const { doc, win } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  const card = doc.createElement('article');
  card.id = 'egd-browser-card-1';
  card.className = 'egd-canvas-card egd-browser-card';
  card.style.left = '200px';
  card.style.top = '150px';
  card.style.width = '720px';
  card.style.height = '540px';
  const header = doc.createElement('div');
  header.className = 'egd-card-header';
  card.appendChild(header);
  layer.appendChild(card);

  const calls = { focus: [], sideDock: [], dropBind: [], dropTargets: [], userInputs: [], dragOriginDeltas: [] };
  card._egdAddDragOriginDelta = (dx, dy) => calls.dragOriginDeltas.push({ dx, dy });

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    setCanvasPanTarget: (nextPan) => { state.pan = { ...nextPan }; },
    sideDock: {
      getSide: () => 'right',
      reservedWidth: () => 420,
      isVisible: () => false,
    },
    entityFrames: {
      updateDropTargetForCard: (c, rect) => calls.dropTargets.push({ id: c.id, rect }),
      setDropTarget: (id) => calls.dropTargets.push({ cleared: id }),
      bindCardByDrop: (id, rect) => calls.dropBind.push({ id, rect }),
    },
    agentCameraFollow: {
      onUserInput: (reason) => calls.userInputs.push(reason),
    },
  };

  const fnBody = `let cardDragSnapRuntime = null;\n${extractDeclaration('findSurfaceChatDropTarget')}\n${extractDeclaration('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`;
  const install = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock',
    fnBody,
  )(
    win, doc, state, DragSnap, EdgePan, { expandCanvasGroupSelection: (_g, ids) => ids },
    () => false,
    (node) => ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 400,
      height: Number.parseFloat(node.style.height) || 300,
    }),
    (node, geom) => {
      if (geom.x !== undefined) node.style.left = `${geom.x}px`;
      if (geom.y !== undefined) node.style.top = `${geom.y}px`;
    },
    (c) => calls.focus.push(c.id),
    (c) => calls.sideDock.push(c.id),
  );

  install(viewport, layer);

  // Drag toward top edge -> Focus preview -> release enters Focus Mode & restores pre-drag coordinates
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 500, clientY: 200 });
  assert.deepEqual(calls.userInputs, ['drag']);
  assert.equal(state.edgePan.isRunning(), false, 'edgePan must NOT start on pointerdown at 0px movement');
  card.style.left = '480px';
  card.style.top = '10px';
  win.dispatchEvent({ type: 'pointermove', clientX: 500, clientY: 12, altKey: false });
  assert.equal(state.edgePan.isRunning(), true, 'edgePan starts only after >= 4px drag movement');
  assert.equal(state.dragSnap.isActive(), true);
  assert.equal(state.dragSnap.getCurrent().zone, 'focus');
  assert.equal(doc.getElementById('egd-drag-snap-preview').getAttribute('data-zone'), 'focus');

  // While snapZoneActive is true, edgePan yields cleanly (no pan movement)
  win.flushRaf(32);
  assert.deepEqual(state.pan, { x: 0, y: 0 });

  win.dispatchEvent({ type: 'pointerup', clientX: 500, clientY: 12 });
  assert.deepEqual(calls.focus, ['egd-browser-card-1']);
  assert.equal(card.style.left, '200px', 'restores pre-drag world x before entering focus');
  assert.equal(state.dragSnap.isActive(), false);
  assert.equal(state.edgePan.isRunning(), false);

  // Drag toward right edge -> Side-Dock preview -> release pins to Side-Dock
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 500, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1430, clientY: 300, altKey: false });
  assert.equal(state.dragSnap.getCurrent().zone, 'side-dock');
  win.dispatchEvent({ type: 'pointerup', clientX: 1430, clientY: 300 });
  assert.deepEqual(calls.sideDock, ['egd-browser-card-1']);

  // Drag near left edge (no snap zone on right-docked side) -> StarCraft edge panning shifts camera AND card world coords
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 500, clientY: 400 });
  win.dispatchEvent({ type: 'pointermove', clientX: 8, clientY: 400, altKey: false });
  assert.equal(state.dragSnap.isActive(), false);
  win.flushRaf(16);
  win.flushRaf(32);
  assert.ok(state.pan.x > 0, 'dragging near left edge pans camera right (+dxPan)');
  assert.ok(Number.parseFloat(card.style.left) < 200, 'dragged card shifts -dxPan/zoom to stay glued under cursor');
  assert.ok(calls.dragOriginDeltas.length > 0, 'drag origin delta applied so next mousemove stays glued');

  // Escape cancels active snap & stops edge pan cleanly
  win.dispatchEvent({ type: 'pointermove', clientX: 1430, clientY: 300, altKey: false });
  assert.equal(state.dragSnap.isActive(), true);
  win.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(state.dragSnap.isActive(), false);
  assert.equal(state.edgePan.isRunning(), false);
  win.dispatchEvent({ type: 'pointerup', clientX: 1430, clientY: 300 });
  assert.equal(calls.sideDock.length, 1, 'Escape prevented side-dock snap on release');
  assert.equal(calls.dropBind.length, 1, 'normal canvas drop notifies entityFrames.bindCardByDrop');
});

test('2. 96x96 Square-Icon Minimize wired across all card kinds & lossless restore', () => {
  const { doc, el } = createFakeDom();
  const fnBody = `${extractDeclaration('syncCardMinimizedTile')}\nreturn syncCardMinimizedTile;`;
  const syncCardMinimizedTile = new Function('document', 'CardMinimize', 'deskIcon', 'TAG', 'console', fnBody)(
    doc,
    CardMinimize,
    (name, cls) => el('span', { class: cls, data: { icon: name } }),
    '[EGDesk]',
    console,
  );

  const kinds = ['browser', 'file', 'chat', 'memo', 'terminal', 'ontology', 'brief', 'settings'];
  for (const kind of kinds) {
    const card = doc.createElement('article');
    card.id = `egd-${kind}-card-1`;
    card.className = `egd-canvas-card egd-${kind}-card`;
    card.dataset.deskWindowKind = kind;
    card.style.left = '120px';
    card.style.top = '90px';
    card.style.width = '640px';
    card.style.height = '480px';
    doc.documentElement.appendChild(card);

    let expanded = 0;
    let closed = 0;
    const tile = syncCardMinimizedTile(card, true, {
      onExpand: () => { expanded++; },
      onClose: () => { closed++; },
    });
    assert.equal(tile.tileSizePx, 96);
    assert.equal(tile.kind, kind);
    const tileNode = card.querySelector('.egd-minimized-tile');
    assert.ok(tileNode && !tileNode.hidden, `${kind} renders visible minimized tile`);

    // Simulate dragging icon tile to new position, then expanding
    card.style.left = '340px';
    card.style.top = '260px';
    tileNode.querySelector('[data-testid="card-minimized-expand"]').dispatchEvent({ type: 'click' });
    assert.equal(expanded, 1);
    tileNode.querySelector('[data-testid="card-minimized-close"]').dispatchEvent({ type: 'click' });
    assert.equal(closed, 1);

    syncCardMinimizedTile(card, false);
    assert.equal(tileNode.hidden, true);
    assert.equal(card.style.width, '640px', `${kind} width restored losslessly`);
    assert.equal(card.style.height, '480px', `${kind} height restored losslessly`);
    assert.equal(card.style.left, '340px', `${kind} keeps dragged position on expand`);
  }

  // Static wiring check: all 3 setCollapsed definitions call syncCardMinimizedTile
  const calls = surfaceSource.match(/syncCardMinimizedTile\(/g) || [];
  assert.ok(calls.length >= 3, 'all 3 setCollapsed sites (Chat, DeskWindowShell, Settings) wire syncCardMinimizedTile');
});

test('3. Zoom-Out Usable Card Controls update --egd-zoom-control-scale and render quick actions below 0.65 zoom', () => {
  const { doc, el } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  doc.documentElement.appendChild(viewport);

  const actions = { focus: [], sideDock: [], close: [] };
  const fnBody = `let lastZoomControlScaleStr = ''; let lastZoomControlActive = null;\n${extractDeclaration('syncZoomOutControlScaleCss')}\n${extractDeclaration('syncCardZoomOutControls')}\nreturn { syncZoomOutControlScaleCss, syncCardZoomOutControls };`;
  const { syncZoomOutControlScaleCss, syncCardZoomOutControls } = new Function(
    'document', 'el', 'ZoomOutControls', 'isCardFullscreen', 'enterCardFocusView', 'pinCardToSideDock', 'closeCanvasCard',
    fnBody,
  )(
    doc, el, ZoomOutControls,
    () => false,
    (c) => actions.focus.push(c.id),
    (c) => actions.sideDock.push(c.id),
    (c) => actions.close.push(c.id),
  );

  // At 1.0x -> inactive, scale = 1
  syncZoomOutControlScaleCss(1, viewport);
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-zoom-control-scale'), '1');
  assert.equal(doc.documentElement.getAttribute('data-egd-zoom-controls'), null);

  // At 0.5x -> active, scale = 2
  syncZoomOutControlScaleCss(0.5, viewport);
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-zoom-control-scale'), '2');
  assert.equal(viewport.style.getPropertyValue('--egd-zoom-control-scale'), '2');
  assert.equal(doc.documentElement.getAttribute('data-egd-zoom-controls'), 'active');

  // At 0.2x -> clamped max scale = 2.2
  syncZoomOutControlScaleCss(0.2, viewport);
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-zoom-control-scale'), '2.2');

  const card = doc.createElement('article');
  card.id = 'egd-file-card-7';
  card.className = 'egd-canvas-card egd-file-card';
  doc.documentElement.appendChild(card);
  const entry = { card, proxy: doc.createElement('button') };

  syncCardZoomOutControls(entry, 0.45, { inView: true });
  const bar = card.querySelector('[data-testid="card-zoom-out-controls"]');
  assert.ok(bar && !bar.hidden);
  assert.equal(bar.querySelector('[data-testid="zoom-out-action-focus"]').textContent, '집중 보기');
  assert.equal(bar.querySelector('[data-testid="zoom-out-action-side-dock"]').textContent, '사이드 고정');
  assert.equal(bar.querySelector('[data-testid="zoom-out-action-close"]').textContent, '닫기');

  bar.querySelector('[data-testid="zoom-out-action-focus"]').dispatchEvent({ type: 'click' });
  bar.querySelector('[data-testid="zoom-out-action-side-dock"]').dispatchEvent({ type: 'click' });
  bar.querySelector('[data-testid="zoom-out-action-close"]').dispatchEvent({ type: 'click' });
  assert.deepEqual(actions, {
    focus: ['egd-file-card-7'],
    sideDock: ['egd-file-card-7'],
    close: ['egd-file-card-7'],
  });

  // Zooming back >= 0.65 hides quick controls
  syncCardZoomOutControls(entry, 0.8, { inView: true });
  assert.equal(bar.hidden, true);
});

for (const zoom of [0.52, 0.58]) {
  test(`3. Member memo quick controls clear the frame header at ${zoom} without moving either owner`, () => {
    const { doc, el, win } = createFakeDom();
    const card = el('article', { id: 'egd-memo-card-2', class: 'egd-canvas-card egd-memo-card' });
    const world = { x: 192, y: 456, width: 240, height: 160 };
    Object.assign(card.style, { left: '192px', top: '456px', width: '240px', height: '160px' });
    const host = el('div');
    doc.body.appendChild(host);
    doc.body.appendChild(card);
    const actions = [];
    const store = EntityFrames.createEntityFrameStore();
    const { frame } = store.promoteSubjectToFrame({ subjectId: 'minutes', label: '회의록 정리', factCount: 1,
      cardIds: [card.id], cardRects: { [card.id]: world } });
    const controller = EntityFrames.createEntityFrameController(doc, { store, container: host, autoMacroFold: true,
      onCardVisibilityChange: (id, hidden) => { if (id === card.id) card.hidden = hidden; },
      onInspectSubject: f => actions.push(f.subjectId),
    });
    controller.syncAll();
    const header = host.querySelector('.egd-entity-frame-header');
    const pin = header.querySelector('.egd-entity-frame-pin-open-btn');
    const fire = button => button.dispatchEvent({ type: 'click' });
    controller.syncZoomLod(0.52);
    assert.equal(card.hidden, true, 'unpinned macro still hides its member');
    if (zoom === 0.52) fire(pin);
    else controller.syncZoomLod(zoom);
    assert.equal(card.hidden, false);
    const entry = { card, kind: 'memo', rect: { world } };
    const sync = new Function('window', 'el', 'ZoomOutControls', 'state', 'isCardFullscreen', 'enterCardFocusView',
      'pinCardToSideDock', 'closeCanvasCard', `${extractDeclaration('syncCardZoomOutControls')}\nreturn syncCardZoomOutControls;`)(
      win, el, ZoomOutControls, { entityFrames: store }, () => false,
      ...['focus', 'side-dock', 'close'].map(id => owner => { assert.equal(owner, card); actions.push(id); }));
    sync(entry, zoom);
    const bar = entry.zoomOutControls;
    const buttons = [...bar.children];
    assert.deepEqual(buttons.map(b => b.dataset.action), ['focus', 'side-dock', 'close']);
    // Synthetic projection only: W34 uses a 38px pill, bottom-origin at top:-40px.
    // Compare the painted interval, not just the presence of an inline override.
    const scale = ZoomOutControls.computeZoomOutControlScale(zoom);
    const headerBottom = (frame.bounds.y + 47) * zoom;
    const top = bar.style.top === '100%' ? world.height : parseFloat(bar.style.top || '-40px');
    const origin = bar.style.transformOrigin?.includes('top') ? 0 : 38;
    const paintedTop = (world.y + 1 + top + origin * (1 - scale)) * zoom;
    assert.ok(paintedTop >= headerBottom, `toolbar at ${paintedTop} overlaps header ending at ${headerBottom}`);
    assert.equal(bar.hidden, false);
    buttons.forEach(fire);
    fire(header.querySelector('.egd-entity-frame-fact-badge'));
    assert.deepEqual(actions, ['focus', 'side-dock', 'close', 'minutes']);
    assert.equal(controller.isPinnedOpen(frame.frameId), zoom === 0.52);
    const collapse = header.querySelector('.egd-entity-frame-collapse-btn');
    fire(collapse); assert.equal(card.hidden, true);
    fire(collapse); assert.equal(card.hidden, false);
    assert.deepEqual(store.getFrameForCard(card.id).bounds, frame.bounds);
    assert.deepEqual([card.style.left, card.style.top, card.style.width, card.style.height], ['192px', '456px', '240px', '160px']);
    const check = (rect, z, below) => {
      entry.rect = { world: rect };
      sync(entry, z);
      assert.equal(entry.zoomOutControls, bar);
      assert.ok(buttons.every((button, i) => bar.children[i] === button));
      assert.equal(bar.style.left || '', '');
      assert.equal(bar.style.top || '', below ? '100%' : '');
      assert.equal(bar.style.transformOrigin || '', below ? 'center top' : '');
    };
    // Reprojection cannot depend on the current layout, even while hovered.
    for (const n of [card, bar, header]) {
      n.getBoundingClientRect = () => assert.fail('unexpected layout query');
      for (const key of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
        Object.defineProperty(n, key, { get() { assert.fail('unexpected layout query: ' + key); } });
      }
    }
    // Project the same frame at viewport edges. Check the entire estimated pill,
    // not only its center: all three buttons must remain usable after a pan.
    const project = (x, y) => {
      const { bounds } = store.getFrameForCard(card.id);
      const panX = x - bounds.x * zoom, panY = y - bounds.y * zoom;
      entry.rect = { world, x: panX + world.x * zoom, y: panY + world.y * zoom,
        width: world.width * zoom, height: world.height * zoom };
      sync(entry, zoom);
      assert.equal(entry.zoomOutControls, bar);
      assert.ok(!bar.hidden && buttons.every((button, i) => button === bar.children[i] && !button.hidden));
      const localX = bar.style.left ? parseFloat(bar.style.left) : world.width / 2;
      const localY = bar.style.top === '100%' ? world.height : parseFloat(bar.style.top || '-40px');
      assert.equal(bar.style.transformOrigin, 'center top');
      const cx = entry.rect.x + (1 + localX) * zoom;
      const top = entry.rect.y + (1 + localY) * zoom;
      const bottom = top + 38 * scale * zoom;
      assert.ok(top >= 0 && bottom <= win.innerHeight,
        `projected y=${top}..${bottom}, center=${(top + bottom) / 2} outside height ${win.innerHeight}`);
      assert.ok(cx - 110 * scale * zoom >= 0 && cx + 110 * scale * zoom <= win.innerWidth);
      assert.ok(top >= y + 47 * zoom || bottom <= y + 11 * zoom, 'frame title and actions stay clear');
      assert.ok(top >= entry.rect.y + 64 * zoom || bottom <= entry.rect.y, 'memo header stays clear');
    };
    win.innerHeight = 920;
    const right = win.innerWidth - frame.bounds.width * zoom - 2;
    const low = 918 - frame.bounds.height * zoom;
    project(400, low);
    project(2, low);
    project(right, low);
    project(right, 2);
    project(2, 2);
    project(400, 2);
    assert.equal(bar.style.left || '', '');
    assert.equal(bar.style.top, '100%');
    project(right, low);
    win.innerWidth += 300; win.innerHeight += 150;
    project(right, low);
    assert.equal(bar.style.left || '', '');
    assert.equal(bar.style.top, '100%');
    win.innerWidth -= 300; win.innerHeight -= 150;
    project(right, low);
    project(right, win.innerHeight - 80); // partial memo, no room under its own header
    project(2, -20);
    project(2, low);
    buttons.forEach(fire);
    fire(header.querySelector('.egd-entity-frame-fact-badge'));
    assert.deepEqual(actions.slice(4), ['focus', 'side-dock', 'close', 'minutes']);
    fire(collapse);
    assert.equal(card.hidden, true);
    fire(collapse);
    assert.equal(card.hidden, false);
    project(2, low);
    if (zoom === 0.52) {
      fire(pin); assert.equal(card.hidden, true);
      fire(pin); assert.equal(card.hidden, false);
      project(2, low);
    }
    store.unbindCardFromFrame(frame.frameId, card.id);
    sync(entry, zoom);
    assert.equal(bar.style.left || '', '');
    assert.equal(bar.style.top || '', '');
    assert.equal(bar.style.transformOrigin || '', '');
    store.bindCardToFrame(frame.frameId, card.id, { cardRect: world });
    project(right, low);
    // A switch between open frames can change header overlap without moving the card.
    const above = { ...world, y: world.y - 240 };
    const { frame: other } = store.promoteSubjectToFrame({ subjectId: 'other', label: '자료',
      cardIds: ['above'], cardRects: { above } });
    if (zoom === 0.52) controller.togglePinOpen(other.frameId, true);
    const move = target => store.bindCardToFrame(target.frameId, card.id, { cardRect: world, cardRects: { above } });
    assert.equal(move(other).previousFrameId, frame.frameId);
    sync(entry, zoom);
    assert.equal(card.hidden, false);
    assert.equal(bar.style.left || '', '');
    assert.equal(bar.style.top || '', '');
    assert.equal(bar.style.transformOrigin || '', '');
    assert.equal(move(frame).previousFrameId, other.frameId);
    project(right, low);
    // Fixed chrome is above the isolated canvas. Test the entire 240x40 budget,
    // not just button centers. A new timeline tick represents another projection.
    const fixed = new Map();
    let reads = 0;
    win.document = doc;
    doc.timeline = { currentTime: 0 };
    const block = (id, left, top, right, bottom) => {
      const node = el('div', { id });
      doc.body.appendChild(node);
      node.getBoundingClientRect = () => { reads++; return fixed.get(node); };
      fixed.set(node, { left, top, right, bottom, width: right - left, height: bottom - top });
      return node;
    };
    const assertClear = (rect, frameTop) => {
      const cx = rect.x + zoom * (1 + (bar.style.left ? parseFloat(bar.style.left) : world.width / 2));
      const y = rect.y + zoom * (1 + (bar.style.top === '100%' ? world.height : parseFloat(bar.style.top)));
      const l = cx - 120 * scale * zoom, r = cx + 120 * scale * zoom, b = y + 40 * scale * zoom;
      assert.ok(!bar.hidden && l >= 0 && y >= 0 && r <= win.innerWidth && b <= win.innerHeight,
        `projected bar ${[l, y, r, b]} outside viewport`);
      for (const [node, box] of fixed) {
        if (node.hidden || node.classList.contains('egd-hud-hidden')) continue;
        assert.ok(r <= box.left || l >= box.right || b <= box.top || y >= box.bottom,
          `${node.id} covers projected bar ${[l, y, r, b]}`);
      }
      assert.ok(b <= frameTop || y >= rect.y + world.height * zoom, 'keep header, body and resize targets clear');
      assert.ok(buttons.every((button, i) => button === bar.children[i] && !button.hidden));
    };
    const clearAt = (x, bottom) => {
      doc.timeline.currentTime++;
      const y = bottom - frame.bounds.height * zoom;
      project(x, y);
      assertClear(entry.rect, y);
    };
    const middle = win.innerWidth / 2 - (world.x - frame.bounds.x + world.width / 2 + 1) * zoom;
    const dock = block('egd-dock', 640, 862, 800, 908);
    const indicator = block('egd-zoom-indicator', 15, 871, 172, 906);
    clearAt(middle, 880);
    clearAt(middle, 918);
    clearAt(48, 918);
    clearAt(48, 880); // inside the viewport, but directly behind the indicator
    clearAt(middle, 798);
    assert.equal(bar.style.top, '100%');
    const hud = block('egd-hud', 1040, 72, 1430, 852);
    clearAt(970, 590);
    const covered = { ...entry.rect, x: 1180 };
    entry.rect = covered;
    sync(entry, zoom);
    assert.ok(bar.hidden && bar.getAttribute('aria-hidden') === 'true', 'fully shielded card');
    hud.classList.add('egd-hud-hidden');
    clearAt(right, 590);
    const panel = block('egd-side-dock', 0, 0, 360, 920);
    clearAt(280, 610);
    panel.hidden = true;
    clearAt(280, 610);
    assert.equal(bar.style.left || '', '');
    win.innerWidth = 640; win.innerHeight = 480;
    block('egd-desk-rail', 0, 0, 640, 52);
    fixed.set(dock, { left: 16, top: 422, right: 624, bottom: 468, width: 608, height: 46 });
    fixed.set(indicator, { left: 88, top: 377, right: 278, bottom: 412, width: 190, height: 35 });
    clearAt(48, 478);
    const baseline = reads;
    for (let i = 0; i < 100; i++) project(48 + i, 478 - frame.bounds.height * zoom);
    assert.equal(reads, baseline, 'no repeated fixed-chrome layout reads in a paint');
    block('egd-preset-bag', 0, 0, 430, 480);
    doc.timeline.currentTime++;
    entry.rect = { ...entry.rect, x: 450 };
    sync(entry, zoom);
    assert.ok(bar.hidden && bar.getAttribute('aria-hidden') === 'true', 'never expose part of a toolbar');
    for (const node of fixed.keys()) node.hidden = true;
    win.innerWidth = 1440; win.innerHeight = 920;
    clearAt(middle, 880);
    assert.equal(bar.style.top, '100%', 'hidden chrome releases its space');
    // Real detail projections pass inView:true. The batched camera skips the
    // normal detail render, so both paths must account for the current card box.
    const section = (a, b) => surfaceSource.slice(surfaceSource.indexOf(a), surfaceSource.indexOf(b, surfaceSource.indexOf(a)));
    const detail = new Function('document', 'entry', 'zoom', 'syncCardZoomOutControls', 'frameControls', `
      const level = 'detail', proxy = { hidden: false }, marker = null;
      for (const item of [entry]) { ${section("        if (level === 'detail' && !marker?.identity) {\n          entry.wasProxyFocused", '        const cx = rect.x + rect.width / 2;')} }
    `);
    const pose = { zoom, pan: { x: 0, y: 0 } };
    const plan = new Function('window', 'document', 'state', 'SurfaceState',
      section('  let cameraBatchEnabled = false', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END') + '\nreturn cameraBatchPlan;')(
      win, doc, pose, { surfaceSemanticLevel: () => 'detail' });
    entry.level = 'detail'; entry.bodyFontPx = 14;
    const entries = new Map([[card, entry]]);
    const draw = (x, bottom, batch, z = zoom, w = world) => {
      pose.zoom = z;
      const y = bottom - frame.bounds.height * z;
      const r = { world: w, x: x + (w.x - frame.bounds.x) * z, y: y + (w.y - frame.bounds.y) * z,
        width: w.width * z, height: w.height * z };
      doc.timeline.currentTime++;
      if (batch) {
        const previous = [bar.hidden, bar.style.left, bar.style.top];
        const paint = plan(entries, new Map(), () => r, () => assert.fail('detail has no proxy'), false, 240, 180, null);
        assert.deepEqual([bar.hidden, bar.style.left, bar.style.top], previous, 'no writes during camera reads');
        paint();
      } else {
        entry.rect = r;
        detail(doc, entry, z, sync);
      }
      return r;
    };
    card.classList.add('egd-entity-active');
    for (const batch of [true, false]) {
      draw(1100, 860, false);
      assertClear(draw(1100, 918, batch), low);
      for (const [x, bottom] of [[-600, 400], [1800, 400], [400, 1250], [400, -50]]) {
        draw(x, bottom, batch);
        assert.ok(bar.hidden && bar.getAttribute('aria-hidden') === 'true', 'no detached close button');
        assert.equal(bar.style.left || '', '');
        assert.equal(bar.style.top || '', '');
        assertClear(draw(500, 500, batch), 500 - frame.bounds.height * zoom);
      }
    }
    // The card leaves too little vertical space; only the side slot is safe.
    win.innerWidth = 640; win.innerHeight = 160;
    const beside = draw(2, 150, false);
    assert.ok(!bar.hidden);
    const sideX = beside.x + zoom * (1 + parseFloat(bar.style.left));
    assert.ok(sideX - 120 * scale * zoom >= 2 + frame.bounds.width * zoom);
    assert.ok(sideX + 120 * scale * zoom <= win.innerWidth);
    win.innerWidth = 1440; win.innerHeight = 920;
    draw(500, 500, false);
    assert.equal(bar.style.left || '', '');
    assert.equal(bar.style.top, '100%');
    // The same member clears the title at the larger zoom, then crosses it
    // as the inverse scale grows. Reverse before settling and from rest.
    const [large, small, dy] = zoom === 0.52 ? [0.58, 0.52, 54] : [0.64, 0.46, 44];
    const member = { ...world, y: world.y + dy }, peer = { ...world, x: world.x + 360 };
    controller.togglePinOpen(frame.frameId, true);
    store.bindCardToFrame(frame.frameId, 'peer', { cardRect: peer, cardRects: { [card.id]: member } });
    controller.syncAll();
    assert.equal(member.y - store.getFrameForCard(card.id).bounds.y, 64 + dy);
    const cssScale = new Function('document', 'ZoomOutControls', `let lastZoomControlScaleStr, lastZoomControlActive;
      ${extractDeclaration('syncZoomOutControlScaleCss')} return syncZoomOutControlScaleCss;`)(doc, ZoomOutControls);
    dock.hidden = false;
    const step = (z, batch) => {
      controller.syncZoomLod(z);
      assert.ok(!card.hidden && controller.isPinnedOpen(frame.frameId));
      const { scale: inverse } = cssScale(z);
      const priorReads = reads;
      const r = draw(500, 350 + frame.bounds.height * z, batch, z, member);
      assert.equal(entry.zoomOutControls, bar);
      assert.ok(!bar.hidden && buttons.every((b, i) => b === bar.children[i]));
      const moved = bar.style.top === '100%';
      const y = r.y + (1 + (moved ? member.height : -40)) * z + (moved ? 0 : 38 * z * (1 - inverse));
      const cx = r.x + (1 + member.width / 2) * z;
      const centerHit = Math.abs(cx - (500 + 120 * z)) < 97 * z * inverse
        && y < 350 + 26 * z && y + 38 * z * inverse > 350 + 26 * z;
      if (!moved) assert.equal(reads, priorReads, 'a clear projection needs no chrome layout');
      return { top: bar.style.top || '', origin: bar.style.transformOrigin || '', overlap: y < 350 + 47 * z, centerHit };
    };
    for (const [start, end] of [[large, small], [small, large]]) {
      const from = step(start, false);
      const moving = step(end, true);
      const reversed = step(start, true);
      const settled = step(end, false);
      assert.equal(from.top, start === small ? '100%' : '');
      assert.equal(settled.top, end === small ? '100%' : '');
      assert.ok(!from.overlap && !settled.overlap);
      assert.deepEqual(moving, settled, `moving ${start} to ${end} must match exact projection`);
      assert.deepEqual(reversed, from, 'reverse before settlement must not retain the other placement');
    }
    // A pan can take the entire memo out of view on the very tick that
    // releases its header collision. The original toolbar would still peek in.
    const outside = win.innerHeight + 1 + (frame.bounds.height - 64 - dy) * large;
    for (const batch of [true, false]) {
      step(small, false);
      const away = draw(500, outside, batch, large, member);
      assert.ok(away.y > win.innerHeight);
      assert.ok(bar.hidden && bar.getAttribute('aria-hidden') === 'true', 'no close action after zoom and pan');
      assert.equal(step(large, batch).top, '');
      assert.equal(step(small, batch).top, '100%');
    }
    dock.hidden = true;
    store.unbindCardFromFrame(frame.frameId, 'peer', { cardRects: { [card.id]: world } });
    // The raised memo's relocated pill must not intercept its sibling's title.
    const sibling = el('article', { id: 'memo-below', class: 'egd-canvas-card egd-memo-card' });
    doc.body.appendChild(sibling);
    const focus = new Function('state', 'document', 'isCardFullscreen', 'syncViewportAgendaRail',
      `let cardZ = 10; ${extractDeclaration('setActiveEntity')} ${extractDeclaration('focusCanvasCard')} return focusCanvasCard;`)(
      {}, doc, () => false, () => {});
    sibling.contains = node => node === sibling;
    card.contains = node => node === card;
    sibling.getBoundingClientRect = () => assert.fail('sibling layout read');
    for (const key of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop']) {
      Object.defineProperty(sibling, key, { get() { assert.fail('sibling layout read: ' + key); } });
    }
    const near = { ...world, y: world.y + world.height + 24 };
    const moveSibling = b => Object.assign(sibling.style, { left: b.x + 'px', top: b.y + 'px',
      width: b.width + 'px', height: b.height + 'px' });
    moveSibling(near);
    store.bindCardToFrame(frame.frameId, sibling.id, { cardRect: near, cardRects: { [card.id]: world } });
    controller.syncAll();
    focus(sibling); focus(card);
    assert.ok(Number(card.style.zIndex) > Number(sibling.style.zIndex));
    const inspect = (z, batch, original = false) => {
      controller.syncZoomLod(z);
      const r = draw(500, 350 + frame.bounds.height * z, batch, z);
      const mult = cssScale(z).scale * z;
      const cx = r.x + z * (1 + (bar.style.left ? parseFloat(bar.style.left) : world.width / 2));
      const y = r.y + z * (1 + (bar.style.top === '100%' ? world.height : parseFloat(bar.style.top)));
      const x2 = r.x + (parseFloat(sibling.style.left) - world.x) * z;
      const y2 = r.y + (parseFloat(sibling.style.top) - world.y) * z;
      assert.ok(!bar.hidden && buttons.every((b, i) => b === bar.children[i]));
      assert.ok(y + 40 * mult <= 350 || y >= r.y + world.height * z);
      if (!original) {
        assert.ok(y + 40 * mult <= y2 + z || y >= y2 + 33 * z || cx + 120 * mult <= x2 + z
          || cx - 120 * mult >= x2 + (parseFloat(sibling.style.width) - 1) * z,
          `raised memo pill at ${y} covers sibling title at ${y2 + z}`);
      } else {
        assert.equal(bar.style.left || '', '');
        assert.equal(bar.style.top, '100%');
      }
      return [bar.style.left || '', bar.style.top];
    };
    const safe = inspect(zoom, false);
    // A group drag changes world coordinates even without an exact paint.
    const moved = { ...world, y: world.y + 80 }, movedPeer = { ...near, y: near.y + 80 };
    store.moveFrameWithCards(frame.frameId, 0, 80, { cardRects: { [card.id]: world, [sibling.id]: near } });
    moveSibling(movedPeer);
    draw(500, 350 + frame.bounds.height * zoom, true, zoom, moved);
    assert.deepEqual([bar.style.left || '', bar.style.top], safe, 'follow the moving frame, not its old screen position');
    store.moveFrameWithCards(frame.frameId, 0, -80, { cardRects: { [card.id]: moved, [sibling.id]: movedPeer } });
    moveSibling(near);
    assert.deepEqual(inspect(zoom, false), safe);
    assert.deepEqual(inspect(zoom, true), safe);
    moveSibling({ ...near, y: near.y + 72 }); // 96 world px is already safe
    inspect(zoom, true, true);
    moveSibling({ ...near, x: near.x - 310, width: 128 });
    inspect(zoom, true, true);
    moveSibling({ ...near, x: near.x - 310, width: 420 });
    inspect(zoom, true);
    moveSibling({ ...near, y: near.y + 54 });
    inspect(0.64, true, true);
    inspect(0.46, true);
    inspect(0.64, true, true);
    moveSibling(near);
    sibling.hidden = true; inspect(zoom, true, true);
    sibling.hidden = false; assert.deepEqual(inspect(zoom, true), safe);
    // Both bars can paint together (active + hover, or hover:none). Exercise
    // the same two projections before and after the camera batch commits.
    const second = { card: sibling, kind: 'memo', level: 'detail', bodyFontPx: 14 };
    entries.set(sibling, second);
    const together = (dy, batch, drop = true) => {
      const other = { ...world, y: world.y + dy };
      moveSibling(other);
      if (drop) store.recomputeFrameBounds(frame.frameId, { [card.id]: world, [sibling.id]: other });
      doc.timeline.currentTime++;
      const projectBoth = c => {
        const w = c === card ? world : other;
        return { world: w, x: 500 + (w.x - frame.bounds.x) * zoom, y: 350 + (w.y - frame.bounds.y) * zoom,
          width: w.width * zoom, height: w.height * zoom };
      };
      if (batch) plan(entries, new Map(), projectBoth, () => assert.fail('detail'), false, 240, 180, null)();
      else {
        const pending = new Map();
        for (const item of entries.values()) {
          item.rect = projectBoth(item.card);
          detail(doc, item, zoom, sync, pending);
        }
        for (const prepare of pending.values()) prepare()();
      }
      const boxes = [...entries.values()].map(item => {
        const b = item.zoomOutControls, r = projectBoth(item.card);
        assert.ok(!b.hidden && b.children.length === 3);
        const cx = r.x + (1 + (b.style.left ? parseFloat(b.style.left) : world.width / 2)) * zoom;
        const t = r.y + (1 + (b.style.top === '100%' ? world.height : parseFloat(b.style.top || '-40px'))) * zoom
          + (b.style.transformOrigin === 'center top' ? 0 : 38 * zoom * (1 - scale));
        return [cx - 97 * zoom * scale, t, cx + 97 * zoom * scale, t + 38 * zoom * scale];
      });
      const y = 350 + (store.getFrameForCard(card.id).bounds.y - frame.bounds.y) * zoom;
      const outside = ([l, t, r, b], [x, a, u, v]) => r <= x || l >= u || b <= a || t >= v;
      for (const box of boxes) {
        assert.ok(outside(box, [500 + 13 * zoom, y + 11 * zoom, 500 + 288 * zoom, y + 47 * zoom]), 'drop header');
        for (const c of entries.keys()) {
          const p = projectBoth(c);
          assert.ok(outside(box, [p.x, p.y, p.x + p.width, p.y + 33 * zoom]), 'memo title');
        }
      }
      assert.ok(outside(...boxes), `simultaneous controls overlap at ${dy - world.height}`);
      if (dy === 256 || dy === 328) assert.equal(bar.style.top, '100%');
      if (dy === 328) assert.equal(second.zoomOutControls.style.top || '', '');
      return boxes;
    };
    together(184, false);
    for (const dy of [256, 328, 256, 184, -184, 184, -184]) {
      focus(dy < 0 ? sibling : card);
      together(dy, true, false);
      const dropped = together(dy, true);
      assert.deepEqual(together(dy, false), dropped);
    }
    // A raised third memo can intercept all three actions even when its
    // title and the other bars are clear. Exercise the dock-edge fallback.
    const lower = el('article', { id: 'memo-last', class: 'egd-canvas-card egd-memo-card' });
    doc.body.appendChild(lower);
    lower.contains = node => node === lower;
    lower.getBoundingClientRect = () => assert.fail('body layout read');
    entries.set(lower, { card: lower, kind: 'memo', level: 'detail', bodyFontPx: 14 });
    const middleRect = { ...world, y: world.y + 256 };
    const last = { x: world.x - 40, y: world.y + 440, width: 320, height: 280 };
    const geometry = { [card.id]: world, [sibling.id]: middleRect, [lower.id]: last };
    moveSibling(middleRect);
    store.bindCardToFrame(frame.frameId, lower.id, { cardRect: last, cardRects: geometry });
    fixed.set(dock, { left: 640, top: 862, right: 800, bottom: 908, width: 160, height: 46 });
    dock.hidden = false;
    focus(sibling); focus(lower);
    assert.ok(Number(lower.style.zIndex) > Number(sibling.style.zIndex));
    const triple = (gap, batch, frameX = 400) => {
      last.y = middleRect.y + middleRect.height + gap;
      Object.assign(lower.style, { left: last.x + 'px', top: last.y + 'px', width: '320px', height: '280px' });
      const bounds = store.recomputeFrameBounds(frame.frameId, geometry).bounds;
      const project = c => {
        const w = geometry[c.id];
        return { world: w, x: frameX + (w.x - bounds.x) * zoom,
          y: (zoom === 0.52 ? 496 : 464) + (w.y - bounds.y) * zoom, width: w.width * zoom, height: w.height * zoom };
      };
      doc.timeline.currentTime++;
      if (batch) plan(entries, new Map(), project, () => assert.fail('detail'), false, 240, 180, null)();
      else {
        const pending = new Map();
        for (const item of entries.values()) {
          item.rect = project(item.card);
          detail(doc, item, zoom, sync, pending);
        }
        for (const prepare of pending.values()) prepare()();
      }
      const painted = [];
      for (const item of entries.values()) {
        const r = project(item.card), b = item.zoomOutControls;
        assert.ok(!b.hidden && b.children.length === 3 && b.getAttribute('aria-hidden') === 'false');
        const cx = r.x + zoom * (1 + (b.style.left ? parseFloat(b.style.left) : r.world.width / 2));
        const y = r.y + zoom * (1 + (b.style.top === '100%' ? r.world.height : parseFloat(b.style.top || '-40px')))
          + (b.style.transformOrigin === 'center top' ? 0 : 38 * zoom * (1 - scale));
        const box = [cx - 97 * zoom * scale, y, cx + 97 * zoom * scale, y + 38 * zoom * scale];
        const clear = ([l, t, right, end]) => box[2] <= l || box[0] >= right || box[3] <= t || y >= end;
        assert.ok(box[0] >= 0 && y >= 0 && box[2] <= win.innerWidth && box[3] <= win.innerHeight);
        assert.ok(painted.every(clear), 'co-visible actions overlap');
        for (const c of entries.keys()) if (c !== item.card) {
          const p = project(c);
          assert.ok(clear([p.x, p.y, p.x + p.width, p.y + p.height]), `${item.card.id} actions behind ${c.id} body`);
        }
        painted.push(box);
      }
      return painted;
    };
    fixed.set(indicator, { left: 15, top: 871, right: 172, bottom: 906, width: 157, height: 35 });
    indicator.hidden = false;
    const clearBody = triple(24, false);
    triple(96, true);
    assert.deepEqual(triple(24, true), clearBody);
    focus(sibling); focus(lower);
    assert.deepEqual(triple(24, false), clearBody);
    // A dock-adjacent slot can cross the body edge after rounding to 0.01 world px.
    triple(24, true, 172 + 4 + 217 * zoom * scale - 24 * zoom + 0.0001);
    indicator.hidden = true;
    dock.hidden = true;
    entries.delete(lower);
    store.unbindCardFromFrame(frame.frameId, lower.id, { cardRects: geometry });
    lower.remove();
    entries.delete(sibling);
    store.unbindCardFromFrame(frame.frameId, sibling.id, { cardRects: { [card.id]: world } });
    inspect(zoom, false, true);
    sibling.remove();
    // Previously hidden despite a clear slot between reserved bars and dock.
    const grid = (n, fx, fy, activeIndex) => {
      const width = win.innerWidth = n === 2 ? 640 : 1440;
      const height = win.innerHeight = n === 2 ? 480 : 920;
      const chrome = (id, left, top, right, bottom) => {
        const node = doc.getElementById(id);
        node.hidden = false;
        fixed.set(node, { left, top, right, bottom, width: right - left, height: bottom - top });
      };
      chrome('egd-desk-rail', 0, 0, width, 52);
      chrome('egd-preset-bag', 14, 79, 78, Math.min(495, height - 81));
      chrome('egd-dock', width / 2 - 304, height - 58, width / 2 + 304, height - 12);
      chrome('egd-zoom-indicator', 15, height - 49, 228, height - 14);
      const rects = { [card.id]: world };
      for (let i = 1; i < n * n; i++) {
        const c = el('article', { id: `grid-${i}`, class: 'egd-canvas-card egd-memo-card' });
        doc.body.appendChild(c);
        c.contains = node => node === c;
        c.getBoundingClientRect = () => assert.fail('grid member layout read');
        const w = rects[c.id] = { ...world, x: world.x + i % n * 264, y: world.y + Math.floor(i / n) * 184 };
        Object.assign(c.style, { left: w.x + 'px', top: w.y + 'px', width: '240px', height: '160px' });
        entries.set(c, { card: c, kind: 'memo', level: 'detail', bodyFontPx: 14 });
        store.bindCardToFrame(frame.frameId, c.id, { cardRect: w, cardRects: rects });
      }
      const bounds = store.recomputeFrameBounds(frame.frameId, rects).bounds;
      const target = [...entries.values()][activeIndex];
      const project = c => {
        const w = rects[c.id];
        return { world: w, x: fx + (w.x - bounds.x) * zoom, y: fy + (w.y - bounds.y) * zoom,
          width: w.width * zoom, height: w.height * zoom };
      };
      const paint = (batch, selected = target) => {
        doc.timeline.currentTime++;
        if (batch) plan(entries, new Map(), project, () => assert.fail('detail'), false, 240, 180, null)();
        else {
          const pending = new Map();
          for (const item of entries.values()) {
            item.rect = project(item.card);
            detail(doc, item, zoom, sync, pending);
          }
          for (const prepare of pending.values()) prepare()();
        }
        const painted = [];
        for (const item of entries.values()) {
          const pill = item.zoomOutControls, r = project(item.card);
          if (pill.hidden) continue;
          const cx = r.x + zoom * (1 + (pill.style.left ? parseFloat(pill.style.left) : world.width / 2));
          const y = r.y + zoom * (1 + (pill.style.top === '100%' ? world.height : parseFloat(pill.style.top || '-40px')))
            + (pill.style.transformOrigin === 'center top' ? 0 : 38 * zoom * (1 - scale));
          const box = [cx - 97 * zoom * scale, y, cx + 97 * zoom * scale, y + 38 * zoom * scale];
          const clear = ([l, t, right, end]) => box[2] <= l || box[0] >= right || box[3] <= t || y >= end;
          assert.ok(box[0] >= 0 && y >= 0 && box[2] <= width && box[3] <= height && painted.every(clear));
          for (const [node, rect] of fixed) if (!node.hidden) assert.ok(clear([rect.left, rect.top, rect.right, rect.bottom]));
          for (const c of entries.keys()) {
            const p = project(c);
            assert.ok(clear([p.x, p.y, p.x + p.width, p.y + p.height]));
          }
          painted.push(box);
        }
        if (n === 5 || zoom === 0.58) assert.equal(painted.length, n * n);
        const b = selected.zoomOutControls;
        assert.ok(!b.hidden && b.getAttribute('aria-hidden') === 'false', `${n}x${n}: active controls hidden with space`);
        return [b.style.left || '', b.style.top || ''];
      };
      focus(target.card);
      const start = paint(false), buttons = [...target.zoomOutControls.children];
      if (n === 2 && zoom === 0.52) {
        // One free slot for two missing bars: selection owns it.
        const other = [...entries.values()][3];
        focus(other.card);
        assert.deepEqual(paint(true, other), paint(false, other));
      }
      focus(card); paint(true); focus(target.card);
      assert.deepEqual(paint(true), start);
      assert.deepEqual(paint(false), start);
      assert.ok(buttons.length === 3 && buttons.every((b, i) => b === target.zoomOutControls.children[i]));
      focus(card);
      for (const c of entries.keys()) if (c !== card) {
        entries.delete(c);
        store.unbindCardFromFrame(frame.frameId, c.id, { cardRects: rects });
        c.remove();
      }
      for (const node of fixed.keys()) node.hidden = true;
      win.innerWidth = 1440; win.innerHeight = 920;
    };
    if (zoom === 0.52) grid(5, 371, 204, 23);
    if (zoom === 0.52) grid(2, 176, 128, 2);
    else grid(2, 160, 115, 3);
    controller.syncZoomLod(zoom);
    controller.togglePinOpen(frame.frameId, zoom === 0.52);
    draw(500, 500, false);
    // Same button signature, different projected occupancy and membership.
    check({ ...world, y: world.y + 128 }, zoom, false);
    check({ ...world, y: world.y + 54 }, 0.52, true);
    check({ ...world, y: world.y + 54 }, 0.58, false);
    check(world, zoom, true);
    const far = { ...world, x: world.x + 800 };
    store.bindCardToFrame(frame.frameId, 'peer', { cardRect: world, cardRects: { [card.id]: far } });
    check(far, zoom, false); // same top row, clear of the short header on the left
    // At the 2.2 scale cap, the 324px header edge can touch without crossing.
    const touchX = frame.bounds.x + 324 + 97 * ZoomOutControls.ZOOM_OUT_CONTROL_MAX_SCALE - world.width / 2;
    check({ ...world, x: touchX }, 0.4, false);
    check({ ...world, x: touchX - 0.01 }, 0.4, true);
    store.unbindCardFromFrame(frame.frameId, 'peer', { cardRects: { [card.id]: world } });
    store.moveFrameWithCards(frame.frameId, 80, 96);
    check({ ...world, x: world.x + 80, y: world.y + 96 }, zoom, true);
    store.moveFrameWithCards(frame.frameId, -80, -96);
    check(world, 0.65, false);
    assert.equal(bar.hidden, true);
    check(world, zoom, true);
    store.unbindCardFromFrame(frame.frameId, card.id);
    check(world, zoom, false);
    assert.equal(bar.hidden, false);
    store.bindCardToFrame(frame.frameId, card.id, { cardRect: world });
    check(world, zoom, true);
    sync(entry, zoom, { inView: false });
    assert.equal(bar.hidden, true);
    assert.equal(bar.style.top, '');
    check(world, zoom, true);
    entry.kind = 'file';
    card.className = 'egd-canvas-card egd-file-card';
    check(world, zoom, false);
    controller.destroy();
  });
}

test('4. Side-Dock vertical stack methods & Browser-First clean launch contracts wired cleanly', () => {
  assert.match(surfaceSource, /setLayoutMode:\s*\(mode, opts\)\s*=>\s*\{[^}]*deskSideDock\(\)\.setLayoutMode\?\.\(mode, opts\)/);
  assert.match(surfaceSource, /getLayoutMode:\s*\(\)\s*=>\s*sideDockInstance\?\.getLayoutMode\?\.\(\)\s*\|\|\s*'tabs'/);
  assert.match(surfaceSource, /toggleLayoutMode:\s*\(\)\s*=>\s*\{[^}]*deskSideDock\(\)\.toggleLayoutMode\?\.\(\)/);
  assert.match(surfaceSource, /FirstRun\.shouldLaunchIntoBrowserFocus\(/);
  assert.match(surfaceSource, /FirstRun\.buildBrowserFocusLaunchPlan\(/);
  assert.match(surfaceSource, /FirstRun\.buildFirstDeskRevealPlan\(/);
  // Pinned FirstRun adjacency contract
  assert.match(surfaceSource, /restoreSurfaceEntry\(lifecycle, deskSession, legacyStore\);\n      installFirstRunDeskEntry\(\);/);
});

test('5. Ontology-on-Canvas Entity Frames mounted underneath cards, promote event, drop bind, and frame drag', () => {
  const { doc, win, el, svgEl } = createFakeDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(canvasLayer);

  const cardA = doc.createElement('article');
  cardA.id = 'egd-browser-card-1';
  cardA.className = 'egd-canvas-card egd-browser-card egd-entity-selected';
  cardA.style.left = '100px';
  cardA.style.top = '100px';
  cardA.style.width = '400px';
  cardA.style.height = '300px';
  canvasLayer.appendChild(cardA);

  const cardB = doc.createElement('article');
  cardB.id = 'egd-memo-card-2';
  cardB.className = 'egd-canvas-card egd-memo-card';
  cardB.style.left = '800px';
  cardB.style.top = '600px';
  cardB.style.width = '240px';
  cardB.style.height = '180px';
  canvasLayer.appendChild(cardB);

  const state = { pan: { x: 0, y: 0 }, zoom: 1, setCanvasViewportTarget: () => {} };
  const prefs = new Map();
  const openedSubjects = [];

  const fnBody = `
    const ENTITY_FRAMES_PREF_KEY = 'egdesk.entityFrames.v1';
    let entityFramesRuntime = null;
    let preziConnectorsLayer = null;
    let preziArcPlayerInstance = null;
    const promotedEntityFrameDetails = new WeakSet();
    ${extractDeclaration('renderPreziHierarchyConnectors')}
    ${extractDeclaration('glideCameraWithPreziArc')}
    ${extractDeclaration('getEntityFrameSafeMinLeft')}
    ${extractDeclaration('promoteEntityFrameFromDetail')}
    ${extractDeclaration('installEntityFrames')}
    return { installEntityFrames, promoteEntityFrameFromDetail, renderPreziHierarchyConnectors };
  `;
  const { installEntityFrames, promoteEntityFrameFromDetail } = new Function(
    'window', 'document', 'el', 'svgEl', 'state', 'EntityFrames', 'PreziTour', 'CustomEvent',
    'safeViewportRect', 'prefersReducedMotion', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'markAgendaDirty', 'refreshDeskMinimap', 'spawnOntologyMapCard', 'readSurfacePref', 'writeSurfacePref',
    fnBody,
  )(
    win, doc, el, svgEl, state, EntityFrames, PreziTour,
    class FakeCustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    () => true,
    (node) => node ? ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 400,
      height: Number.parseFloat(node.style.height) || 300,
    }) : null,
    (node, geom) => {
      if (geom.x !== undefined) node.style.left = `${geom.x}px`;
      if (geom.y !== undefined) node.style.top = `${geom.y}px`;
    },
    () => {},
    () => {},
    (opts) => openedSubjects.push(opts),
    (k) => prefs.get(k) || null,
    (k, v) => prefs.set(k, v),
  );

  installEntityFrames(canvasLayer);

  // Layer mounted underneath cards
  assert.equal(canvasLayer.children[0].id, 'egd-entity-frames-layer');
  assert.equal(canvasLayer.children[1].id, 'egd-prezi-connectors-layer');

  // Promote via ENTITY_FRAME_EVENT_PROMOTE wraps selected cardA, and deduplicates same detail object
  const detail = { subjectId: 'proj-alpha', label: 'Project Alpha', factCount: 4, summary: 'Core launch notes' };
  promoteEntityFrameFromDetail(detail);
  win.dispatchEvent({ type: EntityFrames.ENTITY_FRAME_EVENT_PROMOTE, detail });
  assert.equal(state.entityFrames.listFrames().length, 1);
  const frame = state.entityFrames.getFrameBySubject('proj-alpha');
  assert.deepEqual(frame.cardIds, ['egd-browser-card-1']);
  const frameEl = doc.querySelector('.egd-entity-frame[data-entity-id="proj-alpha"]');
  assert.ok(frameEl);

  // Drop-bind cardB inside frame bounds
  const dropRes = state.entityFrames.bindCardByDrop('egd-memo-card-2', { x: 180, y: 150, width: 240, height: 180 });
  assert.equal(dropRes.action, 'bound');
  assert.deepEqual(state.entityFrames.getFrame(frame.frameId).cardIds, ['egd-browser-card-1', 'egd-memo-card-2']);

  // Drag frame header moves frame AND bound cards together
  const headerEl = frameEl.querySelector('.egd-entity-frame-header');
  const beforeX = Number.parseFloat(cardA.style.left);
  headerEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 200, bubbles: true });
  win.dispatchEvent({ type: 'pointermove', clientX: 250, clientY: 230 });
  win.dispatchEvent({ type: 'pointerup', clientX: 250, clientY: 230 });
  assert.equal(Number.parseFloat(cardA.style.left), beforeX + 50);

  // Collapse hides bound cards; expand reveals them
  state.entityFrames.toggleCollapse(frame.frameId, true);
  assert.equal(cardA.hidden, true);
  state.entityFrames.toggleCollapse(frame.frameId, false);
  assert.equal(cardA.hidden, false);
});

test('6. Opt-In Real-Time Agent Camera Follow & Prezi Zoom Arcs: silent in background, bubble toggle, immediate user yield', () => {
  const { doc, win, el, svgEl } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  const svgLayer = svgEl('svg', { id: 'egd-prezi-connectors-layer', class: 'egd-prezi-connector-svg' });
  layer.appendChild(svgLayer);
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  const browserCard = doc.createElement('article');
  browserCard.id = 'egd-browser-card-42';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.style.left = '900px';
  browserCard.style.top = '400px';
  browserCard.style.width = '800px';
  browserCard.style.height = '600px';
  layer.appendChild(browserCard);

  const cameraMoves = [];
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    setCanvasViewportTarget: (cam, opts) => {
      cameraMoves.push({ cam, opts });
      state.pan = { ...cam.pan };
      state.zoom = cam.zoom;
    },
  };

  const fnBody = `
    let preziConnectorsLayer = document.getElementById('egd-prezi-connectors-layer');
    let preziArcPlayerInstance = null;
    let agentCameraFollowInstance = null;
    ${extractDeclaration('renderPreziHierarchyConnectors')}
    ${extractDeclaration('glideCameraWithPreziArc')}
    ${extractDeclaration('syncWorkingBubbleFollowState')}
    ${extractDeclaration('toggleAgentCameraFollow')}
    ${extractDeclaration('routeBrowserAgentActionToFollow')}
    ${extractDeclaration('installAgentCameraFollow')}
    ${extractDeclaration('codexAgentWorkingRow')}
    return { installAgentCameraFollow, toggleAgentCameraFollow, codexAgentWorkingRow };
  `;

  const { installAgentCameraFollow, toggleAgentCameraFollow, codexAgentWorkingRow } = new Function(
    'window', 'document', 'el', 'svgEl', 'state', 'AgentCameraFollow', 'PreziTour', 'ChatState',
    'codexMessageAvatarFace', 'safeViewportRect', 'prefersReducedMotion', 'persistentEntityGeometry',
    fnBody,
  )(
    win, doc, el, svgEl, state, AgentCameraFollow, PreziTour,
    { displayRunKey: ({ runId }) => runId },
    () => ({ toneClass: '', text: 'C', photo: null }),
    () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    () => false,
    (node) => node ? ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 400,
      height: Number.parseFloat(node.style.height) || 300,
    }) : null,
  );

  installAgentCameraFollow(viewport);

  // 1) Strictly silent in background when NOT opted in
  win.dispatchEvent({
    type: 'egdesk:browser-agent-action',
    detail: { cardId: 'egd-browser-card-42', action: { type: 'snapshot' }, title: 'Docs page' },
  });
  assert.equal(state.agentCameraFollow.isFollowing(), false);
  assert.equal(cameraMoves.length, 0, 'background agent work never steals camera');
  assert.equal(browserCard.getAttribute('data-agent-follow-target'), null);

  // 2) Render working bubble with onFollow + activity button; click bubble opts in
  let activityOpened = 0;
  const row = codexAgentWorkingRow(
    { state: 'working', text: '웹 페이지 읽는 중' },
    {
      runId: 'run-77',
      name: 'Codex',
      onOpen: () => { activityOpened++; },
      onFollow: () => toggleAgentCameraFollow({ agentName: 'Codex', runId: 'run-77', label: '웹 페이지 읽는 중' }),
      following: false,
    },
  );
  doc.documentElement.appendChild(row);
  const bubble = row.querySelector('.egd-codex-working-bubble');
  const activityBtn = row.querySelector('[data-testid="chat-agent-working-activity"]');
  assert.ok(bubble && activityBtn);
  assert.equal(activityBtn.textContent, '활동 보기');

  // Activity button opens log without enabling follow
  activityBtn.dispatchEvent({ type: 'click' });
  assert.equal(activityOpened, 1);
  assert.equal(state.agentCameraFollow.isFollowing(), false);

  // Clicking bubble opts in AND catches up to latest background step
  bubble.dispatchEvent({ type: 'click' });
  assert.equal(state.agentCameraFollow.isFollowing(), true);
  assert.equal(bubble.dataset.agentFollowing, 'true');
  assert.equal(doc.getElementById('egd-agent-follow-pill').hidden, false);
  assert.equal(browserCard.getAttribute('data-agent-follow-target'), 'true');
  win.flushRaf(16);
  win.flushRaf(600);
  assert.ok(cameraMoves.length > 0, 'opt-in follow glides camera via Prezi arc');

  // Incoming scroll step updates pill + scroll attr
  win.dispatchEvent({
    type: 'egdesk:browser-agent-action',
    detail: { cardId: 'egd-browser-card-42', action: { type: 'scroll', deltaY: 320 }, title: '스크롤 확인' },
  });
  assert.equal(browserCard.getAttribute('data-agent-follow-scroll'), 'down');

  // 3) User wheel on viewport immediately yields camera & clears pill + highlight
  viewport.dispatchEvent({ type: 'wheel', deltaY: 80 });
  assert.equal(state.agentCameraFollow.isFollowing(), false);
  assert.equal(doc.getElementById('egd-agent-follow-pill').hidden, true);
  assert.equal(browserCard.getAttribute('data-agent-follow-target'), null);
  assert.equal(bubble.dataset.agentFollowing, 'false');

  // 4) Prezi SVG connector rendering
  const rendered = state.preziTour.renderConnectors([
    {
      parentRect: { x: 0, y: 0, width: 200, height: 100 },
      childRect: { x: 400, y: 200, width: 300, height: 200 },
      active: true,
    },
  ]);
  assert.equal(rendered, 1);
  assert.equal(svgLayer.querySelectorAll('.egd-prezi-connector-path[data-active="true"]').length, 1);

  // 5) Legacy codexAgentWorkingRow (without onFollow) keeps exact legacy click-to-open behavior
  let legacyOpened = 0;
  const legacyRow = codexAgentWorkingRow(
    { state: 'working', text: 'Agent 작업 중' },
    { runId: 'run-legacy', name: 'Codex', onOpen: () => { legacyOpened++; } },
  );
  assert.equal(legacyRow.querySelector('[data-testid="chat-agent-working-activity"]'), null);
  legacyRow.querySelector('[data-testid="chat-agent-working-open"]').dispatchEvent({ type: 'click' });
  assert.equal(legacyOpened, 1);
});

test('Round 2 polish: real human attachment chip titles & single + attach trigger in active/p7 chat composer', async () => {
  const ChatComposer = await import('../overlay/resources/EGDeskChatComposer.sys.mjs');
  const InputContext = await import('../overlay/resources/EGDeskInputContext.sys.mjs');
  const CFC = await import('../overlay/resources/EGDeskChatFirstComposer.sys.mjs');

  const extractFn = extractDeclaration;

  // 1) chatInputSourceForView resolves real Browser page title / hostname instead of generic '브라우저'
  const { doc, el } = createFakeDom();
  const browserA = el('div', { id: 'egd-browser-r2-a', class: 'egd-canvas-card egd-browser-card' });
  browserA.appendChild(el('span', { class: 'egd-card-page-title' }, 'The Internet'));
  doc.documentElement.appendChild(browserA);

  const browserB = el('div', { id: 'egd-browser-r2-b', class: 'egd-canvas-card egd-browser-card' });
  browserB.appendChild(el('span', { class: 'egd-card-page-title' }, '브라우저'));
  doc.documentElement.appendChild(browserB);

  const state = {
    boards: { projections: {} },
    sourceRefs: { defaultProfileId: 'p1' },
    codex: { engines: [] },
  };
  const chatInputSourceForView = new Function(
    'state', 'chatBindingNonce', 'cardLabelForViewportRail', 'browserCardState', 'servicesRef', 'Ci',
    `${extractFn('chatInputSourceForView')}\nreturn chatInputSourceForView;`,
  )(
    state,
    () => 'r2-1',
    () => '브라우저',
    (view) => (view.id === 'egd-browser-r2-a'
      ? { uri: 'https://the-internet.herokuapp.com/', title: 'The Internet' }
      : { uri: 'https://www.docs.github.com/en/get-started', title: '' }),
    () => ({}),
    {},
  );

  const srcA = chatInputSourceForView(browserA);
  const srcB = chatInputSourceForView(browserB);
  assert.equal(srcA.label, 'The Internet');
  assert.equal(srcB.label, 'docs.github.com');

  // 2) buildChatInputTray upgrades legacy generic '브라우저' sources via live DOM card + URI fallback
  const buildChatInputTray = new Function(
    'el', 'document', 'ChatComposer', 'InputContext', 'buildChatRequestProjectControl',
    'chatSourceChangeIndex', 'openChatInputPanel', 'boardNotice', 'buildChatSendScope',
    `${extractFn('buildChatInputTray')}\nreturn buildChatInputTray;`,
  )(
    el,
    doc,
    ChatComposer,
    InputContext,
    () => el('div', { class: 'egd-chat-input-chip' }, '실행 프로젝트'),
    () => null,
    () => {},
    () => {},
    () => null,
  );
  const tray = buildChatInputTray({
    id: 'thread-r2',
    inputSources: [
      { id: 'in-1', kind: 'browser', label: '브라우저', sourceRef: { viewId: 'egd-browser-r2-a', uri: 'https://the-internet.herokuapp.com/' } },
      { id: 'in-2', kind: 'browser', label: '브라우저', sourceRef: { viewId: 'egd-browser-r2-b', uri: 'https://www.docs.github.com/en/get-started' } },
      { id: 'in-3', kind: 'file', label: 'app.js · 작업사본', sourceRef: { fileId: 'f1', draftId: 'd1' } },
    ],
    briefingInputs: [],
  }, {});
  const chips = tray.querySelectorAll('[data-testid="chat-attachment-inspect"]');
  assert.deepEqual(chips.map(c => c.textContent), ['The Internet', 'docs.github.com', 'app.js']);
  assert.equal(chips[0].getAttribute('title'), 'The Internet · https://the-internet.herokuapp.com/ · 미전송');
  assert.equal(chips[0].getAttribute('aria-label'), '첨부 내용 확인: The Internet');
  assert.equal(chips[2].getAttribute('title'), 'app.js · 파일 카드 · 현재 작업사본 · 미전송');

  // 3) chatFirstComposerEnhance hides redundant second '+' (.egd-cfc-toggle) in active/p7 modes
  const begin = surfaceSource.indexOf('  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-BEGIN');
  const end = surfaceSource.indexOf('  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-END');
  assert.ok(begin > 0 && end > begin);
  const cfcApi = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch',
    'ChatState', 'ChatStatusView', 'codexRuns', 'chatRequestProjectSelection',
    'chatRoomProjectState', 'openChatInputPanel', 'openChatRequestProjectPanel', 'TAG', 'console',
    `${surfaceSource.slice(begin, end)}\nreturn { bridgeChatFirstComposerField, chatFirstComposerEnhance };`,
  )(
    { importESModule: () => CFC },
    { codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } },
    doc,
    { addEventListener() {}, removeEventListener() {} },
    el,
    { isOn: () => true },
    { chatThreadReadiness: () => ({ ready: true, engineId: 'codex' }) },
    { waitingAskCount: () => 0 },
    () => [],
    () => ({ target: null, invalid: false }),
    () => ({ status: 'ready', value: { status: 'none' } }),
    () => {},
    () => {},
    '[test]',
    console,
  );
  cfcApi.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });

  const input = el('textarea', { class: 'egd-codex-input' });
  const inputRow = el('div', { class: 'egd-codex-input-row' }, tray, input);
  const footer = el('div', { class: 'egd-codex-footer' }, inputRow);
  doc.documentElement.appendChild(footer);

  // Idle (collapsed): toggle visible as the single '+' trigger
  cfcApi.chatFirstComposerEnhance({ footer, thread: { id: 'thread-r2', inputSources: [], briefingInputs: [] }, codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } });
  const toggleBtn = inputRow.querySelector('[data-testid="chat-composer-controls-toggle"]');
  assert.equal(toggleBtn.hidden, false);
  assert.equal(toggleBtn.dataset.redundant, 'false');
  assert.equal(inputRow.dataset.egdComposerToggleHidden, 'false');

  // Active attachments: tray's '+ 첨부' is open and redundant '+' toggle is hidden
  cfcApi.chatFirstComposerEnhance({ footer, thread: { id: 'thread-r2', inputSources: [srcA], briefingInputs: [] }, codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } });
  assert.equal(inputRow.dataset.egdComposerMode, 'active');
  assert.equal(toggleBtn.hidden, true);
  assert.equal(toggleBtn.dataset.redundant, 'true');
  assert.equal(toggleBtn.style.display, 'none');
  assert.equal(inputRow.dataset.egdComposerToggleHidden, 'true');
  assert.ok(tray.querySelector('[data-testid="chat-attach-open"]'), 'single + attach trigger remains available');
});
