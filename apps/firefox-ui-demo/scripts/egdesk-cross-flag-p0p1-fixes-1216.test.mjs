// 임시 이름(승인 대기): Lane cross-flag-p0p1-fixes-1216
// Root-cause regression & negative-control test suite for all 7 editable cross-flag defects from Cycle I:
//   CFM-01 [P0]: EGDESK_CARD_CHROME_SUBBAR=on + card overlap expands occlusion clip-path outer bounds to include
//                effectiveSubbarHeight (32/28/22/40px) & subbar min-width (240/220/180/240px) without altering SUBBAR=off.
//   CFM-02 [P1]: EGDESK_CHROME_OCCLUDED_BAR_DIM=on + EGDESK_CARD_CHROME_SUBBAR=on aligns dim-clone clip-path top
//                (no -48px top truncation) and syncs data-chrome-subbar="visible" + narrow/min-width CSS parity.
//   CFM-03 [P1]: EGDESK_CARD_CHROME_SUBBAR=on at zoom <= 0.405 keeps resting minimized .egd-minimized-tile in Layer 1
//                (no blank white 38.4x38.4px squares) while preserving hover/select promotion to Layer 2 96x96 tile.
//   CFM-04 [P1]: EGDESK_CHROME_LAYER_PILL=on sets #egd-card-chrome-pill-host z-index: 0 (below Layer-2 bars/tiles/rails)
//                and avoids/occludes connector pills colliding with Layer-2 chrome bars, 96x96 tiles, or scroll rails.
//   CFM-05 [P1]: Connector pills invading own endpoint card body (even with LAYER_PILL=off) nudge along Bezier B(t)
//                to a clear segment or occlude when buried, preserving Connect Mode, inline edit, and tight bridges.
//   CFM-08 [P1]: #egd-side-dock-collapsed-tab yields (display: none) whenever #egd-hud is open, staying visible when hidden.
//   CFM-09 [P2]: File card .egdesk-file-project-connect shrinks & ellipsizes cleanly inside 420px Side-Dock without
//                overlapping sibling 검사 명령 설정 button.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { syncMinimizedCardTileDom } from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '..', '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const connectorsSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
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
      this.style = {};
      this.hidden = false;
      this.textContent = '';
      this.value = '';
      this.title = '';
      this.listeners = new Map();
      this._id = '';
      this._classes = new Set();
      this._rect = null;
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        toggle(n, force) {
          const want = force === undefined ? !self._classes.has(n) : Boolean(force);
          if (want) self._classes.add(n);
          else self._classes.delete(n);
          return want;
        },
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
    setRect(r) {
      const left = r.left ?? r.x ?? 0;
      const top = r.top ?? r.y ?? 0;
      const width = r.width ?? r.w ?? 0;
      const height = r.height ?? r.h ?? 0;
      this._rect = { left, top, width, height, right: left + width, bottom: top + height };
      return this;
    }
    getBoundingClientRect() {
      if (this._rect) return { ...this._rect };
      return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs.set(k, str);
      if (k === 'id') this.id = str;
      if (k === 'class') this.className = str;
      if (k === 'title') this.title = str;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      if (k === 'title') return this.title || this.attrs.get('title') || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    getAttributeNames() { return [...this.attrs.keys()]; }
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
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.remove();
      for (const n of nodes) this.appendChild(n);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesAny(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const directOnly = String(selector).trim().startsWith(':scope > ');
      const walk = (n) => {
        for (const c of n.children) {
          if (matchesAny(c, selector)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatch(type, ev = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        button: 0,
        bubbles: true,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...ev,
      };
      let cur = this;
      while (cur) {
        for (const fn of cur.listeners.get(type) || []) fn({ ...event, currentTarget: cur });
        if (!event.bubbles) break;
        cur = cur.parentNode;
      }
    }
  }

  const root = new MiniElement('html');
  root.classList.add('egd-design-virtual');
  const viewport = new MiniElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.setRect({ left: 0, top: 0, width: viewportWidth, height: viewportHeight });
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  layer.setRect({ left: 0, top: 0, width: 0, height: 0 });
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const doc = {
    documentElement: root,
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
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: (el) => el?.style || {},
  };

  function makeCard({ id, kind, left, top, width, height, zIndex, withSubbar = true, active = false } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-${kind}-card${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = kind;
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = String(zIndex);
    card.getBoundingClientRect = undefined; // force camera projection

    if (kind === 'chat') {
      const headWrap = doc.createElement('div');
      headWrap.className = 'egd-chat-card-head';
      const header = doc.createElement('div');
      header.className = 'egd-chat-card-header';
      const title = doc.createElement('div');
      title.className = 'egd-chat-card-title';
      title.textContent = '크로스 플래그 대화';
      header.appendChild(title);
      headWrap.appendChild(header);
      const body = doc.createElement('div');
      body.className = 'egd-chat-card-body';
      if (withSubbar) {
        const convHead = doc.createElement('div');
        convHead.className = 'egd-codex-conversation-hud-head';
        body.appendChild(convHead);
      }
      card.appendChild(headWrap);
      card.appendChild(body);
    } else {
      const header = doc.createElement('div');
      header.className = 'egd-card-header egd-desk-window-header';
      const titlebar = doc.createElement('div');
      titlebar.className = 'egd-desk-window-titlebar';
      const title = doc.createElement('strong');
      title.className = 'egd-card-page-title';
      title.textContent = `${kind} 제목`;
      titlebar.appendChild(title);
      header.appendChild(titlebar);
      if (withSubbar && kind === 'browser') {
        const tb = doc.createElement('div');
        tb.className = 'egd-desk-window-toolbar';
        header.appendChild(tb);
      } else if (withSubbar && kind === 'memo') {
        const tb = doc.createElement('div');
        tb.className = 'egd-memo-targetbar';
        header.appendChild(tb);
      } else if (withSubbar && kind === 'ontology') {
        const lens = doc.createElement('div');
        lens.className = 'egd-ontology-header-lens';
        header.appendChild(lens);
      }
      const body = doc.createElement('div');
      body.className = 'egd-card-body';
      card.appendChild(header);
      card.appendChild(body);
    }
    layer.appendChild(card);
    return card;
  }

  return { doc, win, root, viewport, layer, makeCard };
}

function parseClipPolygonOuterBox(clipPath) {
  const m = /^polygon\(evenodd,\s*([-0-9.]+)px\s+([-0-9.]+)px,\s*([-0-9.]+)px\s+([-0-9.]+)px,\s*([-0-9.]+)px\s+([-0-9.]+)px,\s*([-0-9.]+)px\s+([-0-9.]+)px/.exec(String(clipPath || ''));
  if (!m) return null;
  return { left: Number(m[1]), top: Number(m[2]), right: Number(m[3]), bottom: Number(m[6]) };
}

function rectOverlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ox * oy;
}

test('CFM-01 [P0]: EGDESK_CARD_CHROME_SUBBAR=on occlusion clip-path includes effectiveSubbarHeight & subbar min-width (0% bar slicing), preserving -48px when SUBBAR=off', () => {
  // Exact Matrix 1 1.0x overlap geometry: Chat/Browser/Memo/Ontology behind Terminal
  const domOn = createMiniDom();
  const chat = domOn.makeCard({ id: 'card-chat', kind: 'chat', left: 215, top: 175, width: 380, height: 420, zIndex: 40016, active: true });
  const browser = domOn.makeCard({ id: 'card-browser', kind: 'browser', left: 650, top: 108, width: 414, height: 299, zIndex: 40012 });
  const memo = domOn.makeCard({ id: 'card-memo', kind: 'memo', left: 619, top: 418, width: 352, height: 237, zIndex: 40014 });
  const onto = domOn.makeCard({ id: 'card-onto', kind: 'ontology', left: 500, top: 160, width: 300, height: 220, zIndex: 40011 });
  const front = domOn.makeCard({ id: 'card-front', kind: 'terminal', left: 540, top: 245, width: 414, height: 304, zIndex: 40020, withSubbar: false });
  assert.ok(chat && browser && memo && onto && front);

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat', cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: domOn.win,
    document: domOn.doc,
    viewport: domOn.viewport,
    layer: domOn.layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialCardChromeSubbar: true,
  });
  ctrl.syncNow();

  const chatOuter = parseClipPolygonOuterBox(ctrl.getItemForCard('card-chat').style.clipPath);
  const browserOuter = parseClipPolygonOuterBox(ctrl.getItemForCard('card-browser').style.clipPath);
  const memoOuter = parseClipPolygonOuterBox(ctrl.getItemForCard('card-memo').style.clipPath);
  const ontoOuter = parseClipPolygonOuterBox(ctrl.getItemForCard('card-onto').style.clipPath);

  assert.equal(chatOuter.top, -88, 'Chat clip-path outer top = -(32 + 40 + 16) = -88px (no 100% chrome bar slice)');
  assert.equal(browserOuter.top, -80, 'Browser clip-path outer top = -(32 + 32 + 16) = -80px (no 50% chrome bar slice)');
  assert.equal(memoOuter.top, -76, 'Memo clip-path outer top = -(32 + 28 + 16) = -76px (no 37.5% chrome bar slice)');
  assert.equal(ontoOuter.top, -70, 'Ontology clip-path outer top = -(32 + 22 + 16) = -70px');

  // 0.4x zoom active Chat card (screen width 152px < 240px subbar min-width): outer right covers full 240 + 16 = 256px!
  camera.zoom = 0.4;
  state.zoom = 0.4;
  ctrl.syncNow();
  const chat04Outer = parseClipPolygonOuterBox(ctrl.getItemForCard('card-chat').style.clipPath);
  assert.equal(chat04Outer.top, -88, '0.4x active Chat keeps -88px top bound');
  assert.equal(chat04Outer.right, 256, '0.4x active Chat clip-path outer right = max(152, 240) + 16 = 256px (no right-edge slice)');

  // SUBBAR=off parity: outer top returns cleanly to -48px
  camera.zoom = 1;
  state.zoom = 1;
  ctrl.setCardChromeSubbar(false);
  ctrl.syncNow();
  assert.equal(parseClipPolygonOuterBox(ctrl.getItemForCard('card-chat').style.clipPath).top, -48, 'SUBBAR=off keeps exact -48px');
  assert.equal(parseClipPolygonOuterBox(ctrl.getItemForCard('card-browser').style.clipPath).top, -48, 'SUBBAR=off keeps exact -48px');
  ctrl.destroy();
});

test('CFM-02 [P1]: OCCLUDED_BAR_DIM + SUBBAR dimClipPath never truncates lifted dim-clone bar at -48px and syncs subbar min-width/narrow CSS', () => {
  const dom = createMiniDom();
  dom.makeCard({ id: 'card-memo', kind: 'memo', left: 619, top: 418, width: 352, height: 237, zIndex: 40014 });
  dom.makeCard({ id: 'card-term', kind: 'terminal', left: 540, top: 245, width: 414, height: 304, zIndex: 40020, withSubbar: false });

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-term', cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialCardChromeSubbar: true,
    initialOccludedBarDim: true,
  });
  ctrl.syncNow();

  const dimItem = ctrl.getDimItemForCard('card-memo');
  assert.ok(dimItem, 'Memo dim-clone created behind Terminal');
  const dimBar = dimItem.querySelector('.egd-card-chrome-dim-bar');
  assert.equal(dimBar.style.bottom, 'calc(100% + 28px)', 'dim bar lifted cleanly above 28px Memo subbar');
  assert.equal(dimItem.getAttribute('data-chrome-subbar'), 'visible', 'dim item mirrors data-chrome-subbar="visible"');

  const dimBox = parseClipPolygonOuterBox(dimItem.style.clipPath);
  assert.ok(dimBox, 'dimClipPath is valid polygon');
  assert.equal(dimBox.top, -76, 'dimClipPath top covers full lifted bar -(32 + 28 + 16) = -76px, not -48px');

  // Turning SUBBAR off removes data-chrome-subbar and restores -48px
  ctrl.setCardChromeSubbar(false);
  ctrl.syncNow();
  const dimOff = ctrl.getDimItemForCard('card-memo');
  assert.ok(dimOff);
  assert.equal(dimOff.getAttribute('data-chrome-subbar'), null, 'SUBBAR=off clears data-chrome-subbar on dim item');
  assert.equal(parseClipPolygonOuterBox(dimOff.style.clipPath).top, -48);
  ctrl.destroy();

  // CSS rules in EGD-DESIGN-V9-VISQAFIX provide min-width (240/220/180) and narrow-subbar parity for dim bars
  const visqaBlock = surfaceCss.slice(surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */'), surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */'));
  const rules = readCssRules(visqaBlock);
  const browserChatMinW = rules.find(r => r.selectors.some(s => s.includes('data-dim-card-kind="chat"][data-chrome-subbar="visible"] > .egd-card-chrome-dim-bar')));
  assert.ok(browserChatMinW, 'dim-bar browser/chat subbar min-width rule declared');
  assert.equal(Object.fromEntries(browserChatMinW.declarations)['min-width'], '240px');
  const narrowDimRule = rules.find(r => r.selectors.some(s => s.includes('.egd-card-chrome-dim-item[data-narrow="1"][data-chrome-subbar="visible"] > .egd-card-chrome-dim-bar')));
  assert.ok(narrowDimRule, 'dim-bar narrow+subbar layout parity rule declared');
});

test('CFM-03 [P1]: EGDESK_CARD_CHROME_SUBBAR=on keeps resting minimized tile content visible in Layer 1 at 0.4x/0.25x (no blank white square) and promotes cleanly on hover', () => {
  const dom = createMiniDom();
  const card = dom.makeCard({ id: 'card-term-min', kind: 'terminal', left: 300, top: 180, width: 96, height: 96, zIndex: 40020, withSubbar: false });
  card.classList.add('egd-card-collapsed');
  syncMinimizedCardTileDom(card, dom.doc, { collapsed: true });
  const tile = card.querySelector('.egd-minimized-tile');
  assert.ok(tile, 'minimized tile DOM created');

  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialCardChromeSubbar: true,
  });

  // 1.0x: relocated to Layer 2 96x96 slot
  ctrl.syncNow();
  const item = ctrl.getItemForCard('card-term-min');
  const slot = item.querySelector('.egd-card-chrome-minimized-tile');
  assert.equal(tile.parentNode, slot, '1.0x relocates minimized tile into Layer 2');
  assert.equal(slot.hidden, false);

  // 0.4x resting (!interactive): Layer 2 slot hidden, tile restored to Layer 1 card so icon & title stay visible!
  camera.zoom = 0.4;
  state.zoom = 0.4;
  ctrl.syncNow();
  assert.equal(item.getAttribute('data-chrome-minimized'), 'hidden');
  assert.equal(card.getAttribute('data-egd-min-tile-host'), 'hidden');
  assert.equal(slot.hidden, true);
  assert.equal(tile.parentNode, card, '0.4x resting keeps .egd-minimized-tile inside Layer 1 card (zero blank white box)');
  assert.equal(tile.hidden, false);

  // Hover at 0.4x promotes back to Layer 2 96x96 slot
  card.dispatch('mouseover', { target: card });
  ctrl.syncNow();
  assert.equal(item.getAttribute('data-chrome-minimized'), 'visible');
  assert.equal(slot.hidden, false);
  assert.equal(tile.parentNode, slot, 'hover at 0.4x promotes tile to Layer 2 96x96 slot');

  // Mouseout at 0.4x returns tile cleanly back to Layer 1 card
  card.dispatch('mouseout', { target: card, relatedTarget: null });
  ctrl.syncNow();
  assert.equal(item.getAttribute('data-chrome-minimized'), 'hidden');
  assert.equal(slot.hidden, true);
  assert.equal(tile.parentNode, card, 'mouseout at 0.4x restores tile to Layer 1 card');

  // 0.25x resting also keeps tile visible in Layer 1 card
  camera.zoom = 0.25;
  state.zoom = 0.25;
  ctrl.syncNow();
  assert.equal(tile.parentNode, card, '0.25x resting keeps tile inside Layer 1 card');
  ctrl.destroy();
});

test('CFM-04 [P1]: EGDESK_CHROME_LAYER_PILL=on sets #egd-card-chrome-pill-host z-index: 0 below Layer-2 bars/tiles/scroll-rails and avoids/occludes Layer-2 collisions', () => {
  // 1) CSS override in VISQAFIX (after CHROMEPILLLAYER) sets #egd-card-chrome-pill-host z-index: 0
  const pillLayerEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-CHROMEPILLLAYER-END */');
  const visqaStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visqaEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.ok(pillLayerEnd > 0 && visqaStart > pillLayerEnd && visqaEnd > visqaStart);

  const visqaRules = readCssRules(surfaceCss.slice(visqaStart, visqaEnd));
  const pillHostZRule = visqaRules.find(r => r.selectors.includes(':root.egd-design-virtual[data-egd-card-chrome-layer="1"][data-egd-chrome-layer-pill="1"] #egd-card-chrome-pill-host'));
  assert.ok(pillHostZRule, 'VISQAFIX declares Layer-2 pill host z-index override after CHROMEPILLLAYER');
  assert.equal(Object.fromEntries(pillHostZRule.declarations)['z-index'], '0', 'pill host z-index is 0 (below Layer-2 chrome items/tiles/scroll-rails, above Layer-1 canvas)');

  // 2) Live DOM Layer-2 obstacles: Memo chrome bar (nudge clear on curve), 96x96 minimized tile (occlude jammed), scroll rail (occlude jammed)
  const dom = createMiniDom();
  dom.root.setAttribute('data-egd-card-chrome-layer', '1');
  dom.root.setAttribute('data-egd-chrome-layer-pill', '1');
  dom.layer.style.transform = 'translate(250px, 130px) scale(0.4)';
  dom.layer.setRect({ left: 250, top: 130, width: 0, height: 0 });

  const l2 = dom.doc.createElement('div');
  l2.id = 'egd-card-chrome-layer';
  dom.viewport.appendChild(l2);

  // Exact Matrix 1 0.4x screen rects: File 96x96 minimized tile + Memo Layer-2 chrome bar
  const fileTileItem = dom.doc.createElement('div');
  fileTileItem.className = 'egd-card-chrome-item';
  const fileTileSlot = dom.doc.createElement('div');
  fileTileSlot.className = 'egd-card-chrome-minimized-tile';
  fileTileSlot.setRect({ left: 290, top: 174, width: 96, height: 96 });
  fileTileItem.appendChild(fileTileSlot);
  l2.appendChild(fileTileItem);

  const memoBarItem = dom.doc.createElement('div');
  memoBarItem.className = 'egd-card-chrome-item';
  const memoBar = dom.doc.createElement('div');
  memoBar.className = 'egd-card-chrome-bar';
  memoBar.setRect({ left: 463.6, top: 352, width: 145.6, height: 32 });
  memoBarItem.appendChild(memoBar);
  l2.appendChild(memoBarItem);

  const targets = [
    { kind: 'card', id: 'card-qa-file', collapsed: true, rect: { x: 100, y: 110, width: 96, height: 96 } },
    { kind: 'card', id: 'card-qa-browser', rect: { x: 520, y: 110, width: 422, height: 292 } },
    { kind: 'card', id: 'card-qa-chat', rect: { x: 100, y: 420, width: 410, height: 420 } },
    { kind: 'card', id: 'egd-memo-card-4', rect: { x: 534, y: 635, width: 364, height: 244 } },
  ];
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer: dom.layer,
    getTargetRect: (_k, id) => targets.find(t => t.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => 0.4,
  });
  ctrl.store.addConnector({
    id: 'conn-bg-1',
    from: { kind: 'card', id: 'card-qa-file', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'left' },
    label: '핵심 설계 근거',
    state: 'active',
  });
  ctrl.store.addConnector({
    id: 'conn-bg-2',
    from: { kind: 'card', id: 'card-qa-chat', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'bottom' },
    label: '대화 참조 연결',
    state: 'active',
  });
  ctrl.syncAll();

  const pills = new Map(dom.root.querySelectorAll('.egd-desk-connector-pill').map(p => [p.getAttribute('data-connector-id'), p]));
  const p1 = pills.get('conn-bg-1');
  const p2 = pills.get('conn-bg-2');
  assert.ok(p1 && p2);

  // conn-bg-1 jammed by 96x96 minimized tile -> occluded cleanly!
  assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'conn-bg-1 overlapping 96x96 Layer-2 minimized tile is occluded');
  assert.equal(p1.hidden, true);

  // conn-bg-2 nudged cleanly ABOVE Memo's Layer-2 chrome bar (screen y < 352) and stays visible!
  assert.equal(p2.getAttribute('data-connector-occluded'), null, 'conn-bg-2 nudged clear of Memo chrome bar stays visible');
  const p2ScreenY = 130 + parseFloat(p2.style.top) * 0.4;
  assert.ok(p2ScreenY + 12 <= 352, `conn-bg-2 pill bottom (${(p2ScreenY + 12).toFixed(1)}) clears Memo chrome bar top (352)`);

  // Connect mode still reveals occluded pills
  ctrl.setConnectMode(true);
  assert.equal(p1.getAttribute('data-connector-occluded'), null, 'connect mode reveals tile-occluded pill');
  ctrl.setConnectMode(false);
  assert.equal(p1.getAttribute('data-connector-occluded'), 'true');
  ctrl.dispose();

  // 3) Matrix 4 1280x720 scroll-rail collision check
  const domRail = createMiniDom();
  domRail.root.setAttribute('data-egd-card-chrome-layer', '1');
  domRail.root.setAttribute('data-egd-chrome-layer-pill', '1');
  const l2Rail = domRail.doc.createElement('div');
  l2Rail.id = 'egd-card-chrome-layer';
  const railEl = domRail.doc.createElement('div');
  railEl.id = 'egd-card-scroll-rail';
  railEl.setAttribute('data-visible', '1');
  railEl.setRect({ left: 634, top: 185, width: 18, height: 420 });
  l2Rail.appendChild(railEl);
  domRail.viewport.appendChild(l2Rail);

  const railTargets = [
    { kind: 'card', id: 'card-qa-chat', rect: { x: 255, y: 185, width: 375, height: 420 } },
    { kind: 'card', id: 'card-qa-browser', rect: { x: 465, y: 112, width: 364, height: 269 } },
  ];
  const ctrlRail = Connectors.createCanvasConnectorController({
    document: domRail.doc,
    window: domRail.win,
    canvasLayer: domRail.layer,
    getTargetRect: (_k, id) => railTargets.find(t => t.id === id)?.rect || null,
    listTargets: () => railTargets,
    getZoom: () => 1,
  });
  ctrlRail.store.addConnector({
    id: 'conn-bg-2',
    from: { kind: 'card', id: 'card-qa-chat', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'bottom' },
    label: '대화 참조 연결',
    state: 'active',
  });
  ctrlRail.syncAll();
  const railPill = domRail.root.querySelector('.egd-desk-connector-pill');
  assert.equal(railPill.getAttribute('data-connector-occluded'), 'true', 'pill colliding with Layer-2 vertical scroll rail is occluded');
  ctrlRail.dispose();
});

test('CFM-05 [P1]: Connector pill invading own endpoint card body (even with LAYER_PILL=off) nudges onto clear Bezier segment or occludes when completely buried', () => {
  assert.equal(typeof Connectors.resolveConnectorPillClearOfObstacles, 'function', 'resolveConnectorPillClearOfObstacles exported');

  // Exact Matrix 2 geometry: Chat to the RIGHT of Browser, conn-bg-2 exits Chat right -> loops across Chat to Browser bottom
  const chatRect = { x: 816, y: 94, width: 365, height: 490 };
  const browserRect = { x: 438, y: 94, width: 364, height: 299 };
  const dom = createMiniDom();
  dom.root.setAttribute('data-egd-card-chrome-layer', '1');
  // Notice: data-egd-chrome-layer-pill is NOT set (default OFF!)

  const targets = [
    { kind: 'card', id: 'card-qa-chat', rect: chatRect },
    { kind: 'card', id: 'card-qa-browser', rect: browserRect },
  ];
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer: dom.layer,
    getTargetRect: (_k, id) => targets.find(t => t.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => 1,
  });
  ctrl.store.addConnector({
    id: 'conn-bg-2',
    from: { kind: 'card', id: 'card-qa-chat', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'bottom' },
    label: '대화 참조 연결',
    state: 'active',
  });
  ctrl.syncAll();

  const pill = dom.root.querySelector('.egd-desk-connector-pill');
  assert.ok(pill);
  const px = parseFloat(pill.style.left);
  const py = parseFloat(pill.style.top);
  const pillRect = { x: px - 50, y: py - 12, width: 100, height: 24 };
  assert.equal(rectOverlapArea(pillRect, chatRect), 0, `nudged pill (${px}, ${py}) has 0 px² overlap with Chat endpoint card`);
  assert.equal(rectOverlapArea(pillRect, browserRect), 0, `nudged pill (${px}, ${py}) has 0 px² overlap with Browser endpoint card`);
  assert.equal(pill.getAttribute('data-connector-occluded'), null, 'clear nudged pill remains visible');

  // Now add a 3rd card covering the clear Bezier segment too -> pill cannot escape endpoint/card invasion -> cleanly occluded!
  targets.push({ kind: 'card', id: 'card-block', rect: { x: 468, y: 396, width: 340, height: 205 } });
  ctrl.syncAll();
  const buriedPill = dom.root.querySelector('.egd-desk-connector-pill');
  assert.equal(buriedPill.getAttribute('data-connector-occluded'), 'true', 'buried pill with no clear curve segment is cleanly occluded instead of invading Chat table');
  assert.equal(buriedPill.hidden, true);

  // Connect mode still reveals it
  ctrl.setConnectMode(true);
  assert.equal(buriedPill.getAttribute('data-connector-occluded'), null);
  ctrl.dispose();
});

test('CFM-08 [P1]: #egd-side-dock-collapsed-tab yields (display: none) when #egd-hud is open, staying visible when HUD is hidden', () => {
  const editableCss = surfaceCss.slice(surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='));
  const rules = readCssRules(editableCss);
  const baseIdx = rules.findIndex(r => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual #egd-side-dock-collapsed-tab'));
  const yieldRule = rules.find(r => r.media.length === 0
    && r.selectors.some(s => s.includes('#egd-hud:not(.egd-hud-hidden') && s.endsWith('#egd-side-dock-collapsed-tab')));
  assert.ok(yieldRule, 'editable CSS declares #egd-side-dock-collapsed-tab yield rule when #egd-hud is open');
  assert.ok(baseIdx >= 0 && rules.indexOf(yieldRule) > baseIdx, 'yield rule follows base #egd-side-dock-collapsed-tab rule');
  assert.equal(Object.fromEntries(yieldRule.declarations).display, 'none');
  const sel = yieldRule.selectors.find(s => s.includes('#egd-hud:not(.egd-hud-hidden'));
  assert.match(sel, /^:root\.egd-design-virtual:has\(> #egd-hud:not\([^)]*\.egd-hud-hidden[^)]*\[hidden\][^)]*\)\) #egd-side-dock-collapsed-tab$/);
});

test('CFM-09 [P2]: File card toolbar project-connect button shrinks & ellipsizes cleanly inside 420px Side-Dock without overlapping 검사 명령 설정', () => {
  const editableCss = surfaceCss.slice(surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='));
  const rules = readCssRules(editableCss);
  const rigidIdx = rules.findIndex(r => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual .egd-file-card .egdesk-file-toolbar button'));
  const connRule = rules.find(r => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual .egd-file-card .egdesk-file-toolbar .egdesk-file-connections'));
  const btnRule = rules.find(r => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual .egd-file-card .egdesk-file-toolbar button.egdesk-file-project-connect'));

  assert.ok(connRule, 'editable CSS constrains .egdesk-file-connections container');
  assert.ok(btnRule, 'editable CSS allows button.egdesk-file-project-connect to shrink and ellipsize');
  assert.ok(rigidIdx >= 0 && rules.indexOf(btnRule) > rigidIdx, 'shrink rule follows Flow 40 flex: 0 0 auto rule');

  const connDecl = Object.fromEntries(connRule.declarations);
  assert.equal(connDecl['min-width'], '0');
  assert.equal(connDecl['max-width'], '100%');
  assert.equal(connDecl.overflow, 'hidden');

  const btnDecl = Object.fromEntries(btnRule.declarations);
  assert.equal(btnDecl.flex, '0 1 auto');
  assert.equal(btnDecl['min-width'], '0');
  assert.equal(btnDecl['max-width'], '100%');
  assert.equal(btnDecl.overflow, 'hidden');
  assert.equal(btnDecl['text-overflow'], 'ellipsis');
});

test('Frozen contracts & CSS/JS hygiene invariants preserved', () => {
  // 1) Frozen CSS L1..17856 untouched vs 2732dac1
  const cssHunks = execFileSync('git', ['diff', '--unified=0', '2732dac1', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const m of cssHunks.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    assert.ok(Number(m[1]) > 17856, `frozen CSS modified at line ${m[1]}`);
  }
  // 2) Frozen HTTP helper untouched
  const httpDiff = execFileSync('git', ['diff', '2732dac1', '--', 'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(httpDiff, '', 'helper/egdesk-desk-http.mjs must have 0B diff');

  // 3) EGD-DESIGN-V9-VISQAFIX clean: zero @container, zero semantic-level selectors, zero color literals, zero !important
  const visqaBlock = surfaceCss.slice(surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */'), surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */'));
  const bare = visqaBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /@container\b/i);
  assert.doesNotMatch(bare, /data-egd-semantic-level/);
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|!important|outline\s*:\s*none|backdrop-filter/i);

  // 4) Zero instanceof or bare timers in new connector helpers
  const occStart = connectorsSrc.indexOf('export const CANVAS_CONNECTOR_OCCLUDED_ATTR');
  const storeStart = connectorsSrc.indexOf('export function createCanvasConnectorStore', occStart);
  const occSlice = connectorsSrc.slice(occStart, storeStart);
  assert.doesNotMatch(occSlice, /\binstanceof\b|\b(?:setTimeout|setInterval)\s*\(/);
});
