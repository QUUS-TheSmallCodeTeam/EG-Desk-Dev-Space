// 임시 이름 (Lane FOCUSTAB): tests for EGDESK_CHROME_FOCUS_TAB (default off).
// Covers:
//   1. Flag registration (default off) and surface wiring.
//   2. Pure helpers (resolveFocusedChromeCardIds, isCardOutsideViewportRect).
//   3. Flag OFF exact parity with pre-FOCUSTAB behavior (and mid-session ON -> OFF rollback).
//   4. Flag ON focus view & 2-split non-focused chrome Tab exclusion without inert/pointer blocking,
//      including N4FIX relocated board-menu and EGDeskCardChromeA11y roving-toolbar cooperation.
//   5. Flag ON desk off-screen chrome bars kept in Tab order + revealCard callback on focusin.
//   6. PERF single-rAF read/write phase invariant with flag ON (<= 1 forced layout, 0 clean metadata scans).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeA11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const bridgeJs = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const engineCheckJs = readFileSync(path.join(appDir, 'helper/egdesk-real-engine-check.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const rafQueue = new Map();
  const activeObservers = new Set();
  let nextRaf = 1;
  let layoutDirty = false;
  let forcedLayouts = 0;
  let styleWrites = 0;
  const styleWritesByCard = new Map();
  const cardQueryCalls = new Map();

  const markWrite = (ownerCardId = null) => {
    layoutDirty = true;
    styleWrites += 1;
    if (ownerCardId) styleWritesByCard.set(ownerCardId, (styleWritesByCard.get(ownerCardId) || 0) + 1);
  };
  const markRead = () => {
    if (layoutDirty) {
      forcedLayouts += 1;
      layoutDirty = false;
    }
  };

  class FakeMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this._targets = [];
      this._active = false;
    }
    observe(target, opts) {
      this._targets.push({ target, opts });
      this._active = true;
      activeObservers.add(this);
    }
    disconnect() {
      this._targets = [];
      this._active = false;
      activeObservers.delete(this);
    }
    trigger(records = []) {
      if (this._active) this._cb(records, this);
    }
  }

  class Node {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this._styleStore = Object.create(null);
      const self = this;
      this.style = new Proxy(this._styleStore, {
        set(target, prop, value) {
          markWrite(self.dataset?.cardId || null);
          target[prop] = value;
          return true;
        },
        get(target, prop) {
          if (prop === 'setProperty') {
            return (k, v) => {
              markWrite(self.dataset?.cardId || null);
              target[k] = String(v);
            };
          }
          return target[prop];
        },
      });
      this._hidden = false;
      this.disabled = false;
      this.inert = false;
      this.textContent = '';
      this.title = '';
      this.scrollLeft = 0;
      this.scrollTop = 0;
      this._offsetWidth = 0;
      this._offsetHeight = 0;
      this.listeners = new Map();
      this.ownerDocument = null;
      this.classList = {
        add(...cs) { markWrite(); for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { markWrite(); for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get hidden() { return this._hidden; }
    set hidden(v) {
      markWrite();
      this._hidden = Boolean(v);
      if (this._hidden) this.attrs.set('hidden', '');
      else this.attrs.delete('hidden');
    }
    get tabIndex() {
      if (this.attrs.has('tabindex')) {
        const n = parseInt(this.attrs.get('tabindex'), 10);
        return Number.isFinite(n) ? n : -1;
      }
      return this.localName === 'button' ? 0 : -1;
    }
    set tabIndex(v) {
      this.setAttribute('tabindex', String(v));
    }
    get parentElement() { return this.parentNode; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    }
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
    get offsetLeft() { return parseFloat(this._styleStore.left) || 0; }
    get offsetTop() { return parseFloat(this._styleStore.top) || 0; }
    get offsetWidth() { return this._offsetWidth || parseFloat(this._styleStore.width) || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this._styleStore.height) || 0; }
    set offsetHeight(v) { this._offsetHeight = v; }
    setAttribute(k, v) {
      markWrite();
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k === 'title') this.title = s;
      if (k === 'hidden') this._hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      markWrite();
      this.attrs.delete(k);
      if (k === 'hidden') this._hidden = false;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      markWrite();
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    insertBefore(child, ref) {
      markWrite();
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx < 0) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      markWrite();
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
    }
    closest(sel) {
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      let cur = this;
      while (cur) {
        if (parts.some(p => cur.matchesSimple(p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      if (this.classList.contains('egd-canvas-card') && this.id) {
        cardQueryCalls.set(this.id, (cardQueryCalls.get(this.id) || 0) + 1);
      }
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      const directOnly = parts.every(p => p.startsWith(':scope > '));
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (parts.some(p => c.matchesSimple(p))) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!this.listeners.has(key)) this.listeners.set(key, new Set());
      this.listeners.get(key).add(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      this.listeners.get(key)?.delete(fn);
    }
    listenerCount(type) {
      return (this.listeners.get(`${type}:false`)?.size || 0) + (this.listeners.get(`${type}:true`)?.size || 0);
    }
    dispatchEvent(ev) {
      const event = { target: this, currentTarget: this, bubbles: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev };
      const chain = [];
      for (let cur = this; cur; cur = cur.parentNode) chain.push(cur);
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        event.currentTarget = chain[i];
        for (const fn of chain[i].listeners.get(`${event.type}:true`) || []) fn(event);
      }
      if (event.bubbles) {
        for (let i = 0; i < chain.length; i += 1) {
          event.currentTarget = chain[i];
          for (const fn of chain[i].listeners.get(`${event.type}:false`) || []) fn(event);
        }
      }
      return event;
    }
    focus() {
      if (!this.isConnected || this.closest('[hidden]')) return;
      doc.activeElement = this;
      this.dispatchEvent({ type: 'focusin', target: this, bubbles: true });
    }
    getBoundingClientRect() {
      markRead();
      const l = parseFloat(this._styleStore.left) || 0;
      const t = parseFloat(this._styleStore.top) || 0;
      const w = parseFloat(this._styleStore.width) || 320;
      const h = parseFloat(this._styleStore.height) || 260;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }

  const doc = {
    documentElement: null,
    body: null,
    activeElement: null,
    createElement(tag) {
      const n = new Node(tag);
      n.ownerDocument = doc;
      return n;
    },
    getElementById: (id) => byId.get(id) || null,
    addEventListener(type, fn, capture = false) { doc.documentElement.addEventListener(type, fn, capture); },
    removeEventListener(type, fn, capture = false) { doc.documentElement.removeEventListener(type, fn, capture); },
  };
  doc.documentElement = doc.createElement('html');
  doc.documentElement.classList.add('egd-design-virtual');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => {
    markRead();
    return { left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight };
  };
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.body.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: () => { markRead(); return { display: 'block', visibility: 'visible', opacity: '1' }; },
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    addEventListener() {},
    removeEventListener() {},
    flushRaf() {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of batch) fn();
      return batch.length;
    },
  };

  const resetCounters = () => {
    layoutDirty = false;
    forcedLayouts = 0;
    styleWrites = 0;
    styleWritesByCard.clear();
    cardQueryCalls.clear();
  };

  return {
    doc, win, viewport, layer, activeObservers, resetCounters,
    getForcedLayouts: () => forcedLayouts,
    getStyleWrites: () => styleWrites,
    getCardStyleWrites: (id) => styleWritesByCard.get(id) || 0,
    getCardQueryCalls: (id) => cardQueryCalls.get(id) || 0,
  };
}

function makeCard(doc, { id, left, top, width = 420, height = 340, z = 40010, title = '카드', withBoardMenu = true, camera }) {
  const card = doc.createElement('section');
  card.id = id;
  card.className = 'egd-canvas-card egd-desk-window egd-file-card';
  card.dataset.deskWindowKind = 'file';
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  card.style.zIndex = String(z);
  card.offsetWidth = width;
  card.offsetHeight = height;

  const head = doc.createElement('div');
  head.className = 'egd-card-header egd-desk-window-header';
  const titlebar = doc.createElement('div');
  titlebar.className = 'egd-desk-window-titlebar';
  const titleEl = doc.createElement('strong');
  titleEl.className = 'egd-file-card-title';
  titleEl.textContent = title;
  const maxBtn = doc.createElement('button');
  maxBtn.className = 'egd-card-dot egd-card-dot-max';
  maxBtn.setAttribute('aria-label', '집중 보기');
  const pinBtn = doc.createElement('button');
  pinBtn.className = 'egd-desk-window-pin-side';
  pinBtn.setAttribute('aria-label', '사이드에 고정');
  const closeBtn = doc.createElement('button');
  closeBtn.className = 'egd-card-dot egd-card-dot-close';
  closeBtn.setAttribute('aria-label', '카드 닫기');
  titlebar.append(maxBtn, pinBtn, closeBtn, titleEl);

  let boardMenu = null;
  if (withBoardMenu) {
    boardMenu = doc.createElement('button');
    boardMenu.className = 'egd-desk-window-board-menu';
    boardMenu.textContent = '보드';
    titlebar.appendChild(boardMenu);
  }
  head.appendChild(titlebar);
  card.appendChild(head);
  card._deskWindowShell = { resizeHits: [] };

  card.getBoundingClientRect = () => {
    Object.getPrototypeOf(card).getBoundingClientRect.call(card);
    const l = camera.pan.x + left * camera.zoom;
    const t = camera.pan.y + top * camera.zoom;
    const w = width * camera.zoom;
    const h = height * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };

  return { card, boardMenu, maxBtn, closeBtn };
}

// 임시 이름 (FOCUSTAB 병합, N4FIX2 계약): 한 바의 roving 묶음(옮긴 보드 메뉴 + 그려진 창 단추) 안 Tab 정지점 수.
const chromeRovingStops = (item, rec) => [rec.boardMenu, ...item.querySelectorAll('.egd-card-chrome-btn').filter(btn => !btn.hidden)].filter(el => el.tabIndex === 0).length;

test('1. Flag registration (EGDESK_CHROME_FOCUS_TAB, default off) and surface wiring', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_FOCUS_TAB_FLAG, 'EGDESK_CHROME_FOCUS_TAB');
  assert.equal(CardChromeLayer.CARD_CHROME_FOCUS_TAB_CAPABILITY, 'chromeFocusTab');
  assert.equal(CardChromeLayer.isCardChromeFocusTabCapEnabled(null), false);
  assert.equal(CardChromeLayer.isCardChromeFocusTabCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isCardChromeFocusTabCapEnabled({ capabilities: { chromeFocusTab: false } }), false);
  assert.equal(CardChromeLayer.isCardChromeFocusTabCapEnabled({ capabilities: { chromeFocusTab: true } }), true);

  assert.match(bridgeJs, /process\.env\.EGDESK_CHROME_FOCUS_TAB === 'on' \? \{ chromeFocusTab: true \} : \{\}/);
  assert.match(engineCheckJs, /'EGDESK_CHROME_FOCUS_TAB'/);
  assert.match(surfaceJs, /let cardChromeFocusTabCapEnabled = false;/);
  assert.match(surfaceJs, /state\.cardChromeLayer\?\.setFocusTabPolicyEnabled\?\.\(cardChromeFocusTabCapEnabled\)/);
  assert.match(surfaceJs, /revealCard:\s*\(card\)\s*=>\s*\(typeof revealOpenCanvasCard === 'function' \? revealOpenCanvasCard\(card\) : null\)/);
  assert.match(surfaceJs, /initialFocusTabPolicyEnabled:\s*typeof cardChromeFocusTabCapEnabled !== 'undefined' \? cardChromeFocusTabCapEnabled : false/);
});

test('2. Pure helpers: resolveFocusedChromeCardIds and isCardOutsideViewportRect', () => {
  assert.equal(CardChromeLayer.resolveFocusedChromeCardIds(null), null);
  assert.equal(CardChromeLayer.resolveFocusedChromeCardIds({ cardFullscreen: null }), null);
  assert.equal(CardChromeLayer.resolveFocusedChromeCardIds({ cardFullscreen: { cardId: 'c1', mode: 'maximized' } }), null);
  assert.deepEqual([...CardChromeLayer.resolveFocusedChromeCardIds({ cardFullscreen: { cardId: 'c1', mode: 'focus' } })], ['c1']);
  assert.deepEqual(
    [...CardChromeLayer.resolveFocusedChromeCardIds({ cardFullscreen: { cardId: 'c1', mode: 'focus', split: { cardId: 'c2' } } })],
    ['c1', 'c2'],
  );

  const vp = { left: 0, top: 0, right: 1280, bottom: 720 };
  assert.equal(CardChromeLayer.isCardOutsideViewportRect({ left: 100, top: 100, right: 500, bottom: 400 }, vp), false);
  assert.equal(CardChromeLayer.isCardOutsideViewportRect({ left: 1936, top: 150, right: 2784, bottom: 838 }, vp), true);
  assert.equal(CardChromeLayer.isCardOutsideViewportRect({ left: -500, top: 100, right: -10, bottom: 400 }, vp), true);
  assert.equal(CardChromeLayer.isCardOutsideViewportRect({ left: 100, top: 760, right: 500, bottom: 1000 }, vp), true);
  // Card top at 730 means its 32px chrome bar sits at 698..730 (still inside viewport bottom 720).
  assert.equal(CardChromeLayer.isCardOutsideViewportRect({ left: 100, top: 730, right: 500, bottom: 1000 }, vp, 32), false);
});

test('3. Flag OFF (default): exact parity with pre-FOCUSTAB behavior (off-screen culled, focus view leaves other bars focusable, no revealCard)', () => {
  const env = createDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-a', cardFullscreen: null };
  const revealed = [];

  const a = makeCard(env.doc, { id: 'card-a', left: 80, top: 100, title: '카드 A', camera });
  const b = makeCard(env.doc, { id: 'card-b', left: 600, top: 100, title: '카드 B', camera });
  const off = makeCard(env.doc, { id: 'card-off', left: 1800, top: 100, title: '화면 밖', camera });
  env.layer.append(a.card, b.card, off.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    revealCard: (c) => revealed.push(c.id),
  });
  assert.equal(ctrl.isFocusTabPolicyEnabled(), false, 'default OFF');
  env.win.flushRaf();

  assert.equal(ctrl.getItemForCard('card-a').hidden, false);
  assert.equal(ctrl.getItemForCard('card-b').hidden, false);
  assert.equal(ctrl.getItemForCard('card-off').hidden, true, 'off-screen culled when flag OFF');
  assert.equal(ctrl.getItemForCard('card-off').getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), null);

  // Enter focus view on card-a with flag OFF: card-b keeps tabindex=0 (pre-FOCUSTAB behavior)
  state.cardFullscreen = { cardId: 'card-a', mode: 'focus', split: null };
  ctrl.syncNow();
  const itemB = ctrl.getItemForCard('card-b');
  assert.equal(itemB.querySelector('.egd-card-chrome-grip').getAttribute('tabindex'), '0');
  assert.equal(itemB.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), null);

  // Focus event on layer does not invoke revealCard when flag OFF
  state.cardFullscreen = null;
  ctrl.syncNow();
  ctrl.getItemForCard('card-a').querySelector('.egd-card-chrome-grip').focus();
  assert.deepEqual(revealed, []);

  ctrl.destroy();
});

test('4. Flag ON: focus view & 2-split exclude non-focused chrome Tab stops without inert/pointer blocking, cooperate with A11y roving toolbar, and restore on exit', () => {
  const env = createDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-a', cardFullscreen: null };

  const a = makeCard(env.doc, { id: 'card-a', left: 80, top: 100, title: '카드 A', camera });
  const b = makeCard(env.doc, { id: 'card-b', left: 600, top: 100, title: '카드 B', camera });
  const c = makeCard(env.doc, { id: 'card-c', left: 1050, top: 100, title: '카드 C', camera });
  const off = makeCard(env.doc, { id: 'card-off', left: 2200, top: 100, title: '화면 밖', camera });
  env.layer.append(a.card, b.card, c.card, off.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    initialFocusTabPolicyEnabled: true,
  });
  const a11y = CardChromeA11y.attachCardChromeA11y({ window: env.win, document: env.doc, host: ctrl.host, layer: env.layer });
  env.win.flushRaf();
  a11y.runPass();

  // Enter focus view on card-a
  state.cardFullscreen = { cardId: 'card-a', mode: 'focus', split: null };
  ctrl.syncNow();
  a11y.runPass();

  const itemA = ctrl.getItemForCard('card-a');
  const itemB = ctrl.getItemForCard('card-b');
  const itemC = ctrl.getItemForCard('card-c');
  const itemOff = ctrl.getItemForCard('card-off');

  // card-a stays focusable
  assert.equal(itemA.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '0');
  assert.equal(itemA.querySelector('.egd-card-chrome-grip').tabIndex, 0);
  assert.ok(['0', '-1'].includes(a.boardMenu.getAttribute('tabindex')), 'N4FIX2: 옮긴 보드 메뉴는 roving 묶음 안');
  assert.equal(chromeRovingStops(itemA, a), 1, '보드 메뉴 + 그려진 창 단추 중 Tab 정지점 1개');

  // card-b & card-c (on-screen non-focused): excluded from Tab, NOT hidden, NOT inert
  for (const [item, cardRec] of [[itemB, b], [itemC, c]]) {
    assert.equal(item.hidden, false, 'visible non-focused chrome bar stays rendered for pointer access');
    assert.equal(item.inert, false, 'must NOT set inert');
    assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '1');
    assert.equal(item.querySelector('.egd-card-chrome-grip').tabIndex, -1);
    assert.equal(cardRec.boardMenu.getAttribute('tabindex'), '-1', 'relocated board menu excluded from Tab');
    const btns = item.querySelectorAll('.egd-card-chrome-btn');
    assert.ok(btns.every(btn => btn.tabIndex === -1), 'all chrome buttons excluded even after a11y.runPass()');
  }
  // Off-screen non-focused card in focus view is hidden + excluded
  assert.equal(itemOff.hidden, true);
  assert.equal(itemOff.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '1');

  // Simulated pointer click focusin on excluded card-b button must not leak tabindex=0 back
  const bMaxBtn = itemB.querySelector('[data-chrome-action="maximize"]');
  bMaxBtn.focus();
  assert.equal(bMaxBtn.tabIndex, -1, 'pointer focusin on excluded bar keeps tabindex=-1');

  // Enter 2-split: card-a (primary) + card-b (secondary)
  state.cardFullscreen = { cardId: 'card-a', mode: 'focus', split: { cardId: 'card-b' } };
  ctrl.syncNow();
  a11y.runPass();

  assert.equal(itemA.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '0');
  assert.equal(itemB.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '0');
  assert.equal(itemB.querySelector('.egd-card-chrome-grip').tabIndex, 0, 'split secondary grip restored');
  assert.ok(['0', '-1'].includes(b.boardMenu.getAttribute('tabindex')), 'split secondary board menu restored (N4FIX2: roving 묶음 안)');
  assert.equal(chromeRovingStops(itemB, b), 1, '보드 메뉴 + 그려진 창 단추 중 Tab 정지점 1개');

  assert.equal(itemC.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '1', '3rd card remains excluded in 2-split');
  assert.equal(itemC.querySelector('.egd-card-chrome-grip').tabIndex, -1);
  assert.equal(c.boardMenu.getAttribute('tabindex'), '-1');
  assert.equal(itemOff.hidden, true);

  // Exit focus view -> back to Desk: all cards restored (including off-screen card!)
  state.cardFullscreen = null;
  ctrl.syncNow();
  a11y.runPass();

  for (const [item, cardRec] of [[itemA, a], [itemB, b], [itemC, c], [itemOff, off]]) {
    assert.equal(item.hidden, false);
    assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '0');
    assert.equal(item.querySelector('.egd-card-chrome-grip').tabIndex, 0);
    assert.ok(['0', '-1'].includes(cardRec.boardMenu.getAttribute('tabindex')), 'N4FIX2: 옮긴 보드 메뉴는 roving 묶음 안');
    assert.equal(chromeRovingStops(item, cardRec), 1, '보드 메뉴 + 그려진 창 단추 중 Tab 정지점 1개');
  }

  // Mid-session disable while excluded restores relocated node's original tabindex before returning it to card
  state.cardFullscreen = { cardId: 'card-a', mode: 'focus', split: null };
  ctrl.syncNow();
  assert.equal(b.boardMenu.getAttribute('tabindex'), '-1');
  ctrl.setEnabled(false);
  assert.equal(b.boardMenu.getAttribute('tabindex'), null, 'relocated board menu returned with original tabindex');

  a11y.destroy();
  ctrl.destroy();
});

test('4b. Flag ON (R7FIX R7-M2): right after leaving focus view the non-focused bar has exactly one Tab stop from the layer alone (no manual a11y.runPass())', () => {
  const env = createDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-a', cardFullscreen: null };

  const a = makeCard(env.doc, { id: 'card-a', left: 80, top: 100, title: '카드 A', camera });
  const b = makeCard(env.doc, { id: 'card-b', left: 600, top: 100, title: '카드 B', camera });
  env.layer.append(a.card, b.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    initialFocusTabPolicyEnabled: true,
  });
  const a11y = CardChromeA11y.attachCardChromeA11y({ window: env.win, document: env.doc, host: ctrl.host, layer: env.layer });
  env.win.flushRaf();
  a11y.runPass();

  const itemA = ctrl.getItemForCard('card-a');
  const itemB = ctrl.getItemForCard('card-b');
  assert.equal(chromeRovingStops(itemB, b), 1, 'desk: one Tab stop before focus view');

  // Enter and leave focus view on card-a with no manual A11y pass in between.
  state.cardFullscreen = { cardId: 'card-a', mode: 'focus', split: null };
  ctrl.syncNow();
  assert.equal(chromeRovingStops(itemB, b), 0, 'focus view: non-focused bar has no Tab stop');
  assert.equal(b.boardMenu.getAttribute('tabindex'), '-1');

  state.cardFullscreen = null;
  ctrl.syncNow();
  assert.equal(itemB.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '0');
  assert.equal(itemB.querySelector('.egd-card-chrome-grip').tabIndex, 0);
  assert.equal(chromeRovingStops(itemB, b), 1, 'after exit (no manual runPass): exactly one Tab stop among relocated board menu + drawn chrome buttons');
  assert.equal(chromeRovingStops(itemA, a), 1, 'after exit (no manual runPass): focused card bar keeps exactly one Tab stop');

  a11y.destroy();
  ctrl.destroy();
});

test('5. Flag ON: desk keeps off-screen chrome bars in Tab order and reveals off-screen card on focusin (and rolls back cleanly on flag OFF)', () => {
  const env = createDom();
  const camera = { pan: { x: -584, y: -50 }, zoom: 2 };
  const state = { pan: camera.pan, zoom: 2, activeEntityId: 'card-chat', cardFullscreen: null };
  const revealed = [];

  const chat = makeCard(env.doc, { id: 'card-chat', left: 100, top: 100, width: 472, height: 540, title: '대화', camera });
  const files = makeCard(env.doc, { id: 'card-files', left: 1260, top: 100, width: 420, height: 340, title: '파일', camera });
  env.layer.append(chat.card, files.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    revealCard: (card) => revealed.push(card.id),
    initialFocusTabPolicyEnabled: true,
  });
  const a11y = CardChromeA11y.attachCardChromeA11y({ window: env.win, document: env.doc, host: ctrl.host, layer: env.layer });
  env.win.flushRaf();
  a11y.runPass();

  const chatItem = ctrl.getItemForCard('card-chat');
  const filesItem = ctrl.getItemForCard('card-files');
  assert.equal(chatItem.hidden, false);
  assert.equal(chatItem.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), '0');

  // Off-screen files card stays unhidden & parked above viewport with synced metadata and Tab stops
  assert.equal(filesItem.hidden, false, 'off-screen desk card bar stays in Tab order');
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), '1');
  assert.equal(filesItem.style.top, `${CardChromeLayer.CARD_CHROME_OFFSCREEN_PARK_TOP_PX}px`);
  assert.equal(filesItem.querySelector('.egd-card-chrome-title').textContent, '파일');
  assert.equal(filesItem.querySelector('.egd-card-chrome-grip').tabIndex, 0);
  assert.ok(['0', '-1'].includes(files.boardMenu.getAttribute('tabindex')), 'N4FIX2: 옮긴 보드 메뉴는 roving 묶음 안');
  assert.equal(chromeRovingStops(filesItem, files), 1, '보드 메뉴 + 그려진 창 단추 중 Tab 정지점 1개');

  // Focus on on-screen card does NOT trigger revealCard
  chatItem.querySelector('.egd-card-chrome-grip').focus();
  assert.deepEqual(revealed, []);

  // Focus on off-screen card resets host scroll and triggers revealCard
  ctrl.host.scrollLeft = 40;
  ctrl.host.scrollTop = 12;
  filesItem.querySelector('.egd-card-chrome-grip').focus();
  assert.equal(ctrl.host.scrollLeft, 0);
  assert.equal(ctrl.host.scrollTop, 0);
  assert.deepEqual(revealed, ['card-files']);

  // Turning flag OFF rolls back to off-screen culling and clears attributes
  ctrl.setFocusTabPolicyEnabled(false);
  env.win.flushRaf();
  assert.equal(filesItem.hidden, true, 'off-screen culled again when flag turned OFF');
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), null);
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), null);

  a11y.destroy();
  ctrl.destroy();
});

test('6. PERF compatibility with flag ON: <= 1 forced layout, 0 clean metadata scans, 0 redundant off-screen style writes, clean destroy', () => {
  const env = createDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null };

  const cards = [];
  for (let i = 0; i < 6; i += 1) {
    // Cards 0..2 on-screen, 3..5 off-screen
    const c = makeCard(env.doc, { id: `card-${i}`, left: 40 + i * 480, top: 80, width: 420, height: 300, title: `카드 ${i}`, camera });
    env.layer.appendChild(c.card);
    cards.push(c);
  }

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    initialFocusTabPolicyEnabled: true,
  });
  env.win.flushRaf();

  assert.equal(ctrl.getItemForCard('card-4').hidden, false);
  assert.equal(ctrl.getItemForCard('card-4').getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), '1');

  // Clean camera-only pan frame
  env.resetCounters();
  camera.pan.x = -20;
  env.layer.style.transform = 'translate(-20px, 0px) scale(1)';
  ctrl.scheduleCameraSync();
  env.win.flushRaf();

  assert.ok(env.getForcedLayouts() <= 1, `expected <= 1 forced layout, got ${env.getForcedLayouts()}`);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(env.getCardQueryCalls(`card-${i}`), 0, `card-${i}: zero metadata querySelector on clean camera pan`);
  }
  assert.equal(env.getCardStyleWrites('card-4'), 0, 'already-parked off-screen card incurs zero style writes on camera pan');
  assert.equal(env.getCardStyleWrites('card-5'), 0, 'already-parked off-screen card incurs zero style writes on camera pan');

  const host = ctrl.host;
  assert.ok(host.listenerCount('focusin') >= 1);
  assert.ok(host.listenerCount('scroll') >= 1);
  ctrl.destroy();
  assert.equal(env.activeObservers.size, 0);
  assert.equal(host.listenerCount('focusin'), 0);
  assert.equal(host.listenerCount('scroll'), 0);
});

test('7. R7-L1 & R7-L3: mount OFF keeps 0 focusin/scroll listeners; runtime setFocusTabPolicyEnabled(true) attaches both and reveals off-screen cards; turning OFF detaches both and restores culling', () => {
  const env = createDom();
  const camera = { pan: { x: -584, y: -50 }, zoom: 2 };
  const state = { pan: camera.pan, zoom: 2, activeEntityId: 'card-chat', cardFullscreen: null };
  const revealed = [];

  const chat = makeCard(env.doc, { id: 'card-chat', left: 100, top: 100, width: 472, height: 540, title: '대화', camera });
  const mid = makeCard(env.doc, { id: 'card-mid', left: 320, top: 100, width: 320, height: 300, title: '중간', camera });
  const files = makeCard(env.doc, { id: 'card-files', left: 1260, top: 100, width: 420, height: 340, title: '파일', camera });
  env.layer.append(chat.card, mid.card, files.card);

  // Mount with default OFF (simulates real boot before bridge capabilities arrive).
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win, document: env.doc, viewport: env.viewport, layer: env.layer, state,
    getCamera: () => camera,
    revealCard: (card) => revealed.push(card.id),
  });
  const a11y = CardChromeA11y.attachCardChromeA11y({ window: env.win, document: env.doc, host: ctrl.host, layer: env.layer });
  env.win.flushRaf();
  a11y.runPass();

  const host = ctrl.host;
  assert.equal(ctrl.isFocusTabPolicyEnabled(), false, 'mounted OFF by default');
  assert.equal(host.listenerCount('focusin'), 0, 'R7-L1: 0 focusin listeners while OFF');
  assert.equal(host.listenerCount('scroll'), 0, 'R7-L1: 0 scroll listeners while OFF');
  assert.equal(ctrl.getItemForCard('card-files').hidden, true, 'off-screen card culled while OFF');

  // Negative control while OFF: scroll event does not reset host scroll and focusin does not reveal.
  host.scrollLeft = 36;
  host.scrollTop = 14;
  host.dispatchEvent({ type: 'scroll' });
  assert.equal(host.scrollLeft, 36, 'OFF negative control: scroll listener absent');
  assert.equal(host.scrollTop, 14, 'OFF negative control: scrollTop untouched');
  ctrl.getItemForCard('card-chat').querySelector('.egd-card-chrome-grip').focus();
  assert.deepEqual(revealed, [], 'OFF negative control: focusin does not call revealCard');

  // Runtime enable (bridge capability arrives after mount).
  assert.equal(ctrl.setFocusTabPolicyEnabled(true), true);
  assert.equal(ctrl.isFocusTabPolicyEnabled(), true);
  assert.equal(host.listenerCount('focusin'), 1, 'R7-L3: focusin listener attached on runtime enable');
  assert.equal(host.listenerCount('scroll'), 1, 'R7-L1/R7-L3: scroll listener attached on runtime enable');
  // Idempotent enable does not duplicate listeners.
  assert.equal(ctrl.setFocusTabPolicyEnabled(true), true);
  assert.equal(host.listenerCount('focusin'), 1);
  assert.equal(host.listenerCount('scroll'), 1);

  env.win.flushRaf();
  a11y.runPass();

  const chatItem = ctrl.getItemForCard('card-chat');
  const midItem = ctrl.getItemForCard('card-mid');
  const filesItem = ctrl.getItemForCard('card-files');
  assert.equal(filesItem.hidden, false, 'R7-L3: off-screen desk card enters Tab order after runtime enable');
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), '1');
  assert.equal(filesItem.style.top, `${CardChromeLayer.CARD_CHROME_OFFSCREEN_PARK_TOP_PX}px`);
  assert.equal(filesItem.querySelector('.egd-card-chrome-grip').tabIndex, 0);
  assert.equal(chromeRovingStops(filesItem, files), 1);

  // Attached scroll listener resets host scroll to 0.
  host.scrollLeft = 48;
  host.scrollTop = 20;
  host.dispatchEvent({ type: 'scroll' });
  assert.equal(host.scrollLeft, 0, 'R7-L1: attached scroll listener resets host.scrollLeft');
  assert.equal(host.scrollTop, 0, 'R7-L1: attached scroll listener resets host.scrollTop');

  // Focus on on-screen card does not call revealCard; focus on off-screen card reveals it and resets scroll.
  chatItem.querySelector('.egd-card-chrome-grip').focus();
  assert.deepEqual(revealed, [], 'on-screen focusin does not reveal');
  host.scrollLeft = 22;
  filesItem.querySelector('.egd-card-chrome-grip').focus();
  assert.equal(host.scrollLeft, 0);
  assert.deepEqual(revealed, ['card-files'], 'R7-L3: focusin reveals off-screen card after runtime enable');

  // Focus view exclusion also works after runtime enable.
  state.cardFullscreen = { cardId: 'card-chat', mode: 'focus', split: null };
  ctrl.syncNow();
  assert.equal(midItem.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), '1');
  assert.equal(midItem.querySelector('.egd-card-chrome-grip').tabIndex, -1);
  state.cardFullscreen = null;
  ctrl.syncNow();
  assert.equal(chromeRovingStops(midItem, mid), 1, 'exit restores single roving stop without manual runPass');

  // Runtime disable detaches both listeners and rolls back off-screen culling & attributes.
  assert.equal(ctrl.setFocusTabPolicyEnabled(false), false);
  assert.equal(ctrl.isFocusTabPolicyEnabled(), false);
  assert.equal(host.listenerCount('focusin'), 0, 'R7-L3: focusin listener detached on runtime disable');
  assert.equal(host.listenerCount('scroll'), 0, 'R7-L1/R7-L3: scroll listener detached on runtime disable');
  env.win.flushRaf();
  assert.equal(filesItem.hidden, true, 'off-screen card culled again after runtime disable');
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), null);
  assert.equal(filesItem.getAttribute(CardChromeLayer.CARD_CHROME_FOCUS_EXCLUDED_ATTR), null);

  // Negative control after turning OFF: scroll listener stays detached.
  host.scrollLeft = 18;
  host.scrollTop = 9;
  host.dispatchEvent({ type: 'scroll' });
  assert.equal(host.scrollLeft, 18, 'scroll listener stays detached after disable');
  assert.equal(host.scrollTop, 9);

  // Re-enable then destroy detaches both cleanly.
  ctrl.setFocusTabPolicyEnabled(true);
  assert.equal(host.listenerCount('focusin'), 1);
  assert.equal(host.listenerCount('scroll'), 1);
  a11y.destroy();
  ctrl.destroy();
  assert.equal(host.listenerCount('focusin'), 0);
  assert.equal(host.listenerCount('scroll'), 0);
});
