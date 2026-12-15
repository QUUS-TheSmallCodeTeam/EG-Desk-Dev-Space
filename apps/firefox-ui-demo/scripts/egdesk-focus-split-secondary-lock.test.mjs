// 임시 이름(승인 대기) (Lane CHAOS-JOURNEY-1216): Focus Split secondary pane drag/resize/kb-move lock regression test.
// Verifies that .egd-card-focus-split-secondary (and state.cardFullscreen.split.cardId) is locked consistently with
// the primary Focus pane across:
//   1. EGDeskCardChromeLayer (data-fullscreen="1", data-resizable="0", hidden resize hits, blocked drag/resize)
//   2. eg-desk-surface.uc.js installCanvasPlacementOps (pointerdown gesture & keyboard arrow move blocked)
//   3. eg-desk-surface.uc.js legacy Look-OFF Chat & Settings window drag/resize handlers
//   4. Negative mutation controls proving the bugs reproduce when each fix is reverted
//   5. Headless Gecko real-DOM elementFromPoint & pointer-drag proof (skipped when EGDESK_FIREFOX_BIN=/nonexistent)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const CHROME_LAYER_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');

const chromeLayerSrc = fs.readFileSync(CHROME_LAYER_PATH, 'utf8').replace(/\r\n/g, '\n');
const surfaceJsSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');

function createMockDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  class MockNode {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
      };
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this.listeners = new Map();
      const self = this;
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
        toggle(c, force) {
          const next = force === undefined ? !self._classes.has(c) : Boolean(force);
          if (next) self._classes.add(c);
          else self._classes.delete(c);
          return next;
        },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 400; }
    get offsetHeight() { return parseFloat(this.style.height) || 300; }
    setAttribute(k, v) {
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k === 'title') this.title = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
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
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
    dispatchEvent(ev) {
      ev.target ||= this;
      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        for (const fn of [...(cur.listeners.get(ev.type) || [])]) fn(ev);
        if (!ev.bubbles || ev._stopped) break;
        cur = cur.parentNode;
      }
      if (ev.bubbles && !ev._stopped) {
        for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      }
      return !ev.defaultPrevented;
    }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        if (part.startsWith(':scope > ')) part = part.slice(9).trim();
        const attrMatches = [...part.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
        for (const [, attr, val] of attrMatches) {
          if (val === undefined) {
            if (!this.hasAttribute(attr)) return false;
          } else if (this.getAttribute(attr) !== val) return false;
        }
        const stripped = part.replace(/\[[^\]]+\]/g, '');
        const classes = [...stripped.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
        for (const c of classes) if (!this._classes.has(c)) return false;
        const idMatch = stripped.match(/#([a-zA-Z0-9_-]+)/);
        if (idMatch && this.id !== idMatch[1]) return false;
        const tagMatch = stripped.match(/^([a-zA-Z0-9_-]+)/);
        if (tagMatch && this.localName !== tagMatch[1].toLowerCase()) return false;
        return classes.length > 0 || Boolean(idMatch) || Boolean(tagMatch) || attrMatches.length > 0;
      });
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      if (sel.trim().startsWith(':scope > ')) {
        const sub = sel.trim().slice(9).trim();
        return this.children.filter((ch) => ch.matches(sub));
      }
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    getBoundingClientRect() {
      const l = parseFloat(this.style.left) || 0;
      const t = parseFloat(this.style.top) || 0;
      const w = parseFloat(this.style.width) || 0;
      const h = parseFloat(this.style.height) || 0;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }

  const doc = {
    documentElement: new MockNode('html'),
    body: new MockNode('body'),
    activeElement: null,
    createElement: (tag) => new MockNode(tag),
    createElementNS: (_ns, tag) => new MockNode(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
  };
  doc.documentElement.appendChild(doc.body);

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.width = `${viewportWidth}px`;
  viewport.style.height = `${viewportHeight}px`;
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });

  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  viewport.appendChild(layer);
  doc.body.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
    getComputedStyle(node) {
      return {
        display: node?.hidden ? 'none' : 'block',
        visibility: 'visible',
        opacity: '1',
        minWidth: node?.style?.minWidth || '320px',
        minHeight: node?.style?.minHeight || '250px',
        width: node?.style?.width || '400px',
        height: node?.style?.height || '300px',
        left: node?.style?.left || '0px',
        top: node?.style?.top || '0px',
        zIndex: node?.style?.zIndex || '1',
      };
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  function makeCard(id, { left = 100, top = 80, width = 440, height = 360, zIndex = 40010, extraClasses = [] } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = ['egd-canvas-card', 'egd-file-card', ...extraClasses].join(' ');
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = String(zIndex);
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    const title = doc.createElement('span');
    title.className = 'egd-file-card-title';
    title.textContent = id;
    header.appendChild(title);
    card.appendChild(header);
    const hit = doc.createElement('div');
    hit.className = 'egd-card-resize-hit egd-card-resize-hit-se';
    hit.setAttribute('data-edges', JSON.stringify({ bottom: true, right: true }));
    card.appendChild(hit);
    layer.appendChild(card);
    return card;
  }

  function makeEvent(type, props = {}) {
    return {
      type,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      _stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      stopImmediatePropagation() { this._stopped = true; },
      ...props,
    };
  }

  return { doc, win, viewport, layer, makeCard, makeEvent };
}

function sliceTopFn(source, name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `missing function ${name}`);
  let depth = 0;
  let started = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') { depth += 1; started = true; }
    else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

function mountRealPlacementOps(fnSrc, { state, doc, win, viewport, layer, dirty = [] }) {
  const el = (tag, attrs = {}) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'id') node.id = v;
      else if (k === 'class') node.className = v;
      else node.setAttribute(k, String(v));
    }
    return node;
  };
  const persistentEntityGeometry = (node) => ({
    x: parseFloat(node.style.left) || 0,
    y: parseFloat(node.style.top) || 0,
    width: parseFloat(node.style.width) || 400,
    height: parseFloat(node.style.height) || 300,
  });
  const applyPersistentEntityGeometry = (node, g) => {
    if (Number.isFinite(g.x)) node.style.left = `${g.x}px`;
    if (Number.isFinite(g.y)) node.style.top = `${g.y}px`;
    if (Number.isFinite(g.width)) node.style.width = `${g.width}px`;
    if (Number.isFinite(g.height)) node.style.height = `${g.height}px`;
  };
  const factory = new Function(
    'el', 'document', 'window', 'state', 'CanvasLayout', 'ChromeUtils', 'MutationObserver',
    'registerEscapeLayer', 'isCardFullscreen', 'cardLabelForViewportRail', 'markAgendaDirty',
    'scheduleDeskSessionSave', 'boardNotice', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'viewportToCanvasPoint', 'safeViewportRect', 'canvasZoom', 'parsePxNumber', 'ViewportExtras', 'SurfaceKeys',
    'cardChromeLayerOn', 'cardChromeLayerModule', 'setSelectedEntities',
    `${fnSrc}\nreturn installCanvasPlacementOps;`,
  );
  const install = factory(
    el, doc, win, state, CanvasLayout, undefined,
    class { observe() {} disconnect() {} takeRecords() { return []; } },
    () => {}, (c) => Boolean(c && state.cardFullscreen?.cardId === c.id),
    (n) => n.id, (reason, card) => dirty.push({ reason, id: card?.id }),
    () => {}, () => {}, persistentEntityGeometry, applyPersistentEntityGeometry,
    (x, y) => ({ x, y }), () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    () => 1, (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; },
    { shiftClickSelection: (ids) => ({ ids, activeId: ids[0] || null }) }, SurfaceKeys,
    () => true, CardChromeLayer, () => {},
  );
  install(viewport, layer);
}

test('1. EGDeskCardChromeLayer locks Focus Split secondary pane (data-fullscreen=1, data-resizable=0, hidden hits, blocked drag/resize) and unlocks on exit', () => {
  const { doc, win, viewport, layer, makeCard, makeEvent } = createMockDom();
  const primary = makeCard('card-primary', { left: 0, top: 32, width: 636, height: 630, zIndex: 40050, extraClasses: ['egd-card-fullscreen'] });
  const secondary = makeCard('card-secondary', { left: 644, top: 32, width: 636, height: 630, zIndex: 40050, extraClasses: ['egd-card-focus-split-secondary'] });
  secondary.style.maxHeight = '630px';

  const focused = [];
  const dirty = [];
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: 'card-primary',
    cardFullscreen: { cardId: 'card-primary', mode: 'focus', split: { cardId: 'card-secondary' } },
  };

  assert.equal(
    CardChromeLayer.isCardEligibleForChromeLayer(secondary, { fullscreenCardId: 'card-primary' }),
    true,
    'secondary split card remains eligible for chrome layer',
  );

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    initialEnabled: true,
    focusCard: (c) => focused.push(c.id),
    markAgendaDirty: (reason, c) => dirty.push({ reason, id: c?.id }),
  });
  ctrl.syncNow();

  const pItem = ctrl.getItemForCard('card-primary');
  const sItem = ctrl.getItemForCard('card-secondary');
  assert.ok(pItem && sItem, 'both split panes have chrome items');
  assert.equal(pItem.getAttribute('data-fullscreen'), '1');
  assert.equal(pItem.getAttribute('data-resizable'), '0');
  assert.equal(sItem.getAttribute('data-fullscreen'), '1', 'secondary split pane carries data-fullscreen=1');
  assert.equal(sItem.getAttribute('data-resizable'), '0', 'secondary split pane disables resize handles');
  const sResizeEls = sItem.querySelectorAll('.egd-card-chrome-resize');
  assert.equal(sResizeEls.length, 8);
  assert.equal(sResizeEls.filter((h) => !h.hidden).length, 0, 'all 8 secondary resize hits are hidden');

  // Attempt programmatic resize on East, South, North, SE edges -> must be completely blocked
  for (const edge of ['e', 's', 'n', 'se']) {
    const hit = sItem.querySelector(`.egd-card-chrome-resize[data-resize-edge="${edge}"]`);
    hit.dispatchEvent(makeEvent('mousedown', { button: 0, clientX: 1278, clientY: 300 }));
    assert.equal(Boolean(secondary._egdLayerChromeResizeActive), false, `${edge}: no active resize flag`);
    win.dispatchEvent(makeEvent('mousemove', { buttons: 1, clientX: 1120, clientY: 180 }));
    win.dispatchEvent(makeEvent('mouseup', { button: 0, clientX: 1120, clientY: 180 }));
  }
  assert.equal(secondary.style.left, '644px');
  assert.equal(secondary.style.top, '32px');
  assert.equal(secondary.style.width, '636px');
  assert.equal(secondary.style.height, '630px');
  assert.equal(secondary.style.maxHeight, '630px', 'maxHeight untouched when resize blocked');
  assert.deepEqual(dirty, [], 'no resize-card dirty mark emitted');

  // Attempt chrome-grip drag on secondary pane -> focuses pane, does NOT move it
  const grip = sItem.querySelector('.egd-card-chrome-grip');
  grip.dispatchEvent(makeEvent('mousedown', { button: 0, clientX: 660, clientY: 16 }));
  assert.equal(Boolean(secondary._egdLayerChromeDragActive), false, 'no active drag flag on secondary split pane');
  win.dispatchEvent(makeEvent('mousemove', { buttons: 1, clientX: 500, clientY: 200 }));
  win.dispatchEvent(makeEvent('mouseup', { button: 0, clientX: 500, clientY: 200 }));
  assert.equal(secondary.style.left, '644px', 'secondary pane left unchanged after grip drag attempt');
  assert.equal(secondary.style.top, '32px', 'secondary pane top unchanged after grip drag attempt');
  assert.ok(focused.includes('card-secondary'), 'grip click still focuses secondary split pane');
  assert.deepEqual(dirty, [], 'no move-card dirty mark emitted');

  // State-only split guard (even before CSS class is added) also locks secondary pane
  secondary.classList.remove('egd-card-focus-split-secondary');
  ctrl.syncNow();
  assert.equal(sItem.getAttribute('data-fullscreen'), '1', 'state.cardFullscreen.split.cardId alone locks data-fullscreen=1');
  assert.equal(sItem.getAttribute('data-resizable'), '0', 'state.cardFullscreen.split.cardId alone locks data-resizable=0');

  // Exit Focus Split -> normal Desk resizability & dragging return cleanly (positive control)
  primary.classList.remove('egd-card-fullscreen');
  state.cardFullscreen = null;
  ctrl.syncNow();
  assert.equal(sItem.getAttribute('data-fullscreen'), '0');
  assert.equal(sItem.getAttribute('data-resizable'), '1');
  assert.equal(sResizeEls.filter((h) => !h.hidden).length, 8, 'resize hits restored on Desk');
  const seHit = sItem.querySelector('.egd-card-chrome-resize[data-resize-edge="se"]');
  seHit.dispatchEvent(makeEvent('mousedown', { button: 0, clientX: 1280, clientY: 662 }));
  win.dispatchEvent(makeEvent('mousemove', { buttons: 1, clientX: 1200, clientY: 600 }));
  win.dispatchEvent(makeEvent('mouseup', { button: 0, clientX: 1200, clientY: 600 }));
  assert.equal(secondary.style.width, '556px', 'Desk resize works normally after leaving Focus Split');
  assert.equal(secondary.style.height, '568px');

  // Guard against undefined === undefined false-positive lock when card.id and state.cardFullscreen are both undefined
  const idless = makeCard('card-idless', { left: 100, top: 80, width: 440, height: 360 });
  ctrl.syncNow();
  const idlessItem = ctrl.getItemForCard('card-idless');
  const idlessSe = idlessItem.querySelector('.egd-card-chrome-resize[data-resize-edge="se"]');
  idless._id = undefined;
  state.cardFullscreen = undefined;
  idlessSe.dispatchEvent(makeEvent('mousedown', { button: 0, clientX: 540, clientY: 440 }));
  assert.equal(Boolean(idless._egdLayerChromeResizeActive), true, 'idless card with undefined cardFullscreen must still resize normally');
  win.dispatchEvent(makeEvent('mouseup', { button: 0, clientX: 540, clientY: 440 }));

  ctrl.destroy();
});

test('2. Surface installCanvasPlacementOps & legacy Chat/Settings handlers block Focus Split secondary pane move/resize', () => {
  const { doc, win, viewport, layer, makeCard, makeEvent } = createMockDom();
  const primary = makeCard('card-primary', { left: 0, top: 32, width: 636, height: 630, extraClasses: ['egd-card-fullscreen'] });
  const secondary = makeCard('card-secondary', { left: 644, top: 32, width: 636, height: 630, extraClasses: ['egd-card-focus-split-secondary'] });
  const dirty = [];
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: 'card-secondary',
    canvasSnapEnabled: true,
    canvasGroups: [],
    boards: { projections: [] },
    cardFullscreen: { cardId: 'card-primary', mode: 'focus', split: { cardId: 'card-secondary' } },
  };

  const placementSrc = sliceTopFn(surfaceJsSrc, 'installCanvasPlacementOps');
  mountRealPlacementOps(placementSrc, { state, doc, win, viewport, layer, dirty });

  // Keyboard ArrowRight/ArrowDown on secondary header must NOT move it or push undo history
  const header = secondary.querySelector('.egd-card-header');
  header.dispatchEvent(makeEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight' }));
  header.dispatchEvent(makeEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown' }));
  assert.equal(secondary.style.left, '644px', 'kb ArrowRight blocked on secondary split pane');
  assert.equal(secondary.style.top, '32px', 'kb ArrowDown blocked on secondary split pane');
  assert.equal(state.canvasLayoutHistory.size().undo, 0, 'no undo entry recorded for blocked split move');

  // Pointerdown on secondary resize hit must NOT activate placement gesture
  const resizeHit = secondary.querySelector('.egd-card-resize-hit');
  resizeHit.dispatchEvent(makeEvent('pointerdown', { button: 0, isPrimary: true, clientX: 1278, clientY: 660 }));
  assert.equal(state.canvasPlacementDragActive(), false, 'pointerdown gesture not started on secondary split pane');

  // After exiting Focus Split, keyboard move works normally (positive control)
  primary.classList.remove('egd-card-fullscreen');
  secondary.classList.remove('egd-card-focus-split-secondary');
  state.cardFullscreen = null;
  header.dispatchEvent(makeEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight' }));
  assert.notEqual(secondary.style.left, '644px', 'kb ArrowRight works normally on Desk after leaving Focus Split');
  assert.equal(state.canvasLayoutHistory.size().undo, 1);

  // Verify legacy Look-OFF Chat & Settings drag and resize handlers guard egd-card-focus-split-secondary (preserving verbatim isCardFullscreen lines)
  assert.match(
    surfaceJsSrc,
    /const beginChatWindowDrag = \(ev\) => \{\n\s*if \(startPanIfNeeded\(ev\)\) return;\n\s*if \(isCardFullscreen\(card\)\) return;\n\s*if \(card\.classList\?\.contains\?\.\('egd-card-focus-split-secondary'\) \|\| \(card\.id && state\?\.cardFullscreen\?\.split\?\.cardId === card\.id\)\) return;/,
    'beginChatWindowDrag blocks focus split secondary pane',
  );
  assert.match(
    surfaceJsSrc,
    /if \(ev\.button !== 0 \|\| isCardFullscreen\(card\)\) return;\n\s*if \(card\.classList\?\.contains\?\.\('egd-card-focus-split-secondary'\) \|\| \(card\.id && state\?\.cardFullscreen\?\.split\?\.cardId === card\.id\)\) return;\n\s*focusCard\(\);/,
    'chat resizeHits blocks focus split secondary pane',
  );
  assert.match(
    surfaceJsSrc,
    /const beginSettingsDrag = \(ev\) => \{[\s\S]{0,260}if \(isCardFullscreen\(card\)\) return;\n\s*if \(card\.classList\?\.contains\?\.\('egd-card-focus-split-secondary'\) \|\| \(card\.id && state\?\.cardFullscreen\?\.split\?\.cardId === card\.id\)\) return;/,
    'beginSettingsDrag blocks focus split secondary pane',
  );
  assert.match(
    surfaceJsSrc,
    /if \(ev\.button !== 0 \|\| isCardFullscreen\(card\)\) return;\n\s*if \(card\.classList\?\.contains\?\.\('egd-card-focus-split-secondary'\) \|\| \(card\.id && state\?\.cardFullscreen\?\.split\?\.cardId === card\.id\)\) return;\n\s*focusCanvasCard\(card, \{ skipClearance: true \}\);/,
    'settings resizeHits blocks focus split secondary pane',
  );
});

test('3. Negative mutation controls: reverting the EGDeskCardChromeLayer and placement fixes immediately reproduces the bugs', async () => {
  // Mutation A: revert EGDeskCardChromeLayer secondary-split checks in an ephemeral module copy
  const mutatedChromeSrc = chromeLayerSrc
    .replace(
      "if (card.classList?.contains?.('egd-card-fullscreen') || card.classList?.contains?.('egd-card-focus-split-secondary') || (card.id && (state?.cardFullscreen?.cardId === card.id || state?.cardFullscreen?.split?.cardId === card.id))) {\n      focusCard?.(card, { skipClearance: true });",
      "if (card.classList?.contains?.('egd-card-fullscreen') || state?.cardFullscreen?.cardId === card.id) {\n      focusCard?.(card, { skipClearance: true });",
    )
    .replace(
      "if (card.classList?.contains?.('egd-card-fullscreen') || card.classList?.contains?.('egd-card-focus-split-secondary') || (card.id && (state?.cardFullscreen?.cardId === card.id || state?.cardFullscreen?.split?.cardId === card.id))) return;",
      "if (card.classList?.contains?.('egd-card-fullscreen') || state?.cardFullscreen?.cardId === card.id) return;",
    )
    .replace(
      "const isFullscreen = Boolean(\n        card.classList?.contains?.('egd-card-fullscreen')\n        || card.classList?.contains?.('egd-card-focus-split-secondary')\n        || (fullscreenCardId && card.id === fullscreenCardId)\n        || (fullscreenState?.split?.cardId && card.id === fullscreenState.split.cardId),\n      );",
      "const isFullscreen = Boolean(card.classList?.contains?.('egd-card-fullscreen') || (fullscreenCardId && card.id === fullscreenCardId));",
    );
  assert.notEqual(mutatedChromeSrc, chromeLayerSrc, 'mutation A actually reverted the chrome layer fix');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-split-lock-mut-'));
  try {
    const tmpModPath = path.join(tmpDir, 'EGDeskCardChromeLayer.mut.mjs');
    fs.writeFileSync(tmpModPath, mutatedChromeSrc, 'utf8');
    const MutChrome = await import(pathToFileURL(tmpModPath).href);
    const { doc, win, viewport, layer, makeCard, makeEvent } = createMockDom();
    makeCard('card-primary', { left: 0, top: 32, width: 636, height: 630, extraClasses: ['egd-card-fullscreen'] });
    const secondary = makeCard('card-secondary', { left: 644, top: 32, width: 636, height: 630, extraClasses: ['egd-card-focus-split-secondary'] });
    const state = { pan: { x: 0, y: 0 }, zoom: 1, cardFullscreen: { cardId: 'card-primary', mode: 'focus', split: { cardId: 'card-secondary' } } };
    const ctrl = MutChrome.createCardChromeLayerController({ window: win, document: doc, viewport, layer, state, initialEnabled: true });
    ctrl.syncNow();
    const sItem = ctrl.getItemForCard('card-secondary');
    assert.equal(sItem.getAttribute('data-resizable'), '1', 'unpatched bug: secondary split pane exposes data-resizable=1');
    const eHit = sItem.querySelector('.egd-card-chrome-resize[data-resize-edge="e"]');
    eHit.dispatchEvent(makeEvent('mousedown', { button: 0, clientX: 1280, clientY: 300 }));
    win.dispatchEvent(makeEvent('mousemove', { buttons: 1, clientX: 1140, clientY: 300 }));
    win.dispatchEvent(makeEvent('mouseup', { button: 0, clientX: 1140, clientY: 300 }));
    assert.equal(secondary.style.width, '496px', 'unpatched bug: East edge drag corrupts secondary split pane width');
    ctrl.destroy();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Mutation B: revert installCanvasPlacementOps local isCardFullscreen guard -> kb ArrowRight corrupts secondary split pane
  const placementSrc = sliceTopFn(surfaceJsSrc, 'installCanvasPlacementOps');
  const guardBlock = [
    '    const isCardFullscreen = card => Boolean(',
    '      card && (',
    "        card.classList?.contains?.('egd-card-fullscreen')",
    "        || card.classList?.contains?.('egd-card-focus-split-secondary')",
    '        || (card.id && (state?.cardFullscreen?.cardId === card.id || state?.cardFullscreen?.split?.cardId === card.id))',
    '      ),',
    '    );\n',
  ].join('\n');
  assert.ok(placementSrc.includes(guardBlock), 'placement guard block is present');
  const mutatedPlacementSrc = placementSrc.replace(guardBlock, '');
  const { doc, win, viewport, layer, makeCard, makeEvent } = createMockDom();
  makeCard('card-primary', { left: 0, top: 32, width: 636, height: 630, extraClasses: ['egd-card-fullscreen'] });
  const secondary = makeCard('card-secondary', { left: 644, top: 32, width: 636, height: 630, extraClasses: ['egd-card-focus-split-secondary'] });
  const state = { pan: { x: 0, y: 0 }, zoom: 1, canvasSnapEnabled: true, canvasGroups: [], boards: { projections: [] }, cardFullscreen: { cardId: 'card-primary', mode: 'focus', split: { cardId: 'card-secondary' } } };
  mountRealPlacementOps(mutatedPlacementSrc, { state, doc, win, viewport, layer });
  secondary.querySelector('.egd-card-header').dispatchEvent(makeEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight' }));
  assert.notEqual(secondary.style.left, '644px', 'unpatched bug: ArrowRight moves secondary split pane out of its slot');
});

test('4. Headless Gecko real-DOM proof: Focus Split secondary pane exposes 0 resize hits to elementFromPoint and resists edge/grip drags', async (t) => {
  let gecko = null;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'egdesk-split-lock-' });
  } catch (err) {
    const reason = geckoSkipReason(err);
    if (reason) return t.skip(reason);
    throw err;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-split-lock-gecko-'));
  try {
    const cssText = fs.readFileSync(SURFACE_CSS_PATH, 'utf8');
    const htmlPath = path.join(tmpDir, 'split-lock.html');
    fs.writeFileSync(htmlPath, `<!doctype html>
<html class="egd-design-virtual egd-card-fullscreen-active egd-card-focus-active egd-card-focus-split">
<head>
<meta charset="utf-8">
<style>
${cssText}
html, body { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; }
#egd-canvas-viewport { position: fixed; inset: 0; width: 1280px; height: 720px; overflow: hidden; }
#egd-canvas-layer { position: absolute; inset: 0; transform-origin: 0 0; }
.egd-canvas-card { position: absolute; box-sizing: border-box; background: #fff; }
</style>
</head>
<body>
  <div id="egd-canvas-viewport">
    <div id="egd-canvas-layer" style="transform: translate(0px, 0px) scale(1);"></div>
  </div>
</body>
</html>`, 'utf8');

    await gecko.setViewport(1280, 720);
    await gecko.navigate(pathToFileURL(htmlPath).href);
    const modUrl = pathToFileURL(CHROME_LAYER_PATH).href;

    const result = await gecko.call(async (url) => {
      const mod = await import(url);
      const viewport = document.getElementById('egd-canvas-viewport');
      const layer = document.getElementById('egd-canvas-layer');
      const mkCard = (id, left, top, w, h, extraCls) => {
        const card = document.createElement('div');
        card.id = id;
        card.className = `egd-canvas-card egd-file-card ${extraCls}`;
        card.style.cssText = `left:${left}px;top:${top}px;width:${w}px;height:${h}px;z-index:40050;`;
        const hdr = document.createElement('div');
        hdr.className = 'egd-card-header';
        hdr.innerHTML = `<span class="egd-file-card-title">${id}</span>`;
        card.appendChild(hdr);
        const rh = document.createElement('div');
        rh.className = 'egd-card-resize-hit egd-card-resize-hit-se';
        card.appendChild(rh);
        layer.appendChild(card);
        return card;
      };
      const primary = mkCard('split-primary', 0, 32, 636, 630, 'egd-card-fullscreen egd-card-focus-framed');
      const secondary = mkCard('split-secondary', 644, 32, 636, 630, 'egd-card-focus-split-secondary');
      const state = {
        pan: { x: 0, y: 0 },
        zoom: 1,
        activeEntityId: 'split-primary',
        cardFullscreen: { cardId: 'split-primary', mode: 'focus', split: { cardId: 'split-secondary' } },
      };
      const ctrl = mod.createCardChromeLayerController({
        window, document, viewport, layer, state, initialEnabled: true,
      });
      ctrl.syncNow();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const sItem = ctrl.getItemForCard('split-secondary');
      const sr = secondary.getBoundingClientRect();
      const probe = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return el ? { cls: String(el.className || ''), edge: el.getAttribute('data-resize-edge') } : null;
      };
      const probes = {
        east: probe(sr.right - 2, sr.top + sr.height / 2),
        south: probe(sr.left + sr.width / 2, sr.bottom - 2),
        north: probe(sr.left + sr.width / 2, sr.top + 2),
        se: probe(sr.right - 2, sr.bottom - 2),
      };
      const visibleHitsSplit = [...sItem.querySelectorAll('.egd-card-chrome-resize')].filter((h) => !h.hidden).length;

      // Attempt resize & grip drag while in Focus Split
      const seHit = sItem.querySelector('.egd-card-chrome-resize[data-resize-edge="se"]');
      seHit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 1278, clientY: 660 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, buttons: 1, clientX: 1100, clientY: 500 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, clientX: 1100, clientY: 500 }));
      const afterResizeAttempt = { l: secondary.style.left, t: secondary.style.top, w: secondary.style.width, h: secondary.style.height };

      const grip = sItem.querySelector('.egd-card-chrome-grip');
      const gr = grip.getBoundingClientRect();
      grip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: gr.left + 4, clientY: gr.top + 4 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, buttons: 1, clientX: gr.left - 120, clientY: gr.top + 80 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, clientX: gr.left - 120, clientY: gr.top + 80 }));
      const afterDragAttempt = { l: secondary.style.left, t: secondary.style.top, w: secondary.style.width, h: secondary.style.height };

      const splitAttrs = {
        fullscreen: sItem.getAttribute('data-fullscreen'),
        resizable: sItem.getAttribute('data-resizable'),
        visibleHitsSplit,
      };

      // Exit Focus Split -> confirm resizability restores cleanly
      document.documentElement.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split');
      primary.classList.remove('egd-card-fullscreen', 'egd-card-focus-framed');
      secondary.classList.remove('egd-card-focus-split-secondary');
      state.cardFullscreen = null;
      ctrl.syncNow();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const deskAttrs = {
        fullscreen: sItem.getAttribute('data-fullscreen'),
        resizable: sItem.getAttribute('data-resizable'),
        visibleHitsDesk: [...sItem.querySelectorAll('.egd-card-chrome-resize')].filter((h) => !h.hidden).length,
      };
      ctrl.destroy();
      return { splitAttrs, probes, afterResizeAttempt, afterDragAttempt, deskAttrs };
    }, modUrl);

    assert.equal(result.splitAttrs.fullscreen, '1');
    assert.equal(result.splitAttrs.resizable, '0');
    assert.equal(result.splitAttrs.visibleHitsSplit, 0);
    for (const [k, p] of Object.entries(result.probes)) {
      assert.equal(p?.edge ?? null, null, `elementFromPoint(${k}) must not hit a resize handle`);
      assert.ok(!String(p?.cls || '').includes('egd-card-chrome-resize'), `elementFromPoint(${k}) class must not be resize handle`);
    }
    assert.deepEqual(result.afterResizeAttempt, { l: '644px', t: '32px', w: '636px', h: '630px' });
    assert.deepEqual(result.afterDragAttempt, { l: '644px', t: '32px', w: '636px', h: '630px' });
    assert.equal(result.deskAttrs.fullscreen, '0');
    assert.equal(result.deskAttrs.resizable, '1');
    assert.equal(result.deskAttrs.visibleHitsDesk, 8);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await gecko.close();
  }
});
