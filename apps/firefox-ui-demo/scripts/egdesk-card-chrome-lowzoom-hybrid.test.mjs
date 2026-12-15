// 임시 이름 (Lane N3OPT-D, EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID, default off):
// Verifies Option D (at zoom <= 40%, resting cards show a 6px gap-safe top grip strip with 0 neighbor overlap,
// active/selected/hovered cards expand to a 24px compact bar with clickable 20x20 buttons, unified across 25% outline/marker,
// and NW/NE 0x0px corner overlap) while guaranteeing byte/behavior identity to b94b1ab1 when the flag is OFF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  let nextRaf = 1;
  const rafQueue = new Map();
  let listenerAttachCount = 0;
  let listenerDetachCount = 0;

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
      this.title = '';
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
      };
    }
    get parentElement() { return this.parentNode; }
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
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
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
      if (!bag.get(type).has(fn)) {
        bag.get(type).add(fn);
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) listenerAttachCount += 1;
      }
    }
    removeEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      if (bag.get(type)?.delete(fn)) {
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) listenerDetachCount += 1;
      }
    }
    dispatch(type, init = {}) {
      let stopped = false;
      const ev = {
        type,
        button: 0,
        target: this,
        currentTarget: this,
        relatedTarget: null,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
        ...init,
      };
      const pathNodes = [];
      let cur = this;
      while (cur) { pathNodes.push(cur); cur = cur.parentNode; }
      for (let i = 0; i < pathNodes.length && !stopped; i += 1) {
        const node = pathNodes[i];
        ev.currentTarget = node;
        for (const fn of [...(node.listeners.get(type) || [])]) fn(ev);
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
  const root = new MiniElement('html');
  root.classList.add('egd-design-virtual');
  doc.documentElement = root;
  const viewport = new MiniElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    requestAnimationFrame(cb) {
      const id = nextRaf++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  };
  const flushRaf = () => {
    const batch = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of batch) cb(16);
  };
  const makeCard = ({ id, x, y, w, h, z = 40010, active = false, sem = 'detail', title = '카드', withBoardMenu = false }) => {
    const card = new MiniElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-browser-card${active ? ' egd-entity-active' : ''}`;
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${w}px`;
    card.style.height = `${h}px`;
    card.style.zIndex = String(z);
    card.setAttribute('data-desk-window-kind', 'browser');
    if (sem) card.setAttribute('data-egd-semantic-level', sem);
    const header = new MiniElement('div');
    header.className = 'egd-card-header';
    const titlebar = new MiniElement('div');
    titlebar.className = 'egd-desk-window-titlebar';
    const identity = new MiniElement('div');
    identity.className = 'egd-desk-window-identity';
    const pageTitle = new MiniElement('div');
    pageTitle.className = 'egd-card-page-title';
    pageTitle.textContent = title;
    identity.appendChild(pageTitle);
    titlebar.appendChild(identity);
    if (withBoardMenu) {
      const bm = new MiniElement('button');
      bm.className = 'egd-desk-window-board-menu';
      bm.textContent = '소속 없음';
      titlebar.appendChild(bm);
    }
    const maxDot = new MiniElement('button');
    maxDot.className = 'egd-card-dot egd-card-dot-max';
    maxDot.setAttribute('aria-label', '집중 보기');
    const closeDot = new MiniElement('button');
    closeDot.className = 'egd-card-dot egd-card-dot-close';
    closeDot.setAttribute('aria-label', '카드 닫기');
    titlebar.appendChild(maxDot);
    titlebar.appendChild(closeDot);
    header.appendChild(titlebar);
    card.appendChild(header);
    const hit = new MiniElement('div');
    hit.className = 'egd-card-resize-hit';
    card.appendChild(hit);
    layer.appendChild(card);
    return { card, maxDot, closeDot };
  };

  return {
    doc,
    win,
    root,
    viewport,
    layer,
    makeCard,
    flushRaf,
    activeHybridListenerBalance: () => listenerAttachCount - listenerDetachCount,
    totalHybridListenerAttaches: () => listenerAttachCount,
  };
}

test('1. Flag registration (default OFF): EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID strictly gated on === "on" and wired in surface', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_LOWZOOM_HYBRID_FLAG, 'EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID');
  assert.equal(CardChromeLayer.CARD_CHROME_LOWZOOM_HYBRID_CAPABILITY, 'lowZoomGripHybrid');
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID'),
    'registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );
  const spreadLine = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID') && l.includes('{ lowZoomGripHybrid: true }'));
  assert.ok(spreadLine, 'bridge exposes lowZoomGripHybrid conditional spread');
  const evalCap = (env) => new Function('process', `return { ${spreadLine.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(evalCap({}), {}, 'unset omits lowZoomGripHybrid (default OFF)');
  for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID: offVal }), {}, `${offVal} omits lowZoomGripHybrid`);
  }
  assert.deepEqual(evalCap({ EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID: 'on' }), { lowZoomGripHybrid: true }, '=on enables lowZoomGripHybrid');

  assert.equal(CardChromeLayer.isLowZoomGripHybridCapEnabled(null), false);
  assert.equal(CardChromeLayer.isLowZoomGripHybridCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isLowZoomGripHybridCapEnabled({ capabilities: { lowZoomGripHybrid: false } }), false);
  assert.equal(CardChromeLayer.isLowZoomGripHybridCapEnabled({ capabilities: { lowZoomGripHybrid: true } }), true);
  assert.match(surfaceJs, /lowZoomGripHybridCapEnabled/, 'surface wires lowZoomGripHybrid capability');
  assert.match(surfaceJs, /setLowZoomGripHybrid/, 'surface updates chrome layer controller capability');
});

test('2. CSS block EGD-DESIGN-V9-N3OPTD obeys scope, token-only, no outline:none, EXTRA_STRIP_BLOCK_NAMES, and frozen-range contracts', () => {
  const begin = '/* EGD-DESIGN-V9-N3OPTD-BEGIN */';
  const end = '/* EGD-DESIGN-V9-N3OPTD-END */';
  const lookEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const bi = surfaceCss.indexOf(begin);
  const ei = surfaceCss.indexOf(end);
  const li = surfaceCss.indexOf(lookEnd);
  assert.ok(bi > 0 && ei > bi && li > ei, 'N3OPTD markers exist in order before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(ei + end.length, ei + end.length + 2), '\n\n', 'blank line after EGD-DESIGN-V9-N3OPTD-END');

  const block = surfaceCss.slice(bi, ei + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex colors');
  assert.doesNotMatch(bare, /\brgba?\s*\(/i, 'no raw rgb/rgba');
  assert.doesNotMatch(bare, /\boutline\s*:\s*none\b/i, 'no outline:none');
  assert.doesNotMatch(bare, /!important/, 'no !important');
  assert.doesNotMatch(bare, /@container\b/, 'no @container');
  assert.doesNotMatch(bare, /backdrop-filter/, 'no backdrop-filter');

  const rules = readCssRules(block);
  assert.ok(rules.length >= 10, 'N3OPTD defines rail, compact, and NW/NE rules');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(
        sel.startsWith(':root.egd-design-virtual[data-egd-n3opt-d="1"]'),
        `selector must be gated on look + data-egd-n3opt-d="1": ${sel}`,
      );
    }
  }
  assert.match(polishTestSrc, /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'N3OPTD'[^\]]*\]/, 'N3OPTD registered in EXTRA_STRIP_BLOCK_NAMES');

  // Frozen ranges: CSS lines 1..17856 and helper/egdesk-desk-http.mjs must match b94b1ab1 byte-for-byte.
  // b94b1ab1 exists only in the integration history; the published history carries the same two files at 68758ed0 (identical blobs),
  // so a public clone reads the same frozen baseline there. Neither commit present = failure, never a skip.
  const showFrozenBase = (rel, maxBuffer) => {
    for (const rev of ['b94b1ab1', '68758ed0']) {
      try { return execFileSync('git', ['show', `${rev}:${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
    }
    throw new Error(`frozen baseline missing for ${rel}: neither b94b1ab1 nor 68758ed0 is in this clone`);
  };
  const baseCss = showFrozenBase('apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css', 1 << 27).replace(/\r\n/g, '\n');
  assert.equal(
    surfaceCss.split('\n').slice(0, 17856).join('\n'),
    baseCss.split('\n').slice(0, 17856).join('\n'),
    'frozen CSS lines 1..17856 unchanged vs b94b1ab1',
  );
  const curHttp = readFileSync(path.join(appDir, 'helper/egdesk-desk-http.mjs'), 'utf8');
  const baseHttp = showFrozenBase('apps/firefox-ui-demo/helper/egdesk-desk-http.mjs', 1 << 26);
  assert.equal(curHttp, baseHttp, 'helper/egdesk-desk-http.mjs unchanged vs b94b1ab1');
});

test('3. Flag OFF guarantees identical behavior to b94b1ab1 (no root/item attrs, 32px bar, N-1 outline/marker hidden, zero hybrid listeners)', () => {
  const dom = createMiniDom();
  const state = { pan: { x: 0, y: 0 }, zoom: 0.4, activeEntityId: 'c-active' };
  const cActive = dom.makeCard({ id: 'c-active', x: 80, y: 488, w: 560, h: 380, z: 40030, active: true, sem: 'detail', title: '활성' });
  const cRest = dom.makeCard({ id: 'c-rest', x: 80, y: 80, w: 440, h: 380, z: 40010, active: false, sem: 'detail', title: '비활성' });
  const cOutline = dom.makeCard({ id: 'c-outline', x: 600, y: 80, w: 440, h: 380, z: 40012, active: false, sem: 'outline', title: '개요' });
  const cMarker = dom.makeCard({ id: 'c-marker', x: 600, y: 488, w: 320, h: 380, z: 40014, active: false, sem: 'marker', title: '표식' });
  assert.ok(cActive && cRest && cOutline && cMarker);

  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    initialEnabled: true,
    // initialLowZoomGripHybrid omitted -> default OFF
  });
  let receivedBarHeights = 'unset';
  layerCtrl.setSyncPartner({
    readWithContext(shared) {
      receivedBarHeights = shared.chromeBarHeights;
      return {};
    },
    writeWithContext() {},
  });
  layerCtrl.syncNow();

  assert.equal(layerCtrl.isLowZoomGripHybrid(), false);
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), null, 'root flag attr absent when OFF');
  assert.equal(dom.totalHybridListenerAttaches(), 0, 'zero hybrid mouse/focus listeners attached when OFF');
  assert.equal(receivedBarHeights, null, 'partner receives null chromeBarHeights when OFF');

  const activeItem = layerCtrl.getItemForCard('c-active');
  const restItem = layerCtrl.getItemForCard('c-rest');
  assert.ok(activeItem && restItem, 'detail cards have chrome items');
  assert.equal(activeItem.getAttribute('data-chrome-low-zoom'), null, 'no data-chrome-low-zoom attr when OFF');
  assert.equal(restItem.getAttribute('data-chrome-low-zoom'), null, 'no data-chrome-low-zoom attr when OFF');
  assert.equal(restItem.getAttribute('data-resizable'), '1', 'rest card keeps resize hits when OFF');
  assert.equal(layerCtrl.getItemForCard('c-outline'), null, 'outline card excluded (P7FIX unchanged)');
  assert.equal(layerCtrl.getItemForCard('c-marker'), null, 'marker card excluded (P7FIX N-1 unchanged)');
  layerCtrl.destroy();
});

test('4. Flag ON: Phase 1 READ / Phase 2 WRITE assigns 6px rail vs 24px compact, handles 25% outline/marker, coordinates P1FE/Quickbar, and cleans up on disable/off', () => {
  assert.deepEqual(CardChromeLayer.resolveLowZoomHybridMode({ enabled: false, zoom: 0.25, interactive: false }), { mode: 'normal', barHeight: 32 });
  assert.deepEqual(CardChromeLayer.resolveLowZoomHybridMode({ enabled: true, zoom: 0.64, interactive: false }), { mode: 'normal', barHeight: 32 });
  assert.deepEqual(CardChromeLayer.resolveLowZoomHybridMode({ enabled: true, zoom: 0.4, interactive: false }), { mode: 'rail', barHeight: 6 });
  assert.deepEqual(CardChromeLayer.resolveLowZoomHybridMode({ enabled: true, zoom: 0.4, interactive: true }), { mode: 'compact', barHeight: 24 });
  assert.deepEqual(CardChromeLayer.resolveLowZoomHybridMode({ enabled: true, zoom: 0.25, fullscreen: true, interactive: false }), { mode: 'normal', barHeight: 32 });

  const dom = createMiniDom();
  const state = { pan: { x: 0, y: 0 }, zoom: 0.4, activeEntityId: 'c-active' };
  const cTop = dom.makeCard({ id: 'c-top', x: 80, y: 80, w: 560, h: 380, z: 40010, active: false, sem: 'detail', title: '위 카드', withBoardMenu: true });
  const cActive = dom.makeCard({ id: 'c-active', x: 80, y: 488, w: 560, h: 380, z: 40030, active: true, sem: 'detail', title: '활성 카드' });
  const cOutline = dom.makeCard({ id: 'c-outline', x: 676, y: 80, w: 440, h: 380, z: 40012, active: false, sem: 'outline', title: '개요 카드', withBoardMenu: true });
  const cMarker = dom.makeCard({ id: 'c-marker', x: 676, y: 488, w: 320, h: 380, z: 40014, active: false, sem: 'marker', title: '표식 카드' });

  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    initialEnabled: true,
    initialLowZoomGripHybrid: true,
  });
  const overlaysCtrl = ChromeOverlays.createCardChromeOverlaysController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
    },
    initialEnabled: true,
  });
  overlaysCtrl.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(overlaysCtrl);
  layerCtrl.syncNow();

  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), '1', 'root attr set when ON');
  assert.ok(dom.activeHybridListenerBalance() > 0, 'hybrid hover/focus listeners attached when ON');

  // At 40%: resting cards -> rail (6px, resizable=0); active card -> compact (24px); outline card -> rail (N-6); resting marker -> hidden (N-1).
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-chrome-low-zoom'), 'rail');
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-resizable'), '0');
  assert.equal(layerCtrl.getItemForCard('c-active').getAttribute('data-chrome-low-zoom'), 'compact');
  assert.equal(layerCtrl.getItemForCard('c-active').getAttribute('data-resizable'), '1');
  assert.equal(layerCtrl.getItemForCard('c-outline').getAttribute('data-chrome-low-zoom'), 'rail');
  assert.equal(layerCtrl.getItemForCard('c-outline').getAttribute('data-resizable'), '0');
  assert.equal(layerCtrl.getItemForCard('c-marker'), null, 'resting marker stays excluded (N-1)');

  // Quickbar anchors above the 24px compact bar: cardTop = 488 * 0.4 = 195.2; 195.2 - 24 - 8 - 36 = 127.2 -> round 127px
  assert.equal(overlaysCtrl.quickbar.hidden, false);
  assert.equal(overlaysCtrl.quickbar.style.top, '127px', 'Quickbar uses 24px compact bar height at 40%');

  // Hovering c-top promotes it from rail -> compact; hovering c-marker reveals it as compact
  cTop.card.dispatch('mouseover', { target: cTop.card });
  dom.flushRaf();
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-chrome-low-zoom'), 'compact');

  cTop.card.dispatch('mouseout', { target: cTop.card, relatedTarget: cMarker.card });
  cMarker.card.dispatch('mouseover', { target: cMarker.card });
  dom.flushRaf();
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-chrome-low-zoom'), 'rail');
  assert.equal(layerCtrl.getItemForCard('c-marker')?.getAttribute('data-chrome-low-zoom'), 'compact');

  // Clicking the close button on c-active's 24px compact bar forwards to the card's legacy close dot
  const closeBtn = layerCtrl.getItemForCard('c-active').querySelector('.egd-card-chrome-btn-close');
  assert.ok(closeBtn);
  closeBtn.click();
  assert.equal(cActive.closeDot._clickCount, 1, 'compact bar close button clicks source card close dot');

  // Zooming back to 64% restores normal (32px) mode on all detail cards
  state.zoom = 0.64;
  layerCtrl.syncNow();
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('c-active').getAttribute('data-chrome-low-zoom'), 'normal');

  // Turning flag OFF disconnects hybrid listeners, clears attrs, removes outline entry, and restores N4FIX relocated board menu
  const outlineTitlebar = cOutline.card.querySelector('.egd-desk-window-titlebar');
  layerCtrl.setLowZoomGripHybrid(false);
  dom.flushRaf();
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), null);
  assert.equal(dom.activeHybridListenerBalance(), 0, 'hybrid listeners detached when flag turns OFF');
  assert.equal(layerCtrl.getItemForCard('c-outline'), null, 'outline card removed when flag turns OFF');
  assert.ok(outlineTitlebar.querySelector('.egd-desk-window-board-menu'), 'N4FIX restored board menu to outline card titlebar');
  assert.equal(layerCtrl.getItemForCard('c-top').getAttribute('data-chrome-low-zoom'), null);

  overlaysCtrl.destroy();
  layerCtrl.destroy();
  assert.equal(dom.activeHybridListenerBalance(), 0, 'zero leaked listeners after destroy');
});

test('5. Headless Gecko proof: flag ON gives 6px resting strip (0px overlap) + 24px active/hover bar with clickable 20x20 buttons & 0x0 NW/NE; flag OFF matches b94b1ab1', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'n3opt-d-hybrid-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const moduleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
  const modDataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(moduleSrc)}`;

  const res = await gecko.eval(`
    (async () => {
    const mod = await import(${JSON.stringify(modDataUrl)});
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual');
    root.setAttribute('data-egd-theme', 'light');
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed;inset:0;width:1280px;height:720px;overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    let closeClicks = 0;
    let maxClicks = 0;
    const mkCard = ({ id, x, y, w, h, z, active = false, sem = 'detail', title }) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-browser-card' + (active ? ' egd-entity-active' : '');
      card.dataset.deskWindowKind = 'browser';
      card.dataset.egdSemanticLevel = sem;
      card.style.cssText = 'position:absolute;box-sizing:border-box;background:#fff;border:1px solid #ccc;'
        + 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;z-index:' + z + ';';
      const head = document.createElement('div');
      head.className = 'egd-card-header';
      const tb = document.createElement('div');
      tb.className = 'egd-desk-window-titlebar';
      const idBox = document.createElement('div');
      idBox.className = 'egd-desk-window-identity';
      const t = document.createElement('div');
      t.className = 'egd-card-page-title';
      t.textContent = title;
      idBox.appendChild(t);
      const bm = document.createElement('button');
      bm.type = 'button';
      bm.className = 'egd-desk-window-board-menu';
      bm.textContent = '소속 없음';
      const maxDot = document.createElement('button');
      maxDot.type = 'button';
      maxDot.className = 'egd-card-dot egd-card-dot-max';
      maxDot.setAttribute('aria-label', '집중 보기');
      maxDot.addEventListener('click', () => { maxClicks += 1; });
      const closeDot = document.createElement('button');
      closeDot.type = 'button';
      closeDot.className = 'egd-card-dot egd-card-dot-close';
      closeDot.setAttribute('aria-label', '카드 닫기');
      closeDot.addEventListener('click', () => { closeClicks += 1; });
      tb.append(idBox, bm, maxDot, closeDot);
      head.appendChild(tb);
      const hit = document.createElement('div');
      hit.className = 'egd-card-resize-hit';
      card.append(head, hit);
      layer.appendChild(card);
      return card;
    };

    // Exact 24px world gap (y=80, h=380 -> bottom=460; next y=484 -> gap=24px)
    const cTop1 = mkCard({ id: 'top1', x: 80, y: 80, w: 560, h: 380, z: 40010, title: '위1' });
    const cBot1 = mkCard({ id: 'bot1', x: 80, y: 484, w: 560, h: 380, z: 40030, active: true, title: '아래1(활성)' });
    const cTop2 = mkCard({ id: 'top2', x: 680, y: 80, w: 440, h: 380, z: 40012, title: '위2' });
    const cBot2 = mkCard({ id: 'bot2', x: 680, y: 484, w: 440, h: 380, z: 40022, title: '아래2(비활성)' });

    const state = { pan: { x: 80, y: 80 }, zoom: 0.4, activeEntityId: 'bot1' };
    const setCamera = (zoom) => {
      state.zoom = zoom;
      layer.style.transform = 'translate(' + state.pan.x + 'px,' + state.pan.y + 'px) scale(' + zoom + ')';
    };
    const overlapArea = (a, b) => {
      const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Math.round(w * h * 100) / 100;
    };

    const ctrl = mod.createCardChromeLayerController({
      window,
      document,
      viewport,
      layer,
      state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
      initialEnabled: true,
      initialLowZoomGripHybrid: true,
    });

    // 1) Flag ON @ 40%
    setCamera(0.4);
    ctrl.syncNow();
    const top2Rect40 = cTop2.getBoundingClientRect();
    const bot2Bar40 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Item40 = ctrl.getItemForCard('bot1');
    const bot1Bar40 = bot1Item40.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Close40 = bot1Item40.querySelector('.egd-card-chrome-btn-close').getBoundingClientRect();
    const bot1Max40 = bot1Item40.querySelector('.egd-card-chrome-btn-max').getBoundingClientRect();
    const bot1Nw40 = bot1Item40.querySelector('.egd-card-chrome-resize-nw').getBoundingClientRect();
    const bot1Ne40 = bot1Item40.querySelector('.egd-card-chrome-resize-ne').getBoundingClientRect();
    const bot1BoardMenuCs = getComputedStyle(bot1Item40.querySelector('.egd-desk-window-board-menu')).display;

    // Click 20x20 close & focus buttons on active 24px bar
    bot1Item40.querySelector('.egd-card-chrome-btn-close').click();
    bot1Item40.querySelector('.egd-card-chrome-btn-max').click();

    // Hover bot2 -> expands to 24px bar with clickable 20x20 close button
    cBot2.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    ctrl.syncNow();
    const bot2HoverBar40 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot2HoverClose40 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-btn-close').getBoundingClientRect();
    ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-btn-close').click();
    cBot2.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    ctrl.syncNow();

    // 2) Flag ON @ 25% outline (N-6)
    setCamera(0.25);
    cTop1.dataset.egdSemanticLevel = 'outline';
    cBot1.dataset.egdSemanticLevel = 'outline';
    cTop2.dataset.egdSemanticLevel = 'outline';
    cBot2.dataset.egdSemanticLevel = 'outline';
    ctrl.syncNow();
    const top2Rect25 = cTop2.getBoundingClientRect();
    const bot2Bar25 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Bar25 = ctrl.getItemForCard('bot1').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Close25 = ctrl.getItemForCard('bot1').querySelector('.egd-card-chrome-btn-close').getBoundingClientRect();

    // 3) Flag ON @ 64% detail -> restores 32px + 22x22 buttons + 0x0 NW/NE
    cTop1.dataset.egdSemanticLevel = 'detail';
    cBot1.dataset.egdSemanticLevel = 'detail';
    cTop2.dataset.egdSemanticLevel = 'detail';
    cBot2.dataset.egdSemanticLevel = 'detail';
    setCamera(0.64);
    ctrl.syncNow();
    const bot2Bar64 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Bar64 = ctrl.getItemForCard('bot1').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const bot1Close64 = ctrl.getItemForCard('bot1').querySelector('.egd-card-chrome-btn-close').getBoundingClientRect();
    const bot1Nw64 = ctrl.getItemForCard('bot1').querySelector('.egd-card-chrome-resize-nw').getBoundingClientRect();

    // 4) Flag OFF @ 40% & 25% outline -> identical to b94b1ab1
    ctrl.setLowZoomGripHybrid(false);
    setCamera(0.4);
    ctrl.syncNow();
    const offBot2Bar40 = ctrl.getItemForCard('bot2').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const offOverlap40 = overlapArea(offBot2Bar40, cTop2.getBoundingClientRect());
    const offRootAttr = root.getAttribute('data-egd-n3opt-d');
    const offLowZoomAttr = ctrl.getItemForCard('bot2').getAttribute('data-chrome-low-zoom');
    cBot2.dataset.egdSemanticLevel = 'outline';
    setCamera(0.25);
    ctrl.syncNow();
    const offOutlineItem25 = Boolean(ctrl.getItemForCard('bot2'));

    ctrl.destroy();
    return {
      on40: {
        restBarH: Math.round(bot2Bar40.height * 10) / 10,
        restOverlap: overlapArea(bot2Bar40, top2Rect40),
        activeBarH: Math.round(bot1Bar40.height * 10) / 10,
        activeClose: [Math.round(bot1Close40.width), Math.round(bot1Close40.height)],
        activeMax: [Math.round(bot1Max40.width), Math.round(bot1Max40.height)],
        nwOverlap: overlapArea(bot1Nw40, bot1Bar40),
        neOverlap: overlapArea(bot1Ne40, bot1Bar40),
        boardMenuDisplay: bot1BoardMenuCs,
        hoverBarH: Math.round(bot2HoverBar40.height * 10) / 10,
        hoverClose: [Math.round(bot2HoverClose40.width), Math.round(bot2HoverClose40.height)],
        closeClicks,
        maxClicks,
      },
      on25Outline: {
        restBarH: Math.round(bot2Bar25.height * 10) / 10,
        restOverlap: overlapArea(bot2Bar25, top2Rect25),
        activeBarH: Math.round(bot1Bar25.height * 10) / 10,
        activeClose: [Math.round(bot1Close25.width), Math.round(bot1Close25.height)],
      },
      on64: {
        barH: Math.round(bot2Bar64.height * 10) / 10,
        close: [Math.round(bot1Close64.width), Math.round(bot1Close64.height)],
        nwOverlap: overlapArea(bot1Nw64, bot1Bar64),
      },
      off: {
        barH40: Math.round(offBot2Bar40.height * 10) / 10,
        overlap40: offOverlap40,
        rootAttr: offRootAttr,
        lowZoomAttr: offLowZoomAttr,
        outlineItem25: offOutlineItem25,
      },
    };
    })()
  `);

  // Assert Flag ON @ 40%
  assert.equal(res.on40.restBarH, 6, 'resting bar at 40% is 6px strip');
  assert.equal(res.on40.restOverlap, 0, 'resting 6px strip has 0px² overlap with upper neighbor at 40%');
  assert.equal(res.on40.activeBarH, 24, 'active bar at 40% is 24px compact');
  assert.deepEqual(res.on40.activeClose, [20, 20], 'active compact close button is 20x20');
  assert.deepEqual(res.on40.activeMax, [20, 20], 'active compact focus button is 20x20');
  assert.equal(res.on40.nwOverlap, 0, 'NW resize handle has 0px overlap with 24px bar');
  assert.equal(res.on40.neOverlap, 0, 'NE resize handle has 0px overlap with 24px bar');
  assert.equal(res.on40.boardMenuDisplay, 'none', 'N4FIX relocated board menu stays hidden in 24px compact bar');
  assert.equal(res.on40.hoverBarH, 24, 'hovered card expands from 6px strip to 24px compact bar');
  assert.deepEqual(res.on40.hoverClose, [20, 20], 'hovered compact bar close button is 20x20');
  assert.equal(res.on40.closeClicks, 2, 'active + hovered compact close buttons both dispatch to card close dot');
  assert.equal(res.on40.maxClicks, 1, 'active compact focus button dispatches to card focus dot');

  // Assert Flag ON @ 25% outline
  assert.equal(res.on25Outline.restBarH, 6, '25% outline resting card keeps 6px strip');
  assert.equal(res.on25Outline.restOverlap, 0, '25% outline resting 6px strip has 0px² overlap with upper neighbor');
  assert.equal(res.on25Outline.activeBarH, 24, '25% outline active card has 24px compact bar (N-6 solved)');
  assert.deepEqual(res.on25Outline.activeClose, [20, 20], '25% outline active close button is 20x20');

  // Assert Flag ON @ 64%
  assert.equal(res.on64.barH, 32, 'at 64% bar returns to 32px');
  assert.deepEqual(res.on64.close, [22, 22], 'at 64% buttons return to 22x22');

  // Assert Flag OFF === b94b1ab1
  assert.equal(res.off.barH40, 32, 'flag OFF keeps 32px bar at 40%');
  assert.ok(res.off.overlap40 > 0, 'flag OFF reproduces baseline 32px overlap at 40%');
  assert.equal(res.off.rootAttr, null, 'flag OFF removes data-egd-n3opt-d');
  assert.equal(res.off.lowZoomAttr, null, 'flag OFF removes data-chrome-low-zoom');
  assert.equal(res.off.outlineItem25, false, 'flag OFF keeps 25% outline excluded (b94b1ab1)');
});

test('6. SAMEFRAME syncCameraNow fast-camera path applies Option D (6px rail / 24px compact / 32px normal + partner chromeBarHeights) in the same frame with zero layout reads', () => {
  const dom = createMiniDom();
  let gbcrCalls = 0;
  class StubMO {
    observe() {}
    disconnect() {}
  }
  dom.win.MutationObserver = StubMO;
  dom.win.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1', zIndex: '40010' });

  const state = { pan: { x: 40, y: 60 }, zoom: 0.64, activeEntityId: 'sf-active' };
  const cRest = dom.makeCard({ id: 'sf-rest', x: 80, y: 80, w: 560, h: 380, z: 40010, active: false, sem: 'detail', title: '비활성' });
  const cActive = dom.makeCard({ id: 'sf-active', x: 80, y: 488, w: 560, h: 380, z: 40030, active: true, sem: 'detail', title: '활성' });

  const attachCardGbcr = (card, wx, wy, ww, wh) => {
    card.getBoundingClientRect = () => {
      gbcrCalls += 1;
      const left = state.pan.x + wx * state.zoom;
      const top = state.pan.y + wy * state.zoom;
      const width = ww * state.zoom;
      const height = wh * state.zoom;
      return { left, top, width, height, right: left + width, bottom: top + height };
    };
  };
  attachCardGbcr(cRest.card, 80, 80, 560, 380);
  attachCardGbcr(cActive.card, 80, 488, 560, 380);
  const origVpGbcr = dom.viewport.getBoundingClientRect;
  dom.viewport.getBoundingClientRect = () => {
    gbcrCalls += 1;
    return origVpGbcr();
  };

  const setCamera = (panX, panY, zoom) => {
    state.pan.x = panX;
    state.pan.y = panY;
    state.zoom = zoom;
    dom.layer.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  };
  setCamera(40, 60, 0.64);

  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    getCamera: () => ({ pan: { x: state.pan.x, y: state.pan.y }, zoom: state.zoom }),
    initialEnabled: true,
    initialLowZoomGripHybrid: true,
  });
  const overlaysCtrl = ChromeOverlays.createCardChromeOverlaysController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: state.pan.x, y: state.pan.y }, zoom: state.zoom }),
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
    },
    initialEnabled: true,
  });

  let lastShared = null;
  const wrappedPartner = {
    readWithContext(shared) {
      lastShared = shared;
      return overlaysCtrl.readWithContext(shared);
    },
    writeWithContext(snap) {
      return overlaysCtrl.writeWithContext(snap);
    },
  };
  overlaysCtrl.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(wrappedPartner);

  // Warm cache at 64%
  layerCtrl.syncNow();
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('sf-active').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(lastShared.chromeBarHeights.get('sf-rest'), 32);
  assert.equal(lastShared.chromeBarHeights.get('sf-active'), 32);

  // Cross 40% via SAMEFRAME syncCameraNow() -> immediate same-frame 6px rail / 24px compact with 0 gBCR reads
  gbcrCalls = 0;
  setCamera(52, 72, 0.4);
  layerCtrl.syncCameraNow();
  assert.equal(gbcrCalls, 0, 'fastCamera syncCameraNow across 40% performs 0 getBoundingClientRect reads');
  assert.equal(lastShared.fastCamera, true, 'partner receives fastCamera=true');
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-chrome-low-zoom'), 'rail');
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-resizable'), '0');
  assert.equal(layerCtrl.getItemForCard('sf-active').getAttribute('data-chrome-low-zoom'), 'compact');
  assert.equal(layerCtrl.getItemForCard('sf-active').getAttribute('data-resizable'), '1');
  assert.equal(lastShared.chromeBarHeights.get('sf-rest'), 6, 'fastCamera shares 6px resting bar height');
  assert.equal(lastShared.chromeBarHeights.get('sf-active'), 24, 'fastCamera shares 24px active compact bar height');
  // Quickbar top at 40% with 24px compact bar: cardTop = 72 + 488 * 0.4 = 267.2 -> 267.2 - 24 - 8 - 36 = 199.2 -> 199px
  assert.equal(overlaysCtrl.quickbar.style.top, '199px', 'fastCamera updates Quickbar anchor for 24px compact height in the same frame');

  // Cross back to 64% via syncCameraNow() -> immediate same-frame 32px normal with 0 gBCR reads
  gbcrCalls = 0;
  setCamera(40, 60, 0.64);
  layerCtrl.syncCameraNow();
  assert.equal(gbcrCalls, 0, 'fastCamera syncCameraNow back to 64% performs 0 getBoundingClientRect reads');
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-resizable'), '1');
  assert.equal(layerCtrl.getItemForCard('sf-active').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(lastShared.chromeBarHeights.get('sf-rest'), 32);
  assert.equal(lastShared.chromeBarHeights.get('sf-active'), 32);

  // Flag OFF: syncCameraNow at 40% matches b94b1ab1 (no attr, resizable=1, chromeBarHeights=null)
  layerCtrl.setLowZoomGripHybrid(false);
  layerCtrl.syncNow();
  gbcrCalls = 0;
  setCamera(52, 72, 0.4);
  layerCtrl.syncCameraNow();
  assert.equal(gbcrCalls, 0, 'flag OFF fastCamera syncCameraNow performs 0 getBoundingClientRect reads');
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-chrome-low-zoom'), null);
  assert.equal(layerCtrl.getItemForCard('sf-rest').getAttribute('data-resizable'), '1');
  assert.equal(lastShared.chromeBarHeights, null, 'flag OFF passes null chromeBarHeights on fastCamera path');

  overlaysCtrl.destroy();
  layerCtrl.destroy();
});

test('7. Lane GRIP50 (임시 이름): EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD defaults unchanged to 0.405 and switches threshold cleanly (e.g. 0.505)', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD, 0.405, 'default threshold constant unchanged at 0.405');
  assert.equal(CardChromeLayer.CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_FLAG, 'EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD');
  assert.equal(CardChromeLayer.CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_CAPABILITY, 'lowZoomGripHybridThreshold');
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD'),
    'registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  // Bridge parser + conditional spread
  const parserDecl = bridgeSrc.match(/^const parseLowZoomGripHybridThreshold = .+$/m)?.[0];
  assert.ok(parserDecl, 'bridge defines parseLowZoomGripHybridThreshold');
  const spreadLine = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD') && l.includes('lowZoomGripHybridThreshold:'));
  assert.ok(spreadLine, 'bridge exposes lowZoomGripHybridThreshold conditional spread');
  const evalThresholdCap = (env) => new Function('process', `${parserDecl}\nreturn { ${spreadLine.replace(/,$/, '')} };`)({ env });

  assert.deepEqual(evalThresholdCap({}), {}, 'unset omits lowZoomGripHybridThreshold (default 0.405 unchanged)');
  for (const invalid of ['', ' ', 'off', 'on', '0', '0.0', '0.04', '1', '1.0', '1.5', '-0.5', '0.505px', 'NaN', 'Infinity', '0x1']) {
    assert.deepEqual(evalThresholdCap({ EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD: invalid }), {}, `invalid "${invalid}" omits capability`);
    assert.equal(CardChromeLayer.parseLowZoomHybridThresholdFlag(invalid), null, `module parser rejects "${invalid}"`);
  }
  for (const [raw, expected] of [['0.405', 0.405], ['0.505', 0.505], [' 0.505 ', 0.505], ['.505', 0.505], ['0.5', 0.5], ['0.605', 0.605], ['0.05', 0.05], ['0.99', 0.99]]) {
    assert.deepEqual(evalThresholdCap({ EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD: raw }), { lowZoomGripHybridThreshold: expected }, `bridge accepts "${raw}"`);
    assert.equal(CardChromeLayer.parseLowZoomHybridThresholdFlag(raw), expected, `module parser accepts "${raw}"`);
  }

  // Capability reader defaults to 0.405 on null/unset/invalid, uses valid numeric override
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap(null), 0.405);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: {} }), 0.405);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: { lowZoomGripHybridThreshold: 0 } }), 0.405);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: { lowZoomGripHybridThreshold: 1.2 } }), 0.405);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: { lowZoomGripHybridThreshold: 'bad' } }), 0.405);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: { lowZoomGripHybridThreshold: 0.505 } }), 0.505);
  assert.equal(CardChromeLayer.getLowZoomGripHybridThresholdCap({ capabilities: { lowZoomGripHybridThreshold: '0.505' } }), 0.505);

  // Surface wiring
  assert.match(surfaceJs, /lowZoomGripHybridThresholdCap/, 'surface wires lowZoomGripHybridThreshold capability');
  assert.match(surfaceJs, /setLowZoomGripHybridThreshold/, 'surface updates chrome layer threshold dynamically');
  assert.match(surfaceJs, /initialLowZoomGripHybridThreshold/, 'surface passes initial threshold into chrome layer controller');

  // Pure mode resolution across zoom 0.405 / 0.45 / 0.5 / 0.505 / 0.55 x threshold 0.405 / 0.505
  for (const [zoom, threshold, interactive, expected] of [
    [0.405, 0.405, false, { mode: 'rail', barHeight: 6 }],
    [0.405, 0.405, true, { mode: 'compact', barHeight: 24 }],
    [0.45, 0.405, false, { mode: 'normal', barHeight: 32 }],
    [0.45, 0.405, true, { mode: 'normal', barHeight: 32 }],
    [0.5, 0.405, false, { mode: 'normal', barHeight: 32 }],
    [0.55, 0.405, false, { mode: 'normal', barHeight: 32 }],
    [0.45, 0.505, false, { mode: 'rail', barHeight: 6 }],
    [0.45, 0.505, true, { mode: 'compact', barHeight: 24 }],
    [0.5, 0.505, false, { mode: 'rail', barHeight: 6 }],
    [0.5, 0.505, true, { mode: 'compact', barHeight: 24 }],
    [0.505, 0.505, false, { mode: 'rail', barHeight: 6 }],
    [0.55, 0.505, false, { mode: 'normal', barHeight: 32 }],
    [0.55, 0.505, true, { mode: 'normal', barHeight: 32 }],
  ]) {
    assert.deepEqual(
      CardChromeLayer.resolveLowZoomHybridMode({ enabled: true, zoom, interactive, threshold }),
      expected,
      `zoom=${zoom}, threshold=${threshold}, interactive=${interactive}`,
    );
  }
});

test('8. Lane GRIP50: controller threshold matrix (0.45/0.5/0.55 x 0.405/0.505), dynamic switching, and R4-L8 bar min-width alignment in layer & overlays', () => {
  // Pure R4-L8 bar min-width helper
  assert.equal(CardChromeLayer.resolveChromeBarMinWidth({ hybridMode: null, barHeight: 32 }), 32);
  assert.equal(CardChromeLayer.resolveChromeBarMinWidth({ hybridMode: 'normal', barHeight: 32 }), 32);
  assert.equal(CardChromeLayer.resolveChromeBarMinWidth({ hybridMode: 'compact', barHeight: 24 }), 104);
  assert.equal(CardChromeLayer.resolveChromeBarMinWidth({ hybridMode: 'rail', barHeight: 6 }), 28);

  const dom = createMiniDom();
  const state = { pan: { x: 0, y: 0 }, zoom: 0.45, activeEntityId: 'c-narrow-front' };
  // Narrow active front card: world 180px * 0.45 = 81px screen width (< 104px compact min-width)
  // Back card sits to the right, behind the overhanging x=[81..104] region of the front compact bar.
  dom.makeCard({ id: 'c-back', x: 200, y: 120, w: 400, h: 360, z: 40010, active: false, sem: 'detail', title: '뒤 카드', withBoardMenu: true });
  const cBack = dom.doc.getElementById('c-back');
  cBack.classList.add('egd-entity-selected');
  dom.makeCard({ id: 'c-narrow-front', x: 100, y: 180, w: 180, h: 360, z: 40030, active: true, sem: 'detail', title: '좁은 앞 카드', withBoardMenu: true });
  // Higher card overlapping ONLY the overhanging right tip (x=130..149) of c-narrow-front's compact bar (left=45, width=81..104 -> right=149)
  dom.makeCard({ id: 'c-top-over-tip', x: 290, y: 120, w: 200, h: 360, z: 40040, active: false, sem: 'detail', title: '최상단 카드' });

  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    initialEnabled: true,
    initialLowZoomGripHybrid: true,
    // initialLowZoomGripHybridThreshold omitted -> defaults to 0.405
  });
  const overlaysCtrl = ChromeOverlays.createCardChromeOverlaysController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
    },
    initialEnabled: true,
  });
  let lastShared = null;
  const wrappedPartner = {
    readWithContext(shared) {
      lastShared = shared;
      return overlaysCtrl.readWithContext(shared);
    },
    writeWithContext(snap) {
      return overlaysCtrl.writeWithContext(snap);
    },
  };
  overlaysCtrl.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(wrappedPartner);

  // Default threshold 0.405 at zoom 0.45 -> normal (32px, barMinWidth=32)
  assert.equal(layerCtrl.getLowZoomGripHybridThreshold(), 0.405);
  layerCtrl.syncNow();
  assert.equal(layerCtrl.getItemForCard('c-back').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('c-narrow-front').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('c-top-over-tip').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(lastShared.chromeBarHeights.get('c-narrow-front'), 32);
  assert.equal(lastShared.chromeBarMinWidths.get('c-narrow-front'), 32);
  // At 0.45 with threshold 0.405: c-narrow-front screenLeft=45, screenWidth=81, normal barW=max(81,32)=81 -> right=126.
  // c-top-over-tip left = 290*0.45 = 130.5 -> does not overlap normal bar [45..126], only outset (+16 -> 142) touches it.
  // Back card ring at left=200*0.45=90, top=120*0.45=54: front bar at y=[81-32..81]=[49..81], x=[45..126] overlaps back ring [90..126].
  const ringClipDefault45 = overlaysCtrl.getRingForCard('c-back').style.clipPath;
  assert.ok(ringClipDefault45.includes('polygon(evenodd,'), 'back ring occluded by front card at 0.45/0.405');

  // Switch threshold to 0.505 dynamically -> at zoom 0.45, resting cards become rail (6px, minW=28), active front becomes compact (24px, minW=104)
  assert.equal(layerCtrl.setLowZoomGripHybridThreshold(0.505), 0.505);
  dom.flushRaf();
  assert.equal(layerCtrl.getItemForCard('c-back').getAttribute('data-chrome-low-zoom'), 'compact', 'selected card is compact at 0.45/0.505');
  assert.equal(layerCtrl.getItemForCard('c-top-over-tip').getAttribute('data-chrome-low-zoom'), 'rail', 'resting card is rail at 0.45/0.505');
  assert.equal(layerCtrl.getItemForCard('c-narrow-front').getAttribute('data-chrome-low-zoom'), 'compact', 'active card is compact at 0.45/0.505');
  assert.equal(lastShared.chromeBarHeights.get('c-narrow-front'), 24);
  assert.equal(lastShared.chromeBarMinWidths.get('c-narrow-front'), 104, 'R4-L8: compact bar shares 104px min width');
  assert.equal(lastShared.chromeBarHeights.get('c-top-over-tip'), 6);
  assert.equal(lastShared.chromeBarMinWidths.get('c-top-over-tip'), 28, 'R4-L8: rail bar shares 28px min width');

  // R4-L8 proof in Overlays: front compact bar overhangs from x=45 to x=45+104=149 (card right is 126).
  // Back card starts at x=90: [36..40.5] is the exposed gap between c-narrow-front body (x=126 -> 36px) and c-top-over-tip (x=130.5 -> 40.5px),
  // which MUST be clipped at y=[3..27] (compact bar height 24px above y=81 -> local y=27..3) by the 104px compact bar overhang!
  const ringClip505At45 = overlaysCtrl.getRingForCard('c-back').style.clipPath;
  assert.ok(ringClip505At45.includes('36px 3px, 40.5px 3px, 40.5px 27px, 36px 27px'), `R4-L8: back ring hole covers compact bar overhang gap [36..40.5] (got ${ringClip505At45})`);

  // Hide c-top-over-tip temporarily so the full 104px overhang of c-narrow-front is directly observable on c-back's ring:
  // right edge = 45 + 104 = 149 -> 59px from c-back left (90).
  const cTopOverTip = dom.doc.getElementById('c-top-over-tip');
  cTopOverTip.hidden = true;
  layerCtrl.syncNow();
  const ringClipFullOverhang = overlaysCtrl.getRingForCard('c-back').style.clipPath;
  assert.ok(ringClipFullOverhang.includes('36px 3px, 59px 3px, 59px 27px, 36px 27px'), `R4-L8: back ring hole reaches full 104px compact bar overhang 59px (got ${ringClipFullOverhang})`);
  cTopOverTip.hidden = false;
  layerCtrl.syncNow();

  // R4-L8 proof in Layer: c-top-over-tip (left=130.5) overlaps c-narrow-front's compact bar overhang [130.5..149] (local x=[85.5..104]).
  // computeChromeOcclusion with barMinWidth=104 clips that overhang cleanly!
  const frontItemClip505 = layerCtrl.getItemForCard('c-narrow-front').style.clipPath;
  assert.equal(layerCtrl.getItemForCard('c-narrow-front').getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.ok(frontItemClip505.includes('120px'), `R4-L8: front compact chrome occlusion region reaches 104+16=120px (got ${frontItemClip505})`);

  // Invalid dynamic threshold resets safely to default 0.405
  assert.equal(layerCtrl.setLowZoomGripHybridThreshold('invalid'), 0.405);
  assert.equal(layerCtrl.getLowZoomGripHybridThreshold(), 0.405);
  assert.equal(layerCtrl.setLowZoomGripHybridThreshold(0.505), 0.505);

  // At zoom 0.50 with threshold 0.505 -> still low-zoom (rail / compact, 104px min-width)
  state.zoom = 0.5;
  layerCtrl.syncNow();
  assert.equal(layerCtrl.getItemForCard('c-top-over-tip').getAttribute('data-chrome-low-zoom'), 'rail');
  assert.equal(layerCtrl.getItemForCard('c-narrow-front').getAttribute('data-chrome-low-zoom'), 'compact');
  assert.equal(lastShared.chromeBarMinWidths.get('c-narrow-front'), 104);

  // At zoom 0.55 with threshold 0.505 -> crosses above threshold back to normal (32px, barMinWidth=32)
  state.zoom = 0.55;
  layerCtrl.syncNow();
  assert.equal(layerCtrl.getItemForCard('c-top-over-tip').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(layerCtrl.getItemForCard('c-narrow-front').getAttribute('data-chrome-low-zoom'), 'normal');
  assert.equal(lastShared.chromeBarHeights.get('c-narrow-front'), 32);
  assert.equal(lastShared.chromeBarMinWidths.get('c-narrow-front'), 32);

  // Turning hybrid OFF clears chromeBarMinWidths to null (b94b1ab1 identity) even when threshold was 0.505
  state.zoom = 0.45;
  layerCtrl.setLowZoomGripHybrid(false);
  dom.flushRaf();
  assert.equal(lastShared.chromeBarHeights, null);
  assert.equal(lastShared.chromeBarMinWidths, null);
  assert.equal(layerCtrl.getItemForCard('c-top-over-tip').getAttribute('data-chrome-low-zoom'), null);

  overlaysCtrl.destroy();
  layerCtrl.destroy();
});
