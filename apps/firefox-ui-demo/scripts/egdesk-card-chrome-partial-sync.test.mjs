// 임시 이름 (Lane PERFCHROME, 2026-12-15): EGDESK_CARD_CHROME_PARTIAL_SYNC (default off) unit tests.
// Verifies:
//   - Flag registration & default-off gating (EGDESK_CARD_CHROME_PARTIAL_SYNC -> cardChromePartialSync), bridge/surface/CSS wiring.
//   - (1) Off-screen bars: flag off keeps the hidden attribute (negative control). Firefox chrome documents force
//         [hidden] { display: none !important }, so a CSS override cannot keep the frames; with the flag on the module uses
//         a temporary marker (data-chrome-soft-hidden="1") + inline visibility:hidden instead. The accessibility module treats
//         the marker like hidden, nothing inside the layer re-shows it (visibility: visible), focus handoff never lands on
//         an off-screen bar, and keyboard focus inside a bar leaves it when the bar goes off screen.
//   - (2) Chrome-bar drag: flag off re-measures every card each frame (negative control); flag on re-measures only the
//         dragged card and cards whose geometry signature changed; chrome output is identical frame by frame; drag end
//         returns to a full measure. The chat drop-target check lives in the surface drag coordinator and is not touched.
//   - (3) Class / semantic-level card changes: flag off escalates to a full sync (negative control); flag on keeps the
//         fast camera path and re-measures only that card; style or header changes still escalate; output identical.
//   - (3b) Header removal records left by this module's own board label move (first visible metadata sync) are dropped
//         once with the flag on (the measured cause of full syncs during Ctrl+wheel zoom); other header records still count.
//   - Dynamic toggle ON -> OFF hands pending light work back to the full path and removes the root attribute.
//   - Headless Gecko (real module, real stylesheet, real Tab key presses): with the flag on the off-screen bar keeps its
//     frame (display kept, visibility hidden) yet Tab order, focus() and a focused bar leaving the screen match flag off.
// The mini DOM below is copied from egdesk-card-chrome-layer.test.mjs (createMiniDom, makeMockCard) and extended with a
// controllable MutationObserver and per-card getBoundingClientRect counters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeA11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const layerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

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


// ---- 임시 이름 (Lane PERFCHROME): 관찰자·실측 횟수를 다루는 시험 환경 ----
function makeEnv({ partialSync = false, cards = [], camera = { pan: { x: 40, y: 60 }, zoom: 1 }, viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const { doc, win, viewport, layer } = createMiniDom({ viewportWidth, viewportHeight });
  // 옛 제목 줄 요소 옮기기(N4FIX)를 쓰는 시험을 위해 insertBefore·형제 노드를 더한다(이 환경에서만).
  const proto = Object.getPrototypeOf(doc.createElement('div'));
  if (typeof proto.insertBefore !== 'function') {
    proto.insertBefore = function insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = ref ? this.children.indexOf(ref) : -1;
      child.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    };
    if (typeof proto.contains !== 'function') {
      proto.contains = function contains(node) { for (let n = node; n; n = n.parentNode) { if (n === this) return true; } return false; };
    }
    Object.defineProperty(proto, 'nextSibling', { get() { const pn = this.parentNode; if (!pn) return null; return pn.children[pn.children.indexOf(this) + 1] || null; } });
    Object.defineProperty(proto, 'previousSibling', { get() { const pn = this.parentNode; if (!pn) return null; const i = pn.children.indexOf(this); return i > 0 ? pn.children[i - 1] : null; } });
  }
  const observers = [];
  win.MutationObserver = class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(target, opts) { this.targets.push({ target, opts }); }
    disconnect() { this.targets = []; }
    takeRecords() { return []; }
  };
  const fire = (target, records) => {
    for (const o of [...observers]) {
      if (o.targets.some(t => t.target === target)) o.cb(records, o);
    }
  };
  const syncLayerTransform = () => {
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  };
  syncLayerTransform();
  const gbcr = new Map();
  const cardEls = new Map();
  for (const spec of cards) {
    const { card } = makeMockCard(doc, { kind: 'chat', ...spec });
    card.getBoundingClientRect = () => {
      gbcr.set(card.id, (gbcr.get(card.id) || 0) + 1);
      const left = camera.pan.x + parseFloat(card.style.left) * camera.zoom;
      const top = camera.pan.y + parseFloat(card.style.top) * camera.zoom;
      const width = parseFloat(card.style.width) * camera.zoom;
      const height = parseFloat(card.style.height) * camera.zoom;
      return { left, top, width, height, right: left + width, bottom: top + height };
    };
    layer.appendChild(card);
    cardEls.set(card.id, card);
  }
  const state = { pan: camera.pan, zoom: camera.zoom, activeEntityId: null, cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    initialPartialSync: partialSync,
  });
  const totalGbcr = () => [...gbcr.values()].reduce((a, b) => a + b, 0);
  const resetGbcr = () => gbcr.clear();
  const snap = () => [...cardEls.keys()].map((id) => {
    const it = ctrl.getItemForCard(id);
    if (!it) return { id, item: null };
    // 임시 이름 (PERFCHROME): 켬은 화면 밖 바를 hidden 대신 표시(data-chrome-soft-hidden) + 인라인 visibility 로 숨긴다. 숨김 판정으로 맞춰 비교한다.
    const softHidden = it.getAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR) === '1';
    const hiddenLike = it.hidden || softHidden;
    const out = {
      id,
      hidden: hiddenLike,
      occluded: it.getAttribute('data-chrome-occluded'),
      density: it.getAttribute('data-chrome-density'),
      active: it.getAttribute('data-active'),
      offscreen: it.getAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR),
    };
    // 화면에 보이는 바만 위치·크기·잘라 내기를 비교한다(숨은 바는 두 경우 모두 그려지지 않음).
    if (!hiddenLike) {
      Object.assign(out, {
        left: it.style.left,
        top: it.style.top,
        width: it.style.width,
        height: it.style.height,
        transform: it.style.transform || '',
        clipPath: it.style.clipPath || '',
      });
    }
    return out;
  });
  return { doc, win, viewport, layer, camera, state, ctrl, cardEls, gbcr, totalGbcr, resetGbcr, fire, observers, syncLayerTransform, snap };
}

const styleRecord = (card) => ({ type: 'attributes', target: card, attributeName: 'style' });
const classRecord = (card) => ({ type: 'attributes', target: card, attributeName: 'class' });
const semRecord = (card) => ({ type: 'attributes', target: card, attributeName: 'data-egd-semantic-level' });

function gridCards(n, { offscreen = [] } = {}) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    out.push({
      id: `card-ps-${i}`,
      title: `카드 ${i}`,
      left: offscreen.includes(i) ? 6000 + i * 10 : 40 + col * 300,
      top: offscreen.includes(i) ? 200 : 60 + row * 260,
      width: 260,
      height: 200,
      zIndex: 40010 + i,
    });
  }
  return out;
}

function cssRules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selector = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    out.push({ selector, body: m[2], index: m.index });
  }
  return out;
}

test('1. Flag registration (default OFF): EGDESK_CARD_CHROME_PARTIAL_SYNC strictly gated on === "on" and wired across bridge, surface, and module', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_FLAG, 'EGDESK_CARD_CHROME_PARTIAL_SYNC');
  assert.equal(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_CAPABILITY, 'cardChromePartialSync');
  assert.equal(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR, 'data-egd-card-chrome-partial-sync');
  for (const bridgeState of [null, {}, { capabilities: {} }, { capabilities: { cardChromePartialSync: 'on' } }, { capabilities: { cardChromePartialSync: 1 } }, { capabilities: { cardChromePartialSync: false } }]) {
    assert.equal(CardChromeLayer.isCardChromePartialSyncCapEnabled(bridgeState), false, JSON.stringify(bridgeState));
  }
  assert.equal(CardChromeLayer.isCardChromePartialSyncCapEnabled({ capabilities: { cardChromePartialSync: true } }), true);
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_CARD_CHROME_PARTIAL_SYNC').length, 1, 'registered once in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /process\.env\.EGDESK_CARD_CHROME_PARTIAL_SYNC === 'on' \? \{ cardChromePartialSync: true \} : \{\}/);
  assert.match(surfaceJs, /let cardChromePartialSyncCapEnabled = false;/);
  assert.match(surfaceJs, /state\.cardChromeLayer\?\.setPartialSyncEnabled\?\.\(cardChromePartialSyncCapEnabled\)/);
  assert.match(surfaceJs, /initialPartialSync: typeof cardChromePartialSyncCapEnabled !== 'undefined' \? cardChromePartialSyncCapEnabled : false/);

  const env = makeEnv({ cards: gridCards(2) });
  assert.equal(env.ctrl.isPartialSyncEnabled(), false, 'controller default off');
  env.ctrl.syncNow();
  assert.equal(env.doc.documentElement.hasAttribute(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR), false, 'no root attribute while off');
  const envOn = makeEnv({ partialSync: true, cards: gridCards(2) });
  envOn.ctrl.syncNow();
  assert.equal(envOn.doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR), '1');
});

test('2. No CSS override (chrome documents force [hidden] { display: none !important }): flag on hides off-screen bars by a temporary marker + inline visibility; flag-off rule unchanged; nothing in the layer re-shows a hidden bar', () => {
  assert.ok(!surfaceCss.includes('EGD-DESIGN-V9-PERFCHROME'), 'no CSS block: hiding is done by the module (marker + inline visibility)');
  assert.ok(surfaceCss.includes(':root.egd-design-virtual .egd-card-chrome-item[hidden] {\n  display: none;\n}'), 'flag-off display:none rule kept');
  assert.equal(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR, 'data-chrome-soft-hidden');
  assert.notEqual(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR, CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR, 'distinct from the FOCUSTAB parked-for-Tab marker');
  assert.ok(/item\.style\.visibility = 'hidden'/.test(layerSrc) && /item\.style\.visibility = ''/.test(layerSrc), 'inline visibility set and cleared by the module');
  // 바 안 요소를 다시 보이게(visibility: visible) 하거나 visibility 를 전환하는 규칙이 없어야 숨은 바가 Tab·접근성·포인터에서 빠진다(룩 켬 CSS·룩 끔 주입 CSS 모두).
  const sheets = [['surface', surfaceCss], ['look-off', CardChromeLayer.buildCardChromeLookOffCss()]];
  for (const [name, css] of sheets) {
    for (const r of cssRules(css)) {
      for (const part of r.selector.split(',').map(x => x.trim())) {
        const inLayer = /egd-card-chrome-(item|bar|grip|title|btn|actions|kind|resize|subbar)|#egd-card-chrome-layer/.test(part)
          || (/egd-desk-window-board(-menu)?\b/.test(part) && !/egd-canvas-card|egd-desk-window(?![-\w])|egd-card-header|egd-chat-card/.test(part));
        if (!inLayer) continue;
        assert.ok(!/visibility\s*:\s*visible/.test(r.body), `${name}: no visibility: visible inside the chrome layer: ${part}`);
        assert.ok(!/transition[^;]*\b(visibility|all)\b/.test(r.body), `${name}: no visibility transition inside the chrome layer: ${part}`);
      }
    }
  }
});

test('3. Off-screen bar: flag off keeps the hidden attribute (negative control); flag on uses the marker + inline visibility:hidden instead; accessibility decisions and focus handoff are the same; focus inside leaves the bar', () => {
  const specs = gridCards(3, { offscreen: [1] });
  const envs = [makeEnv({ cards: specs }), makeEnv({ partialSync: true, cards: specs })];
  for (const env of envs) env.ctrl.syncNow();
  assert.deepEqual(envs[1].snap(), envs[0].snap(), 'same chrome output (hidden decisions included)');
  const offItem = envs[0].ctrl.getItemForCard('card-ps-1');
  assert.equal(offItem.hidden, true, 'flag off: hidden attribute (display:none) as now');
  assert.equal(offItem.hasAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), false);
  assert.equal(offItem.style.visibility || '', '');
  const onItem = envs[1].ctrl.getItemForCard('card-ps-1');
  assert.equal(onItem.hidden, false, 'flag on: no hidden attribute (frames kept)');
  assert.equal(onItem.getAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), '1');
  assert.equal(onItem.style.visibility, 'hidden', 'flag on: inline visibility:hidden (out of Tab order, accessibility tree and hit testing)');
  for (const env of envs) {
    const off = env.ctrl.getItemForCard('card-ps-1');
    assert.equal(off.hasAttribute(CardChromeLayer.CARD_CHROME_OFFSCREEN_ATTR), false, 'not parked for Tab (FOCUSTAB off)');
    assert.equal(env.ctrl.getItemForCard('card-ps-0').hidden, false);
    assert.equal(env.ctrl.getItemForCard('card-ps-0').hasAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), false);
    // 카드가 사라진 뒤 포커스 넘기기: 화면 밖(숨은) 바를 건너뛰고 다음 보이는 바 손잡이로 간다.
    const plan = CardChromeA11y.planFocusHandoff({
      doc: env.doc,
      host: env.ctrl.host,
      cardId: 'card-gone',
      key: 'grip',
      order: ['card-ps-0', 'card-gone', 'card-ps-1', 'card-ps-2'],
    });
    assert.equal(plan?.via, 'neighbor-grip');
    assert.equal(plan.element.closest('.egd-card-chrome-item').dataset.cardId, 'card-ps-2', 'never the off-screen bar');
    const offGrip = off.querySelector('.egd-card-chrome-grip');
    assert.equal(CardChromeA11y.findNearestDrawnBarControl(off.querySelector('.egd-card-chrome-bar'), offGrip), null, 'no roving target inside an off-screen bar');
    const ownPlan = CardChromeA11y.planFocusHandoff({ doc: env.doc, host: env.ctrl.host, cardId: 'card-ps-1', key: 'grip', order: ['card-ps-0', 'card-ps-1', 'card-ps-2'] });
    assert.notEqual(ownPlan?.via, 'same-control', 'the off-screen bar is not its own focus target');
  }
  const planOf = (env) => { const p = CardChromeA11y.planFocusHandoff({ doc: env.doc, host: env.ctrl.host, cardId: 'card-ps-1', key: 'grip', order: ['card-ps-0', 'card-ps-1', 'card-ps-2'] }); return p ? [p.via, p.element?.closest?.('.egd-card-chrome-item')?.dataset?.cardId || null] : null; };
  assert.deepEqual(planOf(envs[1]), planOf(envs[0]), 'same focus handoff decision for the off-screen card');
  // 다시 화면 안으로: 두 경우 모두 숨김이 풀리고 같은 자리에 그린다(켬: 표시·인라인 visibility 제거).
  for (const env of envs) {
    env.cardEls.get('card-ps-1').style.left = '40px';
    env.cardEls.get('card-ps-1').style.top = '600px';
    env.ctrl.syncNow();
  }
  const back = envs[1].ctrl.getItemForCard('card-ps-1');
  assert.equal(back.hidden, false);
  assert.equal(back.hasAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), false);
  assert.equal(back.style.visibility, '');
  assert.deepEqual(envs[1].snap(), envs[0].snap());
  // 바 안에 키보드 초점이 있는 채로 화면 밖으로 나가면(켬) 표시를 붙인 뒤 초점을 뺀다(hidden 일 때와 같은 결과).
  const env = envs[1];
  const item0 = env.ctrl.getItemForCard('card-ps-0');
  const grip0 = item0.querySelector('.egd-card-chrome-grip');
  let blurredWhileMarked = null;
  env.doc.activeElement = grip0;
  grip0.blur = () => { blurredWhileMarked = item0.getAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR) === '1'; env.doc.activeElement = env.doc.body || null; };
  env.cardEls.get('card-ps-0').style.left = '5000px';
  env.ctrl.syncNow();
  assert.equal(item0.getAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), '1');
  assert.equal(blurredWhileMarked, true, 'focus leaves the bar after it is marked hidden');
  assert.notEqual(env.doc.activeElement, grip0);
});

test('4. Drag: flag off re-measures every card each frame (negative control); flag on re-measures only moved cards; identical output; drag end measures all again', () => {
  const n = 12;
  const specs = gridCards(n);
  const envs = [makeEnv({ cards: specs }), makeEnv({ partialSync: true, cards: specs })];
  const perFrame = [[], []];
  envs.forEach((env) => env.ctrl.syncNow());
  envs.forEach((env) => {
    const grip = env.ctrl.getItemForCard('card-ps-5').querySelector('.egd-card-chrome-grip');
    grip.dispatch('mousedown', { button: 0, clientX: 400, clientY: 300 });
  });
  for (let f = 1; f <= 8; f += 1) {
    envs.forEach((env, k) => {
      env.resetGbcr();
      env.win.dispatchWindow('mousemove', { clientX: 400 + 6 * f, clientY: 300 + 4 * f });
      const dragged = env.cardEls.get('card-ps-5');
      env.fire(dragged, [styleRecord(dragged)]); // 실제 DOM 에서는 카드 style 관찰자가 매 프레임 불린다
      if (f === 5) {
        // 같이 움직이는 카드(서명이 바뀜): 관찰 기록 없이도 다시 잰다
        const other = env.cardEls.get('card-ps-9');
        other.style.left = `${parseFloat(other.style.left) + 6}px`;
      }
      env.win.flushRaf();
      perFrame[k].push({ total: env.totalGbcr(), dragged: env.gbcr.get('card-ps-5') || 0, other: env.gbcr.get('card-ps-9') || 0 });
    });
    assert.deepEqual(envs[1].snap(), envs[0].snap(), `frame ${f}: identical chrome output`);
  }
  assert.ok(perFrame[0].every(p => p.total === n), `flag off measures all ${n} cards every frame: ${JSON.stringify(perFrame[0])}`);
  assert.equal(perFrame[1][0].total, n, 'flag on: first drag frame measures all (fills the drag table)');
  for (let i = 1; i < perFrame[1].length; i += 1) {
    const p = perFrame[1][i];
    assert.equal(p.dragged, 1, `frame ${i + 1}: dragged card measured`);
    assert.equal(p.total, i === 4 ? 2 : 1, `frame ${i + 1}: only moved cards measured (${JSON.stringify(p)})`);
  }
  assert.equal(perFrame[1][4].other, 1, 'card that moved along is re-measured');
  // 끌기 끝: 다음 동기화는 전체 실측
  envs.forEach((env) => { env.resetGbcr(); env.win.dispatchWindow('mouseup'); env.win.flushRaf(); });
  assert.equal(envs[0].totalGbcr(), n);
  assert.equal(envs[1].totalGbcr(), n, 'flag on: drag end returns to a full measure');
  assert.deepEqual(envs[1].snap(), envs[0].snap());
  assert.equal(envs[1].cardEls.get('card-ps-5').style.left, envs[0].cardEls.get('card-ps-5').style.left);
  // 크롬 바 끌기는 지금처럼 채팅 놓을 곳 검사를 부르지 않는다(대표님 확인 대기, 동작 그대로).
  assert.ok(!/ChatDropTarget/.test(layerSrc), 'chrome-bar drag path has no chat drop-target check');
});

test('5. Drag on: a card whose attributes change during the drag is re-measured; a camera change invalidates reuse', () => {
  const n = 8;
  const env = makeEnv({ partialSync: true, cards: gridCards(n) });
  env.ctrl.syncNow();
  const grip = env.ctrl.getItemForCard('card-ps-2').querySelector('.egd-card-chrome-grip');
  grip.dispatch('mousedown', { button: 0, clientX: 300, clientY: 200 });
  env.win.dispatchWindow('mousemove', { clientX: 306, clientY: 204 });
  env.win.flushRaf();
  env.resetGbcr();
  const other = env.cardEls.get('card-ps-6');
  env.fire(other, [{ type: 'attributes', target: other, attributeName: 'hidden' }]);
  env.win.dispatchWindow('mousemove', { clientX: 312, clientY: 208 });
  env.win.flushRaf();
  assert.equal(env.gbcr.get('card-ps-6'), 1, 'dirty card re-measured');
  assert.equal(env.totalGbcr(), 2);
  env.resetGbcr();
  env.camera.pan.x += 30;
  env.syncLayerTransform();
  env.win.dispatchWindow('mousemove', { clientX: 318, clientY: 212 });
  env.win.flushRaf();
  assert.equal(env.totalGbcr(), n, 'camera moved: every card measured again');
  env.win.dispatchWindow('mouseup');
});

test('6. Class / semantic-level change: flag off escalates to a full sync (negative control); flag on keeps the fast camera path and re-measures only that card', () => {
  const n = 10;
  const specs = gridCards(n);
  const run = (partialSync, mutate) => {
    const env = makeEnv({ partialSync, cards: specs });
    env.ctrl.syncNow();
    // 첫 카메라 프레임(빠른 경로, 실측 0)
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    const firstFast = env.totalGbcr();
    const card = env.cardEls.get('card-ps-3');
    mutate(env, card);
    const syncedAfter = env.ctrl.isCameraSynced();
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    return { env, firstFast, syncedAfter, total: env.totalGbcr(), card3: env.gbcr.get('card-ps-3') || 0, pendingRaf: env.ctrl.isPendingRaf() };
  };
  const classMut = (env, card) => { card.classList.add('egd-ps-test-class'); env.fire(card, [classRecord(card)]); };
  const semMut = (env, card) => { card.dataset.egdSemanticLevel = 'detail'; card.setAttribute('data-egd-semantic-level', 'detail'); env.fire(card, [semRecord(card)]); };
  const bothMut = (env, card) => { card.classList.add('egd-ps-test-class'); env.fire(card, [classRecord(card), semRecord(card)]); };
  for (const [label, mutate] of [['class', classMut], ['semantic', semMut], ['class+semantic', bothMut]]) {
    const off = run(false, mutate);
    const on = run(true, mutate);
    assert.equal(off.firstFast, 0, 'fast camera frame reads nothing');
    assert.equal(on.firstFast, 0);
    assert.equal(off.syncedAfter, false);
    assert.equal(on.syncedAfter, false, `${label}: pending light work blocks the synced shortcut`);
    assert.equal(off.total, n, `${label}: flag off measures every card (full sync)`);
    assert.equal(on.total, 1, `${label}: flag on measures only the changed card`);
    assert.equal(on.card3, 1);
    assert.equal(on.pendingRaf, false, 'queued camera sync absorbed by the camera frame');
    assert.deepEqual(on.env.snap(), off.env.snap(), `${label}: identical chrome output`);
  }
});

test('7. Flag on: style, hidden, header or mixed changes still escalate to the full path; outline level removes the bar in both states', () => {
  const n = 6;
  const specs = gridCards(n);
  const cases = [
    ['style', (env, card) => env.fire(card, [styleRecord(card)])],
    ['hidden', (env, card) => env.fire(card, [{ type: 'attributes', target: card, attributeName: 'hidden' }])],
    ['header', (env, card) => { const h = card.querySelector('.egd-chat-card-header'); env.fire(h, [{ type: 'childList', target: h }]); }],
    ['class+style', (env, card) => env.fire(card, [classRecord(card), styleRecord(card)])],
  ];
  for (const [label, mutate] of cases) {
    const env = makeEnv({ partialSync: true, cards: specs });
    env.ctrl.syncNow();
    mutate(env, env.cardEls.get('card-ps-1'));
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    assert.equal(env.totalGbcr(), n, `${label}: full sync`);
  }
  assert.equal(CardChromeLayer.isCardClassOrSemanticOnlyMutation([], {}), false);
  assert.equal(CardChromeLayer.isCardClassOrSemanticOnlyMutation(undefined, {}), false);
  const card = { id: 'x' };
  assert.equal(CardChromeLayer.isCardClassOrSemanticOnlyMutation([{ type: 'attributes', target: card, attributeName: 'class' }], card), true);
  assert.equal(CardChromeLayer.isCardClassOrSemanticOnlyMutation([{ type: 'attributes', target: { id: 'child' }, attributeName: 'class' }], card), false);
  // outline 단계: 두 경우 모두 바가 빠진다(가능 여부는 매 동기화마다 다시 판정)
  const envs = [makeEnv({ cards: specs }), makeEnv({ partialSync: true, cards: specs })];
  for (const env of envs) {
    env.ctrl.syncNow();
    const c = env.cardEls.get('card-ps-2');
    c.dataset.egdSemanticLevel = 'outline';
    env.fire(c, [semRecord(c)]);
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.ctrl.syncCameraNow();
    assert.equal(env.ctrl.getItemForCard('card-ps-2'), null, 'outline card has no bar');
  }
  assert.deepEqual(envs[1].snap(), envs[0].snap());
});

test('8. Dynamic toggle ON -> OFF: pending light work goes to the full path, soft-hidden bars go back to hidden, drag table dropped, root attribute removed', () => {
  const n = 5;
  const env = makeEnv({ partialSync: true, cards: gridCards(n) });
  env.ctrl.syncNow();
  const card = env.cardEls.get('card-ps-0');
  env.fire(card, [classRecord(card)]);
  // 화면 밖 바 하나(켬: 표시로 숨김)
  env.cardEls.get('card-ps-1').style.left = '5000px';
  env.ctrl.syncNow();
  const offItem = env.ctrl.getItemForCard('card-ps-1');
  assert.equal(offItem.getAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), '1');
  env.fire(card, [classRecord(card)]);
  assert.equal(env.ctrl.setPartialSyncEnabled(false), false);
  assert.equal(offItem.hidden, true, 'toggle off: marker converted back to the hidden attribute');
  assert.equal(offItem.hasAttribute(CardChromeLayer.CARD_CHROME_SOFT_HIDDEN_ATTR), false);
  assert.equal(offItem.style.visibility, '');
  assert.equal(env.doc.documentElement.hasAttribute(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR), false);
  env.camera.pan.x += 10;
  env.syncLayerTransform();
  env.resetGbcr();
  env.ctrl.syncCameraNow();
  assert.equal(env.totalGbcr(), n, 'light work handed back as a full sync');
  assert.equal(env.ctrl.setPartialSyncEnabled(true), true);
  env.win.flushRaf();
  assert.equal(env.doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR), '1');
  env.ctrl.destroy();
  assert.equal(env.doc.documentElement.hasAttribute(CardChromeLayer.CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR), false, 'destroy clears the root attribute');
});

test('9. Self relocation: the board label this module moves into the bar leaves a header removal record; flag on drops it once (fast path kept), flag off escalates (negative control); later records still count', () => {
  const n = 6;
  const specs = gridCards(n);
  const run = (partialSync) => {
    const env = makeEnv({ partialSync, cards: specs });
    for (const card of env.cardEls.values()) {
      const header = card.querySelector('.egd-chat-card-header');
      const label = env.doc.createElement('span');
      label.className = 'egd-desk-window-board';
      label.textContent = '보드';
      header.appendChild(label);
    }
    env.ctrl.syncNow();
    const card = env.cardEls.get('card-ps-2');
    const header = card.querySelector('.egd-chat-card-header');
    const item = env.ctrl.getItemForCard('card-ps-2');
    const label = item.querySelector('.egd-desk-window-board');
    assert.ok(label, 'board label moved into the chrome bar');
    assert.equal(header.querySelector('.egd-desk-window-board'), null);
    const removal = { type: 'childList', target: header, addedNodes: [], removedNodes: [label] };
    env.fire(header, [removal]);
    const syncedAfterSelf = env.ctrl.isCameraSynced();
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    const afterSelf = env.totalGbcr();
    // 같은 노드의 두 번째 빠짐 기록(표시는 한 번만 쓴다)과 다른 코드의 다시 넣기(added)는 지금처럼 센다.
    env.fire(header, [removal]);
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    const afterSecond = env.totalGbcr();
    env.fire(header, [{ type: 'childList', target: header, addedNodes: [label], removedNodes: [] }]);
    env.camera.pan.x += 10;
    env.syncLayerTransform();
    env.resetGbcr();
    env.ctrl.syncCameraNow();
    const afterAdded = env.totalGbcr();
    return { env, syncedAfterSelf, afterSelf, afterSecond, afterAdded };
  };
  const off = run(false);
  const on = run(true);
  assert.equal(off.afterSelf, n, 'flag off: self relocation record escalates to a full sync');
  assert.equal(on.syncedAfterSelf, true, 'flag on: nothing pending after the self record');
  assert.equal(on.afterSelf, 0, 'flag on: camera frame stays on the fast path (0 reads)');
  assert.equal(on.afterSecond, n, 'flag on: the mark is used once; a second record escalates');
  assert.equal(on.afterAdded, n, 'flag on: added records (other code moving it back) escalate');
  assert.deepEqual(on.env.snap(), off.env.snap(), 'identical chrome output');
  const node = {};
  const set = new WeakSet([node]);
  assert.equal(CardChromeLayer.isSelfRelocationRemovalRecord({ type: 'childList', addedNodes: [], removedNodes: [node] }, set), true);
  assert.equal(CardChromeLayer.isSelfRelocationRemovalRecord({ type: 'childList', addedNodes: [{}], removedNodes: [node] }, set), false);
  assert.equal(CardChromeLayer.isSelfRelocationRemovalRecord({ type: 'childList', addedNodes: [], removedNodes: [{}] }, set), false);
  assert.equal(CardChromeLayer.isSelfRelocationRemovalRecord({ type: 'attributes', attributeName: 'title' }, set), false);
});

// ------------------------------------------------------------------ Headless Gecko (임시 이름, Lane PERFCHROME)

const psRead = (rel) => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const psDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const psTimerUrl = psDataUrl(psRead('overlay/resources/EGDeskSystemTimer.sys.mjs'));
const psFocusNavUrl = psDataUrl(psRead('overlay/resources/EGDeskFocusNavigation.sys.mjs').replace("'./EGDeskSystemTimer.sys.mjs'", JSON.stringify(psTimerUrl)));
const psA11yUrl = psDataUrl(psRead('overlay/resources/EGDeskCardChromeA11y.sys.mjs').replace("'./EGDeskFocusNavigation.sys.mjs'", JSON.stringify(psFocusNavUrl)));
const psLayerUrl = psDataUrl(layerSrc);

// Two cards: A on screen, B far to the right (off screen). Legacy header controls that stay in the card get tabindex -1 so
// every Tab stop is either a sentinel input or a chrome bar control; the grip of each bar is always a Tab stop.
const psGeckoSetup = ({ cssText, layerUrl, a11yUrl }) => `(async () => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(cssText)};
  document.head.appendChild(style);
  document.body.style.margin = '0';
  document.documentElement.classList.add('egd-design-virtual');
  const layerMod = await import(${JSON.stringify(layerUrl)});
  const a11yMod = await import(${JSON.stringify(a11yUrl)});
  const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });
  const tick = () => new Promise(r => setTimeout(r, 0));
  const mkCard = (id, left) => {
    const card = document.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-desk-window egd-file-card';
    card.style.cssText = 'position:absolute; left:' + left + 'px; top:120px; width:420px; height:300px; z-index:40010; display:flex; flex-direction:column; background: Canvas;';
    card.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
        '<div class="egd-card-dots-shell"><div class="egd-card-dots">' +
          '<button type="button" tabindex="-1" class="egd-card-dot egd-card-dot-close" aria-label="close"></button>' +
          '<button type="button" tabindex="-1" class="egd-card-dot egd-card-dot-min" aria-label="min"></button>' +
          '<button type="button" tabindex="-1" class="egd-card-dot egd-card-dot-max" aria-label="max"></button></div></div>' +
        '<span class="egd-window-grip" aria-hidden="true"></span>' +
        '<div class="egd-desk-window-identity"><strong class="egd-file-card-title">' + id + '</strong></div>' +
      '</div></div><div class="egd-card-body">body</div>';
    return card;
  };
  let ctx = null;
  const itemState = (item) => {
    const cs = getComputedStyle(item);
    // getClientRects() is empty only when the element has no CSS box (display: none); a kept frame lists a box even at 0 x 0.
    return { hidden: item.hidden, soft: item.getAttribute('data-chrome-soft-hidden'), display: cs.display, visibility: cs.visibility, frame: item.getClientRects().length > 0 };
  };
  const nameOf = (el) => {
    if (!el) return 'none';
    if (el.id === 'ps-before') return 'before';
    if (el.id === 'ps-after') return 'after';
    if (el === document.body || el === document.documentElement) return 'body';
    const item = el.closest('.egd-card-chrome-item');
    const who = item ? (item === ctx.itemA ? 'A' : item === ctx.itemB ? 'B' : 'other') : 'outside';
    const what = el.classList.contains('egd-card-chrome-grip') ? 'grip' : (el.dataset.chromeAction || el.tagName.toLowerCase());
    return who + ':' + what;
  };
  window.__psBuild = async (partial) => {
    if (ctx) { try { ctx.a11y.destroy(); } catch {} try { ctx.ctrl.destroy(); } catch {} ctx.root.remove(); ctx = null; }
    const root = document.createElement('div');
    const before = document.createElement('input'); before.id = 'ps-before';
    const after = document.createElement('input'); after.id = 'ps-after';
    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:40px; width:1280px; height:640px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    root.append(before, viewport, after);
    document.body.appendChild(root);
    const cardA = mkCard('ps-card-a', 60);
    const cardB = mkCard('ps-card-b', 2600);
    layer.append(cardA, cardB);
    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
    const ctrl = layerMod.createCardChromeLayerController({ window, document, viewport, layer, state, getCamera: () => camera, isLookOn: () => true, initialEnabled: true, initialPartialSync: partial });
    viewport.insertBefore(ctrl.host, layer);
    const a11y = a11yMod.attachCardChromeA11y({ window, document, host: ctrl.host, layer });
    const setPan = async (x) => {
      camera.pan.x = x;
      layer.style.transform = 'translate(' + x + 'px, 0px) scale(1)';
      await frames(2);
      ctrl.syncNow();
      await frames(2);
      await tick();
    };
    ctx = { root, ctrl, a11y, setPan, before, after, partialOn: ctrl.isPartialSyncEnabled?.() === true };
    await setPan(0);
    ctx.itemA = ctrl.getItemForCard('ps-card-a');
    ctx.itemB = ctrl.getItemForCard('ps-card-b');
    return { partialOn: ctx.partialOn, a: itemState(ctx.itemA), b: itemState(ctx.itemB) };
  };
  window.__psFocusBefore = () => { ctx.before.focus(); return nameOf(document.activeElement); };
  window.__psWhere = () => nameOf(document.activeElement);
  // focus() on every control of the hidden bar must not take focus (same as the hidden attribute)
  window.__psFocusHidden = (which) => {
    const item = which === 'A' ? ctx.itemA : ctx.itemB;
    const controls = [...item.querySelectorAll('button, [tabindex]')];
    ctx.before.focus();
    const taken = [];
    for (const el of controls) { el.focus(); if (document.activeElement === el) taken.push(nameOf(el)); }
    return { controls: controls.length, taken };
  };
  // A goes off screen and B comes on screen
  window.__psSwap = async () => {
    await ctx.setPan(-2500);
    return { a: itemState(ctx.itemA), b: itemState(ctx.itemB) };
  };
  // keyboard focus on the grip of the on-screen bar (B), then B leaves the screen: focus must not stay inside it
  window.__psFocusLeave = async () => {
    const grip = ctx.itemB.querySelector('.egd-card-chrome-grip');
    grip.focus();
    const focusedBefore = document.activeElement === grip;
    await ctx.setPan(0);
    await frames(2);
    return { focusedBefore, b: itemState(ctx.itemB), activeInB: ctx.itemB.contains(document.activeElement), active: nameOf(document.activeElement) };
  };
  return true;
})()`;

test('10. Headless Gecko: flag on keeps the off-screen bar frame (display kept, visibility hidden) while real Tab presses, focus() and a focused bar leaving the screen match flag off', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-partial-sync-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);
  assert.equal(await gecko.eval(psGeckoSetup({ cssText: surfaceCss, layerUrl: psLayerUrl, a11yUrl: psA11yUrl })), true);
  const tabWalk = async () => {
    const stops = [await gecko.eval('window.__psFocusBefore()')];
    for (let i = 0; i < 40; i += 1) {
      await gecko.pressKey('Tab');
      const where = await gecko.eval('window.__psWhere()');
      stops.push(where);
      if (where === 'after') break;
    }
    return stops;
  };
  const run = {};
  for (const partial of [false, true]) {
    const r = {};
    r.build = await gecko.eval(`window.__psBuild(${partial})`);
    r.stops = await tabWalk();
    r.focusHiddenB = await gecko.eval("window.__psFocusHidden('B')");
    r.swap = await gecko.eval('window.__psSwap()');
    r.stopsAfterSwap = await tabWalk();
    r.focusHiddenA = await gecko.eval("window.__psFocusHidden('A')");
    r.focusLeave = await gecko.eval('window.__psFocusLeave()');
    run[partial ? 'on' : 'off'] = r;
  }
  const { off, on } = run;
  const detail = JSON.stringify(run);
  // flag state reached the module
  assert.equal(off.build.partialOn, false, detail);
  assert.equal(on.build.partialOn, true, detail);
  // frame kept with the flag on, removed with the flag off (negative control); on-screen bar identical
  assert.deepEqual(off.build.b, { hidden: true, soft: null, display: 'none', visibility: 'visible', frame: false }, detail);
  assert.equal(on.build.b.hidden, false, detail);
  assert.equal(on.build.b.soft, '1', detail);
  assert.notEqual(on.build.b.display, 'none', detail);
  assert.equal(on.build.b.visibility, 'hidden', detail);
  assert.equal(on.build.b.frame, true, `flag on: the off-screen bar keeps its CSS box (no frame rebuild when it comes back): ${detail}`);
  assert.deepEqual(on.build.a, off.build.a, detail);
  assert.equal(off.build.a.hidden, false, detail);
  assert.equal(off.build.a.visibility, 'visible', detail);
  // real Tab presses: the off-screen bar is never a stop, the on-screen bar is, and the order is the same in both states
  for (const r of [off, on]) {
    assert.equal(r.stops[0], 'before', detail);
    assert.equal(r.stops.at(-1), 'after', `Tab walk reaches the closing input: ${detail}`);
    assert.ok(r.stops.includes('A:grip'), `on-screen bar grip is a Tab stop: ${detail}`);
    assert.equal(r.stops.filter(s => s.startsWith('B:')).length, 0, `off-screen bar is never a Tab stop: ${detail}`);
    assert.deepEqual(r.focusHiddenB.taken, [], `focus() never lands in the off-screen bar: ${detail}`);
    assert.ok(r.focusHiddenB.controls > 0, detail);
  }
  assert.deepEqual(on.stops, off.stops, 'same Tab order with the flag on and off');
  // after the swap: B is on screen (reachable), A is off screen (not reachable), same in both states (positive control)
  assert.deepEqual(off.swap.a, { hidden: true, soft: null, display: 'none', visibility: 'visible', frame: false }, detail);
  assert.equal(on.swap.a.soft, '1', detail);
  assert.equal(on.swap.a.visibility, 'hidden', detail);
  assert.equal(on.swap.a.frame, true, detail);
  assert.deepEqual(on.swap.b, off.swap.b, detail);
  assert.equal(on.swap.b.soft, null, 'flag on: the marker is removed when the bar comes back on screen');
  assert.equal(on.swap.b.visibility, 'visible', detail);
  for (const r of [off, on]) {
    assert.ok(r.stopsAfterSwap.includes('B:grip'), `bar back on screen is a Tab stop again: ${detail}`);
    assert.equal(r.stopsAfterSwap.filter(s => s.startsWith('A:')).length, 0, detail);
    assert.deepEqual(r.focusHiddenA.taken, [], detail);
    // keyboard focus inside a bar that leaves the screen does not stay there
    assert.equal(r.focusLeave.focusedBefore, true, detail);
    assert.equal(r.focusLeave.activeInB, false, `focus leaves a bar that goes off screen: ${detail}`);
  }
  assert.deepEqual(on.stopsAfterSwap, off.stopsAfterSwap, 'same Tab order after the swap');
  assert.equal(on.focusLeave.active, off.focusLeave.active, detail);
});
