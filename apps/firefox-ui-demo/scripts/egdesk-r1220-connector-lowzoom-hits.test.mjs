import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createCardChromeLayerController,
} from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const CSS_SRC = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');

class FakeEl {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this._doc = doc;
    this.id = '';
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.children = [];
    this.parentElement = null;
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = { setProperty: (k, v) => { this.style[k] = v; }, removeProperty: (k) => { delete this.style[k]; } };
    this.dataset = {};
    this._rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  }
  get parentNode() { return this.parentElement; }
  get isConnected() {
    let n = this;
    while (n.parentElement) n = n.parentElement;
    return n.tagName === 'HTML';
  }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    const s = this.parentElement?.children || [];
    return s[s.indexOf(this) + 1] || null;
  }
  get previousSibling() {
    const s = this.parentElement?.children || [];
    const idx = s.indexOf(this);
    return idx > 0 ? s[idx - 1] : null;
  }
  getBoundingClientRect() { return this._rect; }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'class') this.className = String(v);
    if (k.startsWith('data-')) {
      const prop = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[prop] = String(v);
    }
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const prop = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[prop];
    }
  }
  appendChild(c) {
    const wasFocused = this._doc && (this._doc.activeElement === c || c.contains(this._doc.activeElement));
    c.remove();
    c.parentElement = this;
    this.children.push(c);
    // Simulate real browser blur on DOM reparenting of focused node
    if (wasFocused && this._doc) this._doc.activeElement = this._doc.body;
    return c;
  }
  insertBefore(c, ref) {
    const wasFocused = this._doc && (this._doc.activeElement === c || c.contains(this._doc.activeElement));
    c.remove();
    c.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx < 0) this.children.push(c);
    else this.children.splice(idx, 0, c);
    if (wasFocused && this._doc) this._doc.activeElement = this._doc.body;
    return c;
  }
  removeChild(c) { c.remove(); return c; }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(x => x !== this);
      this.parentElement = null;
    }
  }
  contains(node) {
    if (!node) return false;
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  focus() { if (this._doc) this._doc.activeElement = this; }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(x => x !== fn));
  }
  dispatchEvent(ev) {
    ev.target ||= this;
    ev.currentTarget = this;
    ev.preventDefault ||= () => {};
    ev.stopPropagation ||= () => {};
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
  }
  get classList() {
    const n = this;
    return {
      add: (...cs) => { n.className = [...new Set([...String(n.className).split(/\s+/).filter(Boolean), ...cs])].join(' '); },
      remove: (...cs) => { n.className = String(n.className).split(/\s+/).filter(x => x && !cs.includes(x)).join(' '); },
      toggle: (c, force) => {
        const has = n.classList.contains(c);
        const want = force === undefined ? !has : Boolean(force);
        if (want) n.classList.add(c); else n.classList.remove(c);
        return want;
      },
      contains: (c) => String(n.className).split(/\s+/).includes(c),
    };
  }
  matchesOne(sel) {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    const clsMatches = [...sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    for (const c of clsMatches) if (!this.classList.contains(c)) return false;
    const attrMatches = [...sel.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    for (const [, k, v] of attrMatches) {
      if (!this.attrs.has(k)) return false;
      if (v !== undefined && this.attrs.get(k) !== v) return false;
    }
    return clsMatches.length > 0 || attrMatches.length > 0;
  }
  querySelectorAll(sel) {
    const out = [];
    const groups = sel.split(',').map(s => s.trim()).filter(Boolean);
    const walk = (node) => {
      for (const ch of node.children) {
        if (groups.some(g => ch.matchesOne(g))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    const groups = sel.split(',').map(s => s.trim()).filter(Boolean);
    let cur = this;
    while (cur) {
      if (groups.some(g => cur.matchesOne(g))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function makeChromeEnv({ edgeContextBar = true, cardChromeSubbar = false, zoom = 0.55 } = {}) {
  const doc = { activeElement: null };
  const html = new FakeEl('html', doc);
  html.classList.add('egd-design-virtual');
  html.setAttribute('data-egd-card-chrome-layer', '1');
  if (edgeContextBar) html.setAttribute('data-egd-edge-context-bar', '1');
  if (cardChromeSubbar) html.setAttribute('data-egd-card-chrome-subbar', '1');
  const body = new FakeEl('body', doc);
  html.appendChild(body);
  const viewport = new FakeEl('div', doc);
  viewport.id = 'egd-canvas-viewport';
  viewport._rect = { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  body.appendChild(viewport);
  const canvasLayer = new FakeEl('div', doc);
  canvasLayer.id = 'egd-canvas-layer';
  viewport.appendChild(canvasLayer);

  const deskRail = new FakeEl('div', doc);
  deskRail.id = 'egd-desk-rail';
  deskRail._rect = { left: 0, top: 0, width: 1280, height: 52, right: 1280, bottom: 52 };
  body.appendChild(deskRail);

  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => new FakeEl(tag, doc);
  doc.createElementNS = (_ns, tag) => new FakeEl(tag, doc);
  doc.getElementById = (id) => {
    let hit = null;
    const walk = (n) => { for (const c of n.children) { if (!hit && c.id === id) hit = c; walk(c); } };
    walk(html);
    return hit;
  };
  doc.querySelector = (s) => html.querySelector(s);
  doc.querySelectorAll = (s) => html.querySelectorAll(s);

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    getComputedStyle: (el) => ({
      display: el.hidden ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
      zIndex: el.style.zIndex || '1',
      pointerEvents: 'auto',
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  let curZoom = zoom;
  const state = { activeEntityId: null };
  const layer = createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer: canvasLayer,
    state,
    getCamera: () => ({ zoom: curZoom, pan: { x: 0, y: 0 } }),
    initialEnabled: true,
    initialHudTopClamp: true,
    initialCardChromeSubbar: cardChromeSubbar,
  });
  return { doc, html, body, viewport, canvasLayer, state, layer, setZoom: (z) => { curZoom = z; } };
}

test('R1220 lowzoom §3/§4: Option 1 hidden chrome bar contributes 0 height and avoids phantom HUD inset margin', () => {
  const runCase = (edgeContextBar) => {
    const env = makeChromeEnv({ edgeContextBar, zoom: 1 });
    const card = env.doc.createElement('div');
    card.id = 'card-top-1';
    card.className = 'egd-canvas-card egd-widget-card';
    // Card top sits at y=60 (below 52px desk rail, so NO real collision when main chrome bar is hidden!)
    // With 32px chrome bar (edgeContextBar=false), top-32 = 28 < 58 triggers hudBarTopOffset + --egd-hud-chrome-inset.
    card._rect = { left: 100, top: 60, width: 320, height: 200, right: 420, bottom: 260 };
    card.style.left = '100px';
    card.style.top = '60px';
    card.style.width = '320px';
    card.style.height = '200px';
    const header = env.doc.createElement('div');
    header.className = 'egd-card-header';
    card.appendChild(header);
    const resizeHit = env.doc.createElement('div');
    resizeHit.className = 'egd-card-resize-hit';
    card.appendChild(resizeHit);
    env.canvasLayer.appendChild(card);

    env.layer.syncNow();
    const chromeItem = env.layer.getItemForCard('card-top-1');
    const result = {
      hasItem: Boolean(chromeItem),
      hudTopClamped: chromeItem?.getAttribute('data-egd-hud-top-clamped') || null,
      hudChromeInset: card.style['--egd-hud-chrome-inset'] || null,
    };
    env.layer.destroy();
    return result;
  };

  const legacy = runCase(false);
  assert.equal(legacy.hasItem, true);
  assert.equal(legacy.hudTopClamped, '1', 'negative control: legacy visible 32px bar clamps under 52px desk rail');
  assert.ok(legacy.hudChromeInset, 'negative control: legacy visible 32px bar sets HUD chrome inset');

  const opt1 = runCase(true);
  assert.equal(opt1.hasItem, true);
  assert.notEqual(opt1.hudTopClamped, '1', 'Option 1 hidden bar must NOT trigger HUD top clamping');
  assert.equal(opt1.hudChromeInset, null, 'Option 1 hidden bar must NOT inject phantom HUD title inset');
});

test('R1220 lowzoom §3/§4: CSS aligns Option 1 resize hits to card top edge and disables pointer-events on semantic outline/marker headers', () => {
  assert.match(
    CSS_SRC,
    /:root\.egd-design-virtual\[data-egd-edge-context-bar="1"\] #egd-card-chrome-layer \.egd-card-chrome-item > \.egd-card-chrome-resize-n\s*\{[^}]*top:\s*-8px;/,
    'Option 1 north resize hit must align to card top edge (-8px) instead of phantom -40px bar'
  );
  assert.match(
    CSS_SRC,
    /:root\[data-egd-edge-context-bar="1"\] #egd-canvas-layer > \.egd-canvas-card:is\(\[data-egd-semantic-level="outline"\],\s*\[data-egd-semantic-level="marker"\]\) > \.egd-card-header > \.egd-desk-window-titlebar\s*\{[^}]*pointer-events:\s*none\s*!important;/,
    'Option 1 must block pointer-events on invisible outline/marker real titlebars'
  );
});

test('R1220 lowzoom §5.2: keyboard focus inside minimized tile survives 0.405 reparenting into Layer 2 slot', () => {
  const env = makeChromeEnv({ edgeContextBar: true, cardChromeSubbar: true, zoom: 0.4 });
  const card = env.doc.createElement('div');
  card.id = 'card-min-1';
  card.className = 'egd-canvas-card egd-card-collapsed';
  card._rect = { left: 200, top: 200, width: 96, height: 96, right: 296, bottom: 296 };
  card.style.left = '200px';
  card.style.top = '200px';
  card.style.width = '96px';
  card.style.height = '96px';
  const tile = env.doc.createElement('div');
  tile.className = 'egd-minimized-tile';
  const expandBtn = env.doc.createElement('button');
  expandBtn.className = 'egd-minimized-tile-btn';
  tile.appendChild(expandBtn);
  card.appendChild(tile);
  env.canvasLayer.appendChild(card);

  // Initial sync at zoom 0.40 (not interactive) -> tile stays resting inside card
  env.layer.syncNow();
  assert.equal(tile.parentNode, card, 'inactive collapsed tile at 0.40 starts in card');

  // Keyboard Tab focuses expandBtn inside tile and marks card active -> triggers reparent to Layer 2 minimizedSlot
  expandBtn.focus();
  assert.equal(env.doc.activeElement, expandBtn);
  card.classList.add('egd-entity-active');
  env.layer.syncNow();

  assert.notEqual(tile.parentNode, card, 'active tile at 0.40 moves into Layer 2 minimized slot');
  assert.equal(env.doc.activeElement, expandBtn, 'keyboard focus inside minimized tile must survive reparenting to Layer 2 slot');

  // Moving back to resting card on zoom 0.40 without interaction preserves focus if still focused inside tile
  card.classList.remove('egd-entity-active');
  env.layer.syncNow();
  assert.equal(tile.parentNode, card, 'deactivated tile returns to card');
  assert.equal(env.doc.activeElement, expandBtn, 'keyboard focus inside minimized tile must survive return to card');
  env.layer.destroy();
});
