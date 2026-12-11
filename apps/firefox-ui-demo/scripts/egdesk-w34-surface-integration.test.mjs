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
