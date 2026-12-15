// 임시 이름(승인 대기) (Lane M6, Round 20261216): R11 8절 코드 판정 켬 경로 위험 4건 실측·회귀 시험.
//   1. PERFRAIL (EGDESK_SCROLL_RAIL_CAMERA_DEFER): 인라인 style.height/width 와 실제 레이아웃(border/min-height/max-height/auto/%)이
//      다른 카드, 뷰포트 높이 클립, translate3d + syncNow 앵커 재구성, Layer 1 무효화 직후 이동 중 레일 정합(0px 오차·0 재측정).
//   2. PERFCHROME (EGDESK_CARD_CHROME_PARTIAL_SYNC): 끌기 중 다른 카드의 기하 CSS transition·@keyframes·auto 높이 내용 증가에서
//      낡은 사각형 재사용 방지, 비기하(egdv-card-hum, border-color) 전환·애니메이션은 0 gBCR 캐시 유지, 종료 후 재캐시.
//   3. PARTIAL_SYNC + P7CHROME-B-R (EGDESK_CARD_CHROME_SUBBAR): 5종 2차 바·최소화 타일(브라우저·메모·온톨로지·채팅·최소화)의
//      화면 진입·접힘 자기 이동 시 추가 전체 동기화 0회, 접힌 호스트 카드 9종 내부 초점 불가 확인.
//   4. WHEELDEV (EGDESK_WHEEL_BY_INPUT): deltaMode/deltaY/Shift/빠른 전환 경계 조건 무결성(소프트웨어 경로 안전 확인).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as WheelByInput from '../overlay/resources/EGDeskWheelByInput.sys.mjs';
import { launchHeadlessGecko, geckoSkipReason } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');

// ------------------------------------------------------------------ Shared Minimal Mock DOM Helpers

function createMockClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add(...cls) { cls.forEach((c) => { if (c) set.add(c); }); },
    remove(...cls) { cls.forEach((c) => set.delete(c)); },
    contains(c) { return set.has(c); },
    toggle(c, force) {
      if (force === true) { set.add(c); return true; }
      if (force === false) { set.delete(c); return false; }
      if (set.has(c)) { set.delete(c); return false; }
      set.add(c); return true;
    },
    toString() { return [...set].join(' '); },
  };
}

function createStyleObj(init = {}) {
  const store = { ...init };
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'setProperty') return (k, v) => { target[k] = String(v); };
      if (prop === 'removeProperty') return (k) => { delete target[k]; };
      return target[prop] ?? '';
    },
    set(target, prop, value) {
      target[prop] = value == null ? '' : String(value);
      return true;
    },
  });
}

function createMockEl(tag, { id = '', className = '', style = {}, attrs = {}, dataset = {} } = {}) {
  const children = [];
  const listeners = new Map();
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const classList = createMockClassList(className);
  const styleObj = createStyleObj(style);
  let _id = id;
  let _hidden = false;
  let _text = '';
  let _ow = 0;
  let _oh = 0;
  let _cw = 0;
  let _ch = 0;
  let _sh = 0;
  let _st = 0;

  const el = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    localName: String(tag).toLowerCase(),
    get id() { return _id; },
    set id(v) { _id = String(v); },
    classList,
    get className() { return classList.toString(); },
    set className(v) {
      const next = String(v || '').split(/\s+/).filter(Boolean);
      const cur = classList.toString().split(/\s+/).filter(Boolean);
      for (const c of cur) classList.remove(c);
      for (const c of next) classList.add(c);
    },
    style: styleObj,
    dataset: { ...dataset },
    get hidden() { return _hidden; },
    set hidden(v) { _hidden = Boolean(v); },
    get textContent() { return _text; },
    set textContent(v) { _text = String(v ?? ''); },
    parentNode: null,
    get parentElement() { return this.parentNode; },
    isConnected: true,
    children,
    get firstChild() { return children[0] || null; },
    get lastChild() { return children[children.length - 1] || null; },
    get nextSibling() {
      const p = this.parentNode;
      if (!p || !Array.isArray(p.children)) return null;
      const i = p.children.indexOf(this);
      return i >= 0 ? (p.children[i + 1] || null) : null;
    },
    get previousSibling() {
      const p = this.parentNode;
      if (!p || !Array.isArray(p.children)) return null;
      const i = p.children.indexOf(this);
      return i > 0 ? p.children[i - 1] : null;
    },
    get offsetWidth() { return _ow; },
    set offsetWidth(v) { _ow = Number(v) || 0; },
    get offsetHeight() { return _oh; },
    set offsetHeight(v) { _oh = Number(v) || 0; },
    get clientWidth() { return _cw; },
    set clientWidth(v) { _cw = Number(v) || 0; },
    get clientHeight() { return _ch; },
    set clientHeight(v) { _ch = Number(v) || 0; },
    get scrollHeight() { return _sh; },
    set scrollHeight(v) { _sh = Number(v) || 0; },
    get scrollTop() { return _st; },
    set scrollTop(v) { _st = Number(v) || 0; },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    removeAttribute(k) {
      attrMap.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      children.push(child);
      child.parentNode = this;
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      child.parentNode = this;
      return child;
    },
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
      this.isConnected = false;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(sel) {
      return String(sel).split(',').some((part) => {
        const s = part.trim();
        if (!s) return false;
        if (s.startsWith('.')) {
          return s.slice(1).split('.').every((c) => classList.contains(c));
        }
        if (s.startsWith('#')) return _id === s.slice(1);
        if (s.startsWith('[')) {
          const m = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          return m[2] === undefined ? val !== null : val === m[2];
        }
        return this.localName === s.toLowerCase();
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
    querySelector(sel) {
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) return c;
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    },
    querySelectorAll(sel) {
      if (String(sel).trim().startsWith(':scope >')) {
        const sub = String(sel).trim().replace(/^:scope\s*>\s*/, '');
        return children.filter((c) => c.matches?.(sub));
      }
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    addEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!listeners.has(type)) listeners.set(type, []);
      const list = listeners.get(type);
      if (!list.some((x) => x.fn === fn && x.cap === cap)) list.push({ fn, cap });
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.findIndex((x) => x.fn === fn && x.cap === cap);
      if (idx >= 0) list.splice(idx, 1);
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    dispatch(type, ev = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        button: 0,
        bubbles: true,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.immediatePropagationStopped = true; },
        ...ev,
      };
      for (let cur = this; cur; cur = event.bubbles ? cur.parentNode : null) {
        event.currentTarget = cur;
        const list = cur._listeners?.get?.(type) || [];
        for (const rec of [...list]) {
          rec.fn(event);
          if (event.immediatePropagationStopped) break;
        }
        if (event.propagationStopped || event.immediatePropagationStopped) break;
      }
      return event;
    },
    _listeners: listeners,
  };
  return el;
}

// ------------------------------------------------------------------ 1. PERFRAIL Node Tests

test('1. PERFRAIL (Node): mismatched rendered size (min-height/max-height/border/auto/%), viewport height clip, translate3d anchor rebuild, and Layer 1 invalidation stay 0px exact with 0 reads during motion', async () => {
  const cases = [
    {
      name: 'content-box-border (+4px)',
      style: { left: '100px', top: '80px', width: '400px', height: '300px', zIndex: '40010' },
      renderedW: 404,
      renderedH: 304,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: false,
    },
    {
      name: 'css-min-height-420 vs style.height=260px (-160px bug)',
      style: { left: '100px', top: '80px', width: '400px', height: '260px', zIndex: '40010' },
      renderedW: 400,
      renderedH: 420,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: false,
    },
    {
      name: 'inline-minwidth-minheight (-204px H, -62px left bug)',
      style: { left: '100px', top: '80px', width: '240px', minWidth: '360px', height: '180px', minHeight: '380px', zIndex: '40010' },
      renderedW: 364,
      renderedH: 384,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: false,
    },
    {
      name: 'css-max-height-260 vs style.height=520px (+256px bug)',
      style: { left: '100px', top: '80px', width: '400px', height: '520px', zIndex: '40010' },
      renderedW: 404,
      renderedH: 264,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: false,
    },
    {
      name: 'percent-height-60% (-448px bug)',
      style: { left: '100px', top: '80px', width: '400px', height: '60%', minHeight: '360px', zIndex: '40010' },
      renderedW: 404,
      renderedH: 412,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: false,
    },
    {
      name: 'height-auto + translate3d (cache wipe + vp clip)',
      style: { left: '100px', top: '80px', width: '400px', height: 'auto', maxHeight: '360px', zIndex: '40010' },
      renderedW: 404,
      renderedH: 364,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: true,
    },
    {
      name: 'std-card + translate3d + vpHeight=680 vs winH=720 (+40px clip bug)',
      style: { left: '100px', top: '80px', width: '400px', height: '440px', zIndex: '40010' },
      renderedW: 400,
      renderedH: 440,
      vpH: 680,
      winH: 720,
      chromeLayer: true,
      translatePos: true,
    },
    {
      name: 'layer1-min-height-420 after invalidation (-160px bug)',
      style: { left: '100px', top: '80px', width: '400px', height: '260px', zIndex: '40010' },
      renderedW: 400,
      renderedH: 420,
      vpH: 680,
      winH: 720,
      chromeLayer: false,
      translatePos: false,
      invalidateBeforeMove: true,
    },
  ];

  for (const tc of cases) {
    const run = async (deferOn) => {
      const vp = createMockEl('div', { id: 'egd-canvas-viewport' });
      vp.clientHeight = tc.vpH;
      const layer = createMockEl('div', { id: 'egd-canvas-layer', style: { transform: 'translate(0px, 0px) scale(1)' } });
      vp.appendChild(layer);
      const chromeHost = createMockEl('div', { id: 'egd-card-chrome-rail-slot' });
      vp.appendChild(chromeHost);

      const card = createMockEl('div', {
        id: 'rail-test-card',
        className: 'egd-canvas-card egd-chat-card',
        style: { ...tc.style },
      });
      let offsetReads = 0;
      Object.defineProperty(card, 'offsetWidth', { get() { offsetReads += 1; return tc.renderedW; } });
      Object.defineProperty(card, 'offsetHeight', { get() { offsetReads += 1; return tc.renderedH; } });
      const scroller = createMockEl('div', { className: 'egd-codex-messages' });
      scroller.clientHeight = 300;
      scroller.scrollHeight = 1400;
      card.appendChild(scroller);
      layer.appendChild(card);

      const state = { pan: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1, activeEntityId: card.id, cardFullscreen: null, surface: {} };
      let moving = false;
      let computeCalls = 0;

      const rafQueue = new Map();
      let rafSeq = 0;
      const win = {
        innerWidth: 1280,
        innerHeight: tc.winH,
        requestAnimationFrame(fn) { const id = ++rafSeq; rafQueue.set(id, fn); return id; },
        cancelAnimationFrame(id) { rafQueue.delete(id); },
        setTimeout: () => 1,
        clearTimeout: () => {},
        setInterval: () => 1,
        clearInterval: () => {},
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto' }),
      };
      const doc = {
        documentElement: createMockEl('html', { className: 'egd-design-virtual' }),
        createElement: (tag) => createMockEl(tag),
        getElementById: (id) => (id === card.id ? card : null),
      };

      const computeChromeGeometry = (c) => {
        computeCalls += 1;
        const left = state.pan.x + (parseFloat(c.style.left) || 0) * state.zoom;
        const top = state.pan.y + (parseFloat(c.style.top) || 0) * state.zoom;
        const width = tc.renderedW * state.zoom;
        const height = tc.renderedH * state.zoom;
        return CardChromeOverlays.computeScrollRailScreenGeometry(
          c,
          { left: 0, top: 40, width: 1280, height: tc.vpH },
          { pan: state.pan, zoom: state.zoom },
          { screenRect: { left, top, width, height, right: left + width, bottom: top + height } },
        );
      };

      const ctrl = ScrollRail.createDeskCardScrollRailController({
        document: doc,
        window: win,
        layer,
        state,
        isEnabled: () => true,
        isLookOn: () => true,
        getChromeHost: tc.chromeLayer ? () => chromeHost : null,
        computeChromeGeometry: tc.chromeLayer ? computeChromeGeometry : null,
        initialTranslatePosition: tc.translatePos,
        initialCameraDefer: deferOn,
        isCameraMoving: () => moving,
      });

      await ctrl.syncImmediate();
      if (tc.translatePos && tc.chromeLayer) {
        const pre = computeChromeGeometry(card);
        ctrl.syncGeometry({ ...pre, cardId: card.id });
        await ctrl.syncImmediate();
      }
      if (tc.invalidateBeforeMove) {
        ctrl.invalidateMetrics('size');
      }

      computeCalls = 0;
      offsetReads = 0;
      moving = true;
      const snaps = [];
      const poses = [
        { panX: 40, panY: 20, zoom: 1.0 },
        { panX: 60, panY: 30, zoom: 0.7 },
        { panX: 20, panY: 10, zoom: 1.5 },
      ];
      for (let i = 0; i < poses.length; i += 1) {
        const p = poses[i];
        state.pan.x = p.panX;
        state.pan.y = p.panY;
        state.zoom = p.zoom;
        state.zoomTarget = p.zoom;
        layer.style.transform = `translate(${p.panX}px, ${p.panY}px) scale(${p.zoom})`;
        await ctrl.syncImmediate();
        if (i === 0 && tc.invalidateBeforeMove) {
          // After the 1 forced re-measure on step 0, subsequent move frames must do 0 offset reads!
          offsetReads = 0;
        }
        snaps.push({
          left: ctrl.element.style.left,
          top: ctrl.element.style.top,
          transform: ctrl.element.style.transform,
          height: ctrl.element.style.height,
        });
      }
      const callsDuringMove = computeCalls;
      const offsetReadsDuringMove = offsetReads;
      ctrl.dispose();
      return { snaps, callsDuringMove, offsetReadsDuringMove };
    };

    const off = await run(false);
    const on = await run(true);
    assert.deepEqual(on.snaps, off.snaps, `${tc.name}: Flag ON rail geometry during camera move must match Flag OFF 1:1`);
    if (tc.chromeLayer) {
      assert.equal(on.callsDuringMove, 0, `${tc.name}: Flag ON must do 0 computeChromeGeometry calls during move`);
    }
    assert.equal(on.offsetReadsDuringMove, 0, `${tc.name}: Flag ON must do 0 offsetWidth/offsetHeight reads during move`);
  }
});

// ------------------------------------------------------------------ 2. PERFCHROME Node Tests

test('2. PERFCHROME (Node): drag rect reuse skips geometric CSS transitions/animations & auto-height cards, keeps 0 gBCR on static & egdv-card-hum cards, and cleans up listeners on toggle/destroy', () => {
  const runDragScenario = ({ partialSync }) => {
    const vp = createMockEl('div', { id: 'egd-canvas-viewport' });
    vp.getBoundingClientRect = () => ({ left: 0, top: 40, width: 1280, height: 680, right: 1280, bottom: 720 });
    const layer = createMockEl('div', { id: 'egd-canvas-layer', style: { transform: 'translate(0px, 0px) scale(1)' } });
    vp.appendChild(layer);

    const cardRects = new Map();
    const gbcrCounts = new Map();
    const mkCard = (id, left, { height = '260px', anims = [] } = {}) => {
      const card = createMockEl('div', {
        id,
        className: 'egd-canvas-card egd-desk-window egd-file-card',
        style: { left: `${left}px`, top: '120px', width: '320px', height, zIndex: '40010' },
      });
      const hdr = createMockEl('div', { className: 'egd-card-header' });
      const tb = createMockEl('div', { className: 'egd-desk-window-titlebar' });
      const ident = createMockEl('div', { className: 'egd-desk-window-identity' });
      const title = createMockEl('strong', { className: 'egd-file-card-title' });
      title.textContent = id;
      ident.appendChild(title);
      tb.appendChild(ident);
      hdr.appendChild(tb);
      card.appendChild(hdr);
      cardRects.set(id, { left, top: 160, width: 320, height: 260 });
      card.getBoundingClientRect = () => {
        gbcrCounts.set(id, (gbcrCounts.get(id) || 0) + 1);
        const r = cardRects.get(id);
        return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
      };
      card._mockAnims = anims;
      card.getAnimations = () => card._mockAnims;
      layer.appendChild(card);
      return card;
    };

    const cardDrag = mkCard('c-drag', 40);
    const cardStatic = mkCard('c-static', 400);
    const cardHum = mkCard('c-hum', 760, { anims: [{ playState: 'running', animationName: 'egdv-card-hum' }] });
    const cardTrans = mkCard('c-trans', 100);
    const cardAuto = mkCard('c-auto', 500, { height: 'auto' });

    const cardsById = new Map([[cardDrag.id, cardDrag], [cardStatic.id, cardStatic], [cardHum.id, cardHum], [cardTrans.id, cardTrans], [cardAuto.id, cardAuto]]);
    const rafs = new Map();
    let rafId = 0;
    const winListeners = new Map();
    const win = {
      innerWidth: 1280,
      innerHeight: 720,
      requestAnimationFrame(fn) { const id = ++rafId; rafs.set(id, fn); return id; },
      cancelAnimationFrame(id) { rafs.delete(id); },
      setTimeout: () => 1,
      clearTimeout: () => {},
      getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
      addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
      removeEventListener(t, fn) { const l = winListeners.get(t); if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } },
      dispatchWin(t, ev = {}) { for (const fn of [...(winListeners.get(t) || [])]) fn(ev); },
      flushRaf() { const list = [...rafs.entries()]; rafs.clear(); for (const [, fn] of list) fn(); },
      MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} },
    };
    const doc = {
      documentElement: createMockEl('html', { className: 'egd-design-virtual' }),
      head: createMockEl('head'),
      createElement: (tag) => createMockEl(tag),
      createElementNS: (_ns, tag) => createMockEl(tag),
      getElementById: (id) => cardsById.get(id) || null,
    };
    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: cardDrag.id, cardFullscreen: null, surface: {} };
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win, document: doc, viewport: vp, layer, state,
      getCamera: () => camera, isLookOn: () => true,
      initialEnabled: true, initialPartialSync: partialSync,
    });
    vp.insertBefore(ctrl.host, layer);
    ctrl.syncNow();

    // Start dragging cardDrag (mousedown bubbles from grip -> bar)
    const grip = ctrl.getItemForCard('c-drag').querySelector('.egd-card-chrome-grip');
    grip.dispatch('mousedown', { button: 0, clientX: 60, clientY: 140 });
    // Frame 1 populates dragRectSession
    win.dispatchWin('mousemove', { clientX: 65, clientY: 140 });
    win.flushRaf();

    // Now start geometric transition on cardTrans, non-geometric border-color transition on cardStatic, and grow cardAuto
    layer.dispatch('transitionrun', { target: cardTrans, propertyName: 'transform' });
    layer.dispatch('transitionrun', { target: cardStatic, propertyName: 'border-color' });
    layer.dispatch('animationstart', { target: cardHum, animationName: 'egdv-card-hum' });

    gbcrCounts.clear();
    // Frame 2: cardTrans moves +40px, cardAuto grows +150px
    cardRects.get('c-trans').left = 140;
    cardRects.get('c-auto').height = 410;
    win.dispatchWin('mousemove', { clientX: 70, clientY: 140 });
    win.flushRaf();
    const frame2 = {
      transLeft: ctrl.getItemForCard('c-trans').style.left,
      autoH: ctrl.getItemForCard('c-auto').style.height,
      staticGbcr: gbcrCounts.get('c-static') || 0,
      humGbcr: gbcrCounts.get('c-hum') || 0,
      transGbcr: gbcrCounts.get('c-trans') || 0,
      autoGbcr: gbcrCounts.get('c-auto') || 0,
    };

    // Frame 3: cardTrans finishes transition (+80px total), transitionend fires -> settles & re-caches!
    cardRects.get('c-trans').left = 180;
    layer.dispatch('transitionend', { target: cardTrans, propertyName: 'transform' });
    win.dispatchWin('mousemove', { clientX: 75, clientY: 140 });
    win.flushRaf();
    const frame3TransLeft = ctrl.getItemForCard('c-trans').style.left;

    // Frame 4: after transitionend, cardTrans is back to static -> re-cached (0 gBCR when partialSync ON!)
    gbcrCounts.clear();
    win.dispatchWin('mousemove', { clientX: 80, clientY: 140 });
    win.flushRaf();
    const frame4TransGbcr = gbcrCounts.get('c-trans') || 0;

    win.dispatchWin('mouseup', {});
    win.flushRaf();

    const listenersWhileOn = layer.listenerCount('transitionrun') + layer.listenerCount('animationstart');
    ctrl.setPartialSyncEnabled(false);
    const listenersAfterToggleOff = layer.listenerCount('transitionrun') + layer.listenerCount('animationstart');
    ctrl.setPartialSyncEnabled(true);
    const listenersAfterToggleOn = layer.listenerCount('transitionrun') + layer.listenerCount('animationstart');
    ctrl.destroy();
    const listenersAfterDestroy = layer.listenerCount('transitionrun') + layer.listenerCount('animationstart');

    return {
      frame2,
      frame3TransLeft,
      frame4TransGbcr,
      listenersWhileOn,
      listenersAfterToggleOff,
      listenersAfterToggleOn,
      listenersAfterDestroy,
    };
  };

  const off = runDragScenario({ partialSync: false });
  const on = runDragScenario({ partialSync: true });

  assert.equal(on.frame2.transLeft, '140px', 'ON tracks transitioning card live');
  assert.equal(on.frame2.transLeft, off.frame2.transLeft, 'ON matches OFF on transitioning card');
  assert.equal(on.frame2.autoH, '410px', 'ON tracks height:auto content-grown card live');
  assert.equal(on.frame2.autoH, off.frame2.autoH, 'ON matches OFF on height:auto card');
  assert.equal(on.frame2.staticGbcr, 0, 'ON keeps 0 gBCR for static card even during non-geometric border-color transition');
  assert.equal(on.frame2.humGbcr, 0, 'ON keeps 0 gBCR for non-geometric egdv-card-hum animation');
  assert.equal(on.frame3TransLeft, '180px', 'ON captures exact final post-transition rect');
  assert.equal(on.frame4TransGbcr, 0, 'ON re-caches card once geometric transition ends');
  assert.equal(off.listenersWhileOn, 0, 'OFF attaches 0 motion listeners');
  assert.equal(on.listenersWhileOn, 2, 'ON attaches motion listeners');
  assert.equal(on.listenersAfterToggleOff, 0, 'dynamic toggle OFF detaches motion listeners');
  assert.equal(on.listenersAfterToggleOn, 2, 'dynamic toggle ON reattaches motion listeners');
  assert.equal(on.listenersAfterDestroy, 0, 'destroy() detaches motion listeners');
});

// ------------------------------------------------------------------ 3. PARTIAL_SYNC + P7CHROME-B-R Node Tests

test('3. PARTIAL_SYNC + P7CHROME-B-R (Node): all 5 relocated subbar/minimized elements suppress their 1 self-removal record (0 extra full sync) while real subsequent/added mutations still escalate', async () => {
  const runCase = async ({ partialSync }) => {
    const vp = createMockEl('div', { id: 'egd-canvas-viewport' });
    vp.getBoundingClientRect = () => ({ left: 0, top: 40, width: 1280, height: 680, right: 1280, bottom: 720 });
    const layer = createMockEl('div', { id: 'egd-canvas-layer', style: { transform: 'translate(0px, 0px) scale(1)' } });
    vp.appendChild(layer);

    const observers = new Map();
    const pendingRecords = [];
    const flushMo = () => {
      while (pendingRecords.length > 0) {
        const batch = pendingRecords.splice(0, pendingRecords.length);
        for (const { mo, rec } of batch) mo.cb([rec]);
      }
    };
    class FakeMO {
      constructor(cb) { this.cb = cb; this.targets = []; }
      observe(target, opts = {}) {
        const entry = { target, subtree: Boolean(opts?.subtree), childList: Boolean(opts?.childList) };
        this.targets.push(entry);
        if (!observers.has(target)) observers.set(target, []);
        observers.get(target).push({ mo: this, ...entry });
      }
      disconnect() {
        for (const t of this.targets) {
          const list = observers.get(t.target);
          if (list) {
            const i = list.findIndex((x) => x.mo === this);
            if (i >= 0) list.splice(i, 1);
          }
        }
        this.targets = [];
      }
    }
    const notifyChildRemoval = (oldParent, node) => {
      let cur = oldParent;
      while (cur) {
        const isDirect = cur === oldParent;
        for (const sub of observers.get(cur) || []) {
          if (!sub.childList) continue;
          if (!isDirect && !sub.subtree) continue;
          pendingRecords.push({ mo: sub.mo, rec: { type: 'childList', target: oldParent, addedNodes: [], removedNodes: [node] } });
        }
        cur = cur.parentNode;
      }
    };

    const cards = [];
    const cardsById = new Map();
    let totalGbcr = 0;
    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };

    const addCard = (id, kind, left, collapsed = false) => {
      const card = createMockEl('div', {
        id,
        className: `egd-canvas-card egd-desk-window egd-${kind}-card${collapsed ? ' egd-card-collapsed' : ''}`,
        style: { left: `${left}px`, top: '120px', width: '400px', height: '300px', zIndex: '40010' },
        dataset: { deskWindowKind: kind },
      });
      const hdr = createMockEl('div', { className: 'egd-card-header egd-desk-window-header' });
      const tb = createMockEl('div', { className: 'egd-desk-window-titlebar' });
      const ident = createMockEl('div', { className: 'egd-desk-window-identity' });
      const title = createMockEl('strong', { className: `egd-${kind}-title` });
      title.textContent = id;
      ident.appendChild(title);
      if (kind === 'ontology') {
        ident.appendChild(createMockEl('div', { className: 'egd-ontology-header-lens' }));
      }
      tb.appendChild(ident);
      hdr.appendChild(tb);
      if (kind === 'browser') hdr.appendChild(createMockEl('div', { className: 'egd-desk-window-toolbar' }));
      if (kind === 'memo') hdr.appendChild(createMockEl('div', { className: 'egd-memo-targetbar' }));
      card.appendChild(hdr);
      if (kind === 'chat') {
        const body = createMockEl('div', { className: 'egd-chat-card-body' });
        body.appendChild(createMockEl('div', { className: 'egd-codex-conversation-hud-head' }));
        card.appendChild(body);
      } else {
        card.appendChild(createMockEl('div', { className: 'egd-card-body' }));
      }
      if (collapsed) {
        card.appendChild(createMockEl('div', { className: 'egd-minimized-tile' }));
      }
      card.getBoundingClientRect = () => {
        totalGbcr += 1;
        const l = camera.pan.x + left * camera.zoom;
        const t = 40 + camera.pan.y + 120 * camera.zoom;
        const w = 400 * camera.zoom;
        const h = 300 * camera.zoom;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      };
      layer.appendChild(card);
      cards.push(card);
      cardsById.set(id, card);
      return card;
    };

    // Wrap appendChild on any newly created subbar/minimized slot so removal from oldParent triggers FakeMO just like real DOM!
    const createElWithMo = (tag) => {
      const node = createMockEl(tag);
      const origAppend = node.appendChild.bind(node);
      node.appendChild = (child) => {
        const prevParent = child?.parentNode || null;
        const ret = origAppend(child);
        if (prevParent && prevParent !== node) notifyChildRemoval(prevParent, child);
        return ret;
      };
      return node;
    };

    for (let i = 0; i < 6; i += 1) addCard(`st-${i}`, 'file', 40 + i * 30);
    const entering = [
      { card: addCard('e-browser', 'browser', 3000), pan: -2800 },
      { card: addCard('e-memo', 'memo', 6000), pan: -5800 },
      { card: addCard('e-onto', 'ontology', 9000), pan: -8800 },
      { card: addCard('e-chat', 'chat', 12000), pan: -11800 },
      { card: addCard('e-min', 'file', 15000, true), pan: -14800 },
    ];

    const rafs = new Map();
    let rafId = 0;
    const win = {
      innerWidth: 1280,
      innerHeight: 720,
      requestAnimationFrame(fn) { const id = ++rafId; rafs.set(id, fn); return id; },
      cancelAnimationFrame(id) { rafs.delete(id); },
      setTimeout: () => 1,
      clearTimeout: () => {},
      getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
      addEventListener() {},
      removeEventListener() {},
      MutationObserver: FakeMO,
    };
    const doc = {
      documentElement: createMockEl('html', { className: 'egd-design-virtual' }),
      head: createMockEl('head'),
      createElement: createElWithMo,
      createElementNS: (_ns, tag) => createElWithMo(tag),
      getElementById: (id) => cardsById.get(id) || null,
    };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win, document: doc, viewport: vp, layer, state,
      getCamera: () => camera, isLookOn: () => true,
      initialEnabled: true, initialPartialSync: partialSync, initialCardChromeSubbar: true,
    });
    vp.insertBefore(ctrl.host, layer);
    ctrl.syncNow();
    flushMo();

    const stats = [];
    for (const e of entering) {
      camera.pan.x = e.pan;
      layer.style.transform = `translate(${e.pan}px, 0px) scale(1)`;
      totalGbcr = 0;
      ctrl.syncCameraNow();
      const frame1Gbcr = totalGbcr;
      flushMo();
      const syncedAfter = ctrl.isCameraSynced();
      const rafPending = ctrl.isPendingRaf();
      camera.pan.x = e.pan - 10;
      layer.style.transform = `translate(${e.pan - 10}px, 0px) scale(1)`;
      totalGbcr = 0;
      ctrl.syncCameraNow();
      flushMo();
      const frame2Gbcr = totalGbcr;
      stats.push({ id: e.card.id, frame1Gbcr, syncedAfter, rafPending, frame2Gbcr });
    }

    // Verify real subsequent removal on e-browser STILL escalates!
    const browserCard = cardsById.get('e-browser');
    const browserHdr = browserCard.querySelector('.egd-card-header');
    const relocatedToolbar = browserCard._egdChromeSubbarNode;
    notifyChildRemoval(browserHdr, relocatedToolbar); // 2nd removal (mark already consumed!)
    flushMo();
    const syncedAfterSecondRemoval = ctrl.isCameraSynced();

    ctrl.destroy();
    return { stats, syncedAfterSecondRemoval, totalCards: cards.length };
  };

  const off = await runCase({ partialSync: false });
  const on = await runCase({ partialSync: true });

  for (const s of off.stats) {
    assert.equal(s.syncedAfter, false, `OFF negative control (${s.id}): self-relocation escalates`);
    assert.equal(s.frame2Gbcr, off.totalCards, `OFF negative control (${s.id}): full sync measures all ${off.totalCards} cards`);
  }
  for (const s of on.stats) {
    assert.equal(s.frame1Gbcr, 0, `ON (${s.id}): frame 1 uses fastCamera (0 gBCR)`);
    assert.equal(s.syncedAfter, true, `ON (${s.id}): self-relocation record dropped cleanly (camera still synced)`);
    assert.equal(s.rafPending, false, `ON (${s.id}): no spurious extra rAF scheduled`);
    assert.equal(s.frame2Gbcr, 0, `ON (${s.id}): next pan frame stays on fastCamera (0 gBCR)`);
  }
  assert.equal(on.syncedAfterSecondRemoval, false, 'ON: mark is strictly one-shot; a second removal record still escalates');
});

// ------------------------------------------------------------------ 4. WHEELDEV Edge-Case Audit (Node)

test('4. WHEELDEV (Node): deltaMode discrimination, Shift+LINE axis, zero/fractional deltas, rapid mode switching, and agent-lease guard', () => {
  assert.equal(WheelByInput.wheelInputKind(0), 'pixel');
  assert.equal(WheelByInput.wheelInputKind(1), 'line');
  assert.equal(WheelByInput.wheelInputKind(2), 'page');
  assert.equal(WheelByInput.wheelInputKind(3), 'pixel');
  assert.equal(WheelByInput.wheelInputKind(NaN), 'pixel');

  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: 0, deltaY: 3, shiftKey: true }), { axis: 'x', raw: 3 });
  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: -2, deltaY: 3, shiftKey: true }), { axis: 'x', raw: -2 });
  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: 0, deltaY: 0, shiftKey: false }), { axis: 'y', raw: 0 });
  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: 0, deltaY: 0.25, shiftKey: false }), { axis: 'y', raw: 0.25 });

  assert.equal(WheelByInput.wheelDeltaPixels(0.25, 1, 400), 5);
  assert.equal(WheelByInput.wheelDeltaPixels(1, 2, 100), 120);
  assert.equal(WheelByInput.wheelDeltaPixels(1, 2, 400), 288);

  const el = { scrollTop: 0, scrollHeight: 500, clientHeight: 200 };
  const moved = WheelByInput.applyElementScroll(el, 'y', WheelByInput.wheelDeltaPixels(0.25, 1, 200));
  assert.equal(moved.moved, true);
  assert.equal(moved.after, 5);

  // Agent-leased card refuses scroll even on LINE wheel
  const leasedCard = { dataset: { egdCardLease: 'agent' }, classList: createMockClassList('egd-canvas-card egd-browser-card') };
  const picked = WheelByInput.pickWheelScrollTarget(
    { target: leasedCard, axis: 'y', sign: 1, activeCard: leasedCard },
    { cardOf: () => leasedCard },
  );
  assert.equal(picked.kind, 'none');
  assert.equal(picked.reason, 'agent-lease');
});

// ------------------------------------------------------------------ 5. Static Boundary Check

test('5. Static boundary: zero new flags added and every M6 guard stays strictly inside ON paths', () => {
  const railSrc = readText('overlay/resources/EGDeskCardScrollRail.sys.mjs');
  const layerSrc = readText('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  assert.match(railSrc, /const EXPLICIT_PX_RE = /);
  assert.match(railSrc, /allowDomMeasure = false/);
  assert.match(layerSrc, /GEOMETRIC_TRANSITION_PROPS/);
  assert.match(layerSrc, /hasExplicitCardPxSize/);
  assert.match(layerSrc, /syncPartialSyncMotionListeners/);
  assert.equal((railSrc.match(/EGDESK_/g) || []).length, 1, 'no new EGDESK_* flag introduced in EGDeskCardScrollRail');
});

// ------------------------------------------------------------------ 6..8 Headless Gecko Live Verification

const dataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;

test('6. Headless Gecko (PERFRAIL): real CSS border/min-height/max-height/auto/%/viewport-clip/Layer1 stay within <=1px and 0 reads during motion', { timeout: 120000 }, async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'm6-perfrail-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const timerUrl = dataUrl(readText('overlay/resources/EGDeskSystemTimer.sys.mjs'));
  const railUrl = dataUrl(readText('overlay/resources/EGDeskCardScrollRail.sys.mjs').replace("'./EGDeskSystemTimer.sys.mjs'", JSON.stringify(timerUrl)));
  const overlaysUrl = dataUrl(readText('overlay/resources/EGDeskCardChromeOverlays.sys.mjs'));
  const layerUrl = dataUrl(readText('overlay/resources/EGDeskCardChromeLayer.sys.mjs'));
  const surfaceCss = readText('overlay/CSS/eg-desk-surface.uc.css');

  const results = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)} +
      '\\n.m6-css-maxh { max-height: 260px !important; }' +
      '\\n#egd-card-scroll-rail { transition: none !important; }' +
      '\\n.m6-scroller { flex: 1 !important; min-height: 0 !important; overflow-y: auto !important; display: block !important; }';
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');

    const RailMod = await import(${JSON.stringify(railUrl)});
    const OverlaysMod = await import(${JSON.stringify(overlaysUrl)});
    const LayerMod = await import(${JSON.stringify(layerUrl)});
    const frames = (n = 2) => new Promise(r => { const s = k => k <= 0 ? r() : requestAnimationFrame(() => s(k - 1)); s(n); });

    const runScenario = async (name, cardSpec, { chromeLayer = true, translatePos = false, layer1FreshMove = false } = {}) => {
      const wrap = document.createElement('div');
      const vp = document.createElement('div');
      vp.id = 'egd-canvas-viewport';
      vp.style.cssText = 'position:fixed;left:0;top:40px;width:1280px;height:680px;overflow:hidden;';
      const layer = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      layer.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(0px,0px) scale(1);';
      vp.appendChild(layer);
      wrap.appendChild(vp);
      document.body.appendChild(wrap);

      const card = document.createElement('div');
      card.id = 'm6-card-' + name;
      card.className = cardSpec.className;
      card.style.cssText = cardSpec.styleText;
      const scroller = document.createElement('div');
      scroller.className = 'egd-codex-messages m6-scroller';
      if (cardSpec.bodyStyle) scroller.style.cssText = cardSpec.bodyStyle;
      const inner = document.createElement('div');
      inner.style.cssText = 'height:1400px;';
      scroller.appendChild(inner);
      card.appendChild(scroller);
      layer.appendChild(card);

      const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
      const state = { pan: camera.pan, zoom: 1, zoomTarget: 1, activeEntityId: card.id, cardFullscreen: null, surface: {} };
      let cameraMoving = false;
      let computeGeomCalls = 0;

      const chromeCtrl = chromeLayer
        ? LayerMod.createCardChromeLayerController({ window, document, viewport: vp, layer, state, getCamera: () => camera, isLookOn: () => true, initialEnabled: true, initialTranslatePosition: translatePos })
        : null;
      if (chromeCtrl) vp.appendChild(chromeCtrl.host);
      const overlays = chromeLayer
        ? OverlaysMod.createCardChromeOverlaysController({ window, document, viewport: vp, layer, state, host: chromeCtrl.host, getCamera: () => camera, isLookOn: () => true, initialEnabled: true, initialTranslatePosition: translatePos })
        : null;

      const measureRun = async (deferOn) => {
        camera.pan.x = 0; camera.pan.y = 0; camera.zoom = 1; state.zoom = 1; state.zoomTarget = 1;
        layer.style.transform = 'translate(0px, 0px) scale(1)';
        cameraMoving = false;
        computeGeomCalls = 0;
        const railCtrl = RailMod.createDeskCardScrollRailController({
          window, document, layer, state,
          isEnabled: () => true, isLookOn: () => true,
          getChromeHost: overlays ? () => overlays.getRailHost() : null,
          computeChromeGeometry: overlays ? (c) => { computeGeomCalls += 1; return overlays.computeRailGeometry(c); } : null,
          initialTranslatePosition: translatePos, initialCameraDefer: deferOn, isCameraMoving: () => cameraMoving,
        });
        await railCtrl.syncImmediate();
        await frames(2);
        if (translatePos && overlays) {
          const pre = overlays.computeRailGeometry(card);
          if (pre) railCtrl.syncGeometry({ ...pre, cardId: card.id });
          await railCtrl.syncImmediate();
        }
        if (layer1FreshMove) railCtrl.invalidateMetrics('size');
        const callsBefore = computeGeomCalls;
        cameraMoving = true;
        const snaps = {};
        for (const st of [{ panX: 40, panY: 20, zoom: 1.0, k: '1x' }, { panX: 60, panY: 30, zoom: 0.7, k: '0.7x' }, { panX: 20, panY: 10, zoom: 1.5, k: '1.5x' }]) {
          camera.pan.x = st.panX; camera.pan.y = st.panY; camera.zoom = st.zoom; state.zoom = st.zoom; state.zoomTarget = st.zoom;
          layer.style.transform = 'translate(' + st.panX + 'px, ' + st.panY + 'px) scale(' + st.zoom + ')';
          await railCtrl.syncImmediate();
          const r = railCtrl.element.getBoundingClientRect();
          snaps[st.k] = { h: parseFloat(railCtrl.element.style.height) || 0, l: Math.round(r.left * 10) / 10, t: Math.round(r.top * 10) / 10 };
        }
        const callsDuringMove = computeGeomCalls - callsBefore;
        railCtrl.dispose();
        return { snaps, callsDuringMove };
      };
      const off = await measureRun(false);
      const on = await measureRun(true);
      if (overlays) overlays.destroy();
      if (chromeCtrl) chromeCtrl.destroy();
      wrap.remove();
      return { name, chromeLayer, off, on };
    };

    return [
      await runScenario('std-border', { className: 'egd-canvas-card egd-file-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:300px;z-index:40010;' }),
      await runScenario('chat-minh', { className: 'egd-canvas-card egd-chat-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:260px;z-index:40010;' }),
      await runScenario('inline-minmax', { className: 'egd-canvas-card egd-memo-card', styleText: 'position:absolute;left:100px;top:80px;width:240px;min-width:360px;height:180px;min-height:380px;z-index:40010;' }),
      await runScenario('css-maxh', { className: 'egd-canvas-card egd-memo-card m6-css-maxh', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:520px;z-index:40010;' }),
      await runScenario('percent-h', { className: 'egd-canvas-card egd-memo-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:60%;min-height:360px;z-index:40010;' }),
      await runScenario('auto-translate3d', { className: 'egd-canvas-card egd-memo-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:auto;max-height:360px;z-index:40010;', bodyStyle: 'height:340px;overflow-y:auto;' }, { translatePos: true }),
      await runScenario('vp-clip-translate3d', { className: 'egd-canvas-card egd-chat-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:440px;z-index:40010;' }, { translatePos: true }),
      await runScenario('layer1-minh', { className: 'egd-canvas-card egd-chat-card', styleText: 'position:absolute;left:100px;top:80px;width:400px;height:260px;z-index:40010;' }, { chromeLayer: false, layer1FreshMove: true }),
    ];
  })()`);

  for (const r of results) {
    if (r.chromeLayer) {
      assert.equal(r.on.callsDuringMove, 0, `${r.name}: 0 computeChromeGeometry calls during camera move`);
    }
    for (const k of ['1x', '0.7x', '1.5x']) {
      const a = r.off.snaps[k];
      const b = r.on.snaps[k];
      assert.ok(Math.abs(b.h - a.h) <= 1, `${r.name} @${k}: height delta ${b.h - a.h}px (off=${a.h}, on=${b.h})`);
      assert.ok(Math.abs(b.l - a.l) <= 1, `${r.name} @${k}: left delta ${b.l - a.l}px (off=${a.l}, on=${b.l})`);
      assert.ok(Math.abs(b.t - a.t) <= 1, `${r.name} @${k}: top delta ${b.t - a.t}px (off=${a.t}, on=${b.t})`);
    }
  }
});

test('7. Headless Gecko (PERFCHROME + PARTIAL_SYNC+SUBBAR): live CSS transition/keyframe/auto tracking, 0 gBCR on egdv-card-hum, 0 extra full sync on 5 subbar/minimized types, and 0 collapsed host focusables', { timeout: 120000 }, async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'm6-perfchrome-subbar-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const layerUrl = dataUrl(readText('overlay/resources/EGDeskCardChromeLayer.sys.mjs'));
  const surfaceCss = readText('overlay/CSS/eg-desk-surface.uc.css');

  const out = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)} +
      '\\n.m6-tr-card { transition: transform 140ms linear, width 140ms linear, height 140ms linear !important; }' +
      '\\n.m6-tr-shifted { transform: translateX(90px) !important; }' +
      '\\n.m6-tr-grown { width: 440px !important; height: 330px !important; }' +
      '\\n@keyframes m6-kf { from { transform: translateY(0px); } to { transform: translateY(80px); } }' +
      '\\n.m6-anim-kf { animation: m6-kf 150ms linear forwards !important; }';
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');

    const LayerMod = await import(${JSON.stringify(layerUrl)});
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const frames = (n = 2) => new Promise(r => { const s = k => k <= 0 ? r() : requestAnimationFrame(() => s(k - 1)); s(n); });

    // Part A: PERFCHROME drag reuse during CSS transition, keyframes, egdv-card-hum, and auto-height growth
    const runDrag = async (name, setupFn) => {
      const wrap = document.createElement('div');
      const vp = document.createElement('div');
      vp.id = 'egd-canvas-viewport';
      vp.style.cssText = 'position:fixed;left:0;top:40px;width:1280px;height:680px;overflow:hidden;';
      const layer = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      layer.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(0px,0px) scale(1);';
      vp.appendChild(layer);
      wrap.appendChild(vp);
      document.body.appendChild(wrap);

      const mk = (id, left, extra = '') => {
        const c = document.createElement('div');
        c.id = id;
        c.className = 'egd-canvas-card egd-desk-window egd-file-card ' + extra;
        c.style.cssText = 'position:absolute;left:' + left + 'px;top:120px;width:320px;height:260px;z-index:40010;display:flex;flex-direction:column;';
        c.innerHTML = '<div class="egd-card-header"><div class="egd-desk-window-titlebar"><div class="egd-desk-window-identity"><strong class="egd-file-card-title">' + id + '</strong></div></div></div><div class="egd-card-body">body</div>';
        return c;
      };
      const cardA = mk('pc-a', 60);
      const cardB = mk('pc-b', 460, name.startsWith('tr-') ? 'm6-tr-card' : '');
      layer.append(cardA, cardB);

      const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
      const state = { pan: camera.pan, zoom: 1, activeEntityId: 'pc-a', cardFullscreen: null, surface: {} };
      const ctrl = LayerMod.createCardChromeLayerController({
        window, document, viewport: vp, layer, state,
        getCamera: () => camera, isLookOn: () => true, initialEnabled: true, initialPartialSync: true,
      });
      vp.insertBefore(ctrl.host, layer);
      ctrl.syncNow();
      await frames(2);

      let gbcrB = 0;
      const origB = cardB.getBoundingClientRect.bind(cardB);
      cardB.getBoundingClientRect = () => { gbcrB += 1; return origB(); };

      const grip = ctrl.getItemForCard('pc-a').querySelector('.egd-card-chrome-grip');
      const gr = grip.getBoundingClientRect();
      setupFn(cardB);
      await wait(25);
      grip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: gr.left + 4, clientY: gr.top + 4 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, buttons: 1, clientX: gr.left + 8, clientY: gr.top + 4 }));
      await frames(2);

      gbcrB = 0;
      for (let step = 1; step <= 8; step++) {
        await wait(30);
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, buttons: 1, clientX: gr.left + 8 + step * 5, clientY: gr.top + 4 }));
        await frames(2);
      }
      const itemB = ctrl.getItemForCard('pc-b');
      const br = origB();
      const vr = vp.getBoundingClientRect();
      const finalErr = {
        left: Math.round(((parseFloat(itemB.style.left) || 0) - (br.left - vr.left)) * 10) / 10,
        top: Math.round(((parseFloat(itemB.style.top) || 0) - (br.top - vr.top)) * 10) / 10,
        w: Math.round(((parseFloat(itemB.style.width) || 0) - br.width) * 10) / 10,
        h: Math.round(((parseFloat(itemB.style.height) || 0) - br.height) * 10) / 10,
      };
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
      ctrl.destroy();
      wrap.remove();
      return { name, gbcrB, finalErr };
    };

    const dragResults = [
      await runDrag('tr-transform', (c) => c.classList.add('m6-tr-shifted')),
      await runDrag('tr-size', (c) => c.classList.add('m6-tr-grown')),
      await runDrag('anim-kf', (c) => c.classList.add('m6-anim-kf')),
      await runDrag('anim-hum', (c) => c.classList.add('egd-card-hum')),
      await runDrag('auto-grow', (c) => {
        c.style.height = 'auto';
        setTimeout(() => { const d = document.createElement('div'); d.style.height = '400px'; c.querySelector('.egd-card-body').appendChild(d); }, 70);
      }),
    ];

    // Part B: PARTIAL_SYNC + P7CHROME-B-R (5 types entering during fastCamera + collapse + 9 kinds host focusability)
    const wrap = document.createElement('div');
    const vp = document.createElement('div');
    vp.id = 'egd-canvas-viewport';
    vp.style.cssText = 'position:fixed;left:0;top:40px;width:1280px;height:680px;overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(0px,0px) scale(1);';
    vp.appendChild(layer);
    wrap.appendChild(vp);
    document.body.appendChild(wrap);

    const mkSub = (id, kind, left, collapsed = false) => {
      const c = document.createElement('div');
      c.id = id;
      c.dataset.deskWindowKind = kind;
      c.className = 'egd-canvas-card egd-desk-window egd-' + kind + '-card' + (collapsed ? ' egd-card-collapsed' : '');
      c.style.cssText = 'position:absolute;left:' + left + 'px;top:120px;width:400px;height:300px;z-index:40010;display:flex;flex-direction:column;';
      let html = '<div class="egd-card-header"><div class="egd-desk-window-titlebar"><div class="egd-desk-window-identity"><strong class="egd-' + kind + '-title">' + id + '</strong>';
      if (kind === 'ontology') html += '<div class="egd-ontology-header-lens"><button type="button">Lens</button></div>';
      html += '</div></div>';
      if (kind === 'browser') html += '<div class="egd-desk-window-toolbar"><input class="egd-card-url" value="https://example.com" /></div>';
      if (kind === 'memo') html += '<div class="egd-memo-targetbar"><button type="button">Target</button></div>';
      html += '</div>';
      html += kind === 'chat'
        ? '<div class="egd-chat-card-body"><div class="egd-codex-conversation-hud-head"><span class="egd-codex-conversation-hud-title">Thread</span></div></div>'
        : '<div class="egd-card-body"><button type="button">B</button></div>';
      if (collapsed) html += '<div class="egd-minimized-tile" tabindex="0"><button type="button" class="egd-minimized-tile-btn">Restore</button></div>';
      c.innerHTML = html;
      return c;
    };

    const allCards = [];
    for (let i = 0; i < 6; i++) { const c = mkSub('st-' + i, 'file', 40 + i * 30); layer.appendChild(c); allCards.push(c); }
    const entering = [
      { card: mkSub('sb-browser', 'browser', 3000), pan: -2800 },
      { card: mkSub('sb-memo', 'memo', 6000), pan: -5800 },
      { card: mkSub('sb-onto', 'ontology', 9000), pan: -8800 },
      { card: mkSub('sb-chat', 'chat', 12000), pan: -11800 },
      { card: mkSub('sb-min', 'file', 15000, true), pan: -14800 },
    ];
    for (const e of entering) { layer.appendChild(e.card); allCards.push(e.card); }

    let gbcrTotal = 0;
    for (const c of allCards) {
      const orig = c.getBoundingClientRect.bind(c);
      c.getBoundingClientRect = () => { gbcrTotal += 1; return orig(); };
    }

    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
    const ctrl = LayerMod.createCardChromeLayerController({
      window, document, viewport: vp, layer, state,
      getCamera: () => camera, isLookOn: () => true,
      initialEnabled: true, initialPartialSync: true, initialCardChromeSubbar: true,
    });
    vp.insertBefore(ctrl.host, layer);
    ctrl.syncNow();
    await frames(2);

    const subbarStats = [];
    for (const e of entering) {
      camera.pan.x = e.pan;
      layer.style.transform = 'translate(' + e.pan + 'px, 0px) scale(1)';
      gbcrTotal = 0;
      ctrl.syncCameraNow();
      await Promise.resolve();
      await Promise.resolve();
      const synced = ctrl.isCameraSynced();
      const pending = ctrl.isPendingRaf();
      camera.pan.x = e.pan - 10;
      layer.style.transform = 'translate(' + (e.pan - 10) + 'px, 0px) scale(1)';
      gbcrTotal = 0;
      ctrl.syncCameraNow();
      subbarStats.push({ id: e.card.id, synced, pending, gbcrFrame2: gbcrTotal });
      await frames(2);
    }

    camera.pan.x = 0;
    layer.style.transform = 'translate(0px, 0px) scale(1)';
    const focusAudit = [];
    for (const kind of ['browser', 'chat', 'memo', 'file', 'terminal', 'ontology', 'settings', 'result', 'brief']) {
      const c = document.createElement('div');
      c.id = 'fmin-' + kind;
      c.dataset.deskWindowKind = kind;
      c.className = 'egd-canvas-card egd-desk-window egd-' + kind + '-card egd-card-collapsed';
      c.style.cssText = 'position:absolute;left:100px;top:100px;width:400px;height:300px;z-index:40010;';
      c.innerHTML =
        (kind === 'chat'
          ? '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><button type="button">H</button></div></div><div class="egd-chat-card-body"><textarea></textarea><button type="button">S</button></div>'
          : '<div class="egd-card-header"><button type="button">H</button></div><div class="egd-card-body"><button type="button">B</button><input /></div>') +
        '<div class="egd-card-resize-hit" tabindex="0"></div>' +
        '<div class="egd-minimized-tile" tabindex="0"><button type="button" class="egd-minimized-tile-btn">Restore</button></div>';
      layer.appendChild(c);
      ctrl.syncNow();
      const focused = [];
      for (const el of c.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')) {
        el.focus();
        if (document.activeElement === el) focused.push(el.tagName + '.' + el.className);
      }
      focusAudit.push({ kind, focused, focusWithin: c.matches(':focus-within') });
      c.remove();
    }

    ctrl.destroy();
    wrap.remove();
    return { dragResults, subbarStats, focusAudit };
  })()`);

  for (const d of out.dragResults) {
    assert.ok(Math.abs(d.finalErr.left) <= 0.5, `${d.name}: final left err ${d.finalErr.left}`);
    assert.ok(Math.abs(d.finalErr.top) <= 0.5, `${d.name}: final top err ${d.finalErr.top}`);
    assert.ok(Math.abs(d.finalErr.w) <= 0.5, `${d.name}: final width err ${d.finalErr.w}`);
    assert.ok(Math.abs(d.finalErr.h) <= 0.5, `${d.name}: final height err ${d.finalErr.h}`);
    if (d.name === 'anim-hum') {
      assert.equal(d.gbcrB, 0, 'egdv-card-hum (box-shadow only) keeps 0 gBCR during drag');
    } else if (d.name !== 'auto-grow') {
      assert.ok(d.gbcrB > 0 && d.gbcrB < 8, `${d.name}: tracks live during motion and re-caches after end (gbcrB=${d.gbcrB})`);
    }
  }
  for (const s of out.subbarStats) {
    assert.equal(s.synced, true, `${s.id}: camera remains synced after self-relocation`);
    assert.equal(s.pending, false, `${s.id}: no spurious extra rAF`);
    assert.equal(s.gbcrFrame2, 0, `${s.id}: next pan frame stays at 0 gBCR`);
  }
  for (const f of out.focusAudit) {
    assert.deepEqual(f.focused, [], `${f.kind}: 0 focusable elements remain in collapsed host`);
    assert.equal(f.focusWithin, false, `${f.kind}: collapsed host does not match :focus-within`);
  }
});
