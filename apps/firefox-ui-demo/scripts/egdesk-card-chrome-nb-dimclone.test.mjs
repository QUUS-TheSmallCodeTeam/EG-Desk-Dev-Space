// 임시 이름 (Lane NB-DIMCLONE + DIMCLONE, Candidate C6):
// Part 1: EGDESK_CHROME_OCCLUDED_BAR_DIM + EGDESK_CARD_CHROME_SUBBAR 동시 켬 시
//         흐림 복제 바가 둘째 줄 높이(32/28/22/40px)만큼 올라간 원래 바와 같은 줄에 놓이고, 표시 판정도 그 줄을 보며
//         OCCDIM-B 의 1/120px 기본 여유 경계가 함께 유지되는지 검증.
// Part 2: 룩 꺼짐(!lookOn(), EGDESK_CARD_CHROME_LOOKOFF=on 포함)에서 BACKBARDIM CSS 가 적용되지 않아
//         스타일 없는 (0,0) 흐림 복제가 쌓이지 않도록 복제를 만들지 않고, 룩 켬→꺼짐→켬 전환에서 깨끗이 제거·복원되는지 검증.
// MiniDOM·모의 카드는 egdesk-card-chrome-occluded-bar-dim.test.mjs 의 것을 그대로 옮겼다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMiniDom({ deferRaf = false, lookOn = true } = {}) {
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
  if (lookOn) root.classList.add('egd-design-virtual');
  const head = new MiniElement('head');
  root.appendChild(head);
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
    head,
    body,
    createElement: (tag) => new MiniElement(tag),
    createElementNS: (_ns, tag) => new MiniElement(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const rafQueue = [];
  let nextRafId = 1;
  const flushRaf = () => {
    let guard = 0;
    while (rafQueue.length > 0 && guard < 50) {
      guard += 1;
      rafQueue.shift().fn();
    }
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) {
      if (!deferRaf) {
        fn();
        return 1;
      }
      const id = nextRafId++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex(r => r.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    getComputedStyle(el) { return el?.style || {}; },
  };

  return { doc, win, root, viewport, layer, flushRaf };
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

function addBrowserToolbar(doc, header) {
  const bar = doc.createElement('div');
  bar.className = 'egd-desk-window-toolbar';
  header.appendChild(bar);
  return bar;
}

function makeScene({ subbar = true, zoom = 1, front = null, lookOn = true, keepInLookOff = false, occludedBarDim = true, deferRaf = false } = {}) {
  const { doc, win, root, viewport, layer, flushRaf } = createMiniDom({ lookOn, deferRaf });
  const camera = { pan: { x: 40, y: 40 }, zoom };
  const state = { pan: camera.pan, zoom, activeEntityId: 'card-front', cardFullscreen: null };
  const back = makeMockCard(doc, { id: 'card-back', kind: 'browser', title: '뒤 브라우저', left: 340, top: 250, width: 640, height: 360, zIndex: 40015 });
  addBrowserToolbar(doc, back.header);
  const fr = makeMockCard(doc, front || { id: 'card-front', kind: 'chat', title: '앞 채팅', left: 80, top: 40, width: 472, height: 560, zIndex: 40020 });
  layer.appendChild(back.card);
  layer.appendChild(fr.card);
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    initialCardChromeSubbar: subbar,
    initialKeepInLookOff: keepInLookOff,
    initialOccludedBarDim: occludedBarDim,
  });
  ctrl.syncNow();
  return { ctrl, doc, root, camera, state, back, fr, flushRaf };
}

const dimBarOf = (ctrl, id) => ctrl.getDimItemForCard(id)?.querySelector?.('.egd-card-chrome-dim-bar') || null;
const dimCountOf = (ctrl) => ctrl.host.querySelectorAll('.egd-card-chrome-dim-item').length;

test('1. 둘째 줄 보임 + 상단 고정 아님: 흐림 복제 바 bottom 이 원래 바 CSS 와 같은 calc(100% + 32px)', () => {
  const { ctrl } = makeScene({ subbar: true });
  assert.ok(ctrl.getDimItemForCard('card-back'), '가려진 뒤 카드에 흐림 복제가 있다');
  const bar = dimBarOf(ctrl, 'card-back');
  assert.ok(bar);
  assert.equal(bar.style.bottom, 'calc(100% + 32px)');
  assert.equal(bar.style.top, '');
});

test('2. SUBBAR 꺼짐: 흐림 복제 바 bottom 은 지금과 같이 빈 값', () => {
  const { ctrl } = makeScene({ subbar: false });
  const bar = dimBarOf(ctrl, 'card-back');
  assert.ok(bar, '가려진 뒤 카드에 흐림 복제가 있다');
  assert.equal(bar.style.bottom, '');
  assert.equal(bar.style.top, '');
});

test('3. 둘째 줄 숨김(줌 0.4, 상호작용 아님): bottom 은 빈 값', () => {
  const { ctrl } = makeScene({ subbar: true, zoom: 0.4 });
  const bar = dimBarOf(ctrl, 'card-back');
  if (bar) assert.equal(bar.style.bottom, '');
  assert.equal(CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'browser', zoom: 0.4, interactive: false }).visible, false);
});

test('4. 판정: 둘째 줄 위 원래 바 줄만 가린 앞 카드(아래 끝이 원래 바 줄 안)는 흐림이 생긴다', () => {
  // 뒤 카드 화면 top 290, 원래 바 226~258, 둘째 줄 258~290. 앞 카드 화면 y 40~245.
  const { ctrl } = makeScene({ subbar: true, front: { id: 'card-front', kind: 'file', title: '앞 파일', left: 360, top: 0, width: 300, height: 205, zIndex: 40020 } });
  const bar = dimBarOf(ctrl, 'card-back');
  assert.ok(bar, '원래 바 줄이 가려지면 흐림 복제가 있다');
  assert.equal(bar.style.bottom, 'calc(100% + 32px)');
});

test('5. 판정 도우미: 둘째 줄 자리만 가린 구멍은 원래 바 줄 판정(-(32+32))에서 빠지고, 예전 판정(null)에서는 잡혔다', () => {
  const subbarOnlyHoles = [{ left: 0, top: -28, right: 200, bottom: -5 }];
  assert.equal(CardChromeLayer.holesIntersectChromeBar(subbarOnlyHoles, 32, -(32 + 32)), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar(subbarOnlyHoles, 32, null), true);
  const barRowHoles = [{ left: 0, top: -60, right: 200, bottom: -40 }];
  assert.equal(CardChromeLayer.holesIntersectChromeBar(barRowHoles, 32, -(32 + 32)), true);
  assert.equal(CardChromeLayer.holesIntersectChromeBar(barRowHoles, 32, null), false);
});

function addSubbarFor(doc, kind, back) {
  if (kind === 'browser') return addBrowserToolbar(doc, back.header);
  if (kind === 'memo') {
    const bar = doc.createElement('div');
    bar.className = 'egd-memo-targetbar';
    back.header.appendChild(bar);
    return bar;
  }
  if (kind === 'ontology') {
    const lens = doc.createElement('div');
    lens.className = 'egd-ontology-header-lens';
    back.header.appendChild(lens);
    return lens;
  }
  if (kind === 'chat') {
    const body = doc.createElement('div');
    body.className = 'egd-chat-card-body';
    const head = doc.createElement('div');
    head.className = 'egd-codex-conversation-hud-head';
    body.appendChild(head);
    back.card.appendChild(body);
    return head;
  }
  return null;
}

function makeKindScene({ kind, subbar = true, front }) {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 40, y: 40 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-front', cardFullscreen: null };
  const back = makeMockCard(doc, { id: 'card-back', kind, title: '뒤 카드', left: 340, top: 250, width: 640, height: 360, zIndex: 40015 });
  addSubbarFor(doc, kind, back);
  const fr = makeMockCard(doc, front || { id: 'card-front', kind: 'file', title: '앞 파일', left: 80, top: 40, width: 472, height: 560, zIndex: 40020 });
  layer.appendChild(back.card);
  layer.appendChild(fr.card);
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    initialCardChromeSubbar: subbar,
  });
  ctrl.setOccludedBarDim(true);
  ctrl.syncNow();
  return { ctrl };
}

const SUBBAR_PX = {
  browser: CardChromeLayer.CARD_CHROME_BROWSER_SUBBAR_HEIGHT_PX,
  memo: CardChromeLayer.CARD_CHROME_MEMO_SUBBAR_HEIGHT_PX,
  ontology: CardChromeLayer.CARD_CHROME_ONTOLOGY_SUBBAR_HEIGHT_PX,
  chat: CardChromeLayer.CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX,
};

for (const kind of ['browser', 'memo', 'ontology', 'chat']) {
  test(`6.${kind}. 둘째 줄 보임: 흐림 복제 바 bottom 이 calc(100% + ${SUBBAR_PX[kind]}px), SUBBAR 꺼짐은 빈 값`, () => {
    const on = makeKindScene({ kind, subbar: true });
    const barOn = dimBarOf(on.ctrl, 'card-back');
    assert.ok(barOn, `${kind}: 가려진 뒤 카드에 흐림 복제가 있다`);
    assert.equal(barOn.style.bottom, `calc(100% + ${SUBBAR_PX[kind]}px)`);
    const off = makeKindScene({ kind, subbar: false });
    const barOff = dimBarOf(off.ctrl, 'card-back');
    assert.ok(barOff, `${kind}: SUBBAR 꺼짐에서도 흐림 복제가 있다`);
    assert.equal(barOff.style.bottom, '');
  });
}

test('7. 판정: 둘째 줄 자리만 가린 앞 카드는 흐림이 없고, 같은 앞 카드라도 SUBBAR 꺼짐(바가 그 자리)이면 흐림이 있다', () => {
  // 뒤 카드 화면 top 290. 앞 카드 화면 y 264~464 (뒤 카드 기준 -26 부터). 둘째 줄 켬이면 원래 바 줄 [-64,-32] 와 안 겹친다.
  const front = { id: 'card-front', kind: 'file', title: '앞 파일', left: 360, top: 224, width: 300, height: 200, zIndex: 40020 };
  const on = makeKindScene({ kind: 'browser', subbar: true, front });
  assert.equal(on.ctrl.getDimItemForCard('card-back'), null, '둘째 줄만 가리면 흐림 없음');
  const off = makeKindScene({ kind: 'browser', subbar: false, front });
  assert.ok(off.ctrl.getDimItemForCard('card-back'), 'SUBBAR 꺼짐이면 바 줄이 가려져 흐림 있음');
});

test('8. 상단 고정: 둘째 줄이 보여도 흐림 복제 바는 지금처럼 원래 바와 같은 top 과 bottom auto', () => {
  const { doc, win, viewport, layer } = createMiniDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-front', cardFullscreen: null };
  const back = makeMockCard(doc, { id: 'card-back', kind: 'browser', title: '뒤 브라우저', left: 140, top: -120, width: 420, height: 420, zIndex: 40010 });
  addBrowserToolbar(doc, back.header);
  const fr = makeMockCard(doc, { id: 'card-front', kind: 'chat', title: '앞 채팅', left: 100, top: 20, width: 420, height: 380, zIndex: 40030 });
  layer.appendChild(back.card);
  layer.appendChild(fr.card);
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    initialCardChromeSubbar: true,
    initialOccludedBarDim: true,
    initialTopClamp: true,
  });
  ctrl.syncNow();
  const backItem = ctrl.getItemForCard('card-back');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1', '뒤 카드 바가 상단 고정');
  const bar = dimBarOf(ctrl, 'card-back');
  assert.ok(bar, '상단 고정된 가려진 뒤 카드에 흐림 복제가 있다');
  assert.equal(bar.style.bottom, 'auto');
  const realBar = backItem.querySelector('.egd-card-chrome-bar');
  assert.ok(realBar.style.top, '원래 바 top 이 있다');
  assert.equal(bar.style.top, realBar.style.top);
});

test('9. C6 Part 2 (Look-OFF 시작 + keepInLookOff=true): 룩 꺼짐에서는 흐림 복제가 생성되지 않는다(0개), 원래 항목 가림 구멍만 유지', () => {
  const { ctrl } = makeScene({ lookOn: false, keepInLookOff: true, occludedBarDim: true, subbar: true });
  assert.equal(ctrl.isEnabled(), true, 'keepInLookOff=true 이므로 크롬 층 자체는 활성');
  assert.equal(ctrl.isLookOffFallbackActive(), true, '룩 꺼짐 전용 스타일이 활성');
  const backItem = ctrl.getItemForCard('card-back');
  assert.ok(backItem, '원래 크롬 항목은 존재');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', '원래 항목의 가림 구멍은 유지');
  assert.equal(ctrl.getDimItemForCard('card-back'), null, '룩 꺼짐에서는 흐림 복제를 만들지 않는다');
  assert.equal(dimCountOf(ctrl), 0, '크롬 층에 스타일 없는 흐림 복제 요소가 0개');
});

test('10. C6 Part 2 (Look-ON <-> Look-OFF 전환 + keepInLookOff=true): 룩 꺼짐 시 즉시 제거(rAF 전 포함), 룩 재켬 시 원래 바 줄 위치로 복원', () => {
  const { ctrl, root, flushRaf } = makeScene({
    lookOn: true,
    keepInLookOff: true,
    occludedBarDim: true,
    subbar: true,
    deferRaf: true,
  });
  // 초기 Look-ON: 흐림 복제 1개, SUBBAR +32px 정렬
  assert.equal(dimCountOf(ctrl), 1, 'Look-ON 초기 흐림 복제 1개');
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');

  // Look-ON -> Look-OFF 전환: refreshLook() 직후(rAF 실행 전에도!) 0개, rAF·syncNow 후에도 0개
  root.classList.remove('egd-design-virtual');
  ctrl.refreshLook();
  assert.equal(ctrl.isEnabled(), true, 'keepInLookOff=true 이므로 크롬 층은 계속 활성');
  assert.equal(ctrl.isLookOffFallbackActive(), true);
  assert.equal(ctrl.getDimItemForCard('card-back'), null, 'refreshLook 직후(rAF 전)에도 기존 흐림 복제가 즉시 제거된다');
  assert.equal(dimCountOf(ctrl), 0);
  flushRaf();
  assert.equal(dimCountOf(ctrl), 0, 'rAF 후에도 흐림 복제 0개');
  ctrl.syncNow();
  assert.equal(dimCountOf(ctrl), 0, 'syncNow 후에도 흐림 복제 0개');

  // Look-OFF -> Look-ON 재전환: 흐림 복제가 1개로 깨끗이 복원되고 SUBBAR 정렬 유지
  root.classList.add('egd-design-virtual');
  ctrl.refreshLook();
  flushRaf();
  assert.equal(ctrl.isLookOffFallbackActive(), false);
  assert.equal(dimCountOf(ctrl), 1, 'Look-ON 복귀 시 흐림 복제 1개 복원');
  const restoredDim = ctrl.getDimItemForCard('card-back');
  assert.ok(restoredDim);
  assert.equal(restoredDim.style.pointerEvents, 'none');
  assert.equal(restoredDim.getAttribute('aria-hidden'), 'true');
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');

  // refreshLook 없이 루트 class 만 제거된 상태에서 syncNow() 를 직접 호출해도 syncDimEntry 의 !lookOn() 가드가 제거한다
  root.classList.remove('egd-design-virtual');
  ctrl.syncNow();
  assert.equal(ctrl.getDimItemForCard('card-back'), null, 'syncDimEntry !lookOn() 가드가 직접 syncNow 에서도 제거');
  assert.equal(dimCountOf(ctrl), 0);

  // 다시 룩 class 복원 후 syncNow() -> 복원
  root.classList.add('egd-design-virtual');
  ctrl.syncNow();
  assert.equal(dimCountOf(ctrl), 1);
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');
  ctrl.destroy();
});

test('11. OFF 경로 불변: occludedBarDim=false + keepInLookOff=true + subbar=true 는 Look-ON/OFF 전 구간에서 dim 0개 및 clipPath 불변', () => {
  const { ctrl, root } = makeScene({ lookOn: true, keepInLookOff: true, occludedBarDim: false, subbar: true });
  const item = ctrl.getItemForCard('card-back');
  const clipOn = item.style.clipPath;
  assert.equal(dimCountOf(ctrl), 0);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null);

  root.classList.remove('egd-design-virtual');
  ctrl.refreshLook();
  ctrl.syncNow();
  assert.equal(dimCountOf(ctrl), 0);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR), null);
  assert.equal(item.style.clipPath, clipOn);

  root.classList.add('egd-design-virtual');
  ctrl.refreshLook();
  ctrl.syncNow();
  assert.equal(dimCountOf(ctrl), 0);
  assert.equal(item.style.clipPath, clipOn);
  ctrl.destroy();
});

test('12. OCCDIM-B 공존: dimSubbarLift > 0(32/28/22/40px)에서도 1/120px 기본 epsilon 경계와 1/60px 실제 겹침 판정이 유지된다', () => {
  const H = CardChromeLayer.holesIntersectChromeBar;
  const E = CardChromeLayer.CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX;
  assert.equal(E, 1 / 120);

  // (a) 순수 도우미 경계: 4종 둘째 줄 높이 모두에 대해 올라간 바 띠 [-(32+N)-4, -N+4]
  for (const [kind, lift] of Object.entries(SUBBAR_PX)) {
    const offset = -(32 + lift);
    const topBound = offset - 4;
    const bottomBound = offset + 32 + 4;
    for (const d of [0, 2.8e-14, 8.5e-4, 1 / 120]) {
      assert.equal(H([{ left: 0, top: topBound - 20, right: 200, bottom: topBound + d }], 32, offset), false, `${kind} top +${d}px -> false`);
      assert.equal(H([{ left: 0, top: bottomBound - d, right: 200, bottom: bottomBound + 20 }], 32, offset), false, `${kind} bottom -${d}px -> false`);
      // 음성 대조: epsilon=0 이면 양수 오차는 모두 참
      assert.equal(H([{ left: 0, top: bottomBound - d, right: 200, bottom: bottomBound + 20 }], 32, offset, 0), d > 0, `${kind} eps=0 bottom -${d}px`);
    }
    for (const d of [1 / 60, 0.05, 4]) {
      assert.equal(H([{ left: 0, top: topBound - 20, right: 200, bottom: topBound + d }], 32, offset), true, `${kind} top +${d}px -> true`);
      assert.equal(H([{ left: 0, top: bottomBound - d, right: 200, bottom: bottomBound + 20 }], 32, offset), true, `${kind} bottom -${d}px -> true`);
    }
  }

  // (b) 컨트롤러 통합 경계: 브라우저 둘째 줄(32px) 보임 -> 올라간 바 띠 아래 경계 = -28px (카드 top 290 기준 화면 y=262).
  // 앞 카드 top 이 경계 안쪽으로 1/120px(=8.33e-3) 또는 8.5e-4px 만 들어오면 흐림 없음, 1/60px(=1 app unit) 들어오면 흐림 있음.
  const runBoundary = (intrusionPx) => {
    // pan.y=40, back.top=250 -> back screen top=290, bottomBound=-28 -> boundary screen y=262 -> world top = 222 - intrusionPx
    const frontTop = 222 - intrusionPx;
    const { ctrl } = makeScene({
      subbar: true,
      occludedBarDim: true,
      front: { id: 'card-front', kind: 'file', title: '앞 파일', left: 360, top: frontTop, width: 300, height: 200, zIndex: 40020 },
    });
    const dim = ctrl.getDimItemForCard('card-back');
    const bottom = dimBarOf(ctrl, 'card-back')?.style?.bottom || null;
    ctrl.destroy();
    return { dimmed: Boolean(dim), bottom };
  };
  for (const subEps of [0, 8.5e-4, 1 / 120]) {
    const r = runBoundary(subEps);
    assert.equal(r.dimmed, false, `lifted bar bottom boundary +${subEps}px -> no dim`);
  }
  const real1au = runBoundary(1 / 60);
  assert.equal(real1au.dimmed, true, 'lifted bar bottom boundary +1/60px (1 app unit) -> dimmed');
  assert.equal(real1au.bottom, 'calc(100% + 32px)');
});

test('13. 동적 전환: 둘째 줄 숨김/표시, SUBBAR 켬/끔, 상단 고정/해제 전환 시 복제 바 bottom/top 이 즉시 갱신된다', () => {
  const { ctrl, camera, state, back } = makeScene({ subbar: true, occludedBarDim: true });
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');

  // 줌 0.4(비상호작용 -> 둘째 줄 숨김)
  camera.zoom = 0.4;
  state.zoom = 0.4;
  ctrl.syncNow();
  const barAt04 = dimBarOf(ctrl, 'card-back');
  if (barAt04) assert.equal(barAt04.style.bottom, '');

  // 줌 1.0 복귀 -> 다시 calc(100% + 32px)
  camera.zoom = 1;
  state.zoom = 1;
  ctrl.syncNow();
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');

  // SUBBAR 동적 끔 -> '' / 동적 켬 -> calc(100% + 32px)
  ctrl.setCardChromeSubbar(false);
  ctrl.syncNow();
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, '');
  ctrl.setCardChromeSubbar(true);
  ctrl.syncNow();
  assert.equal(dimBarOf(ctrl, 'card-back')?.style?.bottom, 'calc(100% + 32px)');

  // 상단 고정 켬 + 카드 위로 이동 -> bottom: auto, top 일치 -> 원위치 복귀 -> top: '', bottom: calc(100% + 32px)
  ctrl.setTopClampEnabled(true);
  back.card.style.top = '-120px';
  ctrl.syncNow();
  const realBar = ctrl.getItemForCard('card-back').querySelector('.egd-card-chrome-bar');
  const clampedDimBar = dimBarOf(ctrl, 'card-back');
  assert.ok(clampedDimBar);
  assert.equal(clampedDimBar.style.bottom, 'auto');
  assert.equal(clampedDimBar.style.top, realBar.style.top);

  back.card.style.top = '250px';
  ctrl.syncNow();
  const unclampedDimBar = dimBarOf(ctrl, 'card-back');
  assert.ok(unclampedDimBar);
  assert.equal(unclampedDimBar.style.top, '');
  assert.equal(unclampedDimBar.style.bottom, 'calc(100% + 32px)');
  ctrl.destroy();
});

test('14. Headless Gecko 실증: 4종 카드(browser/memo/ontology/chat) SUBBAR +32/28/22/40px 복제 바 실측 0px 정렬 + Look-OFF (0,0) 쌓임 0건·복귀 복원', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'dimclone-1216-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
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
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;transform:translate(40px, 40px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeCard = ({ id, kind, title, x, y, w, h, z, withSubbar }) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-' + kind + '-card';
      card.dataset.deskWindowKind = kind;
      card.style.cssText = 'position:absolute;box-sizing:border-box;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;z-index:' + z + ';background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);';
      let subHtml = '';
      let bodyCls = 'egd-card-body egd-desk-window-body';
      let bodyInner = '<p>' + title + '</p>';
      if (withSubbar && kind === 'browser') subHtml = '<div class="egd-desk-window-toolbar">toolbar</div>';
      if (withSubbar && kind === 'memo') subHtml = '<div class="egd-memo-targetbar">memo-bar</div>';
      if (withSubbar && kind === 'ontology') subHtml = '<div class="egd-ontology-header-lens">lens</div>';
      if (withSubbar && kind === 'chat') {
        bodyCls = 'egd-card-body egd-chat-card-body';
        bodyInner = '<div class="egd-codex-conversation-hud-head">chat-head</div>';
      }
      card.innerHTML =
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
          '<strong class="egd-card-page-title">' + title + '</strong>' +
          '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></button>' +
          '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
        '</div>' + subHtml + '</div>' +
        '<div class="' + bodyCls + '" style="height:100%;box-sizing:border-box;">' + bodyInner + '</div>';
      layer.appendChild(card);
      return card;
    };

    const camera = { pan: { x: 40, y: 40 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-front', cardFullscreen: null };
    const front = makeCard({ id: 'card-front', kind: 'file', title: '앞 파일', x: 80, y: 40, w: 472, h: 560, z: 40020, withSubbar: false });

    const byKind = {};
    for (const kind of ['browser', 'memo', 'ontology', 'chat']) {
      const back = makeCard({ id: 'card-back-' + kind, kind, title: '뒤 ' + kind, x: 340, y: 250, w: 560, h: 320, z: 40015, withSubbar: true });
      const ctrl = mod.createCardChromeLayerController({
        window, document, viewport, layer, state,
        getCamera: () => camera,
        isLookOn: () => mod.isCardChromeLookOn(document),
        initialCardChromeSubbar: true,
        initialOccludedBarDim: true,
        initialKeepInLookOff: true,
      });
      ctrl.syncNow();
      const item = ctrl.getItemForCard(back.id);
      const mainBar = item.querySelector('.egd-card-chrome-bar');
      const dimItem = ctrl.getDimItemForCard(back.id);
      const dimBar = dimItem ? dimItem.querySelector('.egd-card-chrome-dim-bar') : null;
      const mbR = mainBar.getBoundingClientRect();
      const dbR = dimBar ? dimBar.getBoundingClientRect() : null;
      const hitAtDim = dbR ? document.elementFromPoint(Math.round(dbR.left + 40), Math.round(dbR.top + dbR.height / 2)) : null;
      byKind[kind] = {
        subbarAttr: item.getAttribute('data-chrome-subbar'),
        dimExists: Boolean(dimBar),
        mainBarTop: Math.round(mbR.top * 10) / 10,
        dimBarTop: dbR ? Math.round(dbR.top * 10) / 10 : null,
        diffTop: dbR ? Math.round((dbR.top - mbR.top) * 10) / 10 : null,
        dimBarOpacity: dimBar ? parseFloat(getComputedStyle(dimBar).opacity) : null,
        inlineBottom: dimBar ? dimBar.style.bottom : null,
        hitIsFront: Boolean(hitAtDim && front.contains(hitAtDim)),
      };
      ctrl.destroy();
      back.remove();
    }

    // Part 2: Look-ON -> Look-OFF -> Look-ON in real Gecko with keepInLookOff=true + occludedBarDim=true + subbar=true
    const backBrowser = makeCard({ id: 'card-back-look', kind: 'browser', title: '룩 전환 브라우저', x: 340, y: 250, w: 560, h: 320, z: 40015, withSubbar: true });
    const ctrl2 = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => mod.isCardChromeLookOn(document),
      initialCardChromeSubbar: true,
      initialOccludedBarDim: true,
      initialKeepInLookOff: true,
    });
    const frames = (n = 3) => new Promise(r => { const f = (k) => (k <= 0 ? r() : requestAnimationFrame(() => f(k - 1))); f(n); });
    ctrl2.syncNow();
    const sampleLook = () => {
      const dims = [...document.querySelectorAll('.egd-card-chrome-dim-item')];
      const item = ctrl2.getItemForCard(backBrowser.id);
      const mb = item?.querySelector('.egd-card-chrome-bar');
      const db = dims[0]?.querySelector('.egd-card-chrome-dim-bar');
      return {
        designVirtual: root.classList.contains('egd-design-virtual'),
        enabled: ctrl2.isEnabled(),
        lookOffFallback: ctrl2.isLookOffFallbackActive(),
        dimCount: dims.length,
        diffTop: (mb && db) ? Math.round((db.getBoundingClientRect().top - mb.getBoundingClientRect().top) * 10) / 10 : null,
        dimOpacity: db ? parseFloat(getComputedStyle(db).opacity) : null,
      };
    };
    const lookBefore = sampleLook();
    root.classList.remove('egd-design-virtual');
    await frames(3);
    const lookOff = sampleLook();
    root.classList.add('egd-design-virtual');
    await frames(3);
    const lookRestored = sampleLook();
    ctrl2.destroy();

    return { byKind, lookBefore, lookOff, lookRestored };
  })()`);

  for (const [kind, expectedLift] of [['browser', 32], ['memo', 28], ['ontology', 22], ['chat', 40]]) {
    const k = res.byKind[kind];
    assert.equal(k.subbarAttr, 'visible', `${kind}: subbar visible`);
    assert.equal(k.dimExists, true, `${kind}: dim bar rendered`);
    assert.equal(k.inlineBottom, `calc(100% + ${expectedLift}px)`, `${kind}: inline bottom matches subbar lift`);
    assert.equal(k.diffTop, 0, `${kind}: real Gecko dimBar.top - mainBar.top === 0 (got ${k.diffTop})`);
    assert.equal(k.dimBarOpacity, 0.5, `${kind}: dimmed opacity is 0.5`);
    assert.equal(k.hitIsFront, true, `${kind}: elementFromPoint on occluded lifted bar hits front card`);
  }

  assert.equal(res.lookBefore.designVirtual, true);
  assert.equal(res.lookBefore.dimCount, 1);
  assert.equal(res.lookBefore.diffTop, 0);
  assert.equal(res.lookBefore.dimOpacity, 0.5);

  assert.equal(res.lookOff.designVirtual, false);
  assert.equal(res.lookOff.enabled, true, 'keepInLookOff keeps chrome layer active');
  assert.equal(res.lookOff.lookOffFallback, true);
  assert.equal(res.lookOff.dimCount, 0, 'Look-OFF leaves 0 unstyled (0,0) dim clones');

  assert.equal(res.lookRestored.designVirtual, true);
  assert.equal(res.lookRestored.lookOffFallback, false);
  assert.equal(res.lookRestored.dimCount, 1, 'Look-ON cleanly restores dim clone');
  assert.equal(res.lookRestored.diffTop, 0, 'restored dim clone aligned at 0px');
  assert.equal(res.lookRestored.dimOpacity, 0.5);
});
