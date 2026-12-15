// 임시 이름 (Lane OCCDIM-B 선택지 (a), 2026-12-16): 별도 플래그 없이 흐림 켬 경로(holesIntersectChromeBar / syncDimEntry)의
// 기본 여유를 1/120px(Gecko app unit 1/60px 의 절반, 엄격 비교 >)로 적용한 회귀 시험.
// - 별도 플래그·능력·컨트롤러 토글이 없고, 흐림 꺼짐(EGDESK_CHROME_OCCLUDED_BAR_DIM 꺼짐) 경로는 syncDimEntry 에 진입하지 않아 byte 동일하다.
// - 도우미 경계: 겹침 0, 2.8e-14, 6.8e-6, 2^-16, 2.2e-5, 8.5e-4, 1/120px 는 거짓, 실제 1 app unit(1/60px)은 참(위·아래 경계, 상단 고정 y 오프셋 포함).
// - 흐림 켬: 글라이드 끝 투영 오차(1-2^-24, 1-2.36e-5)와 팬 부동소수 오차로 생기던 0px² 일시 복제가 0회(캐시 꺼짐·켬 모두).
// - 진짜 흐림(보이는 넓이 > 0, 4px 여유 띠, 실제 1/60px 겹침)과 clip-path·가려짐 표시는 그대로 유지된다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');

// Gecko 레이아웃은 app unit(1/60 CSS px) 정수로 위치를 잡으므로 getBoundingClientRect 가장자리는 이 격자 위에 있다.
const APP_UNITS_PER_PX = 60;
const snapAppUnit = (v) => Math.round(v * APP_UNITS_PER_PX) / APP_UNITS_PER_PX;
// 글라이드 끝처럼 1 에 아주 가까운 배율(1 - 2^-24). 투영 높이 344 * z = 343.99997949…
const NEAR_ONE_ZOOM = 1 - 2 ** -24;
// 관측 최대 투영 오차(8.5e-4px)에 가까운 배율(1 - 2.36e-5 -> 36 * 2.36e-5 = 8.496e-4px).
const MAX_OBSERVED_ERR_ZOOM = 1 - 2.36e-5;

function makeElement(tagName, { id = '', className = '' } = {}) {
  const attrs = new Map();
  const classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  const el = {
    tagName: tagName.toUpperCase(),
    localName: tagName.toLowerCase(),
    id,
    hidden: false,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      getPropertyValue(k) { return this[k] || ''; },
      removeProperty(k) { delete this[k]; },
    },
    children: [],
    parentNode: null,
    get parentElement() { return this.parentNode; },
    isConnected: false,
    textContent: '',
    title: '',
    offsetWidth: 0,
    offsetHeight: 0,
    offsetLeft: 0,
    offsetTop: 0,
    get className() { return [...classSet].join(' '); },
    set className(v) {
      classSet.clear();
      for (const s of String(v || '').split(/\s+/)) if (s) classSet.add(s);
    },
    classList: {
      add(...names) { names.forEach(n => classSet.add(n)); },
      remove(...names) { names.forEach(n => classSet.delete(n)); },
      contains(name) { return classSet.has(name); },
      toggle(name, force) {
        const next = force === undefined ? !classSet.has(name) : Boolean(force);
        if (next) classSet.add(name);
        else classSet.delete(name);
        return next;
      },
    },
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = s;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      if (!this.children.includes(child)) this.children.push(child);
      child.parentNode = this;
      const setConn = (n, conn) => {
        n.isConnected = conn;
        for (const ch of n.children || []) setConn(ch, conn);
      };
      setConn(child, this.isConnected);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) if (n) this.appendChild(n);
    },
    insertBefore(child, ref) {
      if (child.parentNode) {
        const prevIdx = child.parentNode.children.indexOf(child);
        if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
      }
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      child.parentNode = this;
      const setConn = (n, conn) => {
        n.isConnected = conn;
        for (const ch of n.children || []) setConn(ch, conn);
      };
      setConn(child, this.isConnected);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.isConnected = false;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
    matches(sel) {
      return sel.split(',').map(s => s.trim()).some((part) => {
        if (part.startsWith('.')) return classSet.has(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part.startsWith('[data-testid="')) return this.getAttribute('data-testid') === part.slice(14, -2);
        return this.localName === part.toLowerCase();
      });
    },
    querySelector(sel) {
      for (const ch of this.children) {
        if (ch.matches(sel)) return ch;
        const found = ch.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const s = String(sel || '').trim();
      if (s.startsWith(':scope > ')) {
        const rest = s.slice(':scope > '.length).trim();
        return this.children.filter(ch => ch.matches(rest));
      }
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(s)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  return el;
}

function createFakeMutationObserverClass() {
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
    }
    observe(target, opts) { this.targets.push({ target, opts }); }
    disconnect() { this.targets = []; }
    takeRecords() { return []; }
  }
  return FakeMutationObserver;
}

// 뒤 카드(아래, 위젯 artboard 와 같은 464×284)와 앞 카드(위). 앞 카드 아래 끝이 뒤 카드 위 끝보다 정확히 36px(= 바 32 + 4) 위라서
// 실측 사각형으로는 구멍 아래 끝이 바 띠 위 경계와 같은 -36(겹치지 않음), 투영 오차가 있으면 -35.99999…가 된다.
const BACK = { id: 'card-back', x: 0, y: 380, w: 464, h: 284, z: 10 };
const FRONT = { id: 'card-front', x: 0, y: 0, w: 404, h: 344, z: 11 };

function createOccDimFixture({ occlusionCache, occludedBarDim = true, frontHeight = FRONT.h, panY = 100 }) {
  const FakeMutationObserver = createFakeMutationObserverClass();
  const root = makeElement('html', { className: 'egd-design-virtual' });
  root.isConnected = true;
  const viewport = makeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeElement('div', { id: 'egd-canvas-layer' });
  root.appendChild(viewport);
  viewport.appendChild(layer);

  const camera = { pan: { x: 100, y: panY }, zoom: 1 };
  const setLayerTransform = () => {
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  };
  setLayerTransform();
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });

  const gbcr = { cards: 0 };
  const makeCard = ({ id, x, y, w, h, z }) => {
    const card = makeElement('div', { id, className: 'egd-canvas-card' });
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${w}px`;
    card.style.height = `${h}px`;
    card.style.zIndex = String(z);
    const hdr = makeElement('div', { className: 'egd-card-header' });
    const title = makeElement('span', { className: 'egd-desk-window-identity' });
    title.textContent = id;
    hdr.appendChild(title);
    card.appendChild(hdr);
    card.getBoundingClientRect = () => {
      gbcr.cards += 1;
      const wx = parseFloat(card.style.left) || 0;
      const wy = parseFloat(card.style.top) || 0;
      const ww = parseFloat(card.style.width) || 0;
      const wh = parseFloat(card.style.height) || 0;
      const l = snapAppUnit(camera.pan.x + wx * camera.zoom);
      const t = snapAppUnit(camera.pan.y + wy * camera.zoom);
      const r = snapAppUnit(camera.pan.x + (wx + ww) * camera.zoom);
      const b = snapAppUnit(camera.pan.y + (wy + wh) * camera.zoom);
      return { left: l, top: t, width: r - l, height: b - t, right: r, bottom: b };
    };
    return card;
  };
  const back = makeCard(BACK);
  const front = makeCard({ ...FRONT, h: frontHeight });
  layer.appendChild(back);
  layer.appendChild(front);

  const byId = new Map([
    ['egd-canvas-viewport', viewport],
    ['egd-canvas-layer', layer],
    [BACK.id, back],
    [FRONT.id, front],
  ]);
  const doc = {
    documentElement: root,
    head: root,
    createElement: (tag) => makeElement(tag),
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      const walk = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children || []) {
          const f = walk(ch);
          if (f) return f;
        }
        return null;
      };
      return walk(root);
    },
  };

  const rafQueue = [];
  let nextRaf = 1;
  const timers = new Map();
  let nextTimer = 1;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame(cb) {
      const id = nextRaf++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex(r => r.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    setTimeout(cb) {
      const id = nextTimer++;
      timers.set(id, cb);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    getComputedStyle(el) {
      return {
        visibility: el?.style?.visibility || 'visible',
        opacity: el?.style?.opacity ?? '1',
        zIndex: el?.style?.zIndex || 'auto',
      };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const state = {
    activeEntityId: null,
    pan: camera.pan,
    zoom: camera.zoom,
    cardFullscreen: null,
    boards: { activeProjectionId: 'board-a', projections: {} },
    boardSelectionRevision: 1,
  };

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialOcclusionCache: occlusionCache,
    initialOccludedBarDim: occludedBarDim,
    isLookOn: () => true,
    cameraSettleMs: 200,
  });

  const flushRaf = () => {
    let guard = 0;
    while (rafQueue.length > 0 && guard < 50) {
      guard += 1;
      rafQueue.shift().cb();
    }
  };
  const fireSettle = () => {
    const cbs = [...timers.values()];
    timers.clear();
    for (const cb of cbs) cb();
    flushRaf();
    return cbs.length;
  };
  const read = () => {
    const item = ctrl.getItemForCard(BACK.id);
    const dim = ctrl.getDimItemForCard(BACK.id);
    return {
      rootDimAttr: root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR),
      clipPath: item?.style?.clipPath || '',
      occluded: item?.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
      dim: Boolean(dim && dim.isConnected && !dim.hidden),
      dimCount: ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').filter(n => !n.hidden).length,
    };
  };
  const glideEndFrame = (zoom = NEAR_ONE_ZOOM) => {
    camera.zoom = zoom;
    state.zoom = zoom;
    setLayerTransform();
    ctrl.syncCameraNow();
  };
  const panFast = (dx, dy) => {
    camera.pan.x += dx;
    camera.pan.y += dy;
    setLayerTransform();
    ctrl.syncCameraNow();
  };
  return {
    ctrl,
    root,
    camera,
    gbcr,
    timers,
    flushRaf,
    fireSettle,
    read,
    glideEndFrame,
    panFast,
    destroy() { ctrl.destroy(); },
  };
}

test('1. OCCDIM-B choice (a): zero extra flag wiring; epsilon lives solely in dim-ON path and dim-OFF path stays byte-identical', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX, 1 / 120);
  // 선택지 (a): 별도 플래그·능력·컨트롤러 API 가 없다(새 임시 이름 0)
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_FLAG, undefined);
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_CAPABILITY, undefined);
  assert.equal(CardChromeLayer.isChromeOccludedBarDimEpsCapEnabled, undefined);

  for (const rel of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/resources/EGDeskCardChromeLayer.sys.mjs',
  ]) {
    const src = appSrc(rel);
    assert.equal(src.includes('EGDESK_CHROME_OCCLUDED_BAR_DIM_EPS'), false, `${rel}: no extra env flag`);
    assert.equal(src.includes('chromeOccludedBarDimEps'), false, `${rel}: no extra capability`);
  }

  const layerSrc = appSrc('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  assert.ok(layerSrc.includes('if (occludedBarDim || entry.dim) {'), 'syncDimEntry call stays gated behind occludedBarDim || entry.dim');

  // 흐림 꺼짐(기본) 컨트롤러는 dim 항목·속성을 전혀 만들지 않고, clip-path/occluded 도 변하지 않는다.
  for (const cache of [false, true]) {
    const fxOff = createOccDimFixture({ occlusionCache: cache, occludedBarDim: false });
    try {
      assert.equal(fxOff.ctrl.isOccludedBarDim(), false);
      assert.equal(fxOff.ctrl.isOccludedBarDimEps, undefined);
      assert.equal(fxOff.ctrl.setOccludedBarDimEps, undefined);
      fxOff.ctrl.syncNow();
      const s0 = fxOff.read();
      assert.equal(s0.rootDimAttr, null);
      assert.equal(s0.dim, false);
      assert.equal(s0.dimCount, 0);
      assert.equal(s0.occluded, '1');
      for (const z of [NEAR_ONE_ZOOM, 0.9, 0.85]) {
        fxOff.glideEndFrame(z);
        assert.equal(fxOff.read().dim, false, `dim OFF cache=${cache} zoom=${z} fast: no dim`);
        assert.equal(fxOff.read().dimCount, 0);
        fxOff.fireSettle();
        assert.equal(fxOff.read().dim, false, `dim OFF cache=${cache} zoom=${z} settled: no dim`);
        assert.equal(fxOff.read().dimCount, 0);
        assert.equal(fxOff.read().rootDimAttr, null);
      }
    } finally {
      fxOff.destroy();
    }
  }
});

test('2. OCCDIM-B helper boundary: default 1/120px with > ignores 0..8.5e-4px projection errors and keeps 1/60px real overlap on both strip edges (normal & top-clamped)', () => {
  const H = CardChromeLayer.holesIntersectChromeBar;
  const E = CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX;
  assert.equal(E, 1 / 120);
  const hole = (top, bottom) => [{ left: 0, top, right: 404, bottom }];

  const ignoredOverlaps = [0, 2.8e-14, 6.8e-6, 2 ** -16, 2.2e-5, 8.5e-4, 1 / 120];
  const acceptedOverlaps = [1 / 60, 0.02, 0.5, 4, 20];

  const strips = [
    { label: 'normal barH=32 [-36, 0]', barH: 32, offset: null, top: -36, bottom: 0 },
    { label: 'compact barH=24 [-28, 0]', barH: 24, offset: null, top: -28, bottom: 0 },
    { label: 'top-clamped offset=10 [6, 46]', barH: 32, offset: 10, top: 6, bottom: 46 },
    { label: 'top-clamped offset=202 [198, 238]', barH: 32, offset: 202, top: 198, bottom: 238 },
  ];

  for (const s of strips) {
    for (const d of ignoredOverlaps) {
      assert.equal(H(hole(s.top - 20, s.top + d), s.barH, s.offset), false, `${s.label} top edge +${d}px -> false`);
      assert.equal(H(hole(s.bottom - d, s.bottom + 20), s.barH, s.offset), false, `${s.label} bottom edge -${d}px -> false`);
      // 음성 대조(explicit epsilon=0): 0 은 거짓, 양수 오차는 모두 참
      assert.equal(H(hole(s.top - 20, s.top + d), s.barH, s.offset, 0), d > 0, `${s.label} eps=0 top +${d}px`);
      assert.equal(H(hole(s.bottom - d, s.bottom + 20), s.barH, s.offset, 0), d > 0, `${s.label} eps=0 bottom -${d}px`);
    }
    for (const d of acceptedOverlaps) {
      assert.equal(H(hole(s.top - 20, s.top + d), s.barH, s.offset), true, `${s.label} top edge +${d}px -> true`);
      assert.equal(H(hole(s.bottom - d, s.bottom + 20), s.barH, s.offset), true, `${s.label} bottom edge -${d}px -> true`);
    }
  }

  // IEEE-754 검증: Gecko app-unit(1/60px) 격자 두 좌표를 뺀 실제 1 app unit 겹침은 1/60 + >= 에서 ULP 반올림으로 누락되지만 1/120 + > 에서는 전 구간 참이다.
  for (let pan = -400; pan <= 1200; pan += 19) {
    const backTop = snapAppUnit(pan + 380);
    const frontBot = Math.round((pan + 344) * APP_UNITS_PER_PX + 1) / APP_UNITS_PER_PX;
    const relBot = frontBot - backTop;
    assert.equal(H(hole(-48, relBot), 32, null), true, `app-unit 1-step overlap at pan=${pan} (relBot=${relBot}) stays true`);
  }

  // 비정상 epsilon 입력은 안전하게 0 으로 떨어져 실제 흐림을 억누르지 않는다.
  for (const bad of [NaN, -1, Infinity, '0.1', null]) {
    assert.equal(H(hole(-48, -36 + 2 ** -16), 32, null, bad), true, `invalid epsilon ${String(bad)} falls back to 0`);
  }
});

test('3. OCCDIM-B behavior: glide-end and pure-pan projection errors create 0 transient dim clones (cache off & on), while clip-path and occluded attr stay byte-identical to dim-OFF', () => {
  for (const cache of [false, true]) {
    for (const [zoom, panY, label] of [
      [NEAR_ONE_ZOOM, 100, '1-2^-24 (~2.15e-6px)'],
      [MAX_OBSERVED_ERR_ZOOM, 100.004, '1-2.36e-5 (~8.5e-4px)'],
    ]) {
      // 음성 대조: 투영 사각형이 실제로 -36 경계를 넘는 오차를 만들어, 기존 epsilon=0 이라면 참이었음을 증명한다.
      const projGap = 36 * zoom;
      const projHole = [{ left: 0, top: -380 * zoom, right: 404 * zoom, bottom: -projGap }];
      assert.equal(CardChromeLayer.holesIntersectChromeBar(projHole, 32, null, 0), true, `${label}: old eps=0 would have fired transiently`);
      assert.equal(CardChromeLayer.holesIntersectChromeBar(projHole, 32, null), false, `${label}: default 1/120px suppresses sub-app-unit error`);

      const fxOn = createOccDimFixture({ occlusionCache: cache, occludedBarDim: true, panY });
      const fxOff = createOccDimFixture({ occlusionCache: cache, occludedBarDim: false, panY });
      try {
        fxOn.ctrl.syncNow();
        fxOff.ctrl.syncNow();
        const s0On = fxOn.read();
        const s0Off = fxOff.read();
        assert.equal(s0On.dim, false, `cache=${cache} ${label} start: no dim`);
        assert.equal(s0On.clipPath, s0Off.clipPath, `cache=${cache} ${label} start: clipPath matches dim-OFF`);
        assert.equal(s0On.occluded, s0Off.occluded, `cache=${cache} ${label} start: occluded matches dim-OFF`);

        fxOn.glideEndFrame(zoom);
        fxOff.glideEndFrame(zoom);
        const gOn = fxOn.read();
        const gOff = fxOff.read();
        assert.equal(gOn.dim, false, `cache=${cache} ${label} glide: 0 transient dim clones`);
        assert.equal(gOn.dimCount, 0);
        assert.equal(gOn.clipPath, gOff.clipPath, `cache=${cache} ${label} glide: clipPath matches dim-OFF`);
        assert.equal(gOn.occluded, gOff.occluded, `cache=${cache} ${label} glide: occluded matches dim-OFF`);

        fxOn.fireSettle();
        fxOff.fireSettle();
        const eOn = fxOn.read();
        const eOff = fxOff.read();
        assert.equal(eOn.dim, false, `cache=${cache} ${label} settled: no dim`);
        assert.equal(eOn.dimCount, 0);
        assert.equal(eOn.clipPath, eOff.clipPath, `cache=${cache} ${label} settled: clipPath matches dim-OFF`);
        assert.equal(eOn.occluded, eOff.occluded, `cache=${cache} ${label} settled: occluded matches dim-OFF`);

        // 배율 1 순수 팬 중 배정밀도 오차(2.8e-14px 급)에서도 일시 복제 없음
        fxOn.glideEndFrame(1);
        fxOn.fireSettle();
        for (const [dx, dy] of [[0.1, 0.3], [0.2, 0.1], [-0.3, -0.4]]) {
          fxOn.panFast(dx, dy);
          assert.equal(fxOn.read().dim, false, `cache=${cache} pan(${dx},${dy}): no transient dim`);
        }
      } finally {
        fxOn.destroy();
        fxOff.destroy();
      }
    }
  }
});

test('4. OCCDIM-B keeps real dims: painted bar overlap (z=0.85), 4px margin overlap (z=0.9), and exact 1 app unit (1/60px) overlap all dim normally', () => {
  for (const cache of [false, true]) {
    for (const [zoom, label] of [[0.85, 'painted bar overlap'], [0.9, '4px margin overlap']]) {
      const fxOn = createOccDimFixture({ occlusionCache: cache, occludedBarDim: true });
      const fxOff = createOccDimFixture({ occlusionCache: cache, occludedBarDim: false });
      try {
        fxOn.ctrl.syncNow();
        fxOff.ctrl.syncNow();
        fxOn.glideEndFrame(zoom);
        fxOff.glideEndFrame(zoom);
        assert.equal(fxOn.read().dim, true, `cache=${cache} ${label} fast: dimmed`);
        assert.equal(fxOn.read().dimCount, 1);
        assert.equal(fxOff.read().dim, false, `cache=${cache} ${label} fast: dim-OFF stays undimmed`);
        assert.equal(fxOn.read().clipPath, fxOff.read().clipPath, `cache=${cache} ${label} fast: clipPath matches dim-OFF`);
        assert.equal(fxOn.read().occluded, fxOff.read().occluded, `cache=${cache} ${label} fast: occluded matches dim-OFF`);

        fxOn.fireSettle();
        fxOff.fireSettle();
        assert.equal(fxOn.read().dim, true, `cache=${cache} ${label} settled: dimmed`);
        assert.equal(fxOn.read().dimCount, 1);
        assert.equal(fxOff.read().dim, false, `cache=${cache} ${label} settled: dim-OFF stays undimmed`);
        assert.equal(fxOn.read().clipPath, fxOff.read().clipPath, `cache=${cache} ${label} settled: clipPath matches dim-OFF`);
        assert.equal(fxOn.read().occluded, fxOff.read().occluded, `cache=${cache} ${label} settled: occluded matches dim-OFF`);
      } finally {
        fxOn.destroy();
        fxOff.destroy();
      }
    }

    // 실제 1 app unit(1/60px) 겹침도 흐림 복제를 유지한다.
    const fx1au = createOccDimFixture({ occlusionCache: cache, occludedBarDim: true, frontHeight: FRONT.h + 1 / 60 });
    try {
      fx1au.ctrl.syncNow();
      assert.equal(fx1au.read().dim, true, `cache=${cache}: exact 1 app unit (1/60px) overlap stays dimmed`);
      assert.equal(fx1au.read().dimCount, 1);
    } finally {
      fx1au.destroy();
    }
  }
});
