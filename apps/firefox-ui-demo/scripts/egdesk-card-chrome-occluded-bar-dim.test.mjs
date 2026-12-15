// 임시 이름 (Lane BACKBARDIM, EGDESK_CHROME_OCCLUDED_BAR_DIM / chromeOccludedBarDim / data-egd-chrome-occluded-bar-dim, default off):
// 대표님 결정 16번 대안 (나) 검증 시험:
//   (1) 플래그 등록·기본 꺼짐·브리지/화면 스크립트 배선
//   (2) V9 CSS 블록(EGD-DESIGN-V9-BACKBARDIM) 스코프·토큰 전용·EXTRA_STRIP_BLOCK_NAMES 등록
//   (3) 순수 가림 구멍 역방향 clip-path 및 크롬 바 교차 판정
//   (4) 음성 대조(꺼짐 = 기준 HEAD 불변) 및 켬/끔/이동/쌓임/룩 꺼짐 생명주기
//   (5) 헤드리스 Gecko 실증: 시안 (486, 274) 상황 1x·0.6x에서 켬일 때 흐리게 보이되
//       가려진 영역의 elementFromPoint·클릭·호버·드래그는 앞 카드가 받고, 가려지지 않은 뒤 바는 뒤 카드가 받음.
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
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom() {
  const byId = new Map();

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
      const walk = (n) => {
        for (const ch of n.children) {
          if (matchesAny(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(f => f !== fn));
    }
  }

  const root = new MiniElement('html');
  root.classList.add('egd-design-virtual');
  const body = new MiniElement('body');
  root.appendChild(body);
  const viewport = new MiniElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  body.appendChild(viewport);

  const doc = {
    documentElement: root,
    body,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) { fn(); return 1; },
    cancelAnimationFrame() {},
    getComputedStyle(el) { return el?.style || {}; },
  };

  return { doc, win, root, viewport, layer };
}

function makeMockCard(doc, { id, kind = 'browser', title = '카드', left = 0, top = 0, width = 640, height = 360, zIndex = 40015 } = {}) {
  const card = doc.createElement('div');
  card.id = id;
  card.className = `egd-canvas-card egd-desk-window egd-${kind}-card`;
  card.dataset.deskWindowKind = kind;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  card.style.zIndex = String(zIndex);

  const header = doc.createElement('div');
  header.className = 'egd-card-header';
  const titlebar = doc.createElement('div');
  titlebar.className = 'egd-desk-window-titlebar';
  const titleEl = doc.createElement('strong');
  titleEl.className = 'egd-card-page-title';
  titleEl.textContent = title;
  const maxDot = doc.createElement('button');
  maxDot.className = 'egd-card-dot egd-card-dot-max';
  maxDot.setAttribute('aria-label', '카드 최대화');
  const closeDot = doc.createElement('button');
  closeDot.className = 'egd-card-dot egd-card-dot-close';
  closeDot.setAttribute('aria-label', '카드 닫기');
  titlebar.appendChild(titleEl);
  titlebar.appendChild(maxDot);
  titlebar.appendChild(closeDot);
  header.appendChild(titlebar);
  card.appendChild(header);

  const body = doc.createElement('div');
  body.className = 'egd-card-body';
  card.appendChild(body);

  return { card, header, titleEl, maxDot, closeDot };
}

test('1. Flag registration (default OFF): EGDESK_CHROME_OCCLUDED_BAR_DIM strictly gated on === "on" and wired in surface', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_FLAG, 'EGDESK_CHROME_OCCLUDED_BAR_DIM');
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_CAPABILITY, 'chromeOccludedBarDim');
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR, 'data-egd-chrome-occluded-bar-dim');
  assert.equal(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CHROME_OCCLUDED_BAR_DIM'),
    true,
    'EGDESK_CHROME_OCCLUDED_BAR_DIM listed in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  const spreadLine = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_CHROME_OCCLUDED_BAR_DIM') && l.includes('{ chromeOccludedBarDim: true }'));
  assert.ok(spreadLine, 'bridge exposes chromeOccludedBarDim conditional spread');

  const evalCap = (env) => Function('process', `return ({ ${spreadLine.replace(/,\s*$/, '')} });`)({ env });
  assert.deepEqual(evalCap({}), {}, 'unset omits chromeOccludedBarDim (default OFF)');
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_CHROME_OCCLUDED_BAR_DIM: offVal }), {}, `${offVal} omits chromeOccludedBarDim`);
  }
  assert.deepEqual(evalCap({ EGDESK_CHROME_OCCLUDED_BAR_DIM: 'on' }), { chromeOccludedBarDim: true }, '=on enables chromeOccludedBarDim');

  assert.equal(CardChromeLayer.isChromeOccludedBarDimCapEnabled(null), false);
  assert.equal(CardChromeLayer.isChromeOccludedBarDimCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isChromeOccludedBarDimCapEnabled({ capabilities: { chromeOccludedBarDim: false } }), false);
  assert.equal(CardChromeLayer.isChromeOccludedBarDimCapEnabled({ capabilities: { chromeOccludedBarDim: 'on' } }), false);
  assert.equal(CardChromeLayer.isChromeOccludedBarDimCapEnabled({ capabilities: { chromeOccludedBarDim: true } }), true);

  assert.match(surfaceJs, /chromeOccludedBarDimCapEnabled/, 'surface wires chromeOccludedBarDim capability');
  assert.match(surfaceJs, /setOccludedBarDim/, 'surface forwards chromeOccludedBarDim to controller');
  assert.match(surfaceJs, /initialOccludedBarDim/, 'surface passes initialOccludedBarDim to controller');
});

test('2. CSS block EGD-DESIGN-V9-BACKBARDIM obeys scope, data-attr gating, token-only opacity/colors, no outline:none, and EXTRA_STRIP_BLOCK_NAMES', () => {
  const begin = '/* EGD-DESIGN-V9-BACKBARDIM-BEGIN */';
  const end = '/* EGD-DESIGN-V9-BACKBARDIM-END */';
  const lookEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const bi = surfaceCss.indexOf(begin);
  const ei = surfaceCss.indexOf(end);
  const li = surfaceCss.lastIndexOf(lookEnd);
  assert.ok(bi > 0 && ei > bi && li > ei, 'BACKBARDIM markers exist in order before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(ei + end.length, ei + end.length + 2), '\n\n', 'blank line after EGD-DESIGN-V9-BACKBARDIM-END');

  const block = surfaceCss.slice(bi, ei + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/\u2014/.test(block), false, 'zero em-dash');
  assert.doesNotMatch(block, /\/Users\//, 'zero personal home paths');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero color literals (existing --egd-* tokens only)');
  assert.doesNotMatch(bare, /!important/i, 'zero !important');
  assert.doesNotMatch(bare, /outline\s*:\s*(?:none|0)\b/i, 'zero outline:none');

  const rules = readCssRules(block);
  assert.ok(rules.length >= 10, `BACKBARDIM defines dim-bar rules (${rules.length})`);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(
        sel,
        /^:root\.egd-design-virtual\[data-egd-chrome-occluded-bar-dim="1"\]/,
        `every selector scoped under :root.egd-design-virtual[data-egd-chrome-occluded-bar-dim="1"]: ${sel}`,
      );
    }
  }
  const dimBarRule = rules.find(r => r.selectors.some(s => s.endsWith('.egd-card-chrome-dim-bar')));
  assert.ok(dimBarRule, 'dim-bar rule exists');
  const decls = Object.fromEntries(dimBarRule.declarations);
  assert.equal(decls.opacity, 'var(--egd-opacity-disabled)', 'uses existing --egd-opacity-disabled token');
  assert.equal(decls['pointer-events'], 'none', 'dim-bar disables pointer events');
  assert.equal(decls.background, 'var(--egd-surface-elevated)', 'uses existing --egd-surface-elevated token');
  assert.equal(decls.color, 'var(--egd-on-surface)', 'uses existing --egd-on-surface token');

  assert.match(polishTestSrc, /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'BACKBARDIM'[^\]]*\]/, 'BACKBARDIM registered in EXTRA_STRIP_BLOCK_NAMES');
});

test('3. Pure helpers: buildChromeOcclusionHolesClipPath and holesIntersectChromeBar', () => {
  assert.equal(CardChromeLayer.buildChromeOcclusionHolesClipPath([]), '');
  assert.equal(CardChromeLayer.buildChromeOcclusionHolesClipPath(null), '');

  const one = CardChromeLayer.buildChromeOcclusionHolesClipPath([
    { left: -16, top: -48, right: 212, bottom: 350 },
  ]);
  assert.equal(one, 'polygon(evenodd, -16px -48px, 212px -48px, 212px 350px, -16px 350px)');

  const two = CardChromeLayer.buildChromeOcclusionHolesClipPath([
    { left: 0, top: -32, right: 100, bottom: 50 },
    { left: 200, top: -32, right: 300, bottom: 50 },
  ]);
  assert.equal(
    two,
    'polygon(evenodd, 0px -32px, 100px -32px, 100px 50px, 0px 50px, 0px -32px, 200px -32px, 300px -32px, 300px 50px, 200px 50px, 200px -32px, 0px -32px)',
  );

  assert.equal(CardChromeLayer.holesIntersectChromeBar([]), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: 40, right: 200, bottom: 200 }]), false, 'body-only overlap does not touch bar');
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 200, bottom: 200 }]), true, 'overlap across top edge touches bar');
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -60, right: 200, bottom: -40 }], 32), false, 'overlap above bar top does not touch bar');
});

test('4. Negative control (OFF invariant) + ON dim mirror lifecycle in MiniDOM', () => {
  const { doc, win, root, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 40, y: 40 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-front', cardFullscreen: null };

  const back = makeMockCard(doc, { id: 'card-back', kind: 'browser', title: '뒤 브라우저', left: 340, top: 250, width: 640, height: 360, zIndex: 40015 });
  const front = makeMockCard(doc, { id: 'card-front', kind: 'chat', title: '앞 채팅', left: 80, top: 40, width: 472, height: 560, zIndex: 40020 });
  layer.appendChild(back.card);
  layer.appendChild(front.card);

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
  });
  ctrl.syncNow();

  // OFF baseline: byte-identical to HEAD (no root attr, no dim items, backItem clipped).
  assert.equal(ctrl.isOccludedBarDim(), false, 'defaults OFF');
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null);
  assert.equal(ctrl.getDimItemForCard('card-back'), null);
  assert.equal(ctrl.getDimItemForCard('card-front'), null);
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').length, 0);
  const backItem = ctrl.getItemForCard('card-back');
  const offClipPath = backItem.style.clipPath;
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(offClipPath, /^polygon\(evenodd, /);

  // Turn ON: backItem keeps its exact clipPath (excluding occluded hole from hit testing),
  // while dimItem renders ONLY the occluded hole with pointer-events: none.
  ctrl.setOccludedBarDim(true);
  ctrl.syncNow();
  assert.equal(ctrl.isOccludedBarDim(), true);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), '1');
  assert.equal(backItem.style.clipPath, offClipPath, 'real backItem keeps hole-cutting clipPath for hit exclusion');
  assert.equal(ctrl.getDimItemForCard('card-front'), null, 'non-occluded front card gets no dim item');

  const dimItem = ctrl.getDimItemForCard('card-back');
  assert.ok(dimItem, 'occluded back card gets dim item');
  assert.equal(dimItem.getAttribute('aria-hidden'), 'true');
  assert.equal(dimItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_DIM_ATTR), '1');
  assert.equal(dimItem.style.pointerEvents, 'none');
  assert.equal(dimItem.style.left, backItem.style.left);
  assert.equal(dimItem.style.top, backItem.style.top);
  assert.equal(dimItem.style.width, backItem.style.width);
  assert.equal(dimItem.style.height, backItem.style.height);
  assert.equal(dimItem.style.zIndex, backItem.style.zIndex);
  assert.match(dimItem.style.clipPath, /^polygon\(evenodd, /);
  assert.notEqual(dimItem.style.clipPath, backItem.style.clipPath, 'dimItem clips to holes only (inverse of backItem)');
  assert.equal(dimItem.querySelector('.egd-card-chrome-dim-title').textContent, '뒤 브라우저');
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-item').length, 2, 'dim item does not masquerade as .egd-card-chrome-item');
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-bar').length, 2, 'dim bar does not masquerade as .egd-card-chrome-bar');

  // Move front card below back card's bar (body-only overlap): dim item removed.
  front.card.style.top = '320px';
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.equal(ctrl.getDimItemForCard('card-back'), null, 'body-only occlusion does not create dim bar');

  // Restore overlap across bar, then move front card away completely.
  front.card.style.top = '40px';
  ctrl.syncNow();
  assert.ok(ctrl.getDimItemForCard('card-back'));
  front.card.style.left = '1200px';
  ctrl.syncNow();
  assert.equal(ctrl.getDimItemForCard('card-back'), null, 'unoccluded back card removes dim item');

  // Restore overlap, then toggle flag OFF: returns cleanly to baseline DOM.
  front.card.style.left = '80px';
  ctrl.syncNow();
  assert.ok(ctrl.getDimItemForCard('card-back'));
  ctrl.setOccludedBarDim(false);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null);
  assert.equal(ctrl.getDimItemForCard('card-back'), null);
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').length, 0);
  assert.equal(backItem.style.clipPath, offClipPath);

  // Re-enable and verify look-off & destroy cleanup.
  ctrl.setOccludedBarDim(true);
  ctrl.syncNow();
  assert.ok(ctrl.getDimItemForCard('card-back'));
  root.classList.remove('egd-design-virtual');
  ctrl.refreshLook();
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null, 'look off removes dim root attr');
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').length, 0, 'look off removes dim items');

  root.classList.add('egd-design-virtual');
  ctrl.refreshLook();
  ctrl.syncNow();
  assert.ok(ctrl.getDimItemForCard('card-back'));
  ctrl.destroy();
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null, 'destroy removes dim root attr');
  assert.equal(ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').length, 0, 'destroy removes dim items');
});

test('5. Headless Gecko proof: reproducing (486, 274) overlap at 1x and 0.6x — ON dims occluded part while front card receives elementFromPoint, click, hover, drag; uncovered back bar goes to back card; OFF unchanged', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'back-bar-dim-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const moduleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
  const modDataUrl = `data:text/javascript;base64,${Buffer.from(moduleSrc, 'utf8').toString('base64')}`;

  const res = await gecko.eval(`(async () => {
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
    viewport.style.cssText = 'position:fixed;left:0;top:0;width:1280px;height:720px;overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeCard = ({ id, kind, cls, title, x, y, w, h, z }) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window ' + cls;
      card.dataset.deskWindowKind = kind;
      card.style.cssText = 'position:absolute;box-sizing:border-box;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;z-index:' + z + ';background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);';
      card.innerHTML =
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
          '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></button>' +
          '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
          '<strong class="egd-card-page-title">' + title + '</strong>' +
        '</div></div>' +
        '<div class="egd-card-body egd-desk-window-body" style="height:100%;padding:12px;box-sizing:border-box;"><p class="content">' + title + ' 본문 글자</p></div>';
      layer.appendChild(card);
      return card;
    };

    // Match DECISIONS overlap scenario geometry exactly:
    // pan (40, 40), zoom 1 -> front rect (120..592, 80..640), back rect (380..1020, 290..650),
    // overlap point = ((380 + 592)/2, 290 - 16) = (486, 274), uncovered = ((592 + 1020)/2, 274) = (806, 274).
    const back = makeCard({ id: 'card-capture-browser', kind: 'browser', cls: 'egd-browser-card', title: 'EG-Desk 합성 브라우저 문서', x: 340, y: 250, w: 640, h: 360, z: 40015 });
    const front = makeCard({ id: 'card-capture-chat', kind: 'chat', cls: 'egd-chat-card egd-entity-active', title: '화면 캡처 점검 대화', x: 80, y: 40, w: 472, h: 560, z: 40020 });

    const camera = { pan: { x: 40, y: 40 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-capture-chat', cardFullscreen: null };
    const setZoom = (zoom) => {
      camera.zoom = zoom;
      state.zoom = zoom;
      layer.style.transform = 'translate(' + camera.pan.x + 'px, ' + camera.pan.y + 'px) scale(' + zoom + ')';
    };
    setZoom(1);

    const focusedCards = [];
    const ctrl = mod.createCardChromeLayerController({
      window,
      document,
      viewport,
      layer,
      state,
      getCamera: () => camera,
      focusCard: (card) => { focusedCards.push(card.id); },
      isLookOn: () => mod.isCardChromeLookOn(document),
    });
    ctrl.syncNow();

    const classify = (el) => {
      if (!el) return 'none';
      if (el.closest('.egd-card-chrome-dim-item')) return 'dim:' + el.closest('.egd-card-chrome-dim-item').getAttribute('data-dim-card-id');
      const item = el.closest('.egd-card-chrome-item');
      if (item) {
        const rz = el.closest('.egd-card-chrome-resize');
        return 'chrome:' + item.getAttribute('data-card-id') + ':' + (rz ? 'resize-' + rz.getAttribute('data-resize-edge') : (el.closest('.egd-card-chrome-bar') ? 'bar' : 'item'));
      }
      if (front.contains(el)) return 'card:card-capture-chat';
      if (back.contains(el)) return 'card:card-capture-browser';
      return 'other:' + (el.id || el.className || el.tagName);
    };

    const probePoint = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      const stack = document.elementsFromPoint(x, y).map(classify);
      let clickTarget = null;
      const onClick = (ev) => { clickTarget = classify(ev.target); };
      document.addEventListener('click', onClick, true);
      const beforeFocusLen = focusedCards.length;
      const beforeBackLeft = back.style.left;
      if (hit) {
        hit.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }));
        hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, view: window }));
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, button: 0, clientX: x + 20, clientY: y + 10, view: window }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, clientX: x + 20, clientY: y + 10, view: window }));
        hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, view: window }));
      }
      document.removeEventListener('click', onClick, true);
      const afterBackLeft = back.style.left;
      // Reset back card position if a drag moved it so subsequent probes stay deterministic.
      if (afterBackLeft !== beforeBackLeft) {
        back.style.left = beforeBackLeft;
        back.style.top = '250px';
        ctrl.syncNow();
      }
      return {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        elementFromPoint: classify(hit),
        clickTarget,
        stackHasBackChrome: stack.some(s => s.startsWith('chrome:card-capture-browser')),
        stackHasDim: stack.some(s => s.startsWith('dim:')),
        focusedAdded: focusedCards.slice(beforeFocusLen),
        backMoved: afterBackLeft !== beforeBackLeft,
      };
    };

    const sampleState = () => {
      const fr = front.getBoundingClientRect();
      const br = back.getBoundingClientRect();
      const bandY = br.top - 16;
      const overlapX = (Math.max(fr.left, br.left) + Math.min(fr.right, br.right)) / 2;
      const uncoveredX = (fr.right + br.right) / 2;
      const backItem = ctrl.getItemForCard('card-capture-browser');
      const dimItem = ctrl.getDimItemForCard('card-capture-browser');
      const dimBar = dimItem ? dimItem.querySelector('.egd-card-chrome-dim-bar') : null;
      return {
        rootDimAttr: root.getAttribute('data-egd-chrome-occluded-bar-dim'),
        backOccluded: backItem.getAttribute('data-chrome-occluded'),
        backClipPath: getComputedStyle(backItem).clipPath,
        dimExists: Boolean(dimItem),
        dimCount: document.querySelectorAll('.egd-card-chrome-dim-item').length,
        dimClipPath: dimItem ? getComputedStyle(dimItem).clipPath : null,
        dimPointerEvents: dimItem ? getComputedStyle(dimItem).pointerEvents : null,
        dimBarPointerEvents: dimBar ? getComputedStyle(dimBar).pointerEvents : null,
        dimBarOpacity: dimBar ? parseFloat(getComputedStyle(dimBar).opacity) : null,
        dimBarWidth: dimBar ? Math.round(dimBar.getBoundingClientRect().width) : 0,
        dimBarHeight: dimBar ? Math.round(dimBar.getBoundingClientRect().height) : 0,
        overlap: probePoint(overlapX, bandY),
        uncovered: probePoint(uncoveredX, bandY),
      };
    };

    const off1x = sampleState();
    setZoom(0.6);
    ctrl.syncNow();
    const off06x = sampleState();

    setZoom(1);
    ctrl.setOccludedBarDim(true);
    ctrl.syncNow();
    const on1x = sampleState();

    setZoom(0.6);
    ctrl.syncNow();
    const on06x = sampleState();

    setZoom(1);
    ctrl.setOccludedBarDim(false);
    ctrl.syncNow();
    const restoredOff1x = sampleState();

    ctrl.destroy();
    return { off1x, off06x, on1x, on06x, restoredOff1x };
  })()`);

  // OFF baseline at 1x & 0.6x
  assert.equal(res.off1x.rootDimAttr, null);
  assert.equal(res.off1x.dimExists, false);
  assert.equal(res.off1x.overlap.x, 486);
  assert.equal(res.off1x.overlap.y, 274);
  assert.equal(res.off1x.overlap.elementFromPoint, 'card:card-capture-chat');
  assert.equal(res.off1x.overlap.clickTarget, 'card:card-capture-chat');
  assert.equal(res.off1x.overlap.backMoved, false);
  assert.equal(res.off1x.uncovered.elementFromPoint, 'chrome:card-capture-browser:bar');
  assert.equal(res.off1x.uncovered.clickTarget, 'chrome:card-capture-browser:bar');
  assert.equal(res.off1x.uncovered.backMoved, true);
  assert.equal(res.off06x.dimExists, false);
  assert.equal(res.off06x.overlap.elementFromPoint, 'card:card-capture-chat');
  assert.equal(res.off06x.uncovered.elementFromPoint, 'chrome:card-capture-browser:bar');

  // ON at 1x: dimmed occluded bar is visible, yet (486, 274) hits front card (elementFromPoint, click, drag excluded)
  assert.equal(res.on1x.rootDimAttr, '1');
  assert.equal(res.on1x.backOccluded, '1');
  assert.equal(res.on1x.dimExists, true);
  assert.equal(res.on1x.dimCount, 1);
  assert.match(res.on1x.backClipPath, /^polygon\(evenodd/);
  assert.match(res.on1x.dimClipPath, /^polygon\(evenodd/);
  assert.equal(res.on1x.dimPointerEvents, 'none');
  assert.equal(res.on1x.dimBarPointerEvents, 'none');
  assert.ok(res.on1x.dimBarOpacity > 0 && res.on1x.dimBarOpacity < 1, `dim bar opacity is dimmed token value (got ${res.on1x.dimBarOpacity})`);
  assert.equal(res.on1x.dimBarOpacity, 0.5, 'light theme --egd-opacity-disabled is 0.5');
  assert.equal(res.on1x.dimBarHeight, 32);
  assert.equal(res.on1x.overlap.x, 486);
  assert.equal(res.on1x.overlap.y, 274);
  assert.equal(res.on1x.overlap.elementFromPoint, 'card:card-capture-chat', 'ON 1x: elementFromPoint at (486,274) returns front card');
  assert.equal(res.on1x.overlap.clickTarget, 'card:card-capture-chat', 'ON 1x: actual click target at (486,274) is front card');
  assert.equal(res.on1x.overlap.stackHasBackChrome, false, 'ON 1x: back chrome excluded from elementsFromPoint at (486,274)');
  assert.equal(res.on1x.overlap.stackHasDim, false, 'ON 1x: dim mirror excluded from elementsFromPoint at (486,274)');
  assert.deepEqual(res.on1x.overlap.focusedAdded, [], 'ON 1x: clicking (486,274) does not focus back card');
  assert.equal(res.on1x.overlap.backMoved, false, 'ON 1x: dragging from (486,274) does not drag back card');
  assert.equal(res.on1x.uncovered.elementFromPoint, 'chrome:card-capture-browser:bar', 'ON 1x: uncovered back bar still hits back card');
  assert.equal(res.on1x.uncovered.clickTarget, 'chrome:card-capture-browser:bar', 'ON 1x: clicking uncovered back bar hits back card');
  assert.deepEqual(res.on1x.uncovered.focusedAdded, ['card-capture-browser'], 'ON 1x: clicking uncovered back bar focuses back card');
  assert.equal(res.on1x.uncovered.backMoved, true, 'ON 1x: dragging uncovered back bar moves back card');

  // ON at 0.6x: same hit exclusion & dimmed visual mirror
  assert.equal(res.on06x.dimExists, true);
  assert.equal(res.on06x.dimBarOpacity, 0.5);
  assert.equal(res.on06x.dimPointerEvents, 'none');
  assert.equal(res.on06x.dimBarPointerEvents, 'none');
  assert.equal(res.on06x.overlap.elementFromPoint, 'card:card-capture-chat', 'ON 0.6x: occluded bar point returns front card');
  assert.equal(res.on06x.overlap.clickTarget, 'card:card-capture-chat', 'ON 0.6x: click at occluded bar point hits front card');
  assert.equal(res.on06x.overlap.backMoved, false, 'ON 0.6x: drag at occluded bar point does not move back card');
  assert.equal(res.on06x.uncovered.elementFromPoint, 'chrome:card-capture-browser:bar', 'ON 0.6x: uncovered back bar hits back card');
  assert.equal(res.on06x.uncovered.clickTarget, 'chrome:card-capture-browser:bar', 'ON 0.6x: clicking uncovered back bar hits back card');

  // Restored OFF matches initial OFF
  assert.equal(res.restoredOff1x.rootDimAttr, null);
  assert.equal(res.restoredOff1x.dimExists, false);
  assert.equal(res.restoredOff1x.backClipPath, res.off1x.backClipPath);
  assert.equal(res.restoredOff1x.overlap.elementFromPoint, 'card:card-capture-chat');
});
