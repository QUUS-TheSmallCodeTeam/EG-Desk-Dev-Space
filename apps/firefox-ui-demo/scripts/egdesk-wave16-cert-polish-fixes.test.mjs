// 임시 이름(승인 대기): Wave 16 Certification Polish Fixes (Cycle AV Fix, 2026-12-16)
// Permanent root-cause regression & negative-control suite for all 4 Wave 16 defects:
//   W16-P1-1 [P1]: EGDeskCardChromeLayer top-rail (#egd-desk-rail) HUD clamp with EGDESK_CARD_CHROME_SUBBAR=on
//                  (chat 40px, browser 32px, memo 28px, ontology 22px) + M2 pre-rAF same-frame alignment +
//                  occluded dim-clone parity + 0.4x minimized tile preservation.
//   W16-P2-2 [P2]: toggleDeskMinimap() & closeDeskMinimap() trigger state.canvasDesignBar?.scheduleClearance?.({ force: true })
//                  on open and close so top-row design bar immediately relocates to 0 px² overlap.
//   W16-P2-3 [P2]: EGDeskSurfaceOntology.mjs coalesces ResizeObserver breakpoint re-renders into requestAnimationFrame
//                  (0 synchronous DOM mutations inside RO callback -> 0 ResizeObserver loop notifications),
//                  cancels on cleanup/disconnect, and safely falls back when rAF is unavailable.
//   W16-P2-4 [P2]: EGDeskBriefRenderer.sys.mjs computeFlowLayout vertical branch routes cyclic back-edges,
//                  self-loops, and multi-rank skip edges along right-side gutter rails with 0 px² node-label
//                  and label-label occlusion while keeping acyclic vertical flow width <= 300px.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function rectOverlapArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ix * iy;
}

// ---------------------------------------------------------------------------
// Minimal DOM helper for CardChromeLayer & BriefRenderer tests
// ---------------------------------------------------------------------------
function createMiniDom({ viewportWidth = 1440, viewportHeight = 900, railBottom = 52 } = {}) {
  const byId = new Map();

  function matchesSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node) return false;
    if (s.startsWith(':scope > ')) return matchesSimple(node, s.slice(9));
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchesSimple(node, parts[parts.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    const compound = s.match(/([#.]?[a-zA-Z0-9_-]+|\[[^\]]+\])/g);
    if (!compound || compound.join('') !== s) return false;
    for (const part of compound) {
      if (part.startsWith('#')) {
        if (node.id !== part.slice(1)) return false;
      } else if (part.startsWith('.')) {
        if (!node.classList.contains(part.slice(1))) return false;
      } else if (part.startsWith('[')) {
        const m = part.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined ? val === null : val !== m[2]) return false;
      } else if (node.tagName.toLowerCase() !== part.toLowerCase()) {
        return false;
      }
    }
    return true;
  }
  const matchesAny = (node, selector) => String(selector || '').split(',').map(s => s.trim()).filter(Boolean).some(p => matchesSimple(node, p));

  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this._styleProps = new Map();
      const props = this._styleProps;
      this.style = {
        setProperty(k, v) { props.set(String(k), String(v)); },
        getPropertyValue(k) { return props.get(String(k)) || ''; },
        removeProperty(k) { props.delete(String(k)); },
      };
      this.hidden = false;
      this.textContent = '';
      this.listeners = new Map();
      this._id = '';
      this._classes = new Set();
      this._rect = null;
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
      };
    }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 && i + 1 < this.parentNode.children.length ? this.parentNode.children[i + 1] : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i > 0 ? this.parentNode.children[i - 1] : null;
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
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
    getBoundingClientRect() {
      if (typeof this._gbcrHook === 'function') this._gbcrHook();
      if (this._rect) return { ...this._rect };
      const left = parseFloat(this.style.left) || 0;
      const top = parseFloat(this.style.top) || 0;
      const width = parseFloat(this.style.width) || 0;
      const height = parseFloat(this.style.height) || 0;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs.set(k, str);
      if (k === 'id') this.id = str;
      if (k === 'class') this.className = str;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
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
    append(...items) {
      for (const item of items) {
        if (item == null) continue;
        if (typeof item === 'object' && item.tagName) this.appendChild(item);
        else this.children.push({ textContent: String(item), parentNode: this });
      }
    }
    replaceChildren(...items) {
      for (const ch of this.children) if (ch && ch.parentNode === this) ch.parentNode = null;
      this.children = [];
      this.append(...items);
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
      if (child) child.parentNode = null;
      return child;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) { if (matchesAny(cur, selector)) return cur; cur = cur.parentNode; }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children) {
          if (matchesAny(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(f => f !== fn));
    }
    dispatchEvent(ev) {
      const list = (this.listeners.get(ev.type) || []).slice();
      for (const fn of list) fn({ preventDefault() {}, stopPropagation() {}, target: this, ...ev });
    }
  }

  const root = new MiniElement('html');
  root.classList.add('egd-design-virtual');
  const body = new MiniElement('body');
  root.appendChild(body);
  const rail = new MiniElement('div');
  rail.id = 'egd-desk-rail';
  rail._rect = { left: 0, top: 0, width: viewportWidth, height: railBottom, right: viewportWidth, bottom: railBottom };
  body.appendChild(rail);
  const viewport = new MiniElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport._rect = { left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight };
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  body.appendChild(viewport);

  const rafQueue = [];
  let nextRaf = 1;
  const winListeners = new Map();
  let gcsCount = 0;
  let gbcrCount = 0;

  const doc = {
    documentElement: root,
    body,
    activeElement: null,
    createElement: (tag) => new MiniElement(tag),
    createElementNS: (_ns, tag) => new MiniElement(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    devicePixelRatio: 1,
    requestAnimationFrame(fn) { const id = nextRaf++; rafQueue.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex(r => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener(t, fn) { const arr = winListeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatchWindow(ev) { for (const fn of (winListeners.get(ev.type) || []).slice()) fn({ preventDefault() {}, stopPropagation() {}, ...ev }); },
    getComputedStyle() { gcsCount += 1; return { display: 'flex', visibility: 'visible', opacity: '1', zIndex: '40020', boxSizing: 'border-box' }; },
    flushRaf() { const q = rafQueue.splice(0, rafQueue.length); for (const item of q) item.fn(16); },
    resetCounters() { gcsCount = 0; gbcrCount = 0; },
    getCounters() { return { gcsCount, gbcrCount }; },
  };
  const trackGbcr = (node) => { node._gbcrHook = () => { gbcrCount += 1; }; };

  return { doc, win, root, body, rail, viewport, layer, byId, trackGbcr };
}

function makeSubbarCard(doc, { id, kind, left, top, width = 380, height = 300, zIndex = 40020 }) {
  const kindCls = kind === 'chat' ? 'egd-chat-card'
    : kind === 'browser' ? 'egd-browser-card'
    : kind === 'memo' ? 'egd-memo-card'
    : 'egd-ontology-card';
  const card = doc.createElement('section');
  card.id = id;
  card.className = `egd-canvas-card egd-desk-window ${kindCls}`;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  card.style.zIndex = String(zIndex);

  if (kind === 'chat') {
    const head = doc.createElement('div');
    head.className = 'egd-chat-card-head';
    const header = doc.createElement('div');
    header.className = 'egd-chat-card-header';
    const title = doc.createElement('span');
    title.className = 'egd-card-title';
    title.textContent = '채팅 카드';
    header.appendChild(title);
    head.appendChild(header);
    card.appendChild(head);
    const body = doc.createElement('div');
    body.className = 'egd-chat-card-body';
    const sub = doc.createElement('div');
    sub.className = 'egd-codex-conversation-hud-head';
    body.appendChild(sub);
    card.appendChild(body);
  } else {
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    const titlebar = doc.createElement('div');
    titlebar.className = 'egd-desk-window-titlebar';
    const identity = doc.createElement('div');
    identity.className = 'egd-desk-window-identity';
    const title = doc.createElement('span');
    title.className = 'egd-desk-window-title';
    title.textContent = `${kind} 카드`;
    identity.appendChild(title);
    if (kind === 'ontology') {
      const lens = doc.createElement('div');
      lens.className = 'egd-ontology-header-lens';
      lens.textContent = '과거 · 현재 · 미래';
      identity.appendChild(lens);
    }
    titlebar.appendChild(identity);
    header.appendChild(titlebar);
    if (kind === 'browser') {
      const toolbar = doc.createElement('div');
      toolbar.className = 'egd-desk-window-toolbar';
      header.appendChild(toolbar);
    } else if (kind === 'memo') {
      const targetbar = doc.createElement('div');
      targetbar.className = 'egd-memo-targetbar';
      header.appendChild(targetbar);
    }
    card.appendChild(header);
  }
  const resizeHit = doc.createElement('div');
  resizeHit.className = 'egd-card-resize-hit';
  card.appendChild(resizeHit);
  return card;
}

// ---------------------------------------------------------------------------
// 1. W16-P1-1 [P1]: Top-rail HUD clamp under EGDESK_CARD_CHROME_SUBBAR=on
// ---------------------------------------------------------------------------
test('W16-P1-1 [P1]: EGDESK_CARD_CHROME_SUBBAR=on clamps bar + subbar cleanly below #egd-desk-rail (0px² rail overlap across all 4 subbar kinds)', () => {
  const cases = [
    { kind: 'chat', subbarH: 40 },
    { kind: 'browser', subbarH: 32 },
    { kind: 'memo', subbarH: 28 },
    { kind: 'ontology', subbarH: 22 },
  ];
  for (const { kind, subbarH } of cases) {
    const { doc, win, viewport, layer, byId } = createMiniDom({ railBottom: 52 });
    const card = makeSubbarCard(doc, { id: `card-${kind}`, kind, left: 96, top: 92, width: 380, height: 320 });
    layer.appendChild(card);
    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: card.id, cardFullscreen: null };
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win, document: doc, viewport, layer, state,
      getCamera: () => camera,
      initialEnabled: true,
      initialCardChromeSubbar: true,
      initialHudTopClamp: true,
    });
    ctrl.syncNow();

    const item = ctrl.getItemForCard(card.id);
    const bar = item.querySelector('.egd-card-chrome-bar');
    const subbar = item.querySelector('.egd-card-chrome-subbar');
    assert.ok(item && bar && subbar, `${kind}: chrome item, bar, and relocated subbar mounted`);
    assert.equal(item.getAttribute('data-chrome-subbar'), 'visible', `${kind}: subbar visible`);
    assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1', `${kind}: HUD top clamp MUST activate when (top - (32 + subbarH)) < 52`);
    assert.equal(bar.style.top, '-40px', `${kind}: bar top aligns flush at y=52 (92 - 40 = 52 -> 0px² top-rail clip)`);
    assert.equal(bar.style.bottom, 'auto', `${kind}: inline bottom:auto overrides higher-specificity subbar CSS rule`);
    assert.equal(subbar.style.top, '-8px', `${kind}: subbar sits flush below clamped bar at y=84 (92 - 8 = 84 -> 0px² bar-subbar overlap)`);
    assert.equal(subbar.style.bottom, 'auto', `${kind}: subbar bottom:auto clears CSS bottom:100%`);

    const expectedInset = (52 + 32 + subbarH) - 92;
    assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), '1', `${kind}: inset attr applied`);
    assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), `${expectedInset}px`, `${kind}: inset equals exact overlap (${expectedInset}px)`);

    // Screen geometry proof: 0px² overlap with rail (0..52) and 0px² overlap between bar & subbar
    const barTopScreen = 92 + parseFloat(bar.style.top);
    const subbarTopScreen = 92 + parseFloat(subbar.style.top);
    assert.equal(barTopScreen, 52, `${kind}: bar screen top === rail bottom (52px)`);
    assert.equal(subbarTopScreen, 84, `${kind}: subbar screen top === bar screen bottom (84px)`);
    assert.equal(rectOverlapArea({ x: 96, y: 0, width: 380, height: 52 }, { x: 96, y: barTopScreen, width: 380, height: 32 }), 0);
    assert.equal(rectOverlapArea({ x: 96, y: barTopScreen, width: 380, height: 32 }, { x: 96, y: subbarTopScreen, width: 380, height: subbarH }), 0);

    // Move card down to exact clearance threshold (52 + 32 + subbarH): clamp & inline overrides clear cleanly!
    card.style.top = `${52 + 32 + subbarH}px`;
    ctrl.syncNow();
    assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null, `${kind}: clamp clears at threshold`);
    assert.equal(bar.style.top, '', `${kind}: bar.style.top cleared`);
    assert.equal(bar.style.bottom, '', `${kind}: bar.style.bottom cleared`);
    assert.equal(subbar.style.top, '', `${kind}: subbar.style.top cleared`);
    assert.equal(subbar.style.bottom, '', `${kind}: subbar.style.bottom cleared`);
    assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), null, `${kind}: inset cleared`);

    // Negative control: without #egd-desk-rail at top=92, HUD clamp stays inactive
    byId.delete('egd-desk-rail');
    card.style.top = '92px';
    ctrl.syncNow();
    assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null, `${kind}: no HUD clamp when #egd-desk-rail is absent`);
    ctrl.destroy();
  }
});

test('W16-P1-1 [M2 pre-rAF + Dim + Minimized Tile]: 0.0px pre-rAF alignment with SUBBAR=on, occluded dim-bar parity, and 0.4x minimized tile preservation', () => {
  const { doc, win, viewport, layer, trackGbcr } = createMiniDom({ railBottom: 52 });
  const browser = makeSubbarCard(doc, { id: 'card-browser-m2', kind: 'browser', left: 100, top: 130, width: 380, height: 300, zIndex: 40010 });
  const front = makeSubbarCard(doc, { id: 'card-front-occ', kind: 'memo', left: 200, top: 40, width: 320, height: 300, zIndex: 40030 });
  const collapsed = makeSubbarCard(doc, { id: 'card-collapsed', kind: 'browser', left: 600, top: 60, width: 120, height: 120, zIndex: 40005 });
  collapsed.classList.add('egd-card-collapsed');
  const tile = doc.createElement('div');
  tile.className = 'egd-minimized-tile';
  collapsed.appendChild(tile);
  layer.appendChild(browser);
  layer.appendChild(front);
  layer.appendChild(collapsed);
  trackGbcr(browser);
  trackGbcr(front);

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: browser.id, cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    initialEnabled: true,
    initialCardChromeSubbar: true,
    initialOccludedBarDim: true,
    initialHudTopClamp: true,
  });
  ctrl.syncNow();

  const item = ctrl.getItemForCard(browser.id);
  const bar = item.querySelector('.egd-card-chrome-bar');
  const subbar = item.querySelector('.egd-card-chrome-subbar');
  const nwHandle = item.querySelector('[data-resize-edge="nw"]');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null, 'starts unclamped at y=130 (> 52+64)');

  // NW resize upward across y=116 boundary to y=90 WITHOUT flushing rAF (M2 pre-rAF 0.0px check!)
  nwHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 100, clientY: 130, target: nwHandle });
  win.resetCounters();
  win.dispatchWindow({ type: 'mousemove', clientX: 100, clientY: 90 });
  assert.equal(win.getCounters().gbcrCount, 0, 'pre-rAF executes 0 gBCR');
  assert.equal(win.getCounters().gcsCount, 0, 'pre-rAF executes 0 gCS');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1', 'pre-rAF activates HUD clamp across 116px subbar boundary');
  assert.equal(bar.style.top, '-38px', 'pre-rAF bar.style.top === -38px (90 - 38 = 52)');
  assert.equal(bar.style.bottom, 'auto', 'pre-rAF sets bar.style.bottom = auto');
  assert.equal(subbar.style.top, '-6px', 'pre-rAF subbar.style.top === -6px (90 - 6 = 84)');
  assert.equal(subbar.style.bottom, 'auto', 'pre-rAF sets subbar.style.bottom = auto');
  assert.equal(browser.style.getPropertyValue('--egd-hud-chrome-inset'), '26px', 'pre-rAF inset === 26px');

  // Flush rAF: post-rAF MUST match pre-rAF identically (0.0px drop!)
  win.flushRaf();
  assert.equal(bar.style.top, '-38px', 'post-rAF bar.style.top matches pre-rAF identically (0.0px drop)');
  assert.equal(subbar.style.top, '-6px', 'post-rAF subbar.style.top matches pre-rAF identically');

  // Occluded dim-clone bar aligns with HUD-clamped bar (not stuck behind top rail!)
  const dimItem = ctrl.getDimItemForCard(browser.id);
  assert.ok(dimItem, 'occluded HUD-clamped back card renders dim-clone');
  const dimBar = dimItem.querySelector('.egd-card-chrome-dim-bar');
  assert.equal(dimItem.getAttribute('data-egd-hud-top-clamped'), '1', 'dim-clone marks HUD top clamp');
  assert.equal(dimBar.style.top, '-38px', 'dim-clone bar matches clamped real bar top');
  assert.equal(dimBar.style.bottom, 'auto', 'dim-clone bar uses bottom:auto when HUD clamped');
  win.dispatchWindow({ type: 'mouseup', clientX: 100, clientY: 90 });

  // 0.4x minimized tile stays untouched (never HUD-clamped)
  camera.zoom = 0.4;
  state.zoom = 0.4;
  ctrl.syncNow();
  const collapsedItem = ctrl.getItemForCard(collapsed.id);
  assert.equal(collapsedItem?.getAttribute?.('data-egd-hud-top-clamped') || null, null, '0.4x minimized tile is never HUD-clamped');
  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 2. W16-P2-2 [P2]: toggleDeskMinimap & closeDeskMinimap schedule design bar clearance
// ---------------------------------------------------------------------------
test('W16-P2-2 [P2]: toggleDeskMinimap and closeDeskMinimap trigger canvasDesignBar.scheduleClearance({ force: true }) on open and close', () => {
  const closeIdx = surfaceJs.indexOf('  function closeDeskMinimap() {');
  assert.ok(closeIdx > 0, 'closeDeskMinimap found');
  const closeBody = surfaceJs.slice(closeIdx, surfaceJs.indexOf('\n  }', closeIdx) + 4);
  assert.match(closeBody, /if \(panel\) state\.canvasDesignBar\?\.scheduleClearance\?\.\(\{ force: true \}\);/, 'closeDeskMinimap schedules forced design bar clearance only when panel existed');

  const toggleIdx = surfaceJs.indexOf('  function toggleDeskMinimap() {');
  assert.ok(toggleIdx > 0, 'toggleDeskMinimap found');
  const toggleEnd = surfaceJs.indexOf('\n  function handleWindowControl(', toggleIdx);
  const toggleBody = surfaceJs.slice(toggleIdx, toggleEnd);
  assert.match(toggleBody, /refreshDeskMinimap\(\);\s*state\.canvasDesignBar\?\.scheduleClearance\?\.\(\{ force: true \}\);/, 'toggleDeskMinimap schedules forced design bar clearance immediately after mount & refresh');

  // Behavioral execution of closeDeskMinimap() with spy + null-safe negative control
  const calls = [];
  let mountedPanel = {
    _disposeMinimapResizeObserver() {},
    _disposeMinimapPan() {},
    remove() { mountedPanel = null; },
  };
  const runClose = new Function('closeMinimapStack', 'document', 'state', `${closeBody}\nreturn closeDeskMinimap;`);
  const closeFn = runClose(
    () => {},
    { getElementById: (id) => (id === 'egd-desk-minimap' ? mountedPanel : null) },
    { canvasDesignBar: { scheduleClearance: (opts) => calls.push(opts) } },
  );
  closeFn();
  assert.deepEqual(calls, [{ force: true }], 'closing open minimap fires scheduleClearance({ force: true }) once');
  closeFn();
  assert.equal(calls.length, 1, 'closing already-closed minimap does not trigger redundant clearance');

  // Standalone safety when state.canvasDesignBar is absent
  mountedPanel = { remove() { mountedPanel = null; } };
  const closeStandalone = runClose(
    () => {},
    { getElementById: (id) => (id === 'egd-desk-minimap' ? mountedPanel : null) },
    {},
  );
  assert.doesNotThrow(() => closeStandalone(), 'closeDeskMinimap safely tolerates missing canvasDesignBar');
});

// ---------------------------------------------------------------------------
// 3. W16-P2-3 [P2]: EGDeskSurfaceOntology.mjs coalesces ResizeObserver renders into rAF
// ---------------------------------------------------------------------------
test('W16-P2-3 [P2]: Ontology V2 ResizeObserver coalesces rapid width changes into one rAF, cancels on cleanup, and falls back when rAF is unavailable', async (t) => {
  class MiniOntoEl {
    constructor(tag, props = {}, children = []) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.clientWidth = 0;
      this._isConnected = true;
      this.listeners = new Map();
      this._classes = new Set();
      const self = this;
      this.classList = {
        add(...ns) { for (const n of ns) if (n) self._classes.add(n); },
        remove(...ns) { for (const n of ns) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
      };
      for (const [k, v] of Object.entries(props || {})) {
        if (k === 'class' || k === 'className') this.className = v;
        else if (k === 'data' && v && typeof v === 'object') {
          for (const [dk, dv] of Object.entries(v)) {
            this.dataset[dk] = String(dv);
            this.attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
          }
        } else if (k === 'style' && v && typeof v === 'object') Object.assign(this.style, v);
        else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2), v);
        else if (v != null && v !== false) this.setAttribute(k, v === true ? '' : String(v));
      }
      for (const ch of children.flat(Infinity)) {
        if (ch == null || ch === false) continue;
        if (typeof ch === 'object' && ch.tagName) this.appendChild(ch);
        else this.children.push({ textContent: String(ch), parentNode: this });
      }
    }
    get isConnected() {
      let cur = this;
      while (cur) { if (cur._isConnected === false) return false; cur = cur.parentNode; }
      return true;
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() { return this.children.map(c => c.textContent || '').join(''); }
    set textContent(v) { this.children = v ? [{ textContent: String(v), parentNode: this }] : []; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = v; }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(ch) { if (ch) { ch.parentNode = this; this.children.push(ch); } return ch; }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    focus() {}
    scrollTo() {}
    append(...items) {
      for (const i of items) {
        if (i == null || i === false) continue;
        if (typeof i === 'object' && i.tagName) this.appendChild(i);
        else this.children.push({ textContent: String(i), parentNode: this });
      }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith('.') && cur.classList?.contains(sel.slice(1))) return cur;
        if (sel.startsWith('#') && cur.getAttribute?.('id') === sel.slice(1)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const m = sel.match(/^\[data-testid="([^"]+)"\]$/);
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch.tagName) {
            if (m && ch.getAttribute('data-testid') === m[1]) out.push(ch);
            else if (cls && ch.classList.contains(cls)) out.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(t, fn) { const arr = this.listeners.get(t) || []; arr.push(fn); this.listeners.set(t, arr); }
    removeEventListener(t, fn) { const arr = this.listeners.get(t) || []; this.listeners.set(t, arr.filter(f => f !== fn)); }
  }

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const oldWin = globalThis.window;
  const oldRO = globalThis.ResizeObserver;
  const oldRaf = globalThis.requestAnimationFrame;
  const oldCaf = globalThis.cancelAnimationFrame;

  const roCallbacks = [];
  let roDisconnected = 0;
  let rafSeq = 1;
  const rafPending = new Map();
  const cancelledRafs = [];

  globalThis.ResizeObserver = class FakeRO {
    constructor(cb) { this.cb = cb; roCallbacks.push(this); }
    observe(target) { this.target = target; }
    disconnect() { roDisconnected += 1; }
  };
  globalThis.requestAnimationFrame = (fn) => { const id = rafSeq++; rafPending.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => { cancelledRafs.push(id); rafPending.delete(id); };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  globalThis.document = { defaultView: globalThis.window, addEventListener() {}, removeEventListener() {} };

  const sampleGraph = {
    schemaVersion: 3,
    mapV2: true,
    updatedAt: '2026-12-16T10:00:00Z',
    nodes: [
      { id: 'subj-1', kind: 'subject', label: '결제 API', subjectType: 'system' },
      { id: 'fact-1', kind: 'fact', about: 'subj-1', label: 'P95 45ms 유지', slice: 'present' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    edges: [],
    membrainLog: [],
  };
  const PROFILE_HEX = 'a'.repeat(64);
  const TOKEN_HEX = 'b'.repeat(64);
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE_HEX : null) },
    async json() {
      if (String(url).endsWith('egdesk-ontology-binding.json')) return { version: 1, profileId: PROFILE_HEX, token: TOKEN_HEX };
      return sampleGraph;
    },
  });

  const cleanup = [];
  t.after(() => {
    for (const fn of cleanup) { try { fn(); } catch {} }
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
    globalThis.window = oldWin;
    globalThis.ResizeObserver = oldRO;
    globalThis.requestAnimationFrame = oldRaf;
    globalThis.cancelAnimationFrame = oldCaf;
  });

  const body = new MiniOntoEl('div');
  body.clientWidth = 860;
  const root = new MiniOntoEl('div', { class: 'egd-ontology-card' });
  root.clientWidth = 860;
  root.appendChild(body);
  const identity = new MiniOntoEl('div');
  let stageRef = null;
  let stageRenderCount = 0;
  const el = (tag, props = {}, ...c) => {
    const node = new MiniOntoEl(tag, props, c);
    node.ownerDocument = globalThis.document;
    if (node.className === 'egd-ontology-stage') {
      node.clientWidth = 860;
      const origAppend = node.appendChild.bind(node);
      node.appendChild = (ch) => {
        if (ch?.getAttribute?.('data-testid') === 'ontology-human-map') stageRenderCount += 1;
        return origAppend(ch);
      };
      stageRef = node;
    }
    return node;
  };
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:0/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 860, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await new Promise(r => setTimeout(r, 30));
  assert.ok(stageRef && roCallbacks.length === 1, 'human ResizeObserver attached');
  const ro = roCallbacks[0];
  const initialRenders = stageRenderCount;

  // Fire 5 rapid width changes crossing narrow/compact breakpoints synchronously inside RO:
  // MUST perform 0 synchronous DOM re-renders and coalesce into exactly 1 rAF!
  for (const w of [600, 420, 580, 440, 410]) {
    stageRef.clientWidth = w;
    ro.cb([{ contentRect: { width: w } }]);
  }
  assert.equal(stageRenderCount, initialRenders, '0 synchronous renderOntologyMap() DOM mutations inside ResizeObserver callback');
  assert.equal(rafPending.size, 1, '5 rapid RO width flips coalesce into exactly 1 rAF');

  // Flush the single coalesced rAF -> renders ONCE at latest compact width (410)
  const [[rafId, rafFn]] = [...rafPending.entries()];
  rafPending.clear();
  rafFn();
  assert.equal(stageRenderCount, initialRenders + 1, 'single coalesced rAF renders once');
  const humanRoot = body.querySelector('[data-testid="ontology-human-map"]');
  assert.equal(humanRoot?.dataset?.layout, 'vertical', 'rendered with latest vertical/compact layout');

  // Trigger another breakpoint change, then run _mapV2Cleanup before rAF fires -> must cancel rAF & never render on disconnected card
  stageRef.clientWidth = 900;
  ro.cb([{ contentRect: { width: 900 } }]);
  assert.equal(rafPending.size, 1, 'second resize schedules rAF');
  const [[pendingId2, staleCb]] = [...rafPending.entries()];
  root._isConnected = false;
  root._mapV2Cleanup();
  assert.ok(cancelledRafs.includes(pendingId2), 'cleanup cancels pending _resizeRenderRaf');
  assert.equal(roDisconnected, 1, 'cleanup disconnects ResizeObserver');
  const rendersAfterCleanup = stageRenderCount;
  staleCb(); // even if a stale callback ran, isConnected guard prevents render
  assert.equal(stageRenderCount, rendersAfterCleanup, 'disconnected card skips stale rAF render');

  // Fallback control: when requestAnimationFrame is unavailable, ResizeObserver falls back safely to synchronous render
  globalThis.requestAnimationFrame = undefined;
  globalThis.window.requestAnimationFrame = undefined;
  const body2 = new MiniOntoEl('div');
  body2.clientWidth = 860;
  const root2 = new MiniOntoEl('div', { class: 'egd-ontology-card' });
  root2.clientWidth = 860;
  root2.appendChild(body2);
  let stageRef2 = null;
  let stageRenderCount2 = 0;
  const el2 = (tag, props = {}, ...c) => {
    const node = new MiniOntoEl(tag, props, c);
    node.ownerDocument = globalThis.document;
    if (node.className === 'egd-ontology-stage') {
      node.clientWidth = 860;
      const origAppend = node.appendChild.bind(node);
      node.appendChild = (ch) => {
        if (ch?.getAttribute?.('data-testid') === 'ontology-human-map') stageRenderCount2 += 1;
        return origAppend(ch);
      };
      stageRef2 = node;
    }
    return node;
  };
  const zone2 = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:0/graph',
    allocCardSeq: () => 2,
    el: el2,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 860, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root: root2, slots: { identity: new MiniOntoEl('div'), content: body2 }, onResize() {}, registerCleanup() {} }),
    svgEl: el2,
    syncOntologyPresentationState() {},
  });
  zone2.spawnOntologyMapCard();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(roCallbacks.length, 2, 'second card attached ResizeObserver');
  const beforeFallback = stageRenderCount2;
  stageRef2.clientWidth = 420;
  roCallbacks[1].cb([{ contentRect: { width: 420 } }]);
  assert.equal(stageRenderCount2, beforeFallback + 1, 'without requestAnimationFrame, ResizeObserver renders synchronously without hanging');
  root2._mapV2Cleanup?.();
});

// ---------------------------------------------------------------------------
// 4. W16-P2-4 [P2]: BriefRenderer vertical cyclic back-edges, self-loops & skip edges
// ---------------------------------------------------------------------------
test('W16-P2-4 [P2]: vertical cyclic flow routes back-edges, self-loops, and skip edges along clear side gutter (0px² node & label occlusion)', () => {
  // 4a. Exact w16-06 cyclic security pipeline in compact Side-Dock mode
  const cyclicBlock = {
    id: 'flow-cyclic-w16',
    type: 'flow',
    title: '순환 보안 검증 파이프라인 (Cyclic Flow)',
    direction: 'horizontal',
    nodes: [
      { id: 'n-in', label: '외부 입력', sublabel: '비신뢰 페이로드', kind: 'start', tone: 'warning' },
      { id: 'n-san', label: 'URL·DOM 정화기', sublabel: 'http(s) 화이트리스트', tone: 'success' },
      { id: 'n-gate', label: '권한 승인 게이트', sublabel: '순환 검토 완료', tone: 'success' },
      { id: 'n-log', label: '감사 원장 기록', sublabel: '마스킹 보존', kind: 'end' },
    ],
    edges: [
      { from: 'n-in', to: 'n-san', label: '1. 정화' },
      { from: 'n-san', to: 'n-gate', label: '2. 검증' },
      { from: 'n-gate', to: 'n-in', label: '3. 순환 재검토', style: 'dashed', tone: 'warning' },
      { from: 'n-san', to: 'n-san', style: 'dashed' },
      { from: 'n-gate', to: 'n-log', label: '4. 원장 확정' },
    ],
  };

  const { doc, win } = createMiniDom();
  const view = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    hostMode: 'side-dock',
    brief: { id: 'brief-w16-cyclic', title: 'W16 Cyclic Flow', blocks: [cyclicBlock] },
  });
  const wrap = view.element.querySelector('.egd-vbrief-flow-wrap');
  const svg = view.element.querySelector('.egd-vbrief-flow-svg');
  assert.equal(wrap.dataset.direction, 'vertical', 'Side-Dock auto-switches 4-node labeled flow to vertical');

  // Verify Wave 12 paint order preserved (edges -> nodes -> edgeLabels)
  const groups = svg.children.map(c => c.getAttribute('class'));
  assert.ok(groups.indexOf('egd-vbrief-flow-edge-labels') > groups.indexOf('egd-vbrief-flow-nodes'), 'edgeLabelsGroup painted after nodesGroup');

  const svgW = Number(svg.getAttribute('width'));
  const nodeBoxes = svg.querySelectorAll('.egd-vbrief-flow-node-rect').map(r => ({
    x: Number(r.getAttribute('x')),
    y: Number(r.getAttribute('y')),
    width: Number(r.getAttribute('width')),
    height: Number(r.getAttribute('height')),
  }));
  const pillBoxes = svg.querySelectorAll('.egd-vbrief-flow-edge-bg').map(r => ({
    x: Number(r.getAttribute('x')),
    y: Number(r.getAttribute('y')),
    width: Number(r.getAttribute('width')),
    height: Number(r.getAttribute('height')),
    text: r.parentElement.querySelector('.egd-vbrief-flow-edge-label')?.textContent || '',
  }));
  assert.equal(pillBoxes.length, 4, 'all 4 labeled edges render pills');
  assert.ok(svgW <= 390, `expanded viewBox width (${svgW}px) stays compact inside 420px Side-Dock`);

  let totalNodeLabelOcc = 0;
  let totalLabelLabelOcc = 0;
  for (let i = 0; i < pillBoxes.length; i++) {
    const pb = pillBoxes[i];
    assert.ok(pb.x >= 6 && pb.x + pb.width <= svgW - 6, `pill "${pb.text}" fits inside SVG viewBox [6, ${svgW - 6}]`);
    for (const nb of nodeBoxes) {
      totalNodeLabelOcc += rectOverlapArea(pb, nb);
    }
    for (let j = i + 1; j < pillBoxes.length; j++) {
      totalLabelLabelOcc += rectOverlapArea(pb, pillBoxes[j]);
    }
  }
  assert.equal(totalNodeLabelOcc, 0, 'W16-P2-4: 0 px² overlap between ALL edge pills and ALL node boxes (was 1,445 px²)');
  assert.equal(totalLabelLabelOcc, 0, 'W16-P2-4: 0 px² overlap between ALL pairs of edge pills');

  // 4b. Multi-rank forward skip edge + double back-edges + labeled self-loop
  const multiDetour = BriefRenderer.computeFlowLayout({
    direction: 'vertical',
    nodes: [
      { id: 'a', label: '단계 A' },
      { id: 'b', label: '단계 B' },
      { id: 'c', label: '단계 C' },
      { id: 'd', label: '단계 D' },
    ],
    edges: [
      { from: 'a', to: 'b', label: '다음 1' },
      { from: 'b', to: 'c', label: '다음 2' },
      { from: 'c', to: 'd', label: '다음 3' },
      { from: 'a', to: 'd', label: '빠른 우회' },
      { from: 'd', to: 'a', label: '전체 재시도' },
      { from: 'c', to: 'a', label: '부분 복귀' },
      { from: 'b', to: 'b', label: '자기 검사' },
    ],
  });
  const mdView = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    hostMode: 'side-dock',
    brief: {
      id: 'brief-multi-detour',
      title: 'Multi Detour',
      blocks: [{
        id: 'flow-md',
        type: 'flow',
        direction: 'vertical',
        nodes: multiDetour.nodes.map(({ id, label }) => ({ id, label })),
        edges: [
          { from: 'a', to: 'b', label: '다음 1' },
          { from: 'b', to: 'c', label: '다음 2' },
          { from: 'c', to: 'd', label: '다음 3' },
          { from: 'a', to: 'd', label: '빠른 우회' },
          { from: 'd', to: 'a', label: '전체 재시도' },
          { from: 'c', to: 'a', label: '부분 복귀' },
          { from: 'b', to: 'b', label: '자기 검사' },
        ],
      }],
    },
  });
  // Direct computeFlowLayout routes all 7 edges (including self-loop b->b) with 0px² overlaps
  assert.equal(multiDetour.edges.length, 7, 'computeFlowLayout preserves all 7 edges including self-loop');
  const mdDirectPills = multiDetour.edges.map((e) => {
    const estW = Math.max(28, Math.round(e.label.length * 10 + 12));
    return { x: Math.round(e.midX - estW / 2), y: Math.round(e.midY - 8), width: estW, height: 16 };
  });
  for (let i = 0; i < mdDirectPills.length; i++) {
    for (const nb of multiDetour.nodes) {
      assert.equal(rectOverlapArea(mdDirectPills[i], nb), 0, `direct layout pill ${i} clears node ${nb.id}`);
    }
  }

  // Schema-validated Brief view drops self-loop b->b (6 edges remain): verify 0px² rendered SVG node & label overlaps
  const mdSvg = mdView.element.querySelector('.egd-vbrief-flow-svg');
  const mdNodes = mdSvg.querySelectorAll('.egd-vbrief-flow-node-rect').map(r => ({
    x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')), width: Number(r.getAttribute('width')), height: Number(r.getAttribute('height')),
  }));
  const mdPills = mdSvg.querySelectorAll('.egd-vbrief-flow-edge-bg').map(r => ({
    x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')), width: Number(r.getAttribute('width')), height: Number(r.getAttribute('height')),
  }));
  assert.equal(mdPills.length, 6, 'all 6 schema-valid edges (forward + skip + 2 back-edges) render pills');
  for (let i = 0; i < mdPills.length; i++) {
    for (const nb of mdNodes) assert.equal(rectOverlapArea(mdPills[i], nb), 0, `multi-detour pill ${i} has 0px² node overlap`);
    for (let j = i + 1; j < mdPills.length; j++) assert.equal(rectOverlapArea(mdPills[i], mdPills[j]), 0, `multi-detour pills ${i}/${j} have 0px² overlap`);
  }

  // 4c. Preservation control: acyclic 4-node vertical flow keeps Wave 12 compact width <= 300px
  const acyclic = BriefRenderer.computeFlowLayout({
    direction: 'horizontal',
    nodes: [
      { id: 'n1', label: 'One' },
      { id: 'n2', label: 'Two' },
      { id: 'n3', label: 'Three' },
      { id: 'n4', label: 'Four' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: 'step 1' },
      { from: 'n2', to: 'n3', label: 'step 2' },
      { from: 'n3', to: 'n4', label: 'step 3' },
    ],
  }, { compact: true });
  assert.equal(acyclic.direction, 'vertical');
  assert.ok(acyclic.width <= 300, `acyclic vertical flow keeps compact width (${acyclic.width} <= 300px)`);
});
