// 임시 이름 (Lane TOPCLAMP): egdesk-card-chrome-topclamp.test.mjs
// 대표님 결정 25번 대안 (나) · 추가 29 대안(EGDESK_CARD_CHROME_TOP_CLAMP, 기본 꺼짐) 검증:
//   1. 기본 꺼짐 음성 대조(HEAD 동일 동작·DOM·2분할 위 여백 32px 유지)
//   2. 붙는 조건(2배 줌 데스크 topbar 아래 52px 고정, 2분할 집중 보기 y=0 안쪽 고정, 카드 바닥 추종, 소수점 오차 0)
//   3. 숨는 조건(카드 4변 화면 완전 이탈 시 바 숨김, 동적 토글 복원)
//   4. 가림 판정(clip-path·data-chrome-occluded·PERFOCC3 세로 팬 재계산·오버레이 빠른 막대 비겹침)
//   5. CSS 블록 가드레일(불투명 실선 배경, 반투명 금지, --egd-* 토큰만 사용)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const readApp = (rel) => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function createMockElement(tagName, doc, id = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: String(tagName || 'div').toUpperCase(),
    id: id || '',
    ownerDocument: doc,
    parentNode: null,
    get parentElement() { return this.parentNode; },
    children: [],
    dataset: {},
    style: {},
    hidden: false,
    title: '',
    textContent: '',
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    _mockRect: null,
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    get className() { return [...classes].join(' '); },
    set className(val) {
      classes.clear();
      for (const tok of String(val || '').trim().split(/\s+/).filter(Boolean)) classes.add(tok);
    },
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const want = force === undefined ? !classes.has(name) : Boolean(force);
        if (want) classes.add(name);
        else classes.delete(name);
        return want;
      },
    },
    setAttribute(name, val) {
      const s = String(val);
      attrs.set(name, s);
      if (name === 'id') this.id = s;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = s;
      }
    },
    getAttribute(name) {
      if (name === 'id') return this.id || null;
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) { return attrs.has(name); },
    removeAttribute(name) {
      attrs.delete(name);
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    matches(sel) {
      const parts = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      return parts.some(part => {
        if (part.startsWith('.')) return classes.has(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          if (attrMatch[2] === undefined) return attrs.has(attrMatch[1]);
          return attrs.get(attrMatch[1]) === attrMatch[2];
        }
        return false;
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const directOnly = sel.startsWith(':scope > ');
      const inner = directOnly ? sel.slice(':scope > '.length) : sel;
      const visit = (node, depth) => {
        for (const ch of node.children || []) {
          if (ch.matches?.(inner)) out.push(ch);
          if (!directOnly) visit(ch, depth + 1);
        }
      };
      visit(this, 0);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    getBoundingClientRect() {
      if (this._mockRect) return { ...this._mockRect };
      const left = parseFloat(this.style.left) || 0;
      const top = parseFloat(this.style.top) || 0;
      const width = parseFloat(this.style.width) || 0;
      const height = parseFloat(this.style.height) || 0;
      return { left, top, width, height, right: left + width, bottom: top + height };
    },
  };
  return el;
}

function createMockEnv({ vpW = 1280, vpH = 720 } = {}) {
  const doc = {
    documentElement: null,
    body: null,
    createElement(tag) { return createMockElement(tag, doc); },
    getElementById(id) {
      const find = (node) => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const hit = find(ch);
          if (hit) return hit;
        }
        return null;
      };
      return find(doc.documentElement);
    },
  };
  doc.documentElement = createMockElement('html', doc);
  doc.documentElement.classList.add('egd-design-virtual');
  doc.body = createMockElement('body', doc);
  doc.documentElement.appendChild(doc.body);

  const viewport = createMockElement('div', doc, 'egd-canvas-viewport');
  viewport._mockRect = { left: 0, top: 0, width: vpW, height: vpH, right: vpW, bottom: vpH };
  const layer = createMockElement('div', doc, 'egd-canvas-layer');
  viewport.appendChild(layer);
  doc.body.appendChild(viewport);

  const win = {
    innerWidth: vpW,
    innerHeight: vpH,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle(node) {
      return {
        visibility: 'visible',
        opacity: '1',
        zIndex: node?.style?.zIndex || '0',
      };
    },
  };

  const addCard = ({ id, kind = 'chat', title = '카드', rect, zIndex = 40010, fullscreen = false, active = false }) => {
    const card = createMockElement('div', doc, id);
    card.classList.add('egd-canvas-card', `egd-${kind}-card`);
    if (fullscreen) card.classList.add('egd-card-fullscreen');
    if (active) card.classList.add('egd-entity-active');
    card.dataset.deskWindowKind = kind;
    card.style.left = `${rect.left}px`;
    card.style.top = `${rect.top}px`;
    card.style.width = `${rect.width}px`;
    card.style.height = `${rect.height}px`;
    card.style.zIndex = String(zIndex);
    card._mockRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    };
    const header = createMockElement('div', doc);
    header.className = kind === 'chat' ? 'egd-chat-card-header' : 'egd-card-header';
    const titleNode = createMockElement('span', doc);
    titleNode.className = kind === 'chat' ? 'egd-chat-card-title' : 'egd-card-page-title';
    titleNode.textContent = title;
    header.appendChild(titleNode);
    const maxBtn = createMockElement('button', doc);
    maxBtn.className = 'egd-card-dot-max';
    const closeBtn = createMockElement('button', doc);
    closeBtn.className = 'egd-card-dot-close';
    header.appendChild(maxBtn);
    header.appendChild(closeBtn);
    card.appendChild(header);
    layer.appendChild(card);
    return card;
  };

  return { doc, win, viewport, layer, addCard };
}

test('TOPCLAMP 1. 기본 꺼짐(음성 대조): 브리지 capability·레이아웃·컨트롤러 DOM 이 기준 HEAD 와 동일', () => {
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(
    bridgeSrc,
    /\.\.\.\(process\.env\.EGDESK_CARD_CHROME_TOP_CLAMP === 'on' \? \{ cardChromeTopClamp: true \} : \{\}\)/,
    'bridge exposes cardChromeTopClamp strictly when EGDESK_CARD_CHROME_TOP_CLAMP === "on"',
  );
  const realEngineSrc = readApp('helper/egdesk-real-engine-check.mjs');
  assert.match(realEngineSrc, /'EGDESK_CARD_CHROME_TOP_CLAMP'/, 'env var registered in real-engine-check');

  assert.equal(CardChromeLayer.CARD_CHROME_TOP_CLAMP_FLAG, 'EGDESK_CARD_CHROME_TOP_CLAMP');
  assert.equal(CardChromeLayer.CARD_CHROME_TOP_CLAMP_CAPABILITY, 'cardChromeTopClamp');
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled(undefined), false);
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled({}), false);
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled({ capabilities: { cardChromeTopClamp: false } }), false);
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled({ capabilities: { cardChromeTopClamp: 'on' } }), false);
  assert.equal(CardChromeLayer.isCardChromeTopClampCapEnabled({ capabilities: { cardChromeTopClamp: true } }), true);

  // Off layout: 2x zoom card above topbar stays unclamped (dockInsideTop=false) and keeps 64px offscreen margin
  const off2x = CardChromeLayer.computeChromeLayoutState(
    { left: 40, top: -200, right: 984, bottom: 880, width: 944, height: 1080 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false },
  );
  assert.equal(off2x.visible, true);
  assert.equal(off2x.dockInsideTop, false);
  assert.equal(off2x.topEdgeClipped, true);
  assert.equal(off2x.topClamped, false);
  assert.equal(off2x.barTopOffset, null);

  const offWithinMargin = CardChromeLayer.computeChromeLayoutState(
    { left: 100, top: -430, right: 500, bottom: -30, width: 400, height: 400 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false },
  );
  assert.equal(offWithinMargin.visible, true, 'flag OFF preserves existing 64px offscreen margin');

  // Off controller: writes zero topclamp root attr, item attr, or bar.style.top
  const env = createMockEnv();
  env.addCard({ id: 'card-a', rect: { left: 40, top: -200, width: 944, height: 1080 }, zIndex: 40020 });
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state: { pan: { x: 0, y: 0 }, zoom: 2, activeEntityId: 'card-a', cardFullscreen: null },
    initialEnabled: true,
  });
  ctrl.syncNow();
  assert.equal(ctrl.isTopClampEnabled(), false);
  assert.equal(env.doc.documentElement.hasAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMP_ROOT_ATTR), false);
  const item = ctrl.getItemForCard('card-a');
  const bar = item.querySelector('.egd-card-chrome-bar');
  assert.equal(item.hidden, false);
  assert.equal(item.getAttribute('data-dock-inside-top'), '0');
  assert.equal(item.hasAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), false);
  assert.equal(bar.style.top || '', '');
  ctrl.destroy();
});

test('TOPCLAMP 2. 붙는 조건: 데스크 2배 줌(topbar=52px)·2분할 집중 보기(top=0)·카드 바닥 추종·소수점 정렬', () => {
  // Normal card below topbar + barHeight (84px) -> NOT clamped
  const normal = CardChromeLayer.computeChromeLayoutState(
    { left: 100, top: 120, right: 600, bottom: 520, width: 500, height: 400 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false, topClamp: true },
  );
  assert.equal(normal.visible, true);
  assert.equal(normal.topEdgeClipped, false);
  assert.equal(normal.topClamped, false);
  assert.equal(normal.dockInsideTop, false);
  assert.equal(normal.barTopOffset, null);

  // Card top just under topbar (top=60, natural bar top=28 < 52) -> clamps to 52 (offset=-8)
  const partial = CardChromeLayer.computeChromeLayoutState(
    { left: 100, top: 60, right: 600, bottom: 460, width: 500, height: 400 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false, topClamp: true },
  );
  assert.equal(partial.visible, true);
  assert.equal(partial.topClamped, true);
  assert.equal(partial.dockInsideTop, true);
  assert.equal(partial.barTopOffset, -8);

  // 2x zoom card with top far above viewport (top=-200, bottom=880) -> clamps to 52 (offset=252)
  const zoomed = CardChromeLayer.computeChromeLayoutState(
    { left: 40, top: -200, right: 984, bottom: 880, width: 944, height: 1080 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false, topClamp: true },
  );
  assert.equal(zoomed.visible, true);
  assert.equal(zoomed.topClamped, true);
  assert.equal(zoomed.dockInsideTop, true);
  assert.equal(zoomed.barTopOffset, 252);

  // Card scrolling nearly off top (top=-380, bottom=70 -> only 18px left below topbar) -> bar bottom sticks to card bottom (70), bar top=38
  const slidingOut = CardChromeLayer.computeChromeLayoutState(
    { left: 100, top: -380, right: 600, bottom: 70, width: 500, height: 450 },
    { viewportWidth: 1280, viewportHeight: 720, focusMode: false, topClamp: true },
  );
  assert.equal(slidingOut.visible, true);
  assert.equal(slidingOut.topClamped, true);
  assert.equal(slidingOut.barTopOffset, 418, '38 - (-380) = 418 so barBottom === cardBottom (70) and never sticks below card');

  // 2-split focus view (focusMode=true, topLimit=0, card top=0) -> clamps inside top edge (y=0..32, offset=0)
  const split = CardChromeLayer.computeChromeLayoutState(
    { left: 0, top: 0, right: 638, bottom: 668, width: 638, height: 668 },
    { viewportWidth: 1280, viewportHeight: 720, fullscreen: true, focusMode: true, topClamp: true },
  );
  assert.equal(split.visible, true);
  assert.equal(split.topClamped, true);
  assert.equal(split.dockInsideTop, true);
  assert.equal(split.barTopOffset, 0);

  // Controller DOM & sub-pixel zero-drift check
  const env = createMockEnv();
  env.addCard({ id: 'card-frac', rect: { left: 40, top: -199.95, width: 944, height: 1080 }, zIndex: 40020 });
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state: { pan: { x: 0, y: 0 }, zoom: 2, activeEntityId: 'card-frac', cardFullscreen: null },
    initialEnabled: true,
    initialTopClamp: true,
  });
  ctrl.syncNow();
  assert.equal(env.doc.documentElement.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMP_ROOT_ATTR), '1');
  const item = ctrl.getItemForCard('card-frac');
  const bar = item.querySelector('.egd-card-chrome-bar');
  assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1');
  assert.equal(item.getAttribute('data-dock-inside-top'), '1');
  const itemTopNum = parseFloat(item.style.top);
  const barTopNum = parseFloat(bar.style.top);
  assert.ok(Math.abs((itemTopNum + barTopNum) - 52) < 1e-6, `item.top(${itemTopNum}) + bar.top(${barTopNum}) === 52`);
  ctrl.destroy();
});

test('TOPCLAMP 3. 숨는 조건: 카드가 4변 어느 쪽이든 화면 밖으로 완전히 나가면 바도 숨김 + 동적 토글 복원', () => {
  const cases = [
    ['desk: completely behind/above topbar (bottom=52)', { left: 100, top: -448, right: 600, bottom: 52, width: 500, height: 500 }, false],
    ['desk: completely above viewport (bottom=-10, inside old 64px margin)', { left: 100, top: -510, right: 600, bottom: -10, width: 500, height: 500 }, false],
    ['focus: completely above top edge (bottom=0)', { left: 0, top: -600, right: 638, bottom: 0, width: 638, height: 600 }, true],
    ['completely off left (right=0)', { left: -500, top: -100, right: 0, bottom: 500, width: 500, height: 600 }, false],
    ['completely off right (left=1280)', { left: 1280, top: -100, right: 1780, bottom: 500, width: 500, height: 600 }, false],
    ['completely below bottom (top=720)', { left: 100, top: 720, right: 600, bottom: 1220, width: 500, height: 500 }, false],
  ];
  for (const [label, rect, focusMode] of cases) {
    const layout = CardChromeLayer.computeChromeLayoutState(rect, {
      viewportWidth: 1280,
      viewportHeight: 720,
      focusMode,
      topClamp: true,
    });
    assert.equal(layout.visible, false, `${label}: visible must be false`);
    assert.equal(layout.topClamped, false, `${label}: topClamped must be false`);
    assert.equal(layout.barTopOffset, null, `${label}: barTopOffset must be null`);
  }

  // Controller end-to-end hide + dynamic toggle off restoration
  const env = createMockEnv();
  const card = env.addCard({ id: 'card-move', rect: { left: 100, top: -200, width: 500, height: 600 }, zIndex: 40020 });
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state: { pan: { x: 0, y: 0 }, zoom: 2, activeEntityId: 'card-move', cardFullscreen: null },
    initialEnabled: true,
    initialTopClamp: true,
  });
  ctrl.syncNow();
  const item = ctrl.getItemForCard('card-move');
  const bar = item.querySelector('.egd-card-chrome-bar');
  assert.equal(item.hidden, false);
  assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1');

  // Move completely above topbar -> hidden
  card._mockRect = { left: 100, top: -600, width: 500, height: 600, right: 600, bottom: 0 };
  ctrl.syncNow();
  assert.equal(item.hidden, true, 'item hidden when card fully exits viewport');

  // Move back partially visible -> clamped again
  card._mockRect = { left: 100, top: -200, width: 500, height: 600, right: 600, bottom: 400 };
  ctrl.syncNow();
  assert.equal(item.hidden, false);
  assert.equal(bar.style.top, '252px');

  // Toggle flag OFF dynamically -> cleanly restores unclamped DOM
  ctrl.setTopClampEnabled(false);
  ctrl.syncNow();
  assert.equal(env.doc.documentElement.hasAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMP_ROOT_ATTR), false);
  assert.equal(item.hasAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), false);
  assert.equal(item.getAttribute('data-dock-inside-top'), '0');
  assert.equal(bar.style.top, '');
  ctrl.destroy();
});

test('TOPCLAMP 4. 가림 판정: 붙은 위치 기준 clip-path·data-chrome-occluded·PERFOCC3 세로 팬 재계산·오버레이 비겹침', () => {
  // Pure computeChromeOcclusion with barTopOffset
  const backTarget = {
    card: { id: 'back' },
    screenRect: { left: 100, top: -200, width: 500, height: 600, right: 600, bottom: 400 },
    z: 10,
    order: 0,
  };
  // Occluder ONLY at the old unclamped bar position (viewport y = -232..-200, above viewport) -> NOT occluded!
  const occAtOldBar = [{
    card: { id: 'front-old' },
    screenRect: { left: 150, top: -240, width: 300, height: 40, right: 450, bottom: -200 },
    z: 20,
    order: 1,
  }];
  const resOldOnly = CardChromeLayer.computeChromeOcclusion(backTarget, occAtOldBar, { barHeight: 32, barTopOffset: 252 });
  assert.equal(resOldOnly.occluded, false, 'higher card at offscreen old bar position does not falsely occlude clamped bar');
  assert.equal(resOldOnly.clipPath, '');

  // Occluder strictly behind topbar (viewport y = 0..51, above clamped bar at 52..84) -> NOT occluded!
  const occAboveTopLimit = [{
    card: { id: 'front-topbar' },
    screenRect: { left: 150, top: 0, width: 300, height: 51, right: 450, bottom: 51 },
    z: 20,
    order: 1,
  }];
  const resAbove = CardChromeLayer.computeChromeOcclusion(backTarget, occAboveTopLimit, { barHeight: 32, barTopOffset: 252 });
  assert.equal(resAbove.occluded, false, 'higher card strictly above clamped bar top (y=52) does not occlude');

  // Occluder overlapping the clamped bar (viewport y = 40..140 -> overlaps y=52..84, item-local y=252..340) -> occluded!
  const occOnClamped = [{
    card: { id: 'front-clamped' },
    screenRect: { left: 200, top: 40, width: 200, height: 100, right: 400, bottom: 140 },
    z: 20,
    order: 1,
  }];
  const resOnClamped = CardChromeLayer.computeChromeOcclusion(backTarget, occOnClamped, { barHeight: 32, barTopOffset: 252 });
  assert.equal(resOnClamped.occluded, true);
  assert.equal(resOnClamped.holes.length, 1);
  assert.deepEqual(resOnClamped.holes[0], { left: 100, top: 252, right: 300, bottom: 340 });
  assert.match(resOnClamped.clipPath, /^polygon\(evenodd,/);

  // Controller end-to-end PERFOCC3 pan test: vertical pan moves front card onto clamped bar -> clip-path updates
  const env = createMockEnv();
  const state = { pan: { x: 0, y: 0 }, zoom: 2, activeEntityId: 'card-back', cardFullscreen: null };
  const backCard = env.addCard({ id: 'card-back', rect: { left: 100, top: -200, width: 500, height: 600 }, zIndex: 40010, active: true });
  const frontCard = env.addCard({ id: 'card-front', rect: { left: 250, top: -40, width: 200, height: 80 }, zIndex: 40020 });
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    initialEnabled: true,
    initialTopClamp: true,
  });
  const overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: ctrl.host,
    state,
    initialEnabled: true,
  });
  ctrl.setSyncPartner(overlays);

  // Frame 1: frontCard is at viewport y=-40..40 (strictly above clamped bar at 52..84) -> NOT occluded
  ctrl.syncNow();
  const backItem = ctrl.getItemForCard('card-back');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(backItem.style.clipPath || '', '');

  // Quickbar check: when backCard is active and fills viewport vertically (top=-200, bottom=900),
  // quickbar pinned-top shifts below clamped bar (52+32+8 = 92) so it never covers the clamped bar!
  backCard._mockRect = { left: 100, top: -200, width: 500, height: 1100, right: 600, bottom: 900 };
  ctrl.syncNow();
  const qb = env.doc.getElementById(CardChromeOverlays.CARD_CHROME_QUICKBAR_ID);
  assert.equal(qb.hidden, false);
  const qbTop = parseFloat(qb.style.top);
  assert.ok(qbTop >= 92, `quickbar top (${qbTop}) stays below clamped bar bottom (84) + gap (8)`);

  // Frame 2: pure vertical pan down by +40px -> backCard top=-160 (clamped bar still 52..84, barTopOffset=212),
  // frontCard moves to viewport y=0..80 (NOW overlapping clamped bar 52..80!) -> MUST recompute and occlude!
  state.pan.y = 40;
  backCard._mockRect = { left: 100, top: -160, width: 500, height: 1100, right: 600, bottom: 940 };
  frontCard._mockRect = { left: 250, top: 0, width: 200, height: 80, right: 450, bottom: 80 };
  ctrl.syncNow();
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'vertical pan onto clamped bar must recompute occlusion');
  assert.match(backItem.style.clipPath, /^polygon\(evenodd,/);

  overlays.destroy();
  ctrl.destroy();
});

test('TOPCLAMP 5. 2분할 집중 보기(결정 25번 대안 (나)): 꺼짐=위 여백 32px, 켜짐=위 여백 0 + 카드 윗변 안쪽 바', () => {
  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.match(surfaceJs, /let cardChromeTopClampCapEnabled = false;/);
  assert.match(surfaceJs, /function cardChromeTopClampOn\(\)/);
  assert.match(
    surfaceJs,
    /const splitChromeClearance = \(typeof cardChromeLayerOn === 'function' && cardChromeLayerOn\(\)\s*&& !\(typeof cardChromeTopClampOn === 'function' && cardChromeTopClampOn\(\)\)/,
    '2-split removes 32px top clearance only when cardChromeTopClampOn() is true',
  );

  // Verify split geometry math for OFF vs ON (1280x720, bottom pill clearance 56px)
  const safe = { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  const worldOrigin = { x: 100, y: 100 };
  const pillClearance = 56;

  const offSafe = CameraFocus.applyChromeBarTopClearance(safe, {
    chromeBarHeight: 32,
    topGap: 0,
    bottomClearance: pillClearance,
  });
  const offFrames = FocusStage.computeCrispFocusSplitFrames(worldOrigin, offSafe, 0.5);

  const onSafe = CameraFocus.applyChromeBarTopClearance(safe, {
    chromeBarHeight: 0,
    topGap: 0,
    bottomClearance: pillClearance,
  });
  const onFrames = FocusStage.computeCrispFocusSplitFrames(worldOrigin, onSafe, 0.5);

  assert.equal(offSafe.top, 32, 'flag OFF keeps 32px top clearance');
  assert.equal(onSafe.top, 0, 'flag ON starts split cards at y=0');
  assert.equal(onFrames.primary.height - offFrames.primary.height, 32, 'flag ON recovers 32px vertical content height');
  assert.equal(onFrames.secondary.height - offFrames.secondary.height, 32);

  // With flag ON, both split panes clamp their chrome bars at y=0..32 (barTopOffset=0)
  const env = createMockEnv();
  const state = {
    pan: onFrames.camera.pan,
    zoom: onFrames.camera.zoom,
    activeEntityId: 'split-a',
    cardFullscreen: { cardId: 'split-a', mode: 'focus', split: { cardId: 'split-b' } },
  };
  env.addCard({ id: 'split-a', rect: { left: 0, top: 0, width: onFrames.primary.width, height: onFrames.primary.height }, zIndex: 40020, fullscreen: true, active: true });
  env.addCard({ id: 'split-b', rect: { left: onFrames.primary.width + 4, top: 0, width: onFrames.secondary.width, height: onFrames.secondary.height }, zIndex: 40020, fullscreen: true });
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    initialEnabled: true,
    initialTopClamp: true,
  });
  ctrl.syncNow();
  for (const id of ['split-a', 'split-b']) {
    const item = ctrl.getItemForCard(id);
    const bar = item.querySelector('.egd-card-chrome-bar');
    assert.equal(item.hidden, false);
    assert.equal(item.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1');
    assert.equal(item.getAttribute('data-dock-inside-top'), '1');
    assert.equal(item.style.top, '0px');
    assert.equal(bar.style.top, '0px');
  }
  ctrl.destroy();
});

test('TOPCLAMP 6. CSS 블록 가드레일: 불투명 배경(반투명 금지)·--egd-* 토큰·스코프·위치', () => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const begin = '/* EGD-DESIGN-V9-TOPCLAMP-BEGIN */';
  const end = '/* EGD-DESIGN-V9-TOPCLAMP-END */';
  const virtualEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const iBegin = css.indexOf(begin);
  const iEnd = css.indexOf(end);
  const iVirtualEnd = css.indexOf(virtualEnd);
  assert.ok(iBegin > 17856 && iEnd > iBegin && iVirtualEnd > iEnd, 'TOPCLAMP block placed inside EGD-DESIGN-VIRTUAL before END');
  const block = css.slice(iBegin, iEnd + end.length);
  assert.match(block, /:root\.egd-design-virtual\[data-egd-chrome-top-clamp="1"\]/);
  assert.match(block, /background:\s*var\(--egd-surface-elevated\);/, 'solid opaque background (no translucency)');
  assert.match(block, /border-bottom:\s*1px solid var\(--egd-outline\);/);
  assert.doesNotMatch(block, /opacity\s*:|backdrop-filter|rgba\(|hsla\(|outline\s*:\s*none/i, 'no translucency or outline:none');
});
