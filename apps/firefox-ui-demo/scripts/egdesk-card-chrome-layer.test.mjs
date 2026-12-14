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
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type, init = {}) {
      let stopped = false;
      const ev = {
        type,
        button: 0,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        ...init,
      };
      let cur = this;
      while (cur && !stopped) {
        ev.currentTarget = cur;
        for (const fn of [...(cur.listeners.get(type) || [])]) fn(ev);
        cur = cur.parentNode;
      }
      return ev;
    }
    click() {
      this._clickCount += 1;
      this.dispatch('click');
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

  // Fullscreen / Focus mode coexistence: docks inside top when card top < bar height, hides resize
  camera.zoom = 1;
  browser.card.classList.add('egd-card-fullscreen');
  browser.card.style.left = '0px';
  browser.card.style.top = '0px';
  browser.card.style.width = '1280px';
  browser.card.style.height = '720px';
  state.cardFullscreen = { cardId: 'c-browser', mode: 'focus' };
  ctrl.syncNow();
  assert.equal(browserItem.getAttribute('data-fullscreen'), '1');
  assert.equal(browserItem.getAttribute('data-dock-inside-top'), '1');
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
