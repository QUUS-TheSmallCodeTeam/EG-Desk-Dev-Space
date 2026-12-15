// 임시 이름 (Lane N6CORNER, EGDESK_CHROME_CORNER_HANDLE_OUTSET / chromeCornerHandleOutset / data-egd-chrome-corner-outset, default off):
// Verifies standalone N-6 corner handle outward shift (NW/NE top: -44px; left/right: -12px) separated from EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID,
// guaranteeing: (1) both flags OFF === aa4f71a5, (2) N3OPT-D ON unchanged, (3) corner flag ON alone removes 2x2px bar-corner overlap across 25/40/100%,
// and (4) both flags ON preserve N3OPT-D's 24px compact-bar top: -36px offset via specificity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom() {
  const byId = new Map();
  let listenerAttachCount = 0;
  let listenerDetachCount = 0;

  function matchesSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node) return false;
    if (s.startsWith(':scope > ')) return matchesSimple(node, s.slice(9));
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
      this.listeners = new Map();
      this._id = '';
      this._classes = new Set();
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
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
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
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
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      if (!this.listeners.get(type).has(fn)) {
        this.listeners.get(type).add(fn);
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) listenerAttachCount += 1;
      }
    }
    removeEventListener(type, fn) {
      if (this.listeners.get(type)?.delete(fn)) {
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) listenerDetachCount += 1;
      }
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
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const makeCard = ({ id, x = 80, y = 80, w = 520, h = 360, sem = 'detail', title = '카드' }) => {
    const card = new MiniElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-desk-window egd-settings-card';
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${w}px`;
    card.style.height = `${h}px`;
    card.style.zIndex = '40010';
    card.setAttribute('data-desk-window-kind', 'settings');
    card.setAttribute('data-egd-semantic-level', sem);
    const header = new MiniElement('div');
    header.className = 'egd-card-header';
    const tb = new MiniElement('div');
    tb.className = 'egd-desk-window-titlebar';
    const titleEl = new MiniElement('div');
    titleEl.className = 'egd-card-page-title';
    titleEl.textContent = title;
    const closeDot = new MiniElement('button');
    closeDot.className = 'egd-card-dot egd-card-dot-close';
    tb.appendChild(titleEl);
    tb.appendChild(closeDot);
    header.appendChild(tb);
    card.appendChild(header);
    const hit = new MiniElement('div');
    hit.className = 'egd-card-resize-hit';
    card.appendChild(hit);
    layer.appendChild(card);
    return card;
  };

  return {
    doc,
    win,
    root,
    viewport,
    layer,
    makeCard,
    totalHybridListenerAttaches: () => listenerAttachCount,
    activeHybridListenerBalance: () => listenerAttachCount - listenerDetachCount,
  };
}

test('1. Flag registration (default OFF): EGDESK_CHROME_CORNER_HANDLE_OUTSET strictly gated on === "on" and wired in surface', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_CORNER_HANDLE_OUTSET_FLAG, 'EGDESK_CHROME_CORNER_HANDLE_OUTSET');
  assert.equal(CardChromeLayer.CARD_CHROME_CORNER_HANDLE_OUTSET_CAPABILITY, 'chromeCornerHandleOutset');
  assert.equal(CardChromeLayer.CARD_CHROME_CORNER_HANDLE_OUTSET_ROOT_ATTR, 'data-egd-chrome-corner-outset');
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CHROME_CORNER_HANDLE_OUTSET'),
    'registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  const spreadLine = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_CHROME_CORNER_HANDLE_OUTSET') && l.includes('{ chromeCornerHandleOutset: true }'));
  assert.ok(spreadLine, 'bridge exposes chromeCornerHandleOutset conditional spread');
  const evalCap = (env) => new Function('process', `return { ${spreadLine.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(evalCap({}), {}, 'unset omits chromeCornerHandleOutset (default OFF)');
  for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_CHROME_CORNER_HANDLE_OUTSET: offVal }), {}, `${offVal} omits chromeCornerHandleOutset`);
  }
  assert.deepEqual(evalCap({ EGDESK_CHROME_CORNER_HANDLE_OUTSET: 'on' }), { chromeCornerHandleOutset: true }, '=on enables chromeCornerHandleOutset');

  assert.equal(CardChromeLayer.isChromeCornerHandleOutsetCapEnabled(null), false);
  assert.equal(CardChromeLayer.isChromeCornerHandleOutsetCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isChromeCornerHandleOutsetCapEnabled({ capabilities: { chromeCornerHandleOutset: false } }), false);
  assert.equal(CardChromeLayer.isChromeCornerHandleOutsetCapEnabled({ capabilities: { chromeCornerHandleOutset: 'on' } }), false);
  assert.equal(CardChromeLayer.isChromeCornerHandleOutsetCapEnabled({ capabilities: { chromeCornerHandleOutset: true } }), true);

  assert.match(surfaceJs, /chromeCornerHandleOutsetCapEnabled/, 'surface wires chromeCornerHandleOutset capability');
  assert.match(surfaceJs, /setCornerHandleOutset/, 'surface updates chrome layer controller capability');
  assert.match(surfaceJs, /initialCornerHandleOutset/, 'surface passes initial corner handle outset flag to controller');
});

test('2. CSS block EGD-DESIGN-V9-N6CORNER obeys scope, token-only, no outline:none, EXTRA_STRIP_BLOCK_NAMES, and frozen-range contracts', () => {
  const begin = '/* EGD-DESIGN-V9-N6CORNER-BEGIN */';
  const end = '/* EGD-DESIGN-V9-N6CORNER-END */';
  const lookEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const bi = surfaceCss.indexOf(begin);
  const ei = surfaceCss.indexOf(end);
  const li = surfaceCss.indexOf(lookEnd);
  assert.ok(bi > 0 && ei > bi && li > ei, 'N6CORNER markers exist in order before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(ei + end.length, ei + end.length + 2), '\n\n', 'blank line after EGD-DESIGN-V9-N6CORNER-END');

  const block = surfaceCss.slice(bi, ei + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex colors');
  assert.doesNotMatch(bare, /\brgba?\s*\(/i, 'no raw rgb/rgba');
  assert.doesNotMatch(bare, /\boutline\s*:\s*none\b/i, 'no outline:none');
  assert.doesNotMatch(bare, /!important/, 'no !important');
  assert.doesNotMatch(bare, /@container\b/, 'no @container');
  assert.doesNotMatch(bare, /backdrop-filter/, 'no backdrop-filter');

  const rules = readCssRules(block);
  assert.equal(rules.length, 2, 'N6CORNER defines exactly NW and NE corner rules');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(
        sel.startsWith(':root.egd-design-virtual[data-egd-chrome-corner-outset="1"]'),
        `selector must be gated on look + data-egd-chrome-corner-outset="1": ${sel}`,
      );
    }
  }
  assert.match(polishTestSrc, /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'N6CORNER'[^\]]*\]/, 'N6CORNER registered in EXTRA_STRIP_BLOCK_NAMES');

  // Frozen ranges: CSS lines 1..17856 and helper/egdesk-desk-http.mjs must match aa4f71a5 byte-for-byte.
  // aa4f71a5 exists only in the integration history; the published history carries the same two files at b0df7484 (identical blobs),
  // so a public clone reads the same frozen baseline there. Neither commit present = failure, never a skip.
  const showFrozenBase = (rel, maxBuffer) => {
    for (const rev of ['aa4f71a5', 'b0df7484']) {
      try { return execFileSync('git', ['show', `${rev}:${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
    }
    throw new Error(`frozen baseline missing for ${rel}: neither aa4f71a5 nor b0df7484 is in this clone`);
  };
  const baseCss = showFrozenBase('apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css', 1 << 27).replace(/\r\n/g, '\n');
  assert.equal(
    surfaceCss.split('\n').slice(0, 17856).join('\n'),
    baseCss.split('\n').slice(0, 17856).join('\n'),
    'frozen CSS lines 1..17856 unchanged vs aa4f71a5',
  );
  const curHttp = readFileSync(path.join(appDir, 'helper/egdesk-desk-http.mjs'), 'utf8');
  const baseHttp = showFrozenBase('apps/firefox-ui-demo/helper/egdesk-desk-http.mjs', 1 << 26);
  assert.equal(curHttp, baseHttp, 'helper/egdesk-desk-http.mjs unchanged vs aa4f71a5');
});

test('3. Controller root-attribute isolation, runtime toggle, look-off cleanup, and coexistence with N3OPT-D', () => {
  const dom = createMiniDom();
  const state = { pan: { x: 0, y: 0 }, zoom: 0.4, activeEntityId: 'c1' };
  dom.makeCard({ id: 'c1', sem: 'detail', title: '설정' });
  dom.makeCard({ id: 'c2', sem: 'outline', title: '개요' });

  let lookOn = true;
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    initialEnabled: true,
    isLookOn: () => lookOn,
  });
  ctrl.syncNow();

  // Default OFF === aa4f71a5
  assert.equal(ctrl.isCornerHandleOutset(), false);
  assert.equal(ctrl.isLowZoomGripHybrid(), false);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), null);
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), null);
  assert.equal(dom.totalHybridListenerAttaches(), 0);
  assert.equal(ctrl.getItemForCard('c2'), null, 'outline excluded when N3OPT-D is OFF');

  // Enable corner outset ONLY -> sets data-egd-chrome-corner-outset="1" without activating N3OPT-D
  ctrl.setCornerHandleOutset(true);
  ctrl.syncNow();
  assert.equal(ctrl.isCornerHandleOutset(), true);
  assert.equal(ctrl.isLowZoomGripHybrid(), false);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), '1');
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), null);
  assert.equal(dom.totalHybridListenerAttaches(), 0, 'corner flag attaches zero N3OPT-D hover/focus listeners');
  assert.equal(ctrl.getItemForCard('c1').getAttribute('data-chrome-low-zoom'), null);
  assert.equal(ctrl.getItemForCard('c2'), null, 'outline still excluded when only corner flag is ON');

  // Coexistence with N3OPT-D
  ctrl.setLowZoomGripHybrid(true);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), '1');
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), '1');

  // Turning N3OPT-D OFF keeps corner outset attr intact
  ctrl.setLowZoomGripHybrid(false);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), '1');
  assert.equal(dom.root.getAttribute('data-egd-n3opt-d'), null);

  // Look OFF clears root attr; Look ON restores it
  lookOn = false;
  ctrl.refreshLook();
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), null, 'look OFF removes corner outset attr');
  lookOn = true;
  ctrl.refreshLook();
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), '1', 'look ON restores corner outset attr');

  // Turning corner flag OFF removes root attr
  ctrl.setCornerHandleOutset(false);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), null);

  // Re-enable and verify destroy cleans up
  ctrl.setCornerHandleOutset(true);
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), '1');
  ctrl.destroy();
  assert.equal(dom.root.getAttribute('data-egd-chrome-corner-outset'), null, 'destroy removes corner outset attr');
  assert.equal(dom.activeHybridListenerBalance(), 0);
});

test('4. Headless Gecko proof: NW/NE corner outset across 25/40/100% (OFF vs Corner-ON vs N3OPT-D-ON vs Both-ON) + elementFromPoint', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'n6-corner-outset-' });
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

    const mkCard = ({ id, kind, cls, x, y, w, h, title }) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window ' + cls + ' egd-entity-active';
      card.dataset.deskWindowKind = kind;
      card.dataset.egdSemanticLevel = 'detail';
      card.style.cssText = 'position:absolute;box-sizing:border-box;background:#fff;border:1px solid #ccc;'
        + 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;z-index:40020;';
      const head = document.createElement('div');
      head.className = 'egd-card-header';
      const tb = document.createElement('div');
      tb.className = 'egd-desk-window-titlebar';
      const t = document.createElement('div');
      t.className = 'egd-card-page-title';
      t.textContent = title;
      const closeDot = document.createElement('button');
      closeDot.type = 'button';
      closeDot.className = 'egd-card-dot egd-card-dot-close';
      closeDot.setAttribute('aria-label', '카드 닫기');
      const maxDot = document.createElement('button');
      maxDot.type = 'button';
      maxDot.className = 'egd-card-dot egd-card-dot-max';
      maxDot.setAttribute('aria-label', '집중 보기');
      tb.append(t, maxDot, closeDot);
      head.appendChild(tb);
      const hitNw = document.createElement('div');
      hitNw.className = 'egd-card-resize-hit egd-card-resize-hit-nw';
      card.append(head, hitNw);
      layer.appendChild(card);
      return card;
    };

    const cSettings = mkCard({ id: 'card-settings', kind: 'settings', cls: 'egd-settings-card', x: 80, y: 100, w: 460, h: 360, title: '설정' });
    const cOntology = mkCard({ id: 'card-ontology', kind: 'ontology', cls: 'egd-ontology-card', x: 900, y: 100, w: 600, h: 360, title: '온톨로지' });

    const state = { pan: { x: 40, y: 80 }, zoom: 1, activeEntityId: 'card-settings' };
    const setCamera = (zoom) => {
      state.zoom = zoom;
      layer.style.transform = 'translate(' + state.pan.x + 'px,' + state.pan.y + 'px) scale(' + zoom + ')';
    };
    const overlapArea = (a, b) => {
      const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Math.round(w * h * 100) / 100;
    };
    const hitInfo = (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el) return { cls: null, inCloseBtn: false, inNw: false, inNe: false };
      return {
        cls: String(el.className?.baseVal ?? el.className ?? ''),
        inCloseBtn: Boolean(el.closest?.('.egd-card-chrome-btn-close')),
        inNw: Boolean(el.closest?.('.egd-card-chrome-resize-nw')),
        inNe: Boolean(el.closest?.('.egd-card-chrome-resize-ne')),
      };
    };

    const ctrl = mod.createCardChromeLayerController({
      window,
      document,
      viewport,
      layer,
      state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
      initialEnabled: true,
    });

    const probe = (zoom, cardId) => {
      const card = document.getElementById(cardId);
      state.pan.x = Math.round(60 - card.offsetLeft * zoom);
      state.pan.y = Math.round(80 - card.offsetTop * zoom);
      setCamera(zoom);
      ctrl.syncNow();
      const item = ctrl.getItemForCard(cardId);
      const bar = item.querySelector('.egd-card-chrome-bar');
      const nw = item.querySelector('.egd-card-chrome-resize-nw');
      const ne = item.querySelector('.egd-card-chrome-resize-ne');
      const closeBtn = item.querySelector('.egd-card-chrome-btn-close');
      const barR = bar.getBoundingClientRect();
      const nwR = nw.getBoundingClientRect();
      const neR = ne.getBoundingClientRect();
      const closeR = closeBtn.getBoundingClientRect();
      const nwCs = getComputedStyle(nw);
      const neCs = getComputedStyle(ne);
      return {
        rootCornerAttr: root.getAttribute('data-egd-chrome-corner-outset'),
        rootN3optAttr: root.getAttribute('data-egd-n3opt-d'),
        lowZoomAttr: item.getAttribute('data-chrome-low-zoom'),
        barH: Math.round(barR.height * 10) / 10,
        nwTop: nwCs.top,
        nwLeft: nwCs.left,
        neTop: neCs.top,
        neRight: neCs.right,
        barOverlapNW: overlapArea(barR, nwR),
        barOverlapNE: overlapArea(barR, neR),
        closeOverlapNW: closeR.width > 0 ? overlapArea(closeR, nwR) : 0,
        closeOverlapNE: closeR.width > 0 ? overlapArea(closeR, neR) : 0,
        closeCenterHit: closeR.width > 0 ? hitInfo((closeR.left + closeR.right) / 2, (closeR.top + closeR.bottom) / 2) : null,
        nwInnerCornerHit: hitInfo(nwR.right - 0.5, nwR.bottom - 0.5),
        neInnerCornerHit: hitInfo(neR.left + 0.5, neR.bottom - 0.5),
      };
    };

    const out = {};
    // Mode A: Both OFF (aa4f71a5)
    ctrl.setCornerHandleOutset(false);
    ctrl.setLowZoomGripHybrid(false);
    out.bothOff = {
      z100: probe(1, 'card-settings'),
      z40: probe(0.4, 'card-settings'),
      z25Narrow: probe(0.25, 'card-settings'),
      onto100: probe(1, 'card-ontology'),
      onto40: probe(0.4, 'card-ontology'),
      onto25: probe(0.25, 'card-ontology'),
    };

    // Mode B: Corner ON, N3OPT-D OFF
    ctrl.setCornerHandleOutset(true);
    ctrl.setLowZoomGripHybrid(false);
    out.cornerOnly = {
      z100: probe(1, 'card-settings'),
      z40: probe(0.4, 'card-settings'),
      z25Narrow: probe(0.25, 'card-settings'),
      onto100: probe(1, 'card-ontology'),
      onto40: probe(0.4, 'card-ontology'),
      onto25: probe(0.25, 'card-ontology'),
    };

    // Mode C: N3OPT-D ON, Corner OFF (must match existing N3OPT-D)
    ctrl.setCornerHandleOutset(false);
    ctrl.setLowZoomGripHybrid(true);
    out.n3optOnly = { z100: probe(1, 'card-settings'), z40: probe(0.4, 'card-settings'), z25: probe(0.25, 'card-settings') };

    // Mode D: Both ON (compact bar at <=40% must keep top: -36px)
    ctrl.setCornerHandleOutset(true);
    ctrl.setLowZoomGripHybrid(true);
    out.bothOn = { z100: probe(1, 'card-settings'), z40: probe(0.4, 'card-settings'), z25: probe(0.25, 'card-settings') };

    ctrl.destroy();
    return out;
    })()
  `);

  // Mode A: Both OFF === aa4f71a5
  for (const key of ['z100', 'z40', 'onto100', 'onto40', 'onto25']) {
    const r = res.bothOff[key];
    assert.equal(r.rootCornerAttr, null, `bothOff.${key}: no corner attr`);
    assert.equal(r.rootN3optAttr, null, `bothOff.${key}: no n3opt attr`);
    assert.equal(r.nwTop, '-42px', `bothOff.${key}: baseline nw top -42px`);
    assert.equal(r.nwLeft, '-10px', `bothOff.${key}: baseline nw left -10px`);
    assert.equal(r.neTop, '-42px', `bothOff.${key}: baseline ne top -42px`);
    assert.equal(r.neRight, '-10px', `bothOff.${key}: baseline ne right -10px`);
    assert.equal(r.barOverlapNW, 4, `bothOff.${key}: baseline 2x2px bar/NW overlap`);
    assert.equal(r.barOverlapNE, 4, `bothOff.${key}: baseline 2x2px bar/NE overlap`);
    assert.equal(r.closeOverlapNW, 0, `bothOff.${key}: close btn does not overlap NW`);
    assert.equal(r.closeCenterHit?.inCloseBtn, true, `bothOff.${key}: close center hits close button`);
  }
  // Narrow pill at 25% (width=115px < 120px, margin-bottom:2px) has 2x4px=8px² NW overlap when OFF
  assert.equal(res.bothOff.z25Narrow.barOverlapNW, 8, 'bothOff.z25Narrow: baseline 2x4px narrow-pill bar/NW overlap');

  // Mode B: Corner ON alone -> 0x0 bar corner overlap across 25/40/100% (both normal & narrow), N3OPT-D stays OFF
  for (const key of ['z100', 'z40', 'z25Narrow', 'onto100', 'onto40', 'onto25']) {
    const r = res.cornerOnly[key];
    assert.equal(r.rootCornerAttr, '1', `cornerOnly.${key}: corner attr=1`);
    assert.equal(r.rootN3optAttr, null, `cornerOnly.${key}: n3opt attr absent`);
    assert.equal(r.lowZoomAttr, null, `cornerOnly.${key}: N3OPT-D low-zoom mode inactive`);
    assert.equal(r.barH, 32, `cornerOnly.${key}: bar stays 32px`);
    assert.equal(r.nwTop, '-44px', `cornerOnly.${key}: nw top -44px`);
    assert.equal(r.nwLeft, '-12px', `cornerOnly.${key}: nw left -12px`);
    assert.equal(r.neTop, '-44px', `cornerOnly.${key}: ne top -44px`);
    assert.equal(r.neRight, '-12px', `cornerOnly.${key}: ne right -12px`);
    assert.equal(r.barOverlapNW, 0, `cornerOnly.${key}: 0px² bar/NW overlap`);
    assert.equal(r.barOverlapNE, 0, `cornerOnly.${key}: 0px² bar/NE overlap`);
    if (key !== 'z25Narrow') {
      assert.equal(r.closeCenterHit?.inCloseBtn, true, `cornerOnly.${key}: close center hits close button`);
    }
    assert.equal(r.nwInnerCornerHit?.inNw, true, `cornerOnly.${key}: NW inner corner is unoccluded and hits resize-nw`);
    assert.equal(r.neInnerCornerHit?.inNe, true, `cornerOnly.${key}: NE inner corner is unoccluded and hits resize-ne`);
  }

  // Mode C: N3OPT-D ON alone === unchanged behavior
  assert.equal(res.n3optOnly.z100.nwTop, '-44px');
  assert.equal(res.n3optOnly.z100.barOverlapNW, 0);
  assert.equal(res.n3optOnly.z40.barH, 24);
  assert.equal(res.n3optOnly.z40.nwTop, '-36px');
  assert.equal(res.n3optOnly.z40.barOverlapNW, 0);
  assert.equal(res.n3optOnly.z25.barH, 24);
  assert.equal(res.n3optOnly.z25.nwTop, '-36px');
  assert.equal(res.n3optOnly.z25.barOverlapNW, 0);

  // Mode D: Both ON -> N3OPT-D compact rule (-36px) still wins at <=40%, normal bar (-44px) at 100%
  assert.equal(res.bothOn.z100.nwTop, '-44px');
  assert.equal(res.bothOn.z100.barOverlapNW, 0);
  assert.equal(res.bothOn.z40.barH, 24);
  assert.equal(res.bothOn.z40.nwTop, '-36px', 'bothOn @40% preserves N3OPT-D compact -36px via specificity');
  assert.equal(res.bothOn.z40.barOverlapNW, 0);
  assert.equal(res.bothOn.z25.barH, 24);
  assert.equal(res.bothOn.z25.nwTop, '-36px', 'bothOn @25% preserves N3OPT-D compact -36px via specificity');
  assert.equal(res.bothOn.z25.barOverlapNW, 0);
});
