// Lane P1 (임시 이름: EGDESK_CARD_CHROME_LAYER):
// Verifies the 3-layer separation principle:
//   Layer 1: Canvas (#egd-canvas-layer, follows camera zoom)
//   Layer 2: Card Chrome (#egd-card-chrome-layer inside #egd-canvas-viewport, outside #egd-canvas-layer, fixed screen size)
//   Layer 3: Desk HUD (screen-fixed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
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
  assert.equal(surfaceCss.slice(j + end.length, vEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only V9 marked blocks sit between CHROMELAYER and EGD-DESIGN-VIRTUAL-END');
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
