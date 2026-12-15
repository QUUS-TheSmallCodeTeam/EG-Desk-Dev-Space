// 임시 이름 (Lane OCCDIM, 2026-12-15): EGDESK_CARD_CHROME_OCCLUSION_CACHE × EGDESK_CHROME_OCCLUDED_BAR_DIM 를 함께 켰을 때
// 가려진 카드의 흐림 복제(.egd-card-chrome-dim-item)가 정지 뒤에도, syncNow() 뒤에도 남던 결함의 재현·회귀 시험.
//
// 원인: 빠른 카메라 프레임(useFastCamera)은 월드 캐시 × 카메라 산술 투영 사각형으로 가림 구멍을 계산한다. 배율이 1 에 아주 가까운
// 값(글라이드 끝)이면 투영 높이에 1e-5 쯤 오차가 생겨 구멍 아래 끝이 -35.99998… 이 되고, holesIntersectChromeBar 의 바 띠 위 경계
// -(32+4) 를 넘어 흐림 복제가 생긴다. 그 뒤 실측 프레임(정지 후 1회 재측정, syncNow)은 Gecko app unit(1/60px) 격자 값이라
// 정확히 -36 이어야 하는데, 캐시 켬 경로는 허용 오차(1e-3) 순수 팬 재사용(방식 1)으로 투영 프레임의 구멍을 그대로 넘겨받았다.
// 캐시 꺼짐 경로는 같은 프레임에서 사각형 정확 비교(방식 2)가 달라짐을 보고 실측 사각형으로 다시 계산한다.
//
// 이 파일은 (1) 실제 컨트롤러로 같은 장면을 꺼짐/켬 두 벌 돌려 정지·syncNow 뒤 결과가 같은지(꺼짐 = 음성 대조),
// (2) 빠른 프레임 재사용(성능 경로)은 그대로인지, (3) 고치기 전 코드 조각(파일 안에 박은 기준 문자열)은 실측 프레임에서도
// 재사용을 허용하고 지금 조각은 막는지, 꺼짐 경로 조각은 기준과 같은지 확인한다. git show 는 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYER_SRC = fs.readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

// Gecko 레이아웃은 app unit(1/60 CSS px) 정수로 위치를 잡으므로 getBoundingClientRect 가장자리는 이 격자 위에 있다.
const APP_UNITS_PER_PX = 60;
const snapAppUnit = (v) => Math.round(v * APP_UNITS_PER_PX) / APP_UNITS_PER_PX;
// 글라이드 끝처럼 1 에 아주 가까운 배율(1 - 2^-24). 투영 높이 344 * z = 343.99997949…
const NEAR_ONE_ZOOM = 1 - 2 ** -24;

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
// 실측 사각형으로는 구멍 아래 끝이 바 띠 위 경계와 같은 -36(겹치지 않음), 투영 오차가 있으면 -35.99999…(겹침)이 된다.
const BACK = { id: 'card-back', x: 0, y: 380, w: 464, h: 284, z: 10 };
const FRONT = { id: 'card-front', x: 0, y: 0, w: 404, h: 344, z: 11 };

function createOccDimFixture({ occlusionCache }) {
  const FakeMutationObserver = createFakeMutationObserverClass();
  const root = makeElement('html', { className: 'egd-design-virtual' });
  root.isConnected = true;
  const viewport = makeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeElement('div', { id: 'egd-canvas-layer' });
  root.appendChild(viewport);
  viewport.appendChild(layer);

  const camera = { pan: { x: 100, y: 100 }, zoom: 1 };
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
  const front = makeCard(FRONT);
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
    initialOccludedBarDim: true,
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
  // 정지 후 1회 재측정 타이머(scheduleCameraSettleSync)를 지금 실행하고, 그 타이머가 예약한 rAF 동기화까지 돌린다.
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
      clipPath: item?.style?.clipPath || '',
      occluded: item?.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
      dim: Boolean(dim && dim.isConnected && !dim.hidden),
      dimCount: ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').filter(n => !n.hidden).length,
    };
  };
  // 글라이드 끝 프레임: 배율이 1 에 아주 가까워진 상태에서 apply() 의 syncCameraNow(빠른 카메라 경로) 1회.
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

const withPair = (fn) => {
  const off = createOccDimFixture({ occlusionCache: false });
  const on = createOccDimFixture({ occlusionCache: true });
  try {
    assert.equal(off.ctrl.isOcclusionCacheEnabled(), false);
    assert.equal(on.ctrl.isOcclusionCacheEnabled(), true);
    assert.equal(off.ctrl.isOccludedBarDim(), true);
    assert.equal(on.ctrl.isOccludedBarDim(), true);
    fn({ off, on });
  } finally {
    off.destroy();
    on.destroy();
  }
};

// 장면 시작: 배율 1 전체 동기화. 실측 사각형으로 구멍 아래 끝이 정확히 -36 → 가려짐 표시는 있지만 흐림 복제는 없다.
const startScene = ({ off, on }) => {
  off.ctrl.syncNow();
  on.ctrl.syncNow();
  const a = off.read();
  const b = on.read();
  assert.equal(a.occluded, '1', 'scene: back chrome bar region is occluded by the front card');
  assert.equal(a.dim, false, 'scene: exact -36 hole bottom does not touch the bar strip (no dim) at zoom 1');
  assert.deepEqual(b, a, 'scene: ON equals OFF at start');
};

// 글라이드 끝 프레임은 두 경로 모두 투영 사각형으로 계산한다.
// Lane OCCDIM-B(기본 여유 1/120px) 적용 후에는 2.15e-6px 투영 오차가 1/120px 미만이라 빠른 프레임에서도 일시 복제가 생기지 않는다.
const glideEnd = ({ off, on }) => {
  off.glideEndFrame();
  on.glideEndFrame();
  const a = off.read();
  const b = on.read();
  assert.equal(a.dim, false, 'glide end (fast frame): sub-1/120px projection error does not create a transient dim clone');
  assert.equal(a.dimCount, 0, 'glide end (fast frame): no transient .egd-card-chrome-dim-item');
  assert.deepEqual(b, a, 'glide end (fast frame): ON equals OFF (both compute from projected rects)');
  assert.ok(off.timers.size >= 1 && on.timers.size >= 1, 'fast frame schedules the one-shot settle re-measure');
};

test('1. OCCDIM repro: after a near-1x glide-end fast frame, the camera settle re-measure clears the dim clone with OCCLUSION_CACHE on, exactly like OFF (negative control)', () => {
  withPair(({ off, on }) => {
    startScene({ off, on });
    glideEnd({ off, on });

    off.fireSettle();
    on.ctrl.resetOcclusionCacheStats();
    on.fireSettle();
    const a = off.read();
    const b = on.read();
    assert.equal(a.dim, false, 'OFF negative control: settle re-measure (app-unit rects) recomputes -36 and removes the dim clone');
    assert.equal(a.dimCount, 0);
    assert.equal(b.dim, false, 'ON: settle re-measure must not keep the projected (-35.99999…) hole via tolerance pure-pan reuse');
    assert.equal(b.dimCount, 0, 'ON: no leftover .egd-card-chrome-dim-item');
    assert.deepEqual(b, a, 'ON equals OFF after settle (clip-path, data-chrome-occluded, dim)');
    const st = on.ctrl.getOcclusionCacheStats();
    assert.equal(st.purePanFrames, 0, 'ON settle frame does not take the tolerance pure-pan reuse');
    assert.ok(st.layerComputeCalls >= 1, `ON settle frame recomputes from real rects (got ${st.layerComputeCalls})`);
  });
});

test('2. OCCDIM repro: syncNow() right after the glide-end fast frame clears the dim clone with OCCLUSION_CACHE on, exactly like OFF', () => {
  withPair(({ off, on }) => {
    startScene({ off, on });
    glideEnd({ off, on });

    off.ctrl.syncNow();
    on.ctrl.resetOcclusionCacheStats();
    on.ctrl.syncNow();
    const a = off.read();
    const b = on.read();
    assert.equal(a.dim, false, 'OFF negative control: syncNow keeps dim cleared');
    assert.equal(b.dim, false, 'ON: syncNow keeps dim cleared');
    assert.deepEqual(b, a, 'ON equals OFF after syncNow');
    const st = on.ctrl.getOcclusionCacheStats();
    assert.equal(st.purePanFrames, 0, 'ON syncNow after fast frame does not take the tolerance pure-pan reuse');
    assert.ok(st.layerComputeCalls >= 1, `ON syncNow after fast frame recomputes from real rects (got ${st.layerComputeCalls})`);

    // 정지 타이머가 그 뒤에 돌아도(이미 실측 결과) 그대로다.
    off.fireSettle();
    on.fireSettle();
    assert.deepEqual(on.read(), off.read(), 'ON equals OFF after the later settle tick too');
    assert.equal(on.read().dim, false);
  });
});

test('3. OCCDIM keeps the fast-camera reuse path: pure pans after settle still do 0 layer recomputations with OCCLUSION_CACHE on, and the next settle again matches OFF', () => {
  withPair(({ off, on }) => {
    startScene({ off, on });
    glideEnd({ off, on });
    off.fireSettle();
    on.fireSettle();
    assert.deepEqual(on.read(), off.read(), 'settled state matches');

    on.ctrl.resetOcclusionCacheStats();
    for (let i = 0; i < 8; i += 1) {
      off.panFast(i < 4 ? 7 : -7, i < 4 ? 3 : -3);
      on.panFast(i < 4 ? 7 : -7, i < 4 ? 3 : -3);
    }
    const st = on.ctrl.getOcclusionCacheStats();
    assert.equal(st.layerComputeCalls, 0, 'ON fast pure pans reuse occlusion (perf path unchanged)');
    assert.ok(st.purePanFrames >= 8, `ON fast pure pans counted as pure-pan frames (got ${st.purePanFrames})`);

    // 다시 멈추면 두 경로 모두 실측 사각형으로 판정해 같은 결과(흐림 복제 없음).
    off.fireSettle();
    on.ctrl.resetOcclusionCacheStats();
    on.fireSettle();
    const a = off.read();
    const b = on.read();
    assert.equal(a.dim, false);
    assert.deepEqual(b, a, 'ON equals OFF at rest after pans');
    assert.ok(on.ctrl.getOcclusionCacheStats().layerComputeCalls >= 1, 'ON settle after fast frames recomputes approx (projected) entries');

    // 실측 프레임끼리는(카메라 그대로, 사각형 그대로) 정확 재사용이 계속된다.
    on.ctrl.resetOcclusionCacheStats();
    on.ctrl.syncNow();
    off.ctrl.syncNow();
    assert.equal(on.ctrl.getOcclusionCacheStats().layerComputeCalls, 0, 'ON real-rect frame after a real-rect frame reuses exact entries (mode 2)');
    assert.deepEqual(on.read(), off.read());
  });
});

// ---- 코드 조각 시험(지금 파일 + 파일 안 기준 조각) ----

const between = (src, start, end, label) => {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `${label}: start marker found`);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `${label}: end marker found`);
  return src.slice(i + start.length, j);
};
const evalExpr = (expr, ctx) => {
  const names = Object.keys(ctx);
  // eslint-disable-next-line no-new-func
  return Boolean(new Function(...names, `return (${expr});`)(...names.map(n => ctx[n])));
};

// 고치기 전(base 2350e3a5) 조각: 캐시 켬 순수 팬(방식 1) 진입 조건과 방식 2 카드별 재사용 조건.
const BASELINE_MODE1_GATE = 'sameStackHiddenPainted && occDirtyCards.size === 0';
const BASELINE_MODE2_REUSE = `!changedCards.has(m.card)
              && r.left === cached.l && r.top === cached.t && r.width === cached.w && r.height === cached.h
              && cached.bh === m.effectiveBarHeight && cached.bw === m.effectiveBarMinWidth && cached.bt === m.barTopOffset`;
// 꺼짐 경로 순수 팬(방식 1) 진입 조건과 카드별 재사용 조건: 고치기 전후 같아야 한다.
const BASELINE_OFF_MODE1_GATE = `} else if (sameStackHiddenPainted && occDirtyCards.size === 0
      && (prevOcc.panX !== camPanX || prevOcc.panY !== camPanY)) {`;
const BASELINE_OFF_MODE1_REUSE = `reuse = cached.bh === m.effectiveBarHeight && cached.bw === m.effectiveBarMinWidth && cached.bt === m.barTopOffset && r.width === cached.w && r.height === cached.h
                  && isOcclusionGridExactRect(r.left, r.top, r.width, r.height)
                  && isOcclusionGridExactRect(cached.l, cached.t, cached.w, cached.h)
                  && (r.left - cached.l) === panDx && (r.top - cached.t) === panDy;`;

test('4. OCCDIM code fragments: baseline gate admitted tolerance pure-pan reuse in real-rect frames (the gap); current gate admits it only in fast-camera frames; OFF fragments equal the baseline', () => {
  const block = between(LAYER_SRC, 'let occReuseMode = 0; // 임시 이름 (Lane PERFOCC3)', '        let panOk = true;', 'cache-on mode 1 gate');
  const ifLines = block.split('\n').map(s => s.trim()).filter(s => s.startsWith('if ('));
  assert.equal(ifLines[0], 'if (occlusionCacheEnabled) {', 'mode 1 gate sits inside the cache-on branch');
  const gateLine = ifLines[ifLines.length - 1];
  assert.ok(gateLine, 'gate line found');
  const currentGate = gateLine.replace(/^if \(/, '').replace(/\) \{$/, '');
  assert.equal(currentGate, `useFastCamera && ${BASELINE_MODE1_GATE}`, 'current gate = useFastCamera && baseline gate');

  const ctx = (useFastCamera) => ({ useFastCamera, sameStackHiddenPainted: true, occDirtyCards: { size: 0 } });
  // 실측 프레임(settle, syncNow): useFastCamera=false
  assert.equal(evalExpr(BASELINE_MODE1_GATE, ctx(false)), true, 'baseline: real-rect frame still entered tolerance pure-pan reuse (OCCDIM gap)');
  assert.equal(evalExpr(currentGate, ctx(false)), false, 'current: real-rect frame does not enter tolerance pure-pan reuse');
  // 빠른 프레임: 그대로
  assert.equal(evalExpr(currentGate, ctx(true)), evalExpr(BASELINE_MODE1_GATE, ctx(true)), 'fast frame: current equals baseline (perf path unchanged)');

  // 방식 2 카드별 재사용: 켬 경로 실측 프레임은 approx(빠른 프레임 결과)를 다시 쓰지 않는다. 꺼짐 경로는 기준과 같다.
  const mode2 = '!changedCards.has(m.card)' + between(LAYER_SRC, '            } else if (!changedCards.has(m.card)', ') { // 임시 이름 (Lane OCCDIM)', 'mode 2 reuse');
  assert.ok(mode2.startsWith(BASELINE_MODE2_REUSE), 'mode 2 reuse keeps the baseline terms first');
  const m = { card: {}, effectiveBarHeight: 32, effectiveBarMinWidth: 32, barTopOffset: null };
  const r = { left: 1, top: 2, width: 3, height: 4 };
  const mctx = (occlusionCacheEnabled, useFastCamera, approx) => ({
    changedCards: new Set(), m, r, occlusionCacheEnabled, useFastCamera,
    cached: { l: 1, t: 2, w: 3, h: 4, bh: 32, bw: 32, bt: null, approx },
  });
  for (const approx of [undefined, false, true]) {
    for (const fast of [false, true]) {
      assert.equal(evalExpr(mode2, mctx(false, fast, approx)), evalExpr(BASELINE_MODE2_REUSE, mctx(false, fast, approx)), `OFF: mode 2 reuse equals baseline (fast=${fast}, approx=${approx})`);
      assert.equal(evalExpr(mode2, mctx(true, true, approx)), true, `ON fast frame: mode 2 reuse unchanged (approx=${approx})`);
    }
  }
  assert.equal(evalExpr(BASELINE_MODE2_REUSE, mctx(true, false, true)), true, 'baseline: ON real-rect frame reused a projected (approx) entry');
  assert.equal(evalExpr(mode2, mctx(true, false, true)), false, 'current: ON real-rect frame recomputes a projected (approx) entry');
  assert.equal(evalExpr(mode2, mctx(true, false, false)), true, 'current: ON real-rect frame still reuses an exact entry');

  // 꺼짐 경로 조각은 기준과 글자 그대로 같다.
  assert.ok(LAYER_SRC.includes(BASELINE_OFF_MODE1_GATE), 'OFF mode 1 gate unchanged');
  assert.ok(LAYER_SRC.includes(BASELINE_OFF_MODE1_REUSE), 'OFF mode 1 per-card reuse unchanged');
  // approx 값은 꺼짐에서 항상 false(읽히지도 않음)
  const approxExprs = [...LAYER_SRC.matchAll(/approx: (occlusionCacheEnabled && [^}]+?) \}\);/g)].map(x => x[1]);
  assert.equal(approxExprs.length, 2, 'two approx writers (reuse + compute)');
  for (const expr of approxExprs) {
    for (const useFastCamera of [false, true]) {
      for (const approx of [false, true]) {
        assert.equal(evalExpr(expr, { occlusionCacheEnabled: false, useFastCamera, cached: { approx } }), false, `OFF: approx is always false (${expr})`);
      }
    }
  }
  // Lane OCCDIM-B 새 경계(기본 여유 1/120px, 엄격 비교 >): 투영 오차(0, 2^-16, 8.5e-4, 1/120px)는 거짓, 실제 1 app unit(1/60px)은 참.
  // 명시적 epsilon=0 은 기존 엄격 경계(음성 대조)를 유지한다.
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX, 1 / 120);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 }], 32, null), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 + 2 ** -16 }], 32, null), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 + 8.5e-4 }], 32, null), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 + 1 / 120 }], 32, null), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 + 1 / 60 }], 32, null), true);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ left: 0, top: -48, right: 404, bottom: -36 + 2 ** -16 }], 32, null, 0), true);
});
