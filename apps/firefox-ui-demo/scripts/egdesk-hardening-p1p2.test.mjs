import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  createSpatialBriefController,
  projectBriefToSpatialPlan,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import {
  createEntityFrameController,
  createEntityFrameStore,
  ENTITY_FRAME_EVENT_PROMOTE,
  ENTITY_FRAME_EVENT_SYNC,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  createPreziArcPlayer,
  planPreziCameraArc,
} from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import { createSideDock } from '../overlay/resources/EGDeskSideDock.sys.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const HTML_NS = 'http://www.w3.org/1999/xhtml';

function extractFunctionSource(src, fnName) {
  const marker = `function ${fnName}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `Could not find ${marker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTpl = false;
  let escaped = false;
  let bodyStarted = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && (inSingle || inDouble || inTpl)) { escaped = true; continue; }
    if (!inDouble && !inTpl && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && !inTpl && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`') { inTpl = !inTpl; continue; }
    if (inSingle || inDouble || inTpl) continue;
    if (ch === '{') { depth++; bodyStarted = true; }
    else if (ch === '}') {
      depth--;
      if (bodyStarted && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unterminated function ${fnName}`);
}

function createListenerRegistry() {
  const map = new Map();
  const keyFor = (type, capture) => `${type}::${capture ? '1' : '0'}`;
  const addEventListener = (type, fn, opts) => {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const once = typeof opts === 'object' && Boolean(opts?.once);
    const key = keyFor(type, capture);
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    if (!list.some(item => item.fn === fn)) list.push({ fn, once, capture });
  };
  const removeEventListener = (type, fn, opts) => {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const key = keyFor(type, capture);
    const list = map.get(key);
    if (!list) return;
    map.set(key, list.filter(item => item.fn !== fn));
  };
  const dispatch = (type, event = {}) => {
    const ev = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...event,
    };
    for (const cap of [true, false]) {
      const key = keyFor(type, cap);
      const list = [...(map.get(key) || [])];
      for (const entry of list) {
        if (entry.once) removeEventListener(type, entry.fn, cap);
        entry.fn(ev);
      }
    }
    return ev;
  };
  const count = (type = null) => {
    if (type !== null) {
      return (map.get(keyFor(type, true))?.length || 0) + (map.get(keyFor(type, false))?.length || 0);
    }
    let total = 0;
    for (const list of map.values()) total += list.length;
    return total;
  };
  return { addEventListener, removeEventListener, dispatch, count };
}

function createFakeDom() {
  const byId = new Map();
  const winReg = createListenerRegistry();
  const docReg = createListenerRegistry();

  const matchSimple = (el, sel) => {
    const s = sel.trim();
    if (!s) return false;
    if (s.startsWith('.')) return el.classList.contains(s.slice(1));
    if (s.startsWith('#')) return el.id === s.slice(1);
    const attrEq = s.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];
    const attrHas = s.match(/^\[([^\]]+)\]$/);
    if (attrHas) return el.hasAttribute(attrHas[1]);
    return el.tagName === s.toLowerCase();
  };
  const matchesSelector = (el, selector) => {
    return String(selector || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .some(part => matchSimple(el, part));
  };

  class FakeEl {
    constructor(tagName, ns = HTML_NS) {
      this.tagName = String(tagName || 'div').toLowerCase();
      this.namespaceURI = ns;
      this.parentNode = null;
      this.children = [];
      this.childNodes = this.children;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      };
      this.hidden = false;
      this.disabled = false;
      this._text = '';
      this._id = '';
      this._reg = createListenerRegistry();
      this.clientHeight = 600;
      this.clientWidth = 1000;
      this.focusCalls = [];
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) if (n) set.add(n);
          this.className = [...set].join(' ');
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this.className = [...set].join(' ');
        },
        contains: (name) => this.className.split(/\s+/).includes(name),
        toggle: (name, force) => {
          const next = force === undefined ? !this.classList.contains(name) : Boolean(force);
          if (next) this.classList.add(name);
          else this.classList.remove(name);
          return next;
        },
      };
    }

    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) {
        this.attrs.set('id', this._id);
        byId.set(this._id, this);
      }
    }

    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v || '')); }

    get isConnected() {
      let cur = this;
      while (cur.parentNode) cur = cur.parentNode;
      return cur._isRoot === true;
    }

    get textContent() {
      if (!this.children.length) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
    }

    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attrs.set(key, val);
      if (key === 'id') this.id = val;
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) {
      if (k === 'class') return this.className || null;
      if (k === 'id') return this._id || null;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (this.dataset[camel] !== undefined) return String(this.dataset[camel]);
      }
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.getAttribute(k) !== null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }

    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    prepend(child) {
      if (!child) return;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.unshift(child);
    }
    after(sibling) {
      if (!sibling || !this.parentNode) return;
      if (sibling.parentNode && typeof sibling.parentNode.removeChild === 'function') {
        sibling.parentNode.removeChild(sibling);
      }
      const idx = this.parentNode.children.indexOf(this);
      sibling.parentNode = this.parentNode;
      if (idx === -1) this.parentNode.children.push(sibling);
      else this.parentNode.children.splice(idx + 1, 0, sibling);
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      const idx = this.children.indexOf(ref);
      child.parentNode = this;
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      for (const n of nodes) {
        if (n && typeof n === 'object') this.appendChild(n);
      }
    }

    addEventListener(type, fn, opts) { this._reg.addEventListener(type, fn, opts); }
    removeEventListener(type, fn, opts) { this._reg.removeEventListener(type, fn, opts); }
    dispatchEvent(ev) {
      const type = typeof ev === 'string' ? ev : ev.type;
      const payload = typeof ev === 'string' ? { target: this } : { target: this, ...ev };
      return this._reg.dispatch(type, payload);
    }
    listenerCount(type = null) { return this._reg.count(type); }

    focus(opts) {
      this.focusCalls.push(opts || {});
      document.activeElement = this;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    }
    matches(sel) { return matchesSelector(this, sel); }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const root = new FakeEl('html');
  root._isRoot = true;
  const body = new FakeEl('body');
  root.appendChild(body);

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener: winReg.addEventListener,
    removeEventListener: winReg.removeEventListener,
    dispatchEvent: (ev) => winReg.dispatch(typeof ev === 'string' ? ev : ev.type, typeof ev === 'string' ? {} : ev),
    listenerCount: winReg.count,
  };

  const document = {
    documentElement: root,
    body,
    activeElement: body,
    defaultView: win,
    createElement: (tag) => new FakeEl(tag, HTML_NS),
    createElementNS: (ns, tag) => new FakeEl(tag, ns),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt ?? ''), parentNode: null }),
    getElementById: (id) => byId.get(String(id)) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: docReg.addEventListener,
    removeEventListener: docReg.removeEventListener,
    dispatchEvent: (ev) => docReg.dispatch(typeof ev === 'string' ? ev : ev.type, typeof ev === 'string' ? {} : ev),
    listenerCount: docReg.count,
  };

  return { document, window: win, FakeEl };
}

// =========================================================================
// P1 #1: Spatial Brief node drag blur & overlapping pointerdown leak
// =========================================================================
test('P1 #1: Spatial Brief node drag cleans up on window blur and overlapping pointerdown without stacking listeners', () => {
  const { document, window } = createFakeDom();
  const worldLayer = document.createElement('div');
  document.body.appendChild(worldLayer);

  const ctrl = createSpatialBriefController({
    doc: document,
    worldLayer,
    edgeLayer: worldLayer,
  });

  ctrl.expand({
    id: 'brief_drag_1',
    title: 'Drag Test',
    blocks: [
      { id: 'b1', type: 'hero', headline: 'Hero Node', lead: 'Lead copy' },
      { id: 'b2', type: 'callout', title: 'Second', body: 'Body text' },
    ],
  }, { originX: 100, originY: 100 });

  const nodeEl = worldLayer.querySelector('.egd-brief-spatial-node');
  assert.ok(nodeEl);
  const startLeft = parseInt(nodeEl.style.left, 10);

  // Start drag and move
  nodeEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 200, target: nodeEl });
  assert.equal(document.listenerCount('pointermove'), 1);
  assert.equal(window.listenerCount('blur'), 1);

  document.dispatchEvent({ type: 'pointermove', clientX: 260, clientY: 240 });
  assert.equal(nodeEl.dataset.dragging, 'true');
  assert.equal(parseInt(nodeEl.style.left, 10), startLeft + 60);

  // Blur mid-drag must clean up dragging state and all doc/window listeners
  window.dispatchEvent({ type: 'blur' });
  assert.equal(nodeEl.dataset.dragging, undefined);
  assert.equal(document.listenerCount('pointermove'), 0);
  assert.equal(document.listenerCount('pointerup'), 0);
  assert.equal(document.listenerCount('pointercancel'), 0);
  assert.equal(window.listenerCount('blur'), 0);

  // Moving after blur must NOT move the node
  const posAfterBlur = parseInt(nodeEl.style.left, 10);
  document.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 400 });
  assert.equal(parseInt(nodeEl.style.left, 10), posAfterBlur);

  // Overlapping pointerdown without pointerup must clean up prior drag instead of stacking listeners
  nodeEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, target: nodeEl });
  document.dispatchEvent({ type: 'pointermove', clientX: 120, clientY: 100 });
  assert.equal(document.listenerCount('pointermove'), 1);
  assert.equal(window.listenerCount('blur'), 1);

  nodeEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 300, clientY: 300, target: nodeEl });
  assert.equal(document.listenerCount('pointermove'), 1, 'prior pointermove listener must be removed');
  assert.equal(document.listenerCount('pointerup'), 1, 'prior pointerup listener must be removed');
  assert.equal(window.listenerCount('blur'), 1, 'prior blur listener must be removed');

  document.dispatchEvent({ type: 'pointerup' });
  assert.equal(document.listenerCount('pointermove'), 0);
  assert.equal(window.listenerCount('blur'), 0);
});

// =========================================================================
// P1 #2: Entity Frame drag sticks frame + bound cards on window blur
// =========================================================================
test('P1 #2: Entity Frame drag stops cleanly on window blur and destroy() removes blur listener', () => {
  const { document, window } = createFakeDom();
  const canvasLayer = document.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  document.body.appendChild(canvasLayer);

  const boundCard = document.createElement('div');
  boundCard.id = 'card-bound-1';
  boundCard.className = 'egd-canvas-card';
  boundCard.style.left = '240px';
  boundCard.style.top = '260px';
  boundCard.style.width = '300px';
  boundCard.style.height = '200px';
  canvasLayer.appendChild(boundCard);

  const installFnSrc = extractFunctionSource(surfaceJs, 'installEntityFrames');
  const cardGeom = new Map([['card-bound-1', { x: 240, y: 260, width: 300, height: 200 }]]);
  let persistCalls = 0;

  const ctx = {
    document,
    window,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    EntityFrames: {
      createEntityFrameStore,
      createEntityFrameController,
      ENTITY_FRAME_EVENT_PROMOTE,
      ENTITY_FRAME_EVENT_SYNC,
    },
    ENTITY_FRAMES_PREF_KEY: 'egdesk.entityFrames',
    entityFramesRuntime: null,
    state: { zoom: 1, refreshSemanticProjections() {} },
    el: (tag, attrs = {}) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'id') node.id = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      return node;
    },
    svgEl: (tag, attrs = {}) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'id') node.id = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      return node;
    },
    preziConnectorsLayer: null,
    persistentEntityGeometry: (card) => ({ ...(cardGeom.get(card.id) || { x: 0, y: 0, width: 200, height: 150 }) }),
    applyPersistentEntityGeometry: (card, pos) => {
      const prev = cardGeom.get(card.id) || { x: 0, y: 0, width: 200, height: 150 };
      const next = { ...prev, x: pos.x, y: pos.y };
      cardGeom.set(card.id, next);
      card.style.left = `${next.x}px`;
      card.style.top = `${next.y}px`;
    },
    markAgendaDirty: () => {},
    writeSurfacePref: () => { persistCalls++; },
    refreshDeskMinimap: () => {},
    scheduleSpatialBriefCardEdgesRefresh: () => {},
    inspectOntologySubjectFromEntityFrame: () => {},
    promoteEntityFrameFromDetail: () => {},
    readSurfacePref: () => null,
  };

  const runtime = runInNewContext(`(${installFnSrc})(canvasLayer)`, { ...ctx, canvasLayer });
  assert.ok(runtime);
  assert.equal(window.listenerCount('blur'), 1, 'window blur listener must be registered');

  const promoted = runtime.store.promoteSubjectToFrame({
    subjectId: 'subj-1',
    label: 'Server',
    cardIds: ['card-bound-1'],
    bounds: { x: 200, y: 200, width: 420, height: 320 },
  });
  const frame = promoted.frame || promoted;
  runtime.controller.syncAll();

  const header = runtime.layer.querySelector('.egd-entity-frame-header');
  assert.ok(header);

  // Begin dragging the Entity Frame
  const initialFrameX = runtime.store.getFrame(frame.frameId).bounds.x;
  const initialCardX = cardGeom.get('card-bound-1').x;
  runtime.layer.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 250, clientY: 215, target: header });
  window.dispatchEvent({ type: 'pointermove', clientX: 350, clientY: 265 });
  const movedFrame = runtime.store.getFrame(frame.frameId);
  const cardAfterDrag = cardGeom.get('card-bound-1');
  assert.equal(movedFrame.bounds.x, initialFrameX + 100);
  assert.equal(cardAfterDrag.x, initialCardX + 100);

  // Window blur mid-drag must end drag session so subsequent pointermove does NOT move frame or bound card
  const persistBeforeBlur = persistCalls;
  window.dispatchEvent({ type: 'blur' });
  assert.ok(persistCalls > persistBeforeBlur, 'blur must finalize & persist drag');

  window.dispatchEvent({ type: 'pointermove', clientX: 600, clientY: 600 });
  assert.equal(runtime.store.getFrame(frame.frameId).bounds.x, initialFrameX + 100, 'frame must not stick after blur');
  assert.equal(cardGeom.get('card-bound-1').x, initialCardX + 100, 'bound card must not stick after blur');

  // destroy() must remove window blur and pointer listeners
  runtime.destroy();
  assert.equal(window.listenerCount('blur'), 0, 'destroy() must remove blur listener');
  assert.equal(window.listenerCount('pointermove'), 0);
  assert.equal(window.listenerCount('pointerup'), 0);
  assert.equal(window.listenerCount('pointercancel'), 0);
});

// =========================================================================
// P1 #3: Side-Dock vertical splitter & horizontal stack resizer blur cleanup
// =========================================================================
test('P1 #3: Side-Dock vertical splitter and horizontal stack resizer clean up capture listeners on blur and dispose()', () => {
  const { document, window } = createFakeDom();
  const makeEl = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = v;
      else if (k === 'id') node.id = v;
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v);
      }
    }
    for (const ch of children.flat()) {
      if (ch === null || ch === undefined || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') node.textContent = (node.textContent || '') + String(ch);
      else node.appendChild(ch);
    }
    return node;
  };
  const dock = createSideDock({
    document,
    window,
    el: makeEl,
    readPref: () => null,
    writePref: () => {},
  });

  const pane1 = document.createElement('div');
  const pane2 = document.createElement('div');
  dock.mountCustomTab({ id: 'tab-a', kind: 'chat', label: 'Chat', node: pane1 });
  dock.mountCustomTab({ id: 'tab-b', kind: 'brief', label: 'Brief', node: pane2 });
  dock.setLayoutMode('stack');

  const panel = dock.getElement();
  const splitter = panel.querySelector('[data-testid="side-dock-splitter"]');
  assert.ok(splitter);

  // 1) Vertical splitter drag + blur
  const widthBefore = dock.getWidth();
  splitter.dispatchEvent({ type: 'mousedown', button: 0, clientX: 900 });
  assert.equal(panel.classList.contains('egd-side-dock-resizing'), true);
  assert.equal(splitter.dataset.resizing, 'true');
  assert.equal(window.listenerCount('mousemove'), 1);
  assert.equal(window.listenerCount('mouseup'), 1);
  assert.equal(window.listenerCount('blur'), 1);

  window.dispatchEvent({ type: 'mousemove', clientX: 840 });
  const widthDragged = dock.getWidth();
  assert.notEqual(widthDragged, widthBefore);

  window.dispatchEvent({ type: 'blur' });
  assert.equal(panel.classList.contains('egd-side-dock-resizing'), false);
  assert.equal(splitter.dataset.resizing, undefined);
  assert.equal(window.listenerCount('mousemove'), 0);
  assert.equal(window.listenerCount('mouseup'), 0);
  assert.equal(window.listenerCount('blur'), 0);

  window.dispatchEvent({ type: 'mousemove', clientX: 600 });
  assert.equal(dock.getWidth(), widthDragged, 'splitter must not resize after blur');

  // 2) Horizontal stack resizer drag + blur
  const stackResizer = panel.querySelector('[data-testid="side-dock-stack-resizer"]');
  assert.ok(stackResizer);
  const weightsBefore = dock.getStackWeights();
  stackResizer.dispatchEvent({ type: 'mousedown', button: 0, clientY: 300 });
  assert.equal(panel.classList.contains('egd-side-dock-stack-resizing'), true);
  assert.equal(stackResizer.dataset.resizing, 'true');
  assert.equal(window.listenerCount('mousemove'), 1);
  assert.equal(window.listenerCount('mouseup'), 1);
  assert.equal(window.listenerCount('blur'), 1);

  window.dispatchEvent({ type: 'mousemove', clientY: 390 });
  const weightsDragged = dock.getStackWeights();
  assert.notEqual(weightsDragged['tab-a'], weightsBefore['tab-a']);

  window.dispatchEvent({ type: 'blur' });
  assert.equal(panel.classList.contains('egd-side-dock-stack-resizing'), false);
  assert.equal(stackResizer.dataset.resizing, undefined);
  assert.equal(window.listenerCount('mousemove'), 0);
  assert.equal(window.listenerCount('mouseup'), 0);
  assert.equal(window.listenerCount('blur'), 0);

  window.dispatchEvent({ type: 'mousemove', clientY: 120 });
  assert.deepEqual(dock.getStackWeights(), weightsDragged, 'stack resizer must not resize after blur');

  // 3) dispose() mid-drag also removes blur listeners cleanly
  splitter.dispatchEvent({ type: 'mousedown', button: 0, clientX: 900 });
  assert.equal(window.listenerCount('blur'), 1);
  dock.dispose();
  assert.equal(window.listenerCount('blur'), 0);
  assert.equal(window.listenerCount('mousemove'), 0);
});

// =========================================================================
// P1 #4: Visual Brief open-file passes { path, line } & falls back on async failure
// =========================================================================
test('P1 #4: Visual Brief onOpenFile passes { path, line } to async openBoardProjectFileAt and falls back cleanly on unavailable/reject', async () => {
  const start = surfaceJs.indexOf('onOpenFile: (filePath, opts = {}) => {');
  assert.notEqual(start, -1, 'onOpenFile handler must exist in eg-desk-surface.uc.js');
  // Extract the exact method body via brace balancing starting at the arrow body '{'
  const arrowIdx = surfaceJs.indexOf('=> {', start);
  assert.notEqual(arrowIdx, -1);
  let depth = 0;
  let end = -1;
  for (let i = arrowIdx + 3; i < surfaceJs.length; i++) {
    if (surfaceJs[i] === '{') depth++;
    else if (surfaceJs[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  const objSrc = `({ ${surfaceJs.slice(start, end)} })`;

  const openCalls = [];
  const spawnCalls = [];
  const notices = [];
  let nextResult = async () => ({ status: 'opened', cardId: 'file-1' });

  const env = runInNewContext(objSrc, {
    state: { cardFullscreen: null },
    exitCardFullscreen: () => {},
    openBoardProjectFileAt: (loc) => {
      openCalls.push(loc);
      return nextResult(loc);
    },
    spawnFileCard: (arg) => { spawnCalls.push(arg); },
    boardNotice: (msg) => { notices.push(msg); },
  });

  // Case A: async { status: 'opened' } -> passes { path, line: 42 }, NO fallback
  assert.equal(env.onOpenFile('src/main.js', { line: 42 }), true);
  await new Promise(r => setImmediate(r));
  assert.deepEqual({ ...openCalls[0] }, { path: 'src/main.js', line: 42 });
  assert.equal(spawnCalls.length, 0);
  assert.equal(notices.length, 0);

  // Case B: async { status: 'unavailable' } without line -> passes { path } alone (nobody asked for a line), triggers spawnFileCard fallback
  nextResult = async () => ({ status: 'unavailable' });
  assert.equal(env.onOpenFile('src/missing.js', {}), true);
  await new Promise(r => setImmediate(r));
  assert.deepEqual({ ...openCalls[1] }, { path: 'src/missing.js' });
  assert.deepEqual(spawnCalls.map(c => ({ ...c })), [{ path: 'src/missing.js' }]);

  // Case C: rejected Promise -> caught cleanly (no unhandledRejection), triggers fallback
  nextResult = () => Promise.reject(new Error('bridge offline'));
  assert.equal(env.onOpenFile('src/offline.js', { line: 9 }), true);
  await new Promise(r => setImmediate(r));
  assert.deepEqual({ ...openCalls[2] }, { path: 'src/offline.js', line: 9 });
  assert.deepEqual({ ...spawnCalls[1] }, { path: 'src/offline.js' });

  // Case D: spawnFileCard unavailable + not-found -> falls back to boardNotice
  const envNoSpawn = runInNewContext(objSrc, {
    state: { cardFullscreen: null },
    exitCardFullscreen: () => {},
    openBoardProjectFileAt: async () => ({ status: 'not-found' }),
    boardNotice: (msg) => { notices.push(msg); },
  });
  assert.equal(envNoSpawn.onOpenFile('README.md'), true);
  await new Promise(r => setImmediate(r));
  assert.equal(notices.length, 1);
  assert.ok(notices[0].includes('README.md'));
});

// =========================================================================
// P1 #5: Wave 3 & 4 unload teardown & installAgentCameraFollow named listeners
// =========================================================================
test('P1 #5: installAgentCameraFollow detaches named window listeners on destroy() and unload tears down all Wave 3 & 4 runtimes', () => {
  const { document, window } = createFakeDom();
  const canvasViewport = document.createElement('div');
  document.body.appendChild(canvasViewport);

  const installFollowSrc = extractFunctionSource(surfaceJs, 'installAgentCameraFollow');
  const teardownSrc = extractFunctionSource(surfaceJs, 'teardownWave34Runtimes');

  const log = [];
  let innerDestroyed = false;
  const cancelledRafs = [];
  window.cancelAnimationFrame = (id) => { cancelledRafs.push(id); };

  const sandbox = {
    document,
    window,
    PreziTour: null,
    AgentCameraFollow: {
      createAgentCameraFollowController: () => ({
        attachInputListeners: () => true,
        isFollowing: () => false,
        onUserInput: () => false,
        startFollowing: () => true,
        stopFollowing: () => true,
        toggleFollowing: () => false,
        onAgentStep: () => null,
        getState: () => ({}),
        getHistory: () => [],
        pillElement: null,
        destroy: () => { innerDestroyed = true; log.push('agentFollow.innerDestroy'); },
      }),
    },
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    safeViewportRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
    prefersReducedMotion: () => false,
    persistentEntityGeometry: () => null,
    ensurePreziArcPlayer: () => null,
    preziArcPlayerInstance: { cancel: () => log.push('prezi.cancel') },
    spatialBriefControllerInstance: { clear: () => log.push('spatialBrief.clear') },
    entityFramesRuntime: { destroy: () => log.push('entityFrames.destroy') },
    cardDragSnapRuntime: { destroy: () => log.push('cardDragSnap.destroy') },
    agentCameraFollowInstance: null,
    spatialCardEdgeRefreshRaf: 77,
    wave34UnloadBound: true,
    syncWorkingBubbleFollowState: () => {},
    toggleAgentCameraFollow: () => false,
    routeBrowserAgentActionToFollow: () => null,
  };

  runInNewContext(`
    ${installFollowSrc}
    ${teardownSrc}
    installAgentCameraFollow(canvasViewport);
    window.addEventListener('unload', teardownWave34Runtimes, { once: true });
  `, { ...sandbox, canvasViewport });

  assert.equal(window.listenerCount('keydown'), 1, 'keydown listener attached');
  assert.equal(window.listenerCount('egdesk:browser-agent-action'), 1, 'browser-agent-action listener attached');
  assert.equal(window.listenerCount('unload'), 1, 'unload teardown listener attached');

  // Fire unload -> must detach both listeners and tear down every Wave 3/4 runtime + cancel rAF
  window.dispatchEvent({ type: 'unload' });
  assert.equal(innerDestroyed, true);
  assert.equal(window.listenerCount('keydown'), 0, 'keydown listener must be detached on destroy/unload');
  assert.equal(window.listenerCount('egdesk:browser-agent-action'), 0, 'browser-agent-action listener must be detached');
  assert.deepEqual(cancelledRafs, [77]);
  assert.deepEqual(log, [
    'prezi.cancel',
    'spatialBrief.clear',
    'agentFollow.innerDestroy',
    'entityFrames.destroy',
    'cardDragSnap.destroy',
  ]);

  // Also verify boot() wires the single unload listener in production source
  assert.match(surfaceJs, /window\.addEventListener\?\.\('unload',\s*teardownWave34Runtimes,\s*\{\s*once:\s*true\s*\}\)/);
});

// =========================================================================
// P2 #6: Rapid expand -> collapse cancels Prezi arc glide & edge-refresh rAF
// =========================================================================
test('P2 #6: collapseSpatialBriefOnCanvas cancels active Prezi camera glide and pending spatialCardEdgeRefreshRaf', () => {
  const collapseSrc = extractFunctionSource(surfaceJs, 'collapseSpatialBriefOnCanvas');
  const cancelledRafs = [];
  let preziCancelled = 0;
  let collapsedBriefId = null;

  const sandbox = {
    window: { cancelAnimationFrame: (id) => cancelledRafs.push(id) },
    spatialCardEdgeRefreshRaf: 99,
    preziArcPlayerInstance: { cancel: () => { preziCancelled++; } },
    spatialBriefControllerInstance: {
      collapse: (id) => { collapsedBriefId = id; return { collapsed: true, briefId: id }; },
    },
  };

  const result = runInNewContext(`
    ${collapseSrc}
    collapseSpatialBriefOnCanvas('brief_rapid');
  `, sandbox);

  assert.deepEqual(result, { collapsed: true, briefId: 'brief_rapid' });
  assert.deepEqual(cancelledRafs, [99], 'pending edge-refresh rAF must be cancelled on collapse');
  assert.equal(sandbox.spatialCardEdgeRefreshRaf, 0);
  assert.equal(preziCancelled, 1, 'active Prezi camera glide must be cancelled on collapse');
  assert.equal(collapsedBriefId, 'brief_rapid');
});

// =========================================================================
// P2 #7: createPreziArcPlayer re-entrant cancel() / play() stray rAF leak
// =========================================================================
test('P2 #7: createPreziArcPlayer prevents stray rAF on re-entrant cancel() and preserves new frameId on re-entrant play()', () => {
  const mkArc = (toX) => planPreziCameraArc({
    fromCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    toCamera: { pan: { x: toX, y: 0 }, zoom: 1.2 },
    viewport: { width: 1200, height: 800 },
    durationMs: 400,
  });

  // Case A: onFrame calls cancel() -> zero subsequent rAF scheduled
  {
    let nextId = 1;
    const queued = new Map();
    const cancelled = [];
    let frameCount = 0;
    const player = createPreziArcPlayer({
      requestAnimationFrame: (cb) => { const id = nextId++; queued.set(id, cb); return id; },
      cancelAnimationFrame: (id) => { cancelled.push(id); queued.delete(id); },
      now: () => 0,
    });
    player.play(mkArc(400), {
      onFrame: () => {
        frameCount++;
        player.cancel();
      },
    });
    assert.equal(queued.size, 1);
    const firstCb = [...queued.values()][0];
    queued.clear();
    firstCb(50);
    assert.equal(frameCount, 1);
    assert.equal(player.isRunning(), false);
    assert.equal(queued.size, 0, 're-entrant cancel() inside onFrame must NOT schedule a stray rAF');
  }

  // Case B: setCamera calls cancel() -> onFrame NOT called, zero subsequent rAF
  {
    let nextId = 1;
    const queued = new Map();
    let onFrameCalls = 0;
    const player = createPreziArcPlayer({
      requestAnimationFrame: (cb) => { const id = nextId++; queued.set(id, cb); return id; },
      cancelAnimationFrame: (id) => { queued.delete(id); },
      now: () => 0,
      setCamera: () => { player.cancel(); },
    });
    player.play(mkArc(400), {
      onFrame: () => { onFrameCalls++; },
    });
    const firstCb = [...queued.values()][0];
    queued.clear();
    firstCb(50);
    assert.equal(onFrameCalls, 0);
    assert.equal(queued.size, 0, 're-entrant cancel() inside setCamera must NOT schedule a stray rAF');
  }

  // Case C: onFrame calls play(arc2) -> arc2 frameId is NOT overwritten and remains cancellable
  {
    let nextId = 1;
    const queued = new Map();
    const cancelled = [];
    const arc1 = mkArc(300);
    const arc2 = mkArc(900);
    let switched = false;
    const player = createPreziArcPlayer({
      requestAnimationFrame: (cb) => { const id = nextId++; queued.set(id, cb); return id; },
      cancelAnimationFrame: (id) => { cancelled.push(id); queued.delete(id); },
      now: () => 0,
    });
    player.play(arc1, {
      onFrame: () => {
        if (!switched) {
          switched = true;
          player.play(arc2);
        }
      },
    });
    const arc1Id = [...queued.keys()][0];
    const arc1Cb = queued.get(arc1Id);
    queued.delete(arc1Id);

    arc1Cb(50);
    assert.equal(player.getActiveArc(), arc2);
    assert.equal(queued.size, 1, 'only arc2 rAF should be queued (no stray arc1 rAF)');
    const arc2Id = [...queued.keys()][0];

    player.cancel();
    assert.ok(cancelled.includes(arc2Id), 'arc2 frameId must remain cancellable');
    assert.equal(queued.size, 0);
  }
});

// =========================================================================
// P2 #8: projectBriefToSpatialPlan & renderer null-entry resilience
// =========================================================================
test('P2 #8: projectBriefToSpatialPlan and spatial node renderer handle malformed briefs with null entries without throwing', () => {
  const malformedBrief = {
    id: 'brief_malformed',
    title: 'Malformed Brief',
    blocks: [
      null,
      'not-an-object',
      { id: 'm1', type: 'metrics', title: 'Metrics', items: [null, { label: 'Latency', value: 12, unit: 'ms' }, undefined] },
      {
        id: 'f1',
        type: 'flow',
        title: 'Flow',
        nodes: [null, { id: 'a', label: 'Start' }, undefined, { id: 'b', label: 'End' }],
        edges: [null, { from: 'a', to: 'b', label: 'next' }, 42],
      },
      { id: 'c1', type: 'checklist', title: 'Checks', items: [null, { id: 'ck1', label: 'Verify', status: 'done' }] },
      { id: 's1', type: 'spotlight', title: 'Spots', targets: [null, { label: 'Card A', cardId: 'c-1' }] },
      { id: 't1', type: 'timeline', title: 'Time', items: [null, { title: 'Step 1' }] },
      { id: 'tb1', type: 'tabs', title: 'Tabs', tabs: [null, { label: 'Overview' }] },
      { id: 'l1', type: 'layers', title: 'Layers', layers: [null, { name: 'UI', items: [null, { label: 'Canvas' }] }] },
      { id: 'sq1', type: 'sequence', title: 'Seq', actors: [null, { id: 'u', label: 'User' }], messages: [null, { from: 'u', to: 's', label: 'go' }] },
      { id: 'a1', type: 'actions', title: 'Acts', items: [null, { type: 'open-file', label: 'Open', path: 'a.js' }] },
      { id: 'q1', type: 'quadrant', title: 'Quad', points: [null, { label: 'P1', x: 50, y: 50 }] },
    ],
  };

  const plan = projectBriefToSpatialPlan(malformedBrief, { originX: 0, originY: 0 });
  assert.ok(plan.nodes.length >= 10, 'valid blocks and flow sub-nodes must still project cleanly');
  assert.ok(plan.nodes.some(n => n.blockId === 'm1' && n.summary.includes('Latency: 12 ms')));
  assert.ok(plan.nodes.some(n => n.blockId === 'f1' && n.isFlowSubNode && n.title === 'Start'));

  const { document } = createFakeDom();
  const worldLayer = document.createElement('div');
  document.body.appendChild(worldLayer);
  const ctrl = createSpatialBriefController({ doc: document, worldLayer, edgeLayer: worldLayer });
  const expanded = ctrl.expand(malformedBrief, { originX: 0, originY: 0 });
  assert.ok(expanded.plan.nodes.length >= 10);
  assert.ok(worldLayer.querySelectorAll('.egd-brief-spatial-node').length >= 10);
});

// =========================================================================
// P2 #9: Spatial Brief keyboard UX (Enter/Space on node + focus restore on collapse)
// =========================================================================
test('P2 #9: Enter/Space on spatial node highlights & focuses without Space-pan hijack, and collapse restores focus to spatial toggle', () => {
  // Verify SPACE_PAN_BLOCKED_SELECTOR excludes .egd-brief-spatial-node
  const selMatch = surfaceJs.match(/const SPACE_PAN_BLOCKED_SELECTOR\s*=\s*'([^']+)'/);
  assert.ok(selMatch && selMatch[1].includes('.egd-brief-spatial-node'), 'SPACE_PAN_BLOCKED_SELECTOR must include .egd-brief-spatial-node');

  const { document } = createFakeDom();
  const worldLayer = document.createElement('div');
  const toggleBtn = document.createElement('button');
  toggleBtn.setAttribute('data-testid', 'vbrief-spatial-toggle');
  document.body.appendChild(toggleBtn);
  document.body.appendChild(worldLayer);

  const focusedNodes = [];
  let collapsedByShell = false;

  // Build controller with onCollapseToShell mirroring production focus restoration logic
  const onCollapseSrc = surfaceJs.slice(
    surfaceJs.indexOf('onCollapseToShell: (briefId) => {'),
    surfaceJs.indexOf('onSpotlightLiveCard: (cardRef, node) => {'),
  ).trim().replace(/,\s*$/, '');

  let ctrl = null;
  const collapseHelper = runInNewContext(`({ ${onCollapseSrc} })`, {
    document,
    visualBriefHostInstance: { collapseFromSpatialCanvas: () => { collapsedByShell = true; } },
    deskVisualBriefHost: () => null,
    collapseSpatialBriefOnCanvas: (id) => ctrl.collapse(id),
  });

  ctrl = createSpatialBriefController({
    doc: document,
    worldLayer,
    edgeLayer: worldLayer,
    onNodeFocus: (payload) => focusedNodes.push(payload),
    onCollapseToShell: (briefId) => collapseHelper.onCollapseToShell(briefId),
  });

  ctrl.expand({
    id: 'brief_kbd',
    title: 'Keyboard UX',
    blocks: [
      { id: 'b1', type: 'hero', headline: 'Node 1' },
      { id: 'b2', type: 'checklist', title: 'Checks', items: [{ id: 'i1', label: 'Item 1', status: 'todo' }] },
    ],
  }, { originX: 0, originY: 0 });

  const nodes = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  assert.equal(nodes.length, 2);

  // Pressing Enter directly on node 0 highlights and invokes onNodeFocus
  const enterEv = nodes[0].dispatchEvent({ type: 'keydown', key: 'Enter', target: nodes[0] });
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(enterEv.propagationStopped, true);
  assert.equal(nodes[0].dataset.spatialActive, 'true');
  assert.equal(focusedNodes.length, 1);
  assert.equal(focusedNodes[0].node.blockId, 'b1');

  // Pressing Space directly on node 1 highlights and invokes onNodeFocus
  const spaceEv = nodes[1].dispatchEvent({ type: 'keydown', key: ' ', target: nodes[1] });
  assert.equal(spaceEv.defaultPrevented, true);
  assert.equal(spaceEv.propagationStopped, true);
  assert.equal(nodes[1].dataset.spatialActive, 'true');
  assert.equal(focusedNodes.length, 2);
  assert.equal(focusedNodes[1].node.blockId, 'b2');

  // Pressing Space on a child button inside node 1 must NOT be hijacked by node keydown
  const childBtn = nodes[1].querySelector('button');
  assert.ok(childBtn);
  const childEv = nodes[1].dispatchEvent({ type: 'keydown', key: ' ', target: childBtn });
  assert.equal(childEv.defaultPrevented, false);
  assert.equal(focusedNodes.length, 2);

  // Focusing [카드로 접기] inside .egd-brief-spatial-frame and activating it restores focus to vbrief-spatial-toggle
  const collapseBtn = worldLayer.querySelector('[data-testid="spatial-brief-collapse"]');
  assert.ok(collapseBtn);
  collapseBtn.focus();
  assert.equal(document.activeElement, collapseBtn);

  collapseBtn.dispatchEvent({ type: 'click', target: collapseBtn });
  assert.equal(collapsedByShell, true);
  assert.equal(document.activeElement, toggleBtn, 'focus must return to [data-testid="vbrief-spatial-toggle"]');
  assert.equal(toggleBtn.focusCalls[toggleBtn.focusCalls.length - 1]?.preventScroll, true);
});

// =========================================================================
// P2 #10: OntologyStore.mergeSubjects prohibition check parity
// =========================================================================
test('P2 #10: OntologyStore.mergeSubjects refuses status/memoryPolicy/kind/prohibitions-blocked subjects and never copies aliases', (t) => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'hfix-onto-')));
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const seed = {
    schemaVersion: 2,
    sourceHash: 'hfix-prohibit-seed',
    nodes: [
      { id: 'subj-target', type: 'concept', label: 'Primary Server', aliases: [] },
      { id: 'subj-ok', type: 'concept', label: 'Primary-Server', aliases: ['PS'] },
      { id: 'subj-status-prohibited', type: 'concept', label: 'Secret Status', status: 'prohibited' },
      { id: 'subj-policy-dnr', type: 'concept', label: 'Secret Policy', memoryPolicy: 'do_not_remember' },
      { id: 'subj-kind-forbidden', type: 'concept', label: 'Secret Kind', kind: 'forbidden' },
      { id: 'subj-tombstone-obj', type: 'concept', label: 'Tombstoned Object' },
      { id: 'subj-tombstone-str', type: 'concept', label: 'Tombstoned String' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    prohibitions: [
      { nodeId: 'subj-tombstone-obj' },
      'subj-tombstone-str',
    ],
  };

  store.importGraph(seed, {
    rawGraphJson: Buffer.from(JSON.stringify(seed), 'utf8'),
    sourceDocuments: [],
    sourceLabel: 'hfix-seed',
  });

  const blockedIds = [
    'subj-status-prohibited',
    'subj-policy-dnr',
    'subj-kind-forbidden',
    'subj-tombstone-obj',
    'subj-tombstone-str',
  ];

  for (const blockedId of blockedIds) {
    assert.throws(
      () => store.mergeSubjects('subj-target', blockedId),
      (err) => err?.code === 'ONTOLOGY_CHANGE_REFUSED' && err?.httpStatus === 404,
      `mergeSubjects must refuse prohibited source ${blockedId}`,
    );
    assert.throws(
      () => store.mergeSubjects(blockedId, 'subj-ok'),
      (err) => err?.code === 'ONTOLOGY_CHANGE_REFUSED' && err?.httpStatus === 404,
      `mergeSubjects must refuse prohibited target ${blockedId}`,
    );
  }

  // Verify none of the prohibited labels leaked into target.aliases and all blocked nodes remain intact
  const afterRefusals = store.readGraph();
  const targetAfter = afterRefusals.nodes.find(n => n.id === 'subj-target');
  assert.deepEqual(targetAfter.aliases, []);
  for (const blockedId of blockedIds) {
    assert.ok(afterRefusals.nodes.some(n => n.id === blockedId));
  }

  // Normal non-prohibited subjects still merge cleanly
  const merged = store.mergeSubjects('subj-target', 'subj-ok');
  assert.equal(merged.status, 'merged');
  const afterMerge = store.readGraph();
  assert.equal(afterMerge.nodes.some(n => n.id === 'subj-ok'), false);
  const mergedTarget = afterMerge.nodes.find(n => n.id === 'subj-target');
  assert.ok(mergedTarget.aliases.includes('Primary-Server'));
  assert.ok(mergedTarget.aliases.includes('PS'));
  assert.equal(store.integrity().ok, true);
});
