// Lane P1 (임시 이름: EGDESK_CARD_CHROME_LAYER):
// Verifies the 3-layer separation principle:
//   Layer 1: Canvas (#egd-canvas-layer, follows camera zoom)
//   Layer 2: Card Chrome (#egd-card-chrome-layer inside #egd-canvas-viewport, outside #egd-canvas-layer, fixed screen size)
//   Layer 3: Desk HUD (screen-fixed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const modelDoc = readFileSync(path.join(appDir, 'docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  let nextRaf = 1;
  const rafQueue = new Map();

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
    if (s.startsWith('#')) return node.id === s.slice(1);
    if (s.startsWith('.')) return node.classList.contains(s.slice(1));
    const attrMatch = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = node.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return node.tagName.toLowerCase() === s.toLowerCase();
  }

  function matchesAny(node, selector) {
    return String(selector || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .some(part => matchesSimple(node, part));
  }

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
      this.title = '';
      this.value = '';
      this.listeners = new Map();
      this.captureListeners = new Map();
      this._id = '';
      this._classes = new Set();
      this._clickCount = 0;
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, force) {
          const on = force === undefined ? !self._classes.has(n) : !!force;
          if (on) self._classes.add(n);
          else self._classes.delete(n);
          return on;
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
    set className(v) {
      this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
    }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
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
    insertBefore(child, reference) {
      if (!reference) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const at = this.children.indexOf(reference);
      assert.notEqual(at, -1);
      this.children.splice(at, 0, child);
      child.parentNode = this;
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
    querySelector(selector) {
      const all = this.querySelectorAll(selector);
      return all[0] || null;
    }
    querySelectorAll(selector) {
      const out = [];
      const directOnly = String(selector).trim().startsWith(':scope > ');
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesAny(c, selector)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      if (!bag.has(type)) bag.set(type, new Set());
      bag.get(type).add(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      bag.get(type)?.delete(fn);
    }
    dispatch(type, init = {}) {
      let stopped = false;
      let stoppedImmediate = false;
      const ev = {
        type,
        button: 0,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; stoppedImmediate = true; },
        ...init,
      };
      const pathNodes = [];
      let cur = this;
      while (cur) {
        pathNodes.push(cur);
        cur = cur.parentNode;
      }
      // Capture phase (root -> target)
      for (let i = pathNodes.length - 1; i >= 0 && !stopped; i -= 1) {
        const node = pathNodes[i];
        ev.currentTarget = node;
        for (const fn of [...(node.captureListeners.get(type) || [])]) {
          fn(ev);
          if (stoppedImmediate) break;
        }
      }
      // Target + bubble phase (target -> root)
      for (let i = 0; i < pathNodes.length && !stopped; i += 1) {
        const node = pathNodes[i];
        ev.currentTarget = node;
        for (const fn of [...(node.listeners.get(type) || [])]) {
          fn(ev);
          if (stoppedImmediate) break;
        }
      }
      return ev;
    }
    click() {
      const ev = this.dispatch('click');
      if (!ev.defaultPrevented) this._clickCount += 1;
      return ev;
    }
  }

  const doc = {
    documentElement: null,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  doc.documentElement = new MiniElement('html');

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: () => ({ minWidth: '320px', minHeight: '250px' }),
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchWindow(type, init = {}) {
      const ev = { type, ...init };
      for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    },
    flushRaf() {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of batch) fn();
      return batch.length;
    },
    pendingRafCount() { return rafQueue.size; },
  };

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });

  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';

  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  return { doc, win, viewport, layer };
}

function makeMockCard(doc, {
  id,
  kind = 'chat',
  title = '개발 채팅',
  left = 120,
  top = 100,
  width = 480,
  height = 560,
  zIndex = 40010,
  resizable = true,
  withPin = true,
  withSidePanel = false,
  withMin = true,
  closeLabel = '카드 닫기',
} = {}) {
  const card = doc.createElement('div');
  card.id = id;
  card.className = `egd-canvas-card egd-desk-window egd-${kind}-card`;
  card.dataset.deskWindowKind = kind;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  card.style.zIndex = String(zIndex);

  const closeBtn = doc.createElement('span');
  closeBtn.className = 'egd-card-dot egd-card-dot-close egd-desk-window-control';
  closeBtn.setAttribute('aria-label', closeLabel);
  closeBtn.title = closeLabel;

  const minBtn = doc.createElement('span');
  minBtn.className = 'egd-card-dot egd-card-dot-min egd-desk-window-control';
  minBtn.setAttribute('aria-label', '카드 접기');
  minBtn.setAttribute('aria-expanded', 'true');
  minBtn.hidden = !withMin;

  const maxBtn = doc.createElement('span');
  maxBtn.className = 'egd-card-dot egd-card-dot-max egd-desk-window-control';
  maxBtn.setAttribute('aria-label', '카드 최대화');
  maxBtn.setAttribute('aria-pressed', 'false');

  const pinBtn = withPin ? doc.createElement('button') : null;
  if (pinBtn) {
    pinBtn.className = 'egd-desk-window-pin-side';
    pinBtn.setAttribute('data-testid', 'window-pin-side-dock');
    pinBtn.setAttribute('aria-label', '사이드에 고정');
    pinBtn.title = '오른쪽 사이드 패널에 1배 크기로 고정합니다';
  }

  const sidePanelBtn = withSidePanel ? doc.createElement('button') : null;
  if (sidePanelBtn) {
    sidePanelBtn.className = 'egd-chat-card-action';
    sidePanelBtn.setAttribute('data-testid', 'chat-move-to-panel');
    sidePanelBtn.setAttribute('aria-label', '오른쪽 패널로 옮기기');
  }

  if (kind === 'chat') {
    const head = doc.createElement('div');
    head.className = 'egd-chat-card-head';
    const header = doc.createElement('div');
    header.className = 'egd-chat-card-header';
    const titleEl = doc.createElement('div');
    titleEl.className = 'egd-chat-card-title';
    titleEl.textContent = title;
    header.appendChild(closeBtn);
    header.appendChild(minBtn);
    header.appendChild(maxBtn);
    header.appendChild(titleEl);
    if (pinBtn) header.appendChild(pinBtn);
    if (sidePanelBtn) header.appendChild(sidePanelBtn);
    head.appendChild(header);
    card.appendChild(head);

    const body = doc.createElement('div');
    body.className = 'egd-chat-card-body';
    const convHead = doc.createElement('div');
    convHead.className = 'egd-codex-conversation-hud-head';
    const moreBtn = doc.createElement('button');
    moreBtn.className = 'egd-codex-conversation-menu-trigger';
    moreBtn.setAttribute('aria-label', '대화 메뉴');
    convHead.appendChild(moreBtn);
    body.appendChild(convHead);
    card.appendChild(body);
  } else {
    const header = doc.createElement('div');
    header.className = 'egd-card-header egd-desk-window-header';
    const topbar = doc.createElement('div');
    topbar.className = 'egd-card-topbar egd-desk-window-titlebar';
    const titleEl = doc.createElement('strong');
    const titleClass = {
      browser: 'egd-card-page-title',
      terminal: 'egd-terminal-title',
      file: 'egd-file-card-title',
      memo: 'egd-memo-title',
      ontology: 'egd-ontology-title',
      settings: 'egd-settings-title',
    }[kind] || 'egd-card-page-title';
    titleEl.className = titleClass;
    titleEl.textContent = title;
    topbar.appendChild(closeBtn);
    topbar.appendChild(minBtn);
    topbar.appendChild(maxBtn);
    topbar.appendChild(titleEl);
    if (pinBtn) topbar.appendChild(pinBtn);
    header.appendChild(topbar);
    if (kind === 'browser' || kind === 'memo') {
      const toolbar = doc.createElement('div');
      toolbar.className = 'egd-card-toolbar egd-desk-window-toolbar';
      header.appendChild(toolbar);
    }
    card.appendChild(header);
    const body = doc.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body';
    card.appendChild(body);
  }

  const resizeHits = [];
  if (resizable) {
    const hit = doc.createElement('div');
    hit.className = 'egd-card-resize-hit egd-card-resize-hit-se';
    hit.setAttribute('data-edges', JSON.stringify({ bottom: true, right: true }));
    card.appendChild(hit);
    resizeHits.push(hit);
  }
  card._deskWindowShell = { resizeHits };
  return { card, closeBtn, minBtn, maxBtn, pinBtn, sidePanelBtn };
}

test('1. Flag registration: EGDESK_CARD_CHROME_LAYER is default-on in bridge with opt-out and listed in BRIDGE_COMPOSITION', () => {
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes(CardChromeLayer.CARD_CHROME_LAYER_FLAG),
    'BRIDGE_COMPOSITION.notReproduced.flags must list EGDESK_CARD_CHROME_LAYER',
  );
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const capPattern = /\.\.\.\((isDefaultOnFlag\(process\.env\.EGDESK_CARD_CHROME_LAYER\)\s*\?\s*\{\s*cardChromeLayer:\s*true\s*\}\s*:\s*\{\})\),/;
  const match = bridgeSrc.match(capPattern);
  assert.ok(match, 'bridge must expose cardChromeLayer via isDefaultOnFlag(process.env.EGDESK_CARD_CHROME_LAYER)');

  const evalCap = (envVal) => new Function('process', `${helperDecl}; return { ...(${match[1]}) };`)({
    env: envVal === undefined ? {} : { EGDESK_CARD_CHROME_LAYER: envVal },
  });
  assert.deepEqual(evalCap(undefined), { cardChromeLayer: true });
  assert.deepEqual(evalCap('on'), { cardChromeLayer: true });
  for (const offVal of ['off', '0', 'false', 'no', 'disabled']) {
    assert.deepEqual(evalCap(offVal), {}, `EGDESK_CARD_CHROME_LAYER=${offVal} must turn capability off`);
  }
  assert.equal(CardChromeLayer.isCardChromeLayerCapEnabled({ capabilities: { cardChromeLayer: true } }), true);
  assert.equal(CardChromeLayer.isCardChromeLayerCapEnabled({ capabilities: {} }), false);
});

test('2. 3-layer principle is fixed in VIEWPORT_LAYOUT_INTERACTION_MODEL.md and CSS block obeys EGD-DESIGN-V9-CHROMELAYER & token-only contract', () => {
  assert.match(modelDoc, /층 1 캔버스\(줌 따라감\)/);
  assert.match(modelDoc, /층 2 카드 크롬\(화면 고정 크기, 카드 위치 추적\)/);
  assert.match(modelDoc, /층 3 데스크 HUD\(화면 고정\)/);

  const begin = '/* EGD-DESIGN-V9-CHROMELAYER-BEGIN */';
  const end = '/* EGD-DESIGN-V9-CHROMELAYER-END */';
  const virtualEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const i = surfaceCss.indexOf(begin);
  const j = surfaceCss.indexOf(end);
  const vEnd = surfaceCss.indexOf(virtualEnd);
  assert.ok(i > 0 && j > i, 'EGD-DESIGN-V9-CHROMELAYER CSS block markers must exist');
  assert.ok(j < vEnd, 'block stays before EGD-DESIGN-VIRTUAL-END');
  // Round 20261215 (Main): several lanes add V9 blocks before the look end, so CHROMELAYER is followed only by other V9 marked blocks.
  assert.equal(surfaceCss.slice(j + end.length, vEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only V9 marked blocks sit between CHROMELAYER and EGD-DESIGN-VIRTUAL-END');
  const block = surfaceCss.slice(i, j + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'no raw #hex in V9-CHROMELAYER CSS');
  assert.doesNotMatch(bare, /\brgba?\s*\(/i, 'no raw rgb/rgba in V9-CHROMELAYER CSS');
  assert.doesNotMatch(bare, /outline\s*:\s*none/i, 'no outline: none in V9-CHROMELAYER CSS');
  assert.doesNotMatch(bare, /!important/, 'no !important in V9-CHROMELAYER CSS');
  assert.doesNotMatch(bare, /backdrop-filter/, 'no backdrop-filter in V9-CHROMELAYER CSS');
  assert.doesNotMatch(bare, /prefers-reduced-motion/, 'no @media (prefers-reduced-motion) inside V9-CHROMELAYER block');
  const rules = readCssRules(block);
  assert.ok(rules.length > 0, 'V9-CHROMELAYER block must contain CSS rules');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `selector must start with :root.egd-design-virtual: ${sel}`);
    }
  }
});

test('3. Layer 2 DOM sits inside #egd-canvas-viewport and OUTSIDE #egd-canvas-layer; rAF coalesces updates', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 40, y: 60 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat-1', cardFullscreen: null };
  const { card } = makeMockCard(doc, { id: 'card-chat-1', kind: 'chat', title: '개발 채팅', withSidePanel: true });
  layer.appendChild(card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
  });

  // Initial rAF coalescing
  ctrl.scheduleSync();
  ctrl.scheduleSync();
  ctrl.scheduleSync();
  assert.equal(win.pendingRafCount(), 1, 'multiple scheduleSync calls must coalesce into one rAF');
  win.flushRaf();

  assert.equal(ctrl.host.parentNode, viewport, '#egd-card-chrome-layer must be inside #egd-canvas-viewport');
  assert.equal(layer.contains(ctrl.host), false, '#egd-card-chrome-layer must be OUTSIDE #egd-canvas-layer');
  assert.equal(doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), '1');

  const item = ctrl.getItemForCard('card-chat-1');
  assert.ok(item, 'chrome item created for chat card');
  assert.equal(layer.contains(item), false, 'chrome item must be outside #egd-canvas-layer');
  assert.equal(item.style.left, '160px'); // pan 40 + 120 * 1
  assert.equal(item.style.top, '160px');  // pan 60 + 100 * 1
  assert.equal(item.style.width, '480px');
  assert.equal(item.style.height, '560px');

  // Verify zoom 0.4 -> 1 -> 2 tracks card screen rect while bar height constant stays 32px
  for (const z of [0.4, 1, 2]) {
    camera.zoom = z;
    ctrl.scheduleSync();
    win.flushRaf();
    assert.equal(item.style.width, `${Math.round(480 * z * 10) / 10}px`);
    assert.equal(item.style.height, `${Math.round(560 * z * 10) / 10}px`);
    const layout = CardChromeLayer.computeChromeLayoutState(
      CardChromeLayer.computeCardScreenRect(card, { left: 0, top: 0 }, camera),
    );
    assert.equal(layout.barHeight, 32, `bar height stays fixed 32px at zoom ${z}`);
  }

  ctrl.destroy();
});

test('4. Chat card: content mousedown never starts move; chrome handle moves card; window buttons reuse aria-label & actions', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 2 };
  const state = { pan: camera.pan, zoom: 2, activeEntityId: null, cardFullscreen: null };
  const dirtyReasons = [];
  const { card, closeBtn, minBtn, maxBtn, pinBtn, sidePanelBtn } = makeMockCard(doc, {
    id: 'card-chat-2',
    kind: 'chat',
    title: '대화 테스트',
    left: 100,
    top: 100,
    width: 460,
    height: 520,
    withPin: true,
    withSidePanel: true,
  });
  layer.appendChild(card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    markAgendaDirty: (reason) => dirtyReasons.push(reason),
  });
  ctrl.syncNow();

  // Content targets MUST block move when Layer 2 chrome is active
  const convHead = card.querySelector('.egd-codex-conversation-hud-head');
  const moreBtn = card.querySelector('.egd-codex-conversation-menu-trigger');
  const legacyHeader = card.querySelector('.egd-chat-card-header');
  assert.equal(CardChromeLayer.isCardContentMoveBlocked({ enabled: true, target: convHead }), true);
  assert.equal(CardChromeLayer.isCardContentMoveBlocked({ enabled: true, target: moreBtn }), true);
  assert.equal(CardChromeLayer.isCardContentMoveBlocked({ enabled: true, target: legacyHeader }), true);
  assert.equal(card.querySelector('.egd-chat-card-body').contains(moreBtn), true, 'chat ... menu stays inside card body');

  // Chrome handle mousedown DOES move card (scaled by camera zoom = 2)
  const item = ctrl.getItemForCard('card-chat-2');
  const grip = item.querySelector('.egd-card-chrome-grip');
  assert.equal(CardChromeLayer.isCardContentMoveBlocked({ enabled: true, target: grip }), false);
  grip.dispatch('mousedown', { button: 0, clientX: 200, clientY: 200 });
  win.dispatchWindow('mousemove', { clientX: 300, clientY: 260 }); // +100px / 2 = +50 world, +60px / 2 = +30 world
  win.dispatchWindow('mouseup');
  assert.equal(card.style.left, '150px');
  assert.equal(card.style.top, '130px');
  assert.ok(dirtyReasons.includes('move-card'));

  // Window buttons mirror aria-labels and delegate clicks to original buttons
  const checks = [
    ['[data-chrome-action="maximize"]', maxBtn, '카드 최대화'],
    ['[data-chrome-action="pin"]', pinBtn, '사이드에 고정'],
    ['[data-chrome-action="sidepanel"]', sidePanelBtn, '오른쪽 패널로 옮기기'],
    ['[data-chrome-action="minimize"]', minBtn, '카드 접기'],
    ['[data-chrome-action="close"]', closeBtn, '카드 닫기'],
  ];
  for (const [sel, origBtn, expectedLabel] of checks) {
    const chromeBtn = item.querySelector(sel);
    assert.ok(chromeBtn && !chromeBtn.hidden, `${sel} must be visible`);
    assert.equal(chromeBtn.getAttribute('aria-label'), expectedLabel);
    chromeBtn.click();
    assert.equal(origBtn._clickCount, 1, `${sel} must invoke source button`);
  }

  // Verify surface JS guards block in-card move when cardChromeLayerOn() is true
  assert.match(surfaceJs, /if \(typeof cardChromeLayerOn === 'function' && cardChromeLayerOn\(\) && !ev\.target\?\.closest\?\.\('\.egd-minimized-tile'\)\) return;/);
  assert.match(surfaceJs, /if \(typeof cardChromeLayerOn === 'function' && cardChromeLayerOn\(\)\) return; \/\/ Lane P1/);

  ctrl.destroy();
});

test('5. All card types (browser, terminal, file, memo, ontology), Layer 2 resize, narrow collapse < 120px, fullscreen & side-dock', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };

  const browser = makeMockCard(doc, { id: 'c-browser', kind: 'browser', title: 'example.com', left: 20, top: 80, width: 500, height: 400 });
  const terminal = makeMockCard(doc, { id: 'c-term', kind: 'terminal', title: '터미널', closeLabel: '터미널 닫기', left: 560, top: 80, width: 420, height: 320 });
  const file = makeMockCard(doc, { id: 'c-file', kind: 'file', title: '파일', left: 20, top: 520, width: 480, height: 360 });
  const memo = makeMockCard(doc, { id: 'c-memo', kind: 'memo', title: '메모', left: 560, top: 520, width: 260, height: 220, resizable: false });
  const onto = makeMockCard(doc, { id: 'c-onto', kind: 'ontology', title: '온톨로지', left: 860, top: 80, width: 680, height: 440 });
  const sideDocked = makeMockCard(doc, { id: 'c-docked', kind: 'chat', title: '고정 대화' });
  sideDocked.card.classList.add('egd-side-dock-card');

  for (const c of [browser, terminal, file, memo, onto, sideDocked]) layer.appendChild(c.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
  });
  ctrl.syncNow();

  // Side-dock card must NOT get Layer 2 chrome
  assert.equal(ctrl.getItemForCard('c-docked'), null, 'side-dock cards must not get Layer 2 chrome');
  assert.equal(ctrl.getEntryCount(), 5);
  assert.equal(ctrl.getItemForCard('c-browser').querySelector('.egd-card-chrome-title').textContent, 'example.com');
  assert.equal(ctrl.getItemForCard('c-term').querySelector('[data-chrome-action="close"]').getAttribute('aria-label'), '터미널 닫기');
  assert.equal(ctrl.getItemForCard('c-file').querySelector('.egd-card-chrome-title').textContent, '파일');
  assert.equal(ctrl.getItemForCard('c-onto').querySelector('.egd-card-chrome-title').textContent, '온톨로지');

  const origin = () => ctrl.getItemForCard('c-onto').querySelector('.egd-card-chrome-origin');
  assert.equal(origin(), null);
  onto.card._agentMark = { placement: 'new', by: 'Codex' };
  ctrl.syncNow();
  assert.equal(origin().textContent, 'AI가 놓음');
  assert.equal(ctrl.getItemForCard('c-onto').querySelector('.egd-card-chrome-title').textContent, '온톨로지');
  for (const marker of [{ placement: 'reopened' }, { by: 'AI' }, null]) {
    onto.card._agentMark = marker;
    ctrl.syncNow();
    assert.equal(origin(), null, '다시 연 카드와 출처가 불분명한 카드에는 표시하지 않는다');
  }

  // Memo is fixed-frame (not resizable); Browser is resizable via Layer 2 SE handle
  assert.equal(ctrl.getItemForCard('c-memo').getAttribute('data-resizable'), '0');
  const browserItem = ctrl.getItemForCard('c-browser');
  assert.equal(browserItem.getAttribute('data-resizable'), '1');
  const seHit = browserItem.querySelector('.egd-card-chrome-resize-se');
  seHit.dispatch('mousedown', { button: 0, clientX: 520, clientY: 480 });
  win.dispatchWindow('mousemove', { clientX: 600, clientY: 530 });
  win.dispatchWindow('mouseup');
  assert.equal(browser.card.style.width, '580px');
  assert.equal(browser.card.style.height, '450px');

  // Narrow collapse (< 120px screen width): zoom 0.2 -> memo width 260 * 0.2 = 52px < 120px
  camera.zoom = 0.2;
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('c-memo').getAttribute('data-narrow'), '1');
  assert.equal(ctrl.getItemForCard('c-browser').getAttribute('data-narrow'), '1'); // 580 * 0.2 = 116px < 120px
  assert.equal(ctrl.getItemForCard('c-onto').getAttribute('data-narrow'), '0');    // 680 * 0.2 = 136px >= 120px

  // Fullscreen / Focus mode coexistence: chrome bar never docks inside top to cover card content, hides resize
  camera.zoom = 1;
  browser.card.classList.add('egd-card-fullscreen');
  browser.card.style.left = '0px';
  browser.card.style.top = '0px';
  browser.card.style.width = '1280px';
  browser.card.style.height = '720px';
  state.cardFullscreen = { cardId: 'c-browser', mode: 'focus' };
  ctrl.syncNow();
  assert.equal(browserItem.getAttribute('data-fullscreen'), '1');
  assert.equal(browserItem.getAttribute('data-dock-inside-top'), '0');
  assert.equal(browserItem.getAttribute('data-resizable'), '0');

  // Flag OFF cleans up cleanly
  ctrl.setEnabled(false);
  assert.equal(ctrl.getEntryCount(), 0);
  assert.equal(ctrl.host.hidden, true);
  assert.equal(doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);

  ctrl.destroy();
});

test('6. Headless Gecko layout proof: chrome bar height & button size stay identical at zoom 0.4, 1.0, and 2.0 while card content scales, and <120px collapses to grip only', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-layer-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const result = await gecko.eval(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-chat-header-single-line', '1');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    viewport.appendChild(layer);

    const chromeLayer = document.createElement('div');
    chromeLayer.id = 'egd-card-chrome-layer';
    chromeLayer.className = 'egd-card-chrome-layer';
    viewport.appendChild(chromeLayer);
    document.body.appendChild(viewport);

    // Chat card inside #egd-canvas-layer
    const chatCard = document.createElement('div');
    chatCard.id = 'test-chat-card';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active';
    chatCard.style.cssText = 'position:absolute; left:160px; top:120px; width:472px; height:520px;';
    chatCard.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-card-dot egd-card-dot-close"></span></div></div>' +
      '<div class="egd-chat-card-body"><div class="egd-codex-conversation-hud-head"><div class="egd-codex-conversation-hud-title">개발 채팅</div><button class="egd-codex-conversation-menu-trigger" aria-label="대화 메뉴">…</button></div></div>';
    layer.appendChild(chatCard);

    // Layer 2 chrome item outside #egd-canvas-layer
    const item = document.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', 'test-chat-card');
    item.setAttribute('data-active', '1');
    item.innerHTML =
      '<div class="egd-card-chrome-bar">' +
        '<div class="egd-card-chrome-grip"></div>' +
        '<span class="egd-card-chrome-kind-icon"></span>' +
        '<div class="egd-card-chrome-title">개발 채팅</div>' +
        '<div class="egd-card-chrome-actions">' +
          '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-max" aria-label="카드 최대화"></button>' +
          '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-close" aria-label="카드 닫기"></button>' +
        '</div>' +
      '</div>';
    chromeLayer.appendChild(item);

    const samples = [];
    for (const z of [0.4, 1.0, 2.0]) {
      layer.style.transform = 'translate(40px, 80px) scale(' + z + ')';
      viewport.style.setProperty('--egd-camera-zoom', String(z));
      const vpRect = viewport.getBoundingClientRect();
      const cardRect = chatCard.getBoundingClientRect();
      const left = cardRect.left - vpRect.left;
      const top = cardRect.top - vpRect.top;
      item.style.left = left + 'px';
      item.style.top = top + 'px';
      item.style.width = cardRect.width + 'px';
      item.style.height = cardRect.height + 'px';
      item.setAttribute('data-narrow', cardRect.width < 120 ? '1' : '0');

      const barRect = item.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
      const btnRect = item.querySelector('.egd-card-chrome-btn-close').getBoundingClientRect();
      const legacyHeaderDisplay = getComputedStyle(chatCard.querySelector('.egd-chat-card-header')).display;
      const moreRect = chatCard.querySelector('.egd-codex-conversation-menu-trigger').getBoundingClientRect();
      samples.push({
        zoom: z,
        inCanvasLayer: layer.contains(item),
        barHeight: Math.round(barRect.height * 10) / 10,
        btnWidth: Math.round(btnRect.width * 10) / 10,
        btnHeight: Math.round(btnRect.height * 10) / 10,
        cardWidth: Math.round(cardRect.width * 10) / 10,
        moreWidth: Math.round(moreRect.width * 10) / 10,
        legacyHeaderDisplay,
      });
    }

    // Narrow collapse check (< 120px)
    layer.style.transform = 'translate(40px, 80px) scale(0.2)';
    const narrowCardRect = chatCard.getBoundingClientRect();
    item.style.width = narrowCardRect.width + 'px';
    item.setAttribute('data-narrow', narrowCardRect.width < 120 ? '1' : '0');
    const narrowState = {
      width: Math.round(narrowCardRect.width * 10) / 10,
      titleDisplay: getComputedStyle(item.querySelector('.egd-card-chrome-title')).display,
      actionsDisplay: getComputedStyle(item.querySelector('.egd-card-chrome-actions')).display,
      gripDisplay: getComputedStyle(item.querySelector('.egd-card-chrome-grip')).display,
    };

    return { samples, narrowState };
  })()`);

  assert.equal(result.samples.length, 3);
  for (const s of result.samples) {
    assert.equal(s.inCanvasLayer, false, `zoom ${s.zoom}: chrome must stay outside #egd-canvas-layer`);
    assert.equal(s.barHeight, 32, `zoom ${s.zoom}: chrome bar height must stay 32px`);
    assert.equal(s.btnWidth, 22, `zoom ${s.zoom}: chrome button width must stay 22px`);
    assert.equal(s.btnHeight, 22, `zoom ${s.zoom}: chrome button height must stay 22px`);
    assert.equal(s.legacyHeaderDisplay, 'none', `zoom ${s.zoom}: duplicate legacy chat header hidden`);
  }
  // Content scales monotonically with zoom (0.4 < 1.0 < 2.0)
  assert.ok(result.samples[0].cardWidth < result.samples[1].cardWidth && result.samples[1].cardWidth < result.samples[2].cardWidth);
  assert.ok(result.samples[0].moreWidth < result.samples[1].moreWidth && result.samples[1].moreWidth < result.samples[2].moreWidth);

  // Narrow collapse (< 120px): hides title & actions, keeps grip
  assert.ok(result.narrowState.width < 120);
  assert.equal(result.narrowState.titleDisplay, 'none');
  assert.equal(result.narrowState.actionsDisplay, 'none');
  assert.notEqual(result.narrowState.gripDisplay, 'none');
});

test('7. P1F-a: Legacy in-card controls & header drag disabled when chrome layer is ON (single entry via Layer 2), restored when OFF; drag allowlist only permits grip & title; density tiers & 2x top-edge rule', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };
  const { card, closeBtn, minBtn, maxBtn, pinBtn, sidePanelBtn } = makeMockCard(doc, {
    id: 'card-chat-p1fa',
    kind: 'chat',
    title: '화면 캡처 점검 대화',
    left: 100,
    top: 100,
    width: 472,
    height: 540,
    withPin: true,
    withSidePanel: true,
  });
  layer.appendChild(card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
  });
  ctrl.syncNow();

  // Direct clicks on legacy in-card window controls MUST be blocked while Layer 2 chrome is ON
  for (const legacyBtn of [maxBtn, closeBtn, minBtn, pinBtn, sidePanelBtn]) {
    const ev = legacyBtn.click();
    assert.equal(ev.defaultPrevented, true, `legacy control ${legacyBtn.className} click must be prevented when chrome layer is ON`);
    assert.equal(legacyBtn._clickCount, 0, `legacy control ${legacyBtn.className} must not fire directly when chrome layer is ON`);
  }

  // Layer 2 chrome focus button (testid="window-focus") & close button ARE the single entry point
  const item = ctrl.getItemForCard('card-chat-p1fa');
  const chromeFocusBtn = item.querySelector('[data-testid="window-focus"]');
  assert.ok(chromeFocusBtn && !chromeFocusBtn.hidden, 'Layer 2 focus/maximize button exposes data-testid="window-focus"');
  chromeFocusBtn.click();
  assert.equal(maxBtn._clickCount, 1, 'Layer 2 focus button triggers card action cleanly');
  item.querySelector('.egd-card-chrome-btn-close').click();
  assert.equal(closeBtn._clickCount, 1, 'Layer 2 close button triggers card action cleanly');

  // Strict drag allowlist: ONLY grip & title start drag; kind-icon, actions, buttons, bare bar without handle coords do NOT
  const grip = item.querySelector('.egd-card-chrome-grip');
  const title = item.querySelector('.egd-card-chrome-title');
  const kindIcon = item.querySelector('.egd-card-chrome-kind-icon');
  const bar = item.querySelector('.egd-card-chrome-bar');
  const actions = item.querySelector('.egd-card-chrome-actions');
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(grip), true);
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(title), true);
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(kindIcon), false);
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(actions), false);
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(chromeFocusBtn), false);
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(bar), false);

  // Clicking kind-icon does NOT move the card
  kindIcon.dispatch('mousedown', { button: 0, clientX: 120, clientY: 80 });
  win.dispatchWindow('mousemove', { clientX: 220, clientY: 160 });
  win.dispatchWindow('mouseup');
  assert.equal(card.style.left, '100px', 'dragging kind-icon must not move card');
  assert.equal(card.style.top, '100px', 'dragging kind-icon must not move card');

  // Dragging title DOES move the card
  title.dispatch('mousedown', { button: 0, clientX: 150, clientY: 80 });
  win.dispatchWindow('mousemove', { clientX: 190, clientY: 110 });
  win.dispatchWindow('mouseup');
  assert.equal(card.style.left, '140px', 'dragging title must move card');
  assert.equal(card.style.top, '130px', 'dragging title must move card');

  // Density tiers across widths: <120 narrow, 120..149 tight, 150..259 compact (0.4x chat = 188.8px), >=260 full
  assert.equal(CardChromeLayer.computeChromeLayoutState({ left: 0, top: 100, right: 100, bottom: 200, width: 100, height: 100 }).density, 'narrow');
  assert.equal(CardChromeLayer.computeChromeLayoutState({ left: 0, top: 100, right: 136, bottom: 200, width: 136, height: 100 }).density, 'tight');
  assert.equal(CardChromeLayer.computeChromeLayoutState({ left: 0, top: 100, right: 188.8, bottom: 316, width: 188.8, height: 216 }).density, 'compact');
  assert.equal(CardChromeLayer.computeChromeLayoutState({ left: 0, top: 100, right: 472, bottom: 640, width: 472, height: 540 }).density, 'full');

  // General 2x zoom top-edge rule: when card top scrolls above viewport, bar stays above card top (never docks inside)
  const zoomedOffTop = CardChromeLayer.computeChromeLayoutState({ left: 40, top: -120, right: 984, bottom: 960, width: 944, height: 1080 });
  assert.equal(zoomedOffTop.dockInsideTop, false, 'chrome bar must never drop inside card content at 2x');
  assert.equal(zoomedOffTop.topEdgeClipped, true, 'reports top-edge clipped state while preserving non-overlap');

  // When flag is turned OFF, legacy in-card controls work again unchanged
  ctrl.setEnabled(false);
  const offEv = maxBtn.click();
  assert.equal(offEv.defaultPrevented, false, 'flag OFF restores legacy .egd-card-dot-max click');
  assert.equal(maxBtn._clickCount, 2);

  ctrl.destroy();
});

test('8. P1F-a: EGD-DESIGN-V9-CHROMEBROWSER CSS block obeys token-only and :root.egd-design-virtual scoping contract', () => {
  const begin = '/* EGD-DESIGN-V9-CHROMEBROWSER-BEGIN */';
  const end = '/* EGD-DESIGN-V9-CHROMEBROWSER-END */';
  const virtualEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const i = surfaceCss.indexOf(begin);
  const j = surfaceCss.indexOf(end);
  const vEnd = surfaceCss.indexOf(virtualEnd);
  assert.ok(i > 0 && j > i && j < vEnd, 'EGD-DESIGN-V9-CHROMEBROWSER block exists before EGD-DESIGN-VIRTUAL-END');
  const block = surfaceCss.slice(i, j + end.length);
  assert.match(block, /임시 이름/, 'CHROMEBROWSER block includes 임시 이름 comment');
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|outline\s*:\s*none|!important|backdrop-filter|prefers-reduced-motion/i);
  const rules = readCssRules(block);
  assert.ok(rules.length >= 4, 'CHROMEBROWSER block defines browser scale & compact head overrides');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `selector must start with :root.egd-design-virtual: ${sel}`);
    }
  }
});

test('9. P1F-a Headless Gecko proof: Focus end non-overlap, 0.4x title min width, legacy buttons disabled, ontology/settings resize vs close non-overlap, cursors, browser zoom compensation off', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-p1fa-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const chatWorld = { x: 800, y: 54, width: 472, height: 580 };
  const focusPose = CameraFocus.computeCameraFocusPose(chatWorld, { left: 0, top: 0, width: 1280, height: 720 }, 4, {
    chromeBarHeight: CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX,
  });

  const result = await gecko.eval(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-chat-header-single-line', '1');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0;';
    viewport.appendChild(layer);

    const chromeLayer = document.createElement('div');
    chromeLayer.id = 'egd-card-chrome-layer';
    chromeLayer.className = 'egd-card-chrome-layer';
    viewport.appendChild(chromeLayer);
    document.body.appendChild(viewport);

    const rectOverlapArea = (a, b) => {
      const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Math.round(ix * iy * 100) / 100;
    };

    const makeChromeItem = (id, titleText) => {
      const item = document.createElement('div');
      item.className = 'egd-card-chrome-item';
      item.setAttribute('data-card-id', id);
      item.setAttribute('data-active', '1');
      item.innerHTML =
        '<div class="egd-card-chrome-bar">' +
          '<div class="egd-card-chrome-grip" data-chrome-drag="1"></div>' +
          '<span class="egd-card-chrome-kind-icon"></span>' +
          '<div class="egd-card-chrome-title" data-chrome-drag="1">' + titleText + '</div>' +
          '<div class="egd-card-chrome-actions">' +
            '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-max" data-testid="window-focus" aria-label="카드 최대화"></button>' +
            '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-pin" aria-label="사이드에 고정"></button>' +
            '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-sidepanel" aria-label="오른쪽 패널로 옮기기"></button>' +
            '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-min" aria-label="카드 접기"></button>' +
            '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-close" aria-label="카드 닫기"></button>' +
          '</div>' +
        '</div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-n"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-e"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-s"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-w"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-nw"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-ne"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-se"></div>' +
        '<div class="egd-card-chrome-resize egd-card-chrome-resize-sw"></div>';
      chromeLayer.appendChild(item);
      return item;
    };

    // (1) Focus View end state: chat card framed with chrome bar top clearance
    const focusPose = ${JSON.stringify(focusPose)};
    const chatCard = document.createElement('div');
    chatCard.id = 'focus-chat';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-card-fullscreen';
    chatCard.style.cssText = 'position:absolute; left:800px; top:54px; width:472px; height:580px;';
    chatCard.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-card-dot egd-card-dot-close"></span><span class="egd-card-dot egd-card-dot-max"></span></div></div>' +
      '<div class="egd-chat-card-body"><div class="egd-codex-conversation-hud-head" style="height:40px;"><div class="egd-codex-conversation-hud-title">화면 캡처 점검 대화</div></div></div>';
    layer.appendChild(chatCard);
    layer.style.transform = 'translate(' + focusPose.pan.x + 'px, ' + focusPose.pan.y + 'px) scale(' + focusPose.zoom + ')';

    const chatItem = makeChromeItem('focus-chat', '화면 캡처 점검 대화');
    const chatRect = chatCard.getBoundingClientRect();
    chatItem.style.left = chatRect.left + 'px';
    chatItem.style.top = chatRect.top + 'px';
    chatItem.style.width = chatRect.width + 'px';
    chatItem.style.height = chatRect.height + 'px';
    chatItem.setAttribute('data-fullscreen', '1');
    chatItem.setAttribute('data-dock-inside-top', '0');
    chatItem.setAttribute('data-chrome-density', 'full');

    const focusBarRect = chatItem.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const focusHudRect = chatCard.querySelector('.egd-codex-conversation-hud-head').getBoundingClientRect();
    const legacyDotMaxStyle = getComputedStyle(chatCard.querySelector('.egd-card-dot-max'));
    const focusCheck = {
      barTop: Math.round(focusBarRect.top * 10) / 10,
      barBottom: Math.round(focusBarRect.bottom * 10) / 10,
      cardTop: Math.round(chatRect.top * 10) / 10,
      overlapWithCard: rectOverlapArea(focusBarRect, chatRect),
      overlapWithChatHud: rectOverlapArea(focusBarRect, focusHudRect),
      legacyDotMaxDisplay: legacyDotMaxStyle.display,
      legacyDotMaxPointerEvents: legacyDotMaxStyle.pointerEvents,
    };

    // (2) 0.4x narrow card title width (188.8px compact) + 130px tight
    chatItem.style.left = '120px';
    chatItem.style.top = '120px';
    chatItem.style.width = '188.8px';
    chatItem.style.height = '216px';
    chatItem.setAttribute('data-chrome-density', 'compact');
    const compactTitleRect = chatItem.querySelector('.egd-card-chrome-title').getBoundingClientRect();
    const compactCheck = {
      titleWidth: Math.round(compactTitleRect.width * 10) / 10,
      pinDisplay: getComputedStyle(chatItem.querySelector('.egd-card-chrome-btn-pin')).display,
      sidepanelDisplay: getComputedStyle(chatItem.querySelector('.egd-card-chrome-btn-sidepanel')).display,
      minDisplay: getComputedStyle(chatItem.querySelector('.egd-card-chrome-btn-min')).display,
      maxWidth: Math.round(chatItem.querySelector('.egd-card-chrome-btn-max').getBoundingClientRect().width * 10) / 10,
      closeWidth: Math.round(chatItem.querySelector('.egd-card-chrome-btn-close').getBoundingClientRect().width * 10) / 10,
    };

    chatItem.style.width = '130px';
    chatItem.setAttribute('data-chrome-density', 'tight');
    const tightCheck = {
      titleWidth: Math.round(chatItem.querySelector('.egd-card-chrome-title').getBoundingClientRect().width * 10) / 10,
      maxDisplay: getComputedStyle(chatItem.querySelector('.egd-card-chrome-btn-max')).display,
      closeWidth: Math.round(chatItem.querySelector('.egd-card-chrome-btn-close').getBoundingClientRect().width * 10) / 10,
    };

    // (4) Ontology & Settings resize-hit vs close button non-overlap across 0.4 / 1.0 / 2.0
    const resizeChecks = [];
    for (const [kind, cls] of [['ontology', 'egd-ontology-card'], ['settings', 'egd-settings-card']]) {
      const card = document.createElement('div');
      card.id = 'test-' + kind;
      card.className = 'egd-canvas-card egd-desk-window ' + cls;
      card.style.cssText = 'position:absolute; left:20px; top:40px; width:320px; height:240px;';
      card.innerHTML =
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
          '<div class="egd-card-dots-shell"><div class="egd-card-dots"><span class="egd-card-dot egd-card-dot-close"></span></div></div>' +
        '</div></div>' +
        '<div class="egd-card-resize-hit egd-card-resize-hit-nw"></div>';
      layer.appendChild(card);
      const item = makeChromeItem('test-' + kind, kind);
      for (const z of [0.4, 1.0, 2.0]) {
        layer.style.transform = 'translate(20px, 60px) scale(' + z + ')';
        let r = card.getBoundingClientRect();
        if (r.right > 1100) {
          const shiftX = Math.round(1000 - r.right);
          layer.style.transform = 'translate(' + (20 + shiftX) + 'px, 60px) scale(' + z + ')';
          r = card.getBoundingClientRect();
        }
        item.style.left = r.left + 'px';
        item.style.top = r.top + 'px';
        item.style.width = r.width + 'px';
        item.style.height = r.height + 'px';
        item.setAttribute('data-chrome-density', r.width < 260 ? 'compact' : 'full');
        const closeBtn = item.querySelector('.egd-card-chrome-btn-close');
        const nwHit = item.querySelector('.egd-card-chrome-resize-nw');
        const neHit = item.querySelector('.egd-card-chrome-resize-ne');
        const closeRect = closeBtn.getBoundingClientRect();
        const nwRect = nwHit.getBoundingClientRect();
        const neRect = neHit.getBoundingClientRect();
        const hitAtCloseCenter = document.elementFromPoint(
          closeRect.left + closeRect.width / 2,
          closeRect.top + closeRect.height / 2,
        );
        const legacyHitStyle = getComputedStyle(card.querySelector('.egd-card-resize-hit-nw'));
        resizeChecks.push({
          kind,
          zoom: z,
          nwW: Math.round(nwRect.width * 10) / 10,
          nwH: Math.round(nwRect.height * 10) / 10,
          overlapCloseNw: rectOverlapArea(closeRect, nwRect),
          overlapCloseNe: rectOverlapArea(closeRect, neRect),
          closeCenterIsCloseBtn: Boolean(hitAtCloseCenter && (hitAtCloseCenter === closeBtn || closeBtn.contains(hitAtCloseCenter))),
          hitTag: hitAtCloseCenter ? (hitAtCloseCenter.className || hitAtCloseCenter.tagName) : null,
          legacyHitDisplay: legacyHitStyle.display,
          legacyHitPointerEvents: legacyHitStyle.pointerEvents,
        });
      }
      item.remove();
      card.remove();
    }

    // (5) & (6) Cursor allowlist + Browser toolbar & Memo anchor false move cursor + Browser 4 zoom compensations disabled
    layer.style.transform = 'translate(40px, 80px) scale(0.4)';
    const browserCard = document.createElement('div');
    browserCard.id = 'test-browser';
    browserCard.className = 'egd-canvas-card egd-desk-window egd-browser-card';
    browserCard.setAttribute('data-egd-browser-presentation', 'true');
    browserCard.setAttribute('data-egd-tile-head', 'compact');
    browserCard.style.cssText = 'position:absolute; left:100px; top:100px; width:560px; height:540px;';
    browserCard.innerHTML =
      '<div class="egd-card-header egd-desk-window-header" style="--egd-browser-ui-scale: 2.5;">' +
        '<div class="egd-card-topbar egd-desk-window-titlebar"></div>' +
        '<div class="egd-card-toolbar egd-desk-window-toolbar">' +
          '<div class="egd-card-omnibox"><input class="egd-card-url" value="https://example.com" /></div>' +
        '</div>' +
      '</div>';
    layer.appendChild(browserCard);

    const memoCard = document.createElement('div');
    memoCard.id = 'test-memo';
    memoCard.className = 'egd-canvas-card egd-desk-window egd-memo-card';
    memoCard.style.cssText = 'position:absolute; left:700px; top:100px; width:260px; height:220px;';
    memoCard.innerHTML =
      '<div class="egd-card-header egd-desk-window-header">' +
        '<div class="egd-card-topbar egd-desk-window-titlebar"></div>' +
        '<div class="egd-card-toolbar egd-desk-window-toolbar"><span class="egd-memo-anchor">위치 고정</span></div>' +
      '</div>';
    layer.appendChild(memoCard);

    const toolbarStyle = getComputedStyle(browserCard.querySelector('.egd-desk-window-toolbar'));
    const omniboxStyle = getComputedStyle(browserCard.querySelector('.egd-card-omnibox'));
    const urlStyle = getComputedStyle(browserCard.querySelector('.egd-card-url'));
    const memoAnchorStyle = getComputedStyle(memoCard.querySelector('.egd-memo-anchor'));

    const cursorAndBrowserCheck = {
      chromeBarCursor: getComputedStyle(chatItem.querySelector('.egd-card-chrome-bar')).cursor,
      chromeGripCursor: getComputedStyle(chatItem.querySelector('.egd-card-chrome-grip')).cursor,
      chromeTitleCursor: getComputedStyle(chatItem.querySelector('.egd-card-chrome-title')).cursor,
      browserToolbarCursor: toolbarStyle.cursor,
      browserOmniboxCursor: omniboxStyle.cursor,
      memoAnchorCursor: memoAnchorStyle.cursor,
      browserToolbarHeight: toolbarStyle.height,
      browserUrlFontSize: urlStyle.fontSize,
      browserCompactToolbarPosition: toolbarStyle.position,
      browserCompactToolbarOpacity: toolbarStyle.opacity,
      browserCompactToolbarPointerEvents: toolbarStyle.pointerEvents,
    };

    return { focusCheck, compactCheck, tightCheck, resizeChecks, cursorAndBrowserCheck };
  })()`);

  // (1) Focus end non-overlap
  assert.ok(result.focusCheck.barTop >= 0, `focus bar top ${result.focusCheck.barTop} >= 0`);
  assert.ok(result.focusCheck.barBottom <= result.focusCheck.cardTop + 0.5, 'focus chrome bar stays above card top');
  assert.equal(result.focusCheck.overlapWithCard, 0, 'zero overlap between chrome bar and card rect in focus end');
  assert.equal(result.focusCheck.overlapWithChatHud, 0, 'zero overlap between chrome bar and chat inner header in focus end');
  assert.equal(result.focusCheck.legacyDotMaxDisplay, 'none', 'legacy .egd-card-dot-max hidden');
  assert.equal(result.focusCheck.legacyDotMaxPointerEvents, 'none', 'legacy .egd-card-dot-max unclickable');

  // (2) 0.4x narrow card title minimum width
  assert.ok(result.compactCheck.titleWidth >= 60, `0.4x chat title width (${result.compactCheck.titleWidth}px) must be >= 60px`);
  assert.equal(result.compactCheck.pinDisplay, 'none');
  assert.equal(result.compactCheck.sidepanelDisplay, 'none');
  assert.equal(result.compactCheck.minDisplay, 'none');
  assert.equal(result.compactCheck.maxWidth, 22);
  assert.equal(result.compactCheck.closeWidth, 22);
  assert.ok(result.tightCheck.titleWidth >= 50, `130px tight title width (${result.tightCheck.titleWidth}px) must be >= 50px`);
  assert.equal(result.tightCheck.maxDisplay, 'none');
  assert.equal(result.tightCheck.closeWidth, 22);

  // (4) Ontology & Settings resize hit vs close button non-overlap across 0.4 / 1.0 / 2.0
  assert.equal(result.resizeChecks.length, 6);
  for (const rc of result.resizeChecks) {
    assert.equal(rc.nwW, 12, `${rc.kind}@${rc.zoom}: resize-nw width fixed 12px`);
    assert.equal(rc.nwH, 12, `${rc.kind}@${rc.zoom}: resize-nw height fixed 12px`);
    assert.equal(rc.overlapCloseNw, 0, `${rc.kind}@${rc.zoom}: zero overlap between close and resize-nw`);
    assert.equal(rc.overlapCloseNe, 0, `${rc.kind}@${rc.zoom}: zero overlap between close and resize-ne`);
    assert.equal(rc.closeCenterIsCloseBtn, true, `${rc.kind}@${rc.zoom}: elementFromPoint at close center hits close button`);
    assert.equal(rc.legacyHitDisplay, 'none', `${rc.kind}@${rc.zoom}: legacy resize-hit-nw hidden`);
    assert.equal(rc.legacyHitPointerEvents, 'none', `${rc.kind}@${rc.zoom}: legacy resize-hit-nw unclickable`);
  }

  // (5) Cursors & (6) Browser header zoom compensation off
  assert.equal(result.cursorAndBrowserCheck.chromeBarCursor, 'default');
  assert.equal(result.cursorAndBrowserCheck.chromeGripCursor, 'grab');
  assert.equal(result.cursorAndBrowserCheck.chromeTitleCursor, 'grab');
  assert.equal(result.cursorAndBrowserCheck.browserToolbarCursor, 'default');
  assert.equal(result.cursorAndBrowserCheck.browserOmniboxCursor, 'default');
  assert.equal(result.cursorAndBrowserCheck.memoAnchorCursor, 'default');
  assert.equal(result.cursorAndBrowserCheck.browserToolbarHeight, '32px');
  assert.equal(result.cursorAndBrowserCheck.browserUrlFontSize, '12px');
  assert.equal(result.cursorAndBrowserCheck.browserCompactToolbarPosition, 'static');
  assert.equal(result.cursorAndBrowserCheck.browserCompactToolbarOpacity, '1');
  assert.equal(result.cursorAndBrowserCheck.browserCompactToolbarPointerEvents, 'auto');
});

// ---------------------------------------------------------------------------
// Lane P1F-d (임시 이름: P1F-d occlusion / look gate tests). R2-H1, R2-H2, R2-M3.
// ---------------------------------------------------------------------------

// The real module text, importable inside the headless Gecko content page (about:blank) as a data: URL.
const chromeLayerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const chromeOverlaysModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8');
const timerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskSystemTimer.sys.mjs'), 'utf8');
const scrollRailModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8');
const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(chromeLayerModuleSrc);
const chromeOverlaysDataUrl = toDataUrl(chromeOverlaysModuleSrc);
const scrollRailDataUrl = toDataUrl(scrollRailModuleSrc.replace("from './EGDeskSystemTimer.sys.mjs'", `from '${toDataUrl(timerModuleSrc)}'`));

test('10. P1F-d (R2-H1): occlusion helpers cut only what a card higher in the stack covers, as disjoint holes in an evenodd clip-path', () => {
  const region = { left: -48, top: -48, right: 648, bottom: 448 };
  // Two overlapping occluders become disjoint holes (an evenodd polygon would re-fill the overlap otherwise).
  const holes = CardChromeLayer.computeChromeOcclusionHoles(region, [
    { left: 100, top: -40, right: 300, bottom: 100 },
    { left: 200, top: -20, right: 400, bottom: 50 },
    { left: 5000, top: 5000, right: 6000, bottom: 6000 }, // outside the region: dropped
  ]);
  assert.deepEqual(holes, [
    { left: 100, top: -40, right: 300, bottom: 100 },
    { left: 300, top: -20, right: 400, bottom: 50 },
  ]);
  for (let i = 0; i < holes.length; i += 1) {
    for (let j = i + 1; j < holes.length; j += 1) {
      const a = holes[i];
      const b = holes[j];
      const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      assert.equal(ix * iy, 0, 'holes never overlap');
    }
  }

  const back = { screenRect: { left: 200, top: 300, width: 600, height: 300 }, z: 40010, order: 0 };
  const front = { screenRect: { left: 300, top: 200, width: 480, height: 400 }, z: 40020, order: 1 };
  const below = { screenRect: { left: 0, top: 0, width: 1280, height: 720 }, z: 40000, order: 2 };
  const occBack = CardChromeLayer.computeChromeOcclusion(back, [back, front, below]);
  assert.equal(occBack.occluded, true, 'the back card chrome is cut where the front card lies');
  assert.deepEqual(occBack.holes, [{ left: 100, top: -48, right: 580, bottom: 300 }], 'front card rect relative to the back item, clipped to the chrome region');
  assert.match(occBack.clipPath, /^polygon\(evenodd, -16px -48px, 616px -48px, 616px 316px, -16px 316px, -16px -48px, 100px -48px, 580px -48px, 580px 300px, 100px 300px, 100px -48px, -16px -48px\)$/);
  const occFront = CardChromeLayer.computeChromeOcclusion(front, [back, front, below]);
  assert.equal(occFront.occluded, false, 'nothing higher than the front card: no cut');
  assert.equal(occFront.clipPath, '');
  // Same z: the later DOM sibling is painted on top.
  const sameZLater = { ...front, z: 40010, order: 1 };
  assert.equal(CardChromeLayer.computeChromeOcclusion(back, [sameZLater]).occluded, true);
  const sameZEarlier = { ...front, z: 40010, order: -1 };
  assert.equal(CardChromeLayer.computeChromeOcclusion(back, [sameZEarlier]).occluded, false);
  // A front card far away from the chrome region cuts nothing.
  const far = { screenRect: { left: 2000, top: 2000, width: 100, height: 100 }, z: 50000, order: 9 };
  assert.equal(CardChromeLayer.computeChromeOcclusion(back, [far]).occluded, false);
});

test('11. P1F-d (R2-H1): the controller re-cuts the back card chrome on move, zoom and stacking change; cards without chrome still occlude', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };
  const back = makeMockCard(doc, { id: 'card-back', kind: 'file', title: '뒤 카드', left: 200, top: 300, width: 600, height: 300, zIndex: 40010 });
  const front = makeMockCard(doc, { id: 'card-front', kind: 'file', title: '앞 카드', left: 300, top: 200, width: 480, height: 400, zIndex: 40020 });
  layer.appendChild(back.card);
  layer.appendChild(front.card);
  const ctrl = CardChromeLayer.createCardChromeLayerController({ window: win, document: doc, viewport, layer, state, getCamera: () => camera });
  ctrl.syncNow();
  const backItem = ctrl.getItemForCard('card-back');
  const frontItem = ctrl.getItemForCard('card-front');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(backItem.style.clipPath, /^polygon\(evenodd, /);
  assert.equal(frontItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(frontItem.style.clipPath, '');

  // Move the front card away: the cut goes.
  front.card.style.left = '900px';
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(backItem.style.clipPath, '');

  // Back again, then zoom 0.5: the cut follows the screen rects.
  front.card.style.left = '300px';
  camera.zoom = 0.5;
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(backItem.style.clipPath, /, 50px -48px, 290px -48px, 290px 150px, 50px 150px, 50px -48px, /, 'front rect (150,100 240x200) relative to back item (100,150) at zoom 0.5');

  // Stacking change: raise the back card above the front card.
  camera.zoom = 1;
  back.card.style.zIndex = '40030';
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(frontItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'now the front card chrome is the one under the other card');

  // A chromeless widget card (no chrome of its own) still occludes chrome below it.
  back.card.style.zIndex = '40010';
  front.card.style.left = '900px';
  const widget = doc.createElement('div');
  widget.id = 'widget-chromeless';
  widget.className = 'egd-canvas-card egd-widget-chromeless';
  widget.dataset.chromeless = 'true';
  Object.assign(widget.style, { left: '150px', top: '250px', width: '200px', height: '120px', zIndex: '40040' });
  layer.appendChild(widget);
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('widget-chromeless'), null, 'chromeless widget gets no chrome item');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'but it cuts the back card chrome it covers');
  widget.hidden = true;
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', 'a hidden card cuts nothing');
  ctrl.destroy();
});

test('12. P1F-d (R2-H1) Headless Gecko proof: two overlapping cards; a point on the front card content returns the front card, the back card bar cannot be clicked there; recomputed on move, zoom and stacking change', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-p1fd-occl-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');
    const mod = await import(${JSON.stringify(chromeLayerDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeCard = (id, title, left, top, width, height, z) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-file-card';
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + z + '; background: var(--egd-surface-elevated);';
      card.innerHTML =
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
          '<span class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></span>' +
          '<span class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></span>' +
          '<strong class="egd-file-card-title">' + title + '</strong>' +
        '</div></div>' +
        '<div class="egd-card-body egd-desk-window-body" style="height:100%;"><p class="content">' + title + ' 내용</p></div>' +
        '<div class="egd-card-resize-hit egd-card-resize-hit-se"></div>';
      layer.appendChild(card);
      return card;
    };
    const back = makeCard('card-back', '뒤 카드', 200, 300, 700, 300, 40010);
    const front = makeCard('card-front', '앞 카드', 300, 200, 480, 400, 40020);
    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };
    const ctrl = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => mod.isCardChromeLookOn(document),
    });
    ctrl.syncNow();
    const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });
    const backItem = () => ctrl.getItemForCard('card-back');
    const owner = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit) return 'none';
      if (front.contains(hit)) return 'front-card';
      if (back.contains(hit)) return 'back-card';
      const item = hit.closest('.egd-card-chrome-item');
      if (item) {
        const part = hit.closest('.egd-card-chrome-resize') ? 'resize-' + hit.closest('.egd-card-chrome-resize').getAttribute('data-resize-edge') : (hit.closest('.egd-card-chrome-bar') ? 'bar' : 'item');
        return item.getAttribute('data-card-id') + ':' + part;
      }
      return hit.id || hit.className || hit.tagName;
    };
    const out = {};
    // Back card bar band: y 268..300. Front card spans x 300..780, y 200..600.
    out.initial = {
      occluded: backItem().getAttribute('data-chrome-occluded'),
      clipPath: getComputedStyle(backItem()).clipPath,
      overlapPoint: owner(500, 284),          // back bar band over the front card content
      backResizeNOverFront: owner(500, 264),  // back resize-n band (y 260..268) over the front card content
      backBarUncovered: owner(250, 284),      // back bar band left of the front card
      backBarUncoveredRight: owner(850, 284), // back bar band right of the front card (front chrome handles end near x 790)
      frontContent: owner(540, 450),
    };
    // Move the front card away (observer-driven: style mutation -> rAF sync).
    front.style.left = '1100px';
    await frames(3);
    out.afterMove = { occluded: backItem().getAttribute('data-chrome-occluded'), overlapPoint: owner(500, 284) };
    // Back, then zoom 0.5 (layer transform + camera).
    front.style.left = '300px';
    camera.zoom = 0.5;
    state.zoom = 0.5;
    layer.style.transform = 'translate(0px, 0px) scale(0.5)';
    await frames(3);
    // At zoom 0.5: back card screen rect (100,150) 350x150, bar band y 118..150; front card (150,100) 240x200.
    out.zoomed = { occluded: backItem().getAttribute('data-chrome-occluded'), overlapPoint: owner(250, 134), uncovered: owner(120, 134) };
    // Stacking change: raise the back card.
    camera.zoom = 1;
    state.zoom = 1;
    layer.style.transform = 'translate(0px, 0px) scale(1)';
    back.style.zIndex = '40030';
    await frames(3);
    out.raised = {
      backOccluded: backItem().getAttribute('data-chrome-occluded'),
      frontOccluded: ctrl.getItemForCard('card-front').getAttribute('data-chrome-occluded'),
      overlapPoint: owner(500, 284),
    };
    ctrl.destroy();
    return out;
  })()`);

  assert.equal(result.initial.occluded, '1');
  assert.match(result.initial.clipPath, /^polygon\(evenodd/);
  assert.equal(result.initial.overlapPoint, 'front-card', 'a point on the front card content under the back card bar band returns the front card');
  assert.equal(result.initial.backResizeNOverFront, 'front-card', 'the back card top resize band over the front card is not clickable');
  assert.equal(result.initial.backBarUncovered, 'card-back:bar', 'the uncovered part of the back card bar stays clickable');
  assert.equal(result.initial.backBarUncoveredRight, 'card-back:bar');
  assert.equal(result.initial.frontContent, 'front-card');
  assert.equal(result.afterMove.occluded, '0', 'moving the front card away removes the cut (observer-driven)');
  assert.equal(result.afterMove.overlapPoint, 'card-back:bar');
  assert.equal(result.zoomed.occluded, '1', 'zoom change recomputes the cut');
  assert.equal(result.zoomed.overlapPoint, 'front-card');
  assert.equal(result.zoomed.uncovered, 'card-back:bar');
  assert.equal(result.raised.backOccluded, '0', 'raising the back card removes its cut');
  assert.equal(result.raised.frontOccluded, '1', 'and cuts the now-lower card chrome instead');
  assert.equal(result.raised.overlapPoint, 'card-back:bar');
});

test('13. P1F-d (R2-H2): the layer is on only while capability AND look are on; overlays follow; source wiring passes the look and the follower', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat-look', cardFullscreen: null };
  const { card } = makeMockCard(doc, { id: 'card-chat-look', kind: 'chat', title: '룩 시험' });
  card.classList.add('egd-entity-active');
  layer.appendChild(card);
  assert.equal(CardChromeLayer.isCardChromeLookOn(doc), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: false }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: false, lookOn: true }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: true }), true);

  let overlays = null;
  const activeLog = [];
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    onActiveChange: (active) => { activeLog.push(active); overlays?.setEnabled?.(active); },
    initialEnabled: true,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer, chromeLayerHost: ctrl.host, state,
    getCamera: () => camera,
    initialEnabled: ctrl.isEnabled(),
  });
  ctrl.syncNow();
  // Look off (no root class): requested on, but the layer stays off and the card keeps its own chrome.
  assert.equal(ctrl.isRequested(), true);
  assert.equal(ctrl.isEnabled(), false);
  assert.equal(ctrl.host.hidden, true);
  assert.equal(ctrl.getEntryCount(), 0);
  assert.equal(doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.host.hidden, true);
  assert.equal(overlays.getRailHost(), null, 'rail stays out of the layer');
  // Look on: layer and overlays come on.
  doc.documentElement.classList.add('egd-design-virtual');
  ctrl.refreshLook();
  ctrl.syncNow();
  overlays.syncNow();
  assert.equal(ctrl.isEnabled(), true);
  assert.equal(ctrl.host.hidden, false);
  assert.equal(ctrl.getEntryCount(), 1);
  assert.equal(doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), '1');
  assert.equal(overlays.isEnabled(), true);
  // Look off mid-session: everything back off.
  doc.documentElement.classList.remove('egd-design-virtual');
  ctrl.refreshLook();
  assert.equal(ctrl.isEnabled(), false);
  assert.equal(ctrl.host.hidden, true);
  assert.equal(ctrl.getEntryCount(), 0);
  assert.equal(doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.getRingCount(), 0);
  assert.equal(overlays.quickbar.hidden, true);
  // Capability off with the look on stays off; capability back on follows the look.
  doc.documentElement.classList.add('egd-design-virtual');
  ctrl.setEnabled(false);
  ctrl.refreshLook();
  assert.equal(ctrl.isEnabled(), false);
  ctrl.setEnabled(true);
  assert.equal(ctrl.isEnabled(), true);
  // Start (look off) no change; look on -> true; look off -> false; capability off while already off -> no change; capability on -> true.
  assert.deepEqual(activeLog, [true, false, true]);
  overlays.destroy();
  ctrl.destroy();

  // Surface wiring: the layer gets the look and a follower that drives the overlays and the rail; the overlays start from the
  // layer's real state; the bridge path re-applies the overlays from the layer's real state; the rail gets the look.
  const layerInit = surfaceJs.slice(surfaceJs.indexOf('state.cardChromeLayer = chromeLayerModule.createCardChromeLayerController({'));
  const layerInitBlock = layerInit.slice(0, layerInit.indexOf('        });') + 12);
  assert.match(layerInitBlock, /isLookOn: \(\) => chromeLayerModule\.isCardChromeLookOn\?\.\(document\) === true,/);
  assert.match(layerInitBlock, /onActiveChange: \(active\) => \{\s*try \{ state\.cardChromeOverlays\?\.setEnabled\?\.\(active\); \} catch \{\}\s*try \{ state\.cardScrollRail\?\.syncGeometry\?\.\(\); state\.cardScrollRail\?\.sync\?\.\(\); \} catch \{\}\s*\},/);
  const overlaysInit = surfaceJs.slice(surfaceJs.indexOf('state.cardChromeOverlays = chromeOverlaysMod.createCardChromeOverlaysController({'));
  assert.match(overlaysInit.slice(0, overlaysInit.indexOf('        });')), /initialEnabled: Boolean\(state\.cardChromeLayer\?\.isEnabled\?\.\(\)\),/);
  assert.match(surfaceJs, /try \{ state\.cardChromeLayer\?\.setEnabled\?\.\(cardChromeLayerCapEnabled\); \} catch \{\}\n\s*\/\/ Lane P1F-d[^\n]*\n\s*try \{ state\.cardChromeOverlays\?\.setEnabled\?\.\(cardChromeLayerOn\(\)\); \} catch \{\}/);
  assert.doesNotMatch(surfaceJs, /state\.cardChromeOverlays\?\.setEnabled\?\.\(cardChromeLayerCapEnabled\)/, 'overlays never follow the capability alone');
  const railInit = surfaceJs.slice(surfaceJs.indexOf('state.cardScrollRail = ScrollRailMod.createDeskCardScrollRailController({'));
  assert.match(railInit.slice(0, railInit.indexOf('        });')), /isLookOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true,/);
});

test('14. P1F-d (R2-H2, R2-M2) Headless Gecko proof: look off keeps the original card chrome (layer, overlays and rail hidden, nothing over the card), and the layer follows a mid-session look flip', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-p1fd-look-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    // Look OFF: no egd-design-virtual class on the root.
    const mod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const card = document.createElement('div');
    card.id = 'card-look';
    card.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active';
    card.style.cssText = 'position:absolute; left:120px; top:80px; width:480px; height:420px; z-index:40010; background: Canvas;';
    card.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header" style="height:36px;">' +
        '<span class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기" style="display:inline-block;width:12px;height:12px;"></span>' +
        '<span class="egd-chat-card-title">룩 꺼짐 대화</span>' +
      '</div></div>' +
      '<div class="egd-chat-card-body"><div class="egd-codex-messages" style="height:300px; overflow-y:auto;"><div style="height:1400px; min-height:1400px; flex:none;">긴 대화</div></div></div>';
    layer.appendChild(card);

    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-look', cardFullscreen: null, surface: {} };
    let overlays = null;
    let rail = null;
    const ctrl = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => mod.isCardChromeLookOn(document),
      onActiveChange: (active) => { overlays?.setEnabled?.(active); rail?.syncGeometry?.(); rail?.sync?.(); },
      initialEnabled: true,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer, chromeLayerHost: ctrl.host, state,
      getCamera: () => camera,
      initialEnabled: ctrl.isEnabled(),
    });
    rail = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => mod.isCardChromeLookOn(document),
    });
    ctrl.syncNow();
    await rail.syncImmediate();
    const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });
    const snap = (label) => {
      const header = card.querySelector('.egd-chat-card-header');
      const hr = header.getBoundingClientRect();
      const hit = document.elementFromPoint(hr.left + hr.width / 2, hr.top + hr.height / 2);
      const above = document.elementFromPoint(300, 64); // the band where a chrome bar would sit (card top 80 - 16)
      const railEl = rail.element;
      const railRect = railEl.getBoundingClientRect();
      const railBtns = Array.from(railEl.querySelectorAll('button')).map(b => getComputedStyle(b).display);
      return {
        label,
        enabled: ctrl.isEnabled(),
        requested: ctrl.isRequested(),
        rootAttr: document.documentElement.getAttribute('data-egd-card-chrome-layer'),
        hostHidden: ctrl.host.hidden,
        hostDisplay: getComputedStyle(ctrl.host).display,
        items: ctrl.getEntryCount(),
        overlaysEnabled: overlays.isEnabled(),
        overlaysHostHidden: overlays.host.hidden,
        quickbarHidden: overlays.quickbar.hidden,
        legacyHeaderDisplay: getComputedStyle(header).display,
        headerCenterHitsLegacyHeader: Boolean(hit && header.contains(hit)),
        aboveCardHit: above ? (above.closest('.egd-card-chrome-item') ? 'chrome' : (above.id || above.tagName)) : 'none',
        railVisible: railEl.dataset.visible,
        railHidden: railEl.hidden,
        railDisplay: getComputedStyle(railEl).display,
        railWidth: Math.round(railRect.width),
        railInLayer: layer.contains(railEl),
        railBtnDisplays: railBtns,
      };
    };
    const out = { off: snap('look off at start') };
    // Look ON mid-session: the root class observer turns the layer, overlays and rail on.
    document.documentElement.classList.add('egd-design-virtual');
    await Promise.resolve();
    await frames(3);
    await rail.syncImmediate();
    out.on = snap('look turned on');
    // Look OFF mid-session again.
    document.documentElement.classList.remove('egd-design-virtual');
    await Promise.resolve();
    await frames(3);
    await rail.syncImmediate();
    out.offAgain = snap('look turned off again');
    rail.dispose();
    overlays.destroy();
    ctrl.destroy();
    return out;
  })()`);

  for (const s of [result.off, result.offAgain]) {
    assert.equal(s.requested, true, `${s.label}: the capability request stays`);
    assert.equal(s.enabled, false, `${s.label}: layer off`);
    assert.equal(s.rootAttr, null, `${s.label}: no root attribute, so no layer rule applies`);
    assert.equal(s.hostHidden, true, `${s.label}: layer host hidden`);
    assert.equal(s.hostDisplay, 'none', `${s.label}: layer host not rendered`);
    assert.equal(s.items, 0, `${s.label}: no chrome items`);
    assert.equal(s.overlaysEnabled, false, `${s.label}: P1F-b overlays off`);
    assert.equal(s.overlaysHostHidden, true, `${s.label}: overlays host hidden`);
    assert.equal(s.quickbarHidden, true, `${s.label}: quick-action bar hidden`);
    assert.notEqual(s.legacyHeaderDisplay, 'none', `${s.label}: the card keeps its own header`);
    assert.equal(s.headerCenterHitsLegacyHeader, true, `${s.label}: a click on the card header reaches the card's own header`);
    assert.notEqual(s.aboveCardHit, 'chrome', `${s.label}: nothing from the layer above the card`);
    assert.equal(s.railVisible, '0', `${s.label}: rail not shown`);
    assert.equal(s.railHidden, true, `${s.label}: rail.hidden`);
    assert.equal(s.railDisplay, 'none', `${s.label}: rail not rendered`);
    assert.equal(s.railWidth, 0, `${s.label}: rail has no box`);
    assert.equal(s.railInLayer, true, `${s.label}: rail back in the canvas layer`);
  }
  assert.equal(result.on.enabled, true, 'look turned on mid-session: layer on (root class observer)');
  assert.equal(result.on.rootAttr, '1');
  assert.equal(result.on.hostHidden, false);
  assert.notEqual(result.on.hostDisplay, 'none');
  assert.equal(result.on.items, 1);
  assert.equal(result.on.overlaysEnabled, true, 'overlays follow the layer');
  assert.equal(result.on.legacyHeaderDisplay, 'none', 'with the layer on the duplicate in-card header is hidden');
  assert.equal(result.on.aboveCardHit, 'chrome', 'the layer bar sits above the card');
  assert.equal(result.on.railVisible, '1', 'rail shows for the active scrollable card');
  assert.equal(result.on.railHidden, false);
  assert.equal(result.on.railInLayer, false, 'rail moved into the layer slot');
});

test('15. P1F-d (R2-M3): every var(--egd-*) in this round\'s new V9 blocks is defined or has a fallback; --egd-window is gone', () => {
  const blocks = ['CHROMELAYER', 'CHROMEOVERLAYS', 'CHROMEBROWSER', 'SCREENLABELS', 'CAMFOCUS', 'RECBUTTON', 'RECCAM', 'DESKCODEWRAP'];
  const defined = new Set([...surfaceCss.matchAll(/(--egd-[A-Za-z0-9_-]+)\s*:/g)].map(m => m[1]));
  // Tokens a script writes at run time (e.g. --egd-camera-zoom on the viewport) count as defined.
  const jsWritten = new Set();
  for (const dir of ['overlay/JS', 'overlay/resources']) {
    for (const name of readdirSync(path.join(appDir, dir))) {
      if (!/\.m?js$/.test(name)) continue;
      const src = readFileSync(path.join(appDir, dir, name), 'utf8');
      for (const m of src.matchAll(/setProperty\(\s*['"`](--egd-[A-Za-z0-9_-]+)['"`]/g)) jsWritten.add(m[1]);
    }
  }
  const undefinedUses = [];
  let uses = 0;
  for (const name of blocks) {
    const begin = `/* EGD-DESIGN-V9-${name}-BEGIN */`;
    const end = `/* EGD-DESIGN-V9-${name}-END */`;
    const i = surfaceCss.indexOf(begin);
    const j = surfaceCss.indexOf(end);
    assert.ok(i > 0 && j > i, `block ${name} exists`);
    const bare = surfaceCss.slice(i, j).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of bare.matchAll(/var\(\s*(--egd-[A-Za-z0-9_-]+)\s*(,)?/g)) {
      uses += 1;
      if (m[2]) continue; // has a fallback
      if (defined.has(m[1]) || jsWritten.has(m[1])) continue;
      undefinedUses.push(`${name}: ${m[1]}`);
    }
  }
  assert.ok(uses > 50, `the check reads real uses (${uses})`);
  assert.deepEqual(undefinedUses, [], 'no undefined --egd-* token without a fallback in the new V9 blocks');
  assert.doesNotMatch(surfaceCss, /var\(--egd-window\)/, '--egd-window (never defined) is not used');
  const chromeBlock = surfaceCss.slice(surfaceCss.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-BEGIN */'), surfaceCss.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-END */'));
  assert.match(chromeBlock, /\.egd-card-chrome-item\[data-active="1"\] > \.egd-card-chrome-bar \{\n  background: var\(--egd-surface-elevated\);/, 'the active bar is opaque (same face token as the card)');
  // Recorded only (R2-L11): --egd-primary-hover was undefined before this round and stays outside the new blocks.
  assert.equal(defined.has('--egd-primary-hover'), false);
  for (const name of blocks) {
    const block = surfaceCss.slice(surfaceCss.indexOf(`/* EGD-DESIGN-V9-${name}-BEGIN */`), surfaceCss.indexOf(`/* EGD-DESIGN-V9-${name}-END */`));
    assert.doesNotMatch(block, /--egd-primary-hover/, `${name} does not add a use of the pre-existing undefined --egd-primary-hover`);
  }
});

test('P1F-a x A11Y (Main, round 20261215): the move grip decorated as a button for screen readers still starts a mouse drag; window buttons still do not', async () => {
  const A11y = await import('../overlay/resources/EGDeskCardChromeA11y.sys.mjs');
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null };
  const { card } = makeMockCard(doc, { id: 'card-grip-a11y', kind: 'chat', title: '손잡이 끌기', left: 100, top: 100, width: 472, height: 540 });
  layer.appendChild(card);
  const ctrl = CardChromeLayer.createCardChromeLayerController({ window: win, document: doc, viewport, layer, state, getCamera: () => camera });
  ctrl.syncNow();
  const item = ctrl.getItemForCard('card-grip-a11y');
  const grip = item.querySelector('.egd-card-chrome-grip');
  A11y.decorateChromeGrip(grip);
  assert.equal(grip.getAttribute('role'), 'button', 'A11Y decoration is in place');
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(grip), true, 'the decorated grip is still the move handle');
  const gripHit = CardChromeLayer.resolveCardFromChromeTarget(grip, doc);
  assert.equal(gripHit?.isDragHandle, true);
  assert.equal(gripHit?.isButton, false, 'the decorated grip is not reported as a window button');
  const closeBtn = item.querySelector('.egd-card-chrome-btn-close');
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(closeBtn), false, 'a window button never starts a drag');
  assert.equal(CardChromeLayer.resolveCardFromChromeTarget(closeBtn, doc)?.isButton, true);
  grip.dispatch('mousedown', { button: 0, clientX: 110, clientY: 80 });
  win.dispatchWindow('mousemove', { clientX: 200, clientY: 130 });
  win.dispatchWindow('mouseup');
  assert.equal(card.style.left, '190px', 'dragging the decorated grip moves the card');
  assert.equal(card.style.top, '150px', 'dragging the decorated grip moves the card');
  ctrl.destroy();
});

test('16. P7FIX (N-1): memo & all cards follow identical monotonic semantic chrome visibility (detail -> outline -> marker) with zero 25% quickbar overlap', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  doc.documentElement.classList.add('egd-design-virtual');

  const { card: memo } = makeMockCard(doc, { id: 'card-p7-memo', kind: 'memo', left: 1790, top: 20, width: 240, height: 160, title: '메모 #1' });
  memo.classList.add('egd-entity-active');
  const { card: browser } = makeMockCard(doc, { id: 'card-p7-browser', kind: 'browser', left: 60, top: 90, width: 600, height: 420, title: '브라우저' });
  layer.appendChild(browser);
  layer.appendChild(memo);

  // Pure function parity across detail / outline / marker (both dataset and attribute paths).
  for (const card of [memo, browser]) {
    for (const [sem, expected] of [['', true], ['detail', true], ['outline', false], ['marker', false]]) {
      if (sem) card.setAttribute('data-egd-semantic-level', sem);
      else card.removeAttribute('data-egd-semantic-level');
      assert.equal(CardChromeLayer.isCardSemanticChromeHidden(card), !expected, `${card.id} sem=${sem || 'none'} hidden`);
      assert.equal(CardChromeLayer.cardHasVisibleChromeBar(card), expected, `${card.id} sem=${sem || 'none'} cardHasVisibleChromeBar`);
      assert.equal(ChromeOverlays.cardHasVisibleChromeBar(card), expected, `${card.id} sem=${sem || 'none'} overlays parity`);
      assert.equal(CardChromeLayer.isCardEligibleForChromeLayer(card), expected, `${card.id} sem=${sem || 'none'} eligible`);
    }
    card.removeAttribute('data-egd-semantic-level');
  }

  // Controller sweep simulating memo across 100% -> 50% -> 40% -> 25% through PERF coordinated single-rAF read/write:
  // chrome visibility must transition monotonically (true -> true -> false -> false), never reappearing at 25% marker.
  const state = { zoom: 1, pan: { x: 0, y: 0 }, activeEntityId: 'card-p7-memo', cardFullscreen: null, surface: {} };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    initialEnabled: true,
  });
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: ctrl.host,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    initialEnabled: true,
  });
  overlays.setFrameCoordinator?.(ctrl);
  ctrl.setSyncPartner?.(overlays);

  const steps = [
    { z: 1.0, sem: 'detail', expectBar: true, expectDensity: 'compact' },
    { z: 0.5, sem: 'detail', expectBar: true, expectDensity: 'tight' },
    { z: 0.4, sem: 'outline', expectBar: false, expectDensity: null },
    { z: 0.25, sem: 'marker', expectBar: false, expectDensity: null },
  ];
  const seenVisible = [];
  for (const step of steps) {
    state.zoom = step.z;
    state.pan = { x: 640 - (1790 + 120) * step.z, y: 360 - (20 + 80) * step.z };
    memo.setAttribute('data-egd-semantic-level', step.sem);
    ctrl.syncNow();
    const item = ctrl.getItemForCard('card-p7-memo');
    const barVisible = Boolean(item && !item.hidden);
    seenVisible.push(barVisible);
    assert.equal(barVisible, step.expectBar, `zoom ${step.z} (${step.sem}): chrome bar visibility`);
    if (step.expectDensity) {
      assert.equal(item.getAttribute('data-chrome-density'), step.expectDensity, `zoom ${step.z}: density`);
    }
    const ring = overlays.getRingForCard('card-p7-memo');
    assert.ok(ring, `zoom ${step.z}: selection ring stays mounted`);
    assert.equal(ring.getAttribute('data-has-chrome-bar'), step.expectBar ? '1' : '0', `zoom ${step.z}: overlays agrees with chrome layer`);
    assert.equal(overlays.quickbar.hidden, false, `zoom ${step.z}: quickbar visible for active memo`);
    if (step.expectBar) {
      const cardTop = state.pan.y + 20 * step.z;
      const barTop = cardTop - CardChromeLayer.CARD_CHROME_BAR_HEIGHT_PX;
      const qbTop = parseFloat(overlays.quickbar.style.top);
      assert.ok(qbTop + ChromeOverlays.CARD_CHROME_QUICKBAR_HEIGHT_PX <= barTop + 0.5, `zoom ${step.z}: quickbar clears chrome bar`);
    }
  }
  assert.deepEqual(seenVisible, [true, true, false, false], 'monotonic visibility across 100 -> 50 -> 40 -> 25%');

  // Negative control: disabling chrome layer hides both layer & overlays cleanly.
  ctrl.setEnabled(false);
  overlays.setEnabled(false);
  assert.equal(ctrl.getEntryCount(), 0);
  assert.equal(overlays.quickbar.hidden, true);
  overlays.destroy();
  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// Lane PERFOCC (임시 이름): byte-for-byte occlusion equivalence against 36cf3046 (P1F-d + P1FE) reference.
// ---------------------------------------------------------------------------

test('17. PERFOCC: optimized occlusion produces byte-identical holes, clip-path, SHA-256 digest and controller/overlay attributes as 36cf3046 reference across pan/zoom/drag/stacking changes and edge cases', () => {
  const refParseNum = (v, fb = 0) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
    return Number.isFinite(n) ? n : fb;
  };
  const refRound = (v) => Math.round(v * 10) / 10;
  const refHoles = (region, rects) => {
    if (!region || !Array.isArray(rects) || rects.length === 0) return [];
    const clipped = [];
    for (const r of rects) {
      if (!r) continue;
      const left = Math.max(refParseNum(r.left, NaN), region.left);
      const top = Math.max(refParseNum(r.top, NaN), region.top);
      const right = Math.min(refParseNum(r.right, NaN), region.right);
      const bottom = Math.min(refParseNum(r.bottom, NaN), region.bottom);
      if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) continue;
      if (right - left < 0.5 || bottom - top < 0.5) continue;
      clipped.push({ left, top, right, bottom });
    }
    if (clipped.length === 0) return [];
    const xs = [...new Set(clipped.flatMap(r => [r.left, r.right]))].sort((a, b) => a - b);
    const holes = [];
    let prevSlab = null;
    for (let i = 0; i < xs.length - 1; i += 1) {
      const x0 = xs[i];
      const x1 = xs[i + 1];
      if (x1 - x0 < 0.01) continue;
      const spans = clipped
        .filter(r => r.left <= x0 && r.right >= x1)
        .map(r => [r.top, r.bottom])
        .sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [t, b] of spans) {
        const last = merged[merged.length - 1];
        if (last && t <= last[1]) last[1] = Math.max(last[1], b);
        else merged.push([t, b]);
      }
      if (merged.length === 0) { prevSlab = null; continue; }
      const sameAsPrev = prevSlab
        && prevSlab.right === x0
        && prevSlab.intervals.length === merged.length
        && prevSlab.intervals.every((iv, k) => iv[0] === merged[k][0] && iv[1] === merged[k][1]);
      if (sameAsPrev) {
        for (const rect of prevSlab.rects) rect.right = x1;
        prevSlab.right = x1;
        continue;
      }
      const slabRects = merged.map(([t, b]) => ({ left: x0, top: t, right: x1, bottom: b }));
      holes.push(...slabRects);
      prevSlab = { intervals: merged, rects: slabRects, right: x1 };
    }
    return holes;
  };
  const refClipPath = (region, holes) => {
    if (!region || !Array.isArray(holes) || holes.length === 0) return '';
    const p = (x, y) => `${refRound(x)}px ${refRound(y)}px`;
    const pts = [
      p(region.left, region.top), p(region.right, region.top), p(region.right, region.bottom),
      p(region.left, region.bottom), p(region.left, region.top),
    ];
    for (const h of holes) {
      pts.push(p(h.left, h.top), p(h.right, h.top), p(h.right, h.bottom), p(h.left, h.bottom), p(h.left, h.top), p(region.left, region.top));
    }
    return `polygon(evenodd, ${pts.join(', ')})`;
  };
  const refOcclusion = (target, occluders, { outset = CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX, region: customRegion = null, origin = null } = {}) => {
    const rect = target?.screenRect;
    const empty = { region: null, holes: [], clipPath: '', occluded: false };
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return empty;
    let region;
    if (customRegion) {
      const rl = refParseNum(customRegion.left, NaN);
      const rt = refParseNum(customRegion.top, NaN);
      const rr = refParseNum(customRegion.right, NaN);
      const rb = refParseNum(customRegion.bottom, NaN);
      if (!Number.isFinite(rl) || !Number.isFinite(rt) || !Number.isFinite(rr) || !Number.isFinite(rb) || rr <= rl || rb <= rt) return empty;
      region = { left: rl, top: rt, right: rr, bottom: rb };
    } else {
      region = {
        left: -outset,
        top: -(CardChromeLayer.CARD_CHROME_BAR_HEIGHT_PX + outset),
        right: Math.max(rect.width, CardChromeLayer.CARD_CHROME_BAR_HEIGHT_PX) + outset,
        bottom: rect.height + outset,
      };
    }
    const originLeft = origin ? refParseNum(origin.left, rect.left) : rect.left;
    const originTop = origin ? refParseNum(origin.top, rect.top) : rect.top;
    const tz = refParseNum(target.z, 0);
    const torder = refParseNum(target.order, -1);
    const rel = [];
    for (const o of occluders || []) {
      if (!o || o === target || (o.card && o.card === target.card)) continue;
      const oz = refParseNum(o.z, 0);
      const above = oz > tz || (oz === tz && refParseNum(o.order, -1) > torder);
      if (!above) continue;
      const r = o.screenRect;
      if (!r) continue;
      rel.push({
        left: r.left - originLeft,
        top: r.top - originTop,
        right: r.left + r.width - originLeft,
        bottom: r.top + r.height - originTop,
      });
    }
    const holes = refHoles(region, rel);
    if (holes.length === 0) return { region, holes, clipPath: '', occluded: false };
    return { region, holes, clipPath: refClipPath(region, holes), occluded: true };
  };
  const sha256 = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

  let seed = 20261215;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // (a) Adversarial geometry edge cases: NaN, <0.5px slivers, <0.01px vertical gaps, full cover, custom P1FE region/origin.
  const advRegions = [
    { region: { left: -16, top: -48, right: 316, bottom: 216 }, rects: [null, { left: NaN, top: 0, right: 100, bottom: 100 }, { left: 10, top: 10, right: 10.49, bottom: 50 }, { left: 10, top: 10, right: 10.5, bottom: 50 }] },
    { region: { left: -16, top: -48, right: 316, bottom: 216 }, rects: [{ left: -100, top: -100, right: 500, bottom: 500 }, { left: 50, top: 0, right: 50.005, bottom: 100 }, { left: 50.005, top: 0, right: 100, bottom: 100 }] },
    { region: { left: -16, top: -48, right: 316, bottom: 216 }, rects: [{ left: -16, top: -48, right: 316, bottom: 216 }, { left: 20, top: 20, right: 80, bottom: 80 }, { left: 20.004, top: 10, right: 20.6, bottom: 90 }] },
    { region: { left: NaN, top: 0, right: 100, bottom: 100 }, rects: [{ left: 0, top: 0, right: 50, bottom: 50 }] },
  ];
  for (const c of advRegions) {
    const actualHoles = CardChromeLayer.computeChromeOcclusionHoles(c.region, c.rects);
    const expectedHoles = refHoles(c.region, c.rects);
    assert.deepEqual(actualHoles, expectedHoles);
    assert.equal(CardChromeLayer.buildChromeOcclusionClipPath(c.region, actualHoles), refClipPath(c.region, expectedHoles));
  }

  // (b) Pure helper + SHA-256 digest equivalence across 10/30/60/100-card desks (default chrome & P1FE custom region/origin).
  for (const count of [10, 30, 60, 100]) {
    const recs = [];
    for (let i = 0; i < count; i += 1) {
      const w = rand() < 0.08 ? (8 + rand() * 24) : (180 + rand() * 320);
      const h = 140 + rand() * 260;
      const x = -300 + rand() * 1700;
      const y = -200 + rand() * 1100;
      recs.push({
        card: { id: `c-${count}-${i}` },
        screenRect: { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h },
        z: 40010 + Math.floor(i / 2) * 2,
        order: i,
      });
    }
    const sorted = [...recs].sort((a, b) => (a.z - b.z) || (a.order - b.order));
    const expectedList = [];
    const actualUnsortedList = [];
    const actualSortedList = [];
    for (const target of recs) {
      const expected = refOcclusion(target, recs);
      const actualUnsorted = CardChromeLayer.computeChromeOcclusion(target, recs);
      const actualSorted = CardChromeLayer.computeChromeOcclusion(target, sorted, { sorted: true });
      assert.equal(actualUnsorted.clipPath, expected.clipPath, `unsorted clipPath exact match (n=${count})`);
      assert.deepEqual(actualUnsorted.holes, expected.holes);
      assert.equal(actualSorted.clipPath, expected.clipPath, `sorted clipPath exact match (n=${count})`);
      assert.deepEqual(actualSorted.holes, expected.holes);
      expectedList.push([target.card.id, expected.occluded, expected.clipPath]);
      actualUnsortedList.push([target.card.id, actualUnsorted.occluded, actualUnsorted.clipPath]);
      actualSortedList.push([target.card.id, actualSorted.occluded, actualSorted.clipPath]);

      // P1FE custom region + viewport origin { left: 0, top: 0 } parity
      const ovRegion = { left: target.screenRect.left - 8, top: target.screenRect.top - 40, right: target.screenRect.right + 8, bottom: target.screenRect.bottom + 8 };
      const ovOrigin = { left: 0, top: 0 };
      const expOv = refOcclusion(target, recs, { outset: 0, region: ovRegion, origin: ovOrigin });
      const actOv = CardChromeLayer.computeChromeOcclusion(target, recs, { outset: 0, region: ovRegion, origin: ovOrigin });
      const actOvSorted = CardChromeLayer.computeChromeOcclusion(target, sorted, { outset: 0, region: ovRegion, origin: ovOrigin, sorted: true });
      assert.equal(actOv.clipPath, expOv.clipPath, `P1FE custom region/origin clipPath match (n=${count})`);
      assert.equal(actOvSorted.clipPath, expOv.clipPath, `P1FE custom region/origin sorted clipPath match (n=${count})`);
    }
    assert.equal(sha256(actualUnsortedList), sha256(expectedList), `SHA-256 digest match unsorted (n=${count})`);
    assert.equal(sha256(actualSortedList), sha256(expectedList), `SHA-256 digest match sorted (n=${count})`);
  }

  // (c) End-to-end controller + P1FE overlay partner equivalence across pan, zoom, 8-step drag, z-index swap/drop, hide/unhide, chromeless & invisible cards.
  const { doc, win, viewport, layer } = createMiniDom({ viewportWidth: 1280, viewportHeight: 720 });
  doc.documentElement.classList.add('egd-design-virtual');
  const invisibleCards = new Set();
  win.getComputedStyle = (el) => (
    invisibleCards.has(el)
      ? { minWidth: '320px', minHeight: '250px', visibility: 'hidden', opacity: '1' }
      : { minWidth: '320px', minHeight: '250px', visibility: 'visible', opacity: '1' }
  );
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'eq-card-10', cardFullscreen: null, surface: {} };
  const cards = [];
  for (let i = 0; i < 60; i += 1) {
    const left = i < 40 ? Math.round(20 + rand() * 980) : Math.round(1350 + rand() * 400);
    const top = Math.round(64 + rand() * 460);
    const width = 260 + Math.floor(rand() * 200);
    const height = 200 + Math.floor(rand() * 160);
    const zIndex = 40010 + Math.floor(i / 2) * 2;
    const { card } = makeMockCard(doc, { id: `eq-card-${i}`, kind: 'memo', title: `M${i}`, left, top, width, height, zIndex });
    if (i === 10) card.classList.add('egd-entity-active');
    layer.appendChild(card);
    cards.push(card);
  }
  invisibleCards.add(cards[50]);

  const ctrl = CardChromeLayer.createCardChromeLayerController({ window: win, document: doc, viewport, layer, state, getCamera: () => camera });
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer, chromeLayerHost: ctrl.host, state, getCamera: () => camera, initialEnabled: true,
  });
  overlays.setFrameCoordinator?.(ctrl);
  ctrl.setSyncPartner?.(overlays);

  const assertControllerMatchesReference = (stage) => {
    ctrl.syncNow();
    const direct = Array.from(layer.children).filter(c => c.classList.contains('egd-canvas-card'));
    const refOccluders = [];
    const stackMap = new Map();
    direct.forEach((card, order) => {
      if (card.hidden) return;
      const z = parseInt(card.style.zIndex, 10) || 0;
      stackMap.set(card, { z, order });
      if (invisibleCards.has(card)) return;
      const sr = CardChromeLayer.computeCardScreenRect(card, { left: 0, top: 0 }, camera);
      if (sr) refOccluders.push({ card, screenRect: sr, z, order });
    });
    const actualRows = [];
    const expectedRows = [];
    let occludedChecked = 0;
    for (const card of cards) {
      const item = ctrl.getItemForCard(card.id);
      if (!item || item.hidden) continue;
      const sr = CardChromeLayer.computeCardScreenRect(card, { left: 0, top: 0 }, camera);
      const st = stackMap.get(card);
      const expected = st ? refOcclusion({ card, screenRect: sr, z: st.z, order: st.order }, refOccluders) : { clipPath: '', occluded: false };
      actualRows.push([card.id, item.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), item.style.clipPath || '']);
      expectedRows.push([card.id, expected.occluded ? '1' : '0', expected.clipPath]);
      assert.equal(item.style.clipPath || '', expected.clipPath, `${stage}: clipPath mismatch for ${card.id}`);
      assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), expected.occluded ? '1' : '0', `${stage}: occluded attr mismatch for ${card.id}`);
      if (expected.occluded) occludedChecked += 1;
    }
    assert.ok(actualRows.length > 0 && occludedChecked > 0, `${stage}: checked visible & occluded cards`);
    assert.equal(sha256(actualRows), sha256(expectedRows), `${stage}: SHA-256 clip-path digest must match reference`);
  };

  assertControllerMatchesReference('initial');
  camera.pan.x = -120; camera.pan.y = -40;
  assertControllerMatchesReference('pan-1');
  camera.pan.x = -380; camera.pan.y = -80;
  assertControllerMatchesReference('pan-2-scroll-in');
  camera.zoom = 0.55;
  assertControllerMatchesReference('zoom-0.55');
  camera.zoom = 1.35;
  assertControllerMatchesReference('zoom-1.35');
  camera.pan.x = 0; camera.pan.y = 0; camera.zoom = 1;
  assertControllerMatchesReference('reset');
  cards[5].style.left = '340px';
  cards[5].style.top = '180px';
  cards[5].style.zIndex = '40999';
  assertControllerMatchesReference('move-and-raise');
  for (let step = 1; step <= 8; step += 1) {
    cards[5].style.left = `${340 + step * 55}px`;
    cards[5].style.top = `${180 + (step % 3) * 40}px`;
    assertControllerMatchesReference(`drag-step-${step}`);
  }
  cards[5].style.zIndex = '40001';
  assertControllerMatchesReference('lower-z');
  cards[20].hidden = true;
  assertControllerMatchesReference('hide-mid-card');
  cards[20].hidden = false;
  assertControllerMatchesReference('unhide-mid-card');
  const widget = doc.createElement('div');
  widget.id = 'eq-chromeless';
  widget.className = 'egd-canvas-card egd-widget-chromeless';
  widget.dataset.chromeless = 'true';
  Object.assign(widget.style, { left: '220px', top: '120px', width: '320px', height: '240px', zIndex: '41000' });
  layer.appendChild(widget);
  assertControllerMatchesReference('chromeless-added');
  camera.pan.x = -60; camera.pan.y = -30;
  assertControllerMatchesReference('pan-with-chromeless');
  overlays.destroy();
  ctrl.destroy();
});
