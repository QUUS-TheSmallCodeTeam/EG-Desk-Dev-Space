// 임시 이름 (Lane ALLFLAGS, 2026-12-15): 다중 플래그 동시 활성화 충돌 회귀 시험(순수 Node, Firefox 미기동).
// 검증 대상:
//   1. FOCUSTAB + N4FIX2: 집중 보기·2분할에서 비집중 위젯 카드의 제목 편집 연필 단추(.egd-card-chrome-btn-edit-title)도
//      tabindex="-1" 로 제외되고, 집중 보기 종료 시 roving Tab 정지점이 중복 없이 복원된다.
//   2. BACKBARDIM + TOPCLAMP: 상단 고정(barTopOffset >= 0)된 가려진 뒤 카드 바의 가림 구멍 판정 및
//      흐림 복제 바(.egd-card-chrome-dim-bar)의 top / bottom:auto / data-chrome-top-clamped 동기화.
//   3. BACKBARDIM + 집중 보기·2분할: 전체화면 집중 보기·2분할 중 배경 비집중 카드의 흐림 복제 바가 집중 창 위로 비치지 않는다.
//   4. ACTIVEBAR + TOPCLAMP: CSS 블록 EGD-DESIGN-V9-ACTIVEBAR 가 EGD-DESIGN-V9-TOPCLAMP 뒤에 위치해
//      상단 고정 활성 바에서도 기존 활성 머리 그라데이션이 유지된다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMiniDom() {
  const byId = new Map();
  class El {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.localName = this.tagName.toLowerCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this._id = '';
      this._classes = new Set();
      this._tabIndex = this.localName === 'button' ? 0 : -1;
      const self = this;
      this.classList = {
        add(...xs) { for (const x of xs) if (x) self._classes.add(x); },
        remove(...xs) { for (const x of xs) self._classes.delete(x); },
        contains(x) { return self._classes.has(x); },
      };
    }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() { let p = this; while (p) { if (p === doc.documentElement) return true; p = p.parentNode; } return false; }
    get id() { return this._id; }
    set id(v) { if (this._id) byId.delete(this._id); this._id = String(v || ''); if (this._id) byId.set(this._id, this); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get tabIndex() { const a = this.attrs.get('tabindex'); return a != null ? Number(a) : this._tabIndex; }
    set tabIndex(v) { this._tabIndex = Number(v); this.attrs.set('tabindex', String(v)); }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
      if (k === 'tabindex') this._tabIndex = Number(v);
    }
    getAttribute(k) { if (k === 'id') return this.id || null; return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, c);
      else this.children.push(c);
      return c;
    }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    addEventListener() {}
    removeEventListener() {}
    matches(sel) {
      return sel.split(',').map(s => s.trim().replace(/^:scope\s*>\s*/, '')).some(p => {
        if (p.startsWith('.')) return this._classes.has(p.slice(1));
        if (p.startsWith('#')) return this._id === p.slice(1);
        return this.localName === p;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() { return this._rect || { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }; }
    contains(other) { let p = other; while (p) { if (p === this) return true; p = p.parentNode; } return false; }
  }
  const root = new El('html'); root.classList.add('egd-design-virtual');
  const vp = new El('div'); vp.id = 'egd-canvas-viewport'; vp._rect = { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  const layer = new El('div'); layer.id = 'egd-canvas-layer'; layer.style.transform = 'translate(0px, 0px) scale(1)';
  vp.appendChild(layer); root.appendChild(vp);
  const doc = {
    documentElement: root,
    body: vp,
    createElement: t => new El(t),
    createElementNS: (_ns, t) => new El(t),
    getElementById: id => byId.get(id) || null,
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
  };
  return { doc, win, vp, layer, El };
}

test('ALLFLAGS 1: BACKBARDIM + TOPCLAMP holesIntersectChromeBar supports clamped positive barTopOffset while keeping default unchanged', () => {
  const backTarget = { screenRect: { left: 100, top: -150, width: 420, height: 400, right: 520, bottom: 250 }, z: 10, order: 0 };
  const frontOccluder = { screenRect: { left: 80, top: 20, width: 300, height: 300, right: 380, bottom: 320 }, z: 20, order: 1 };
  const occ = CardChromeLayer.computeChromeOcclusion(backTarget, [frontOccluder], { barHeight: 32, barTopOffset: 202 });
  assert.equal(occ.occluded, true);
  assert.equal(CardChromeLayer.holesIntersectChromeBar(occ.holes, 32, 202), true);
  assert.equal(CardChromeLayer.holesIntersectChromeBar(occ.holes, 32), false);
  assert.equal(CardChromeLayer.holesIntersectChromeBar([{ top: -20, bottom: -5 }], 32), true);
});

test('ALLFLAGS 2: FOCUSTAB + N4FIX2 + BACKBARDIM + TOPCLAMP combined controller lifecycle', () => {
  const { doc, win, vp, layer, El } = createMiniDom();
  const makeCard = (id, kind, rect, z, active = false) => {
    const c = new El('div');
    c.id = id;
    c.classList.add('egd-canvas-card', `egd-${kind}-card`);
    c.dataset.cardType = kind;
    c.dataset.deskWindowKind = kind;
    c.style.left = `${rect.left}px`;
    c.style.top = `${rect.top}px`;
    c.style.width = `${rect.width}px`;
    c.style.height = `${rect.height}px`;
    c.style.zIndex = String(z);
    c._rect = { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
    const h = new El('div'); h.classList.add('egd-card-header');
    const t = new El('span'); t.classList.add(kind === 'widget' ? 'egd-widget-card-title' : 'egd-desk-window-title'); t.textContent = id;
    const max = new El('button'); max.classList.add('egd-card-dot-max');
    const close = new El('button'); close.classList.add('egd-card-dot-close');
    h.appendChild(t); h.appendChild(max); h.appendChild(close);
    c.appendChild(h);
    if (active) c.classList.add('egd-entity-active');
    layer.appendChild(c);
    return c;
  };

  const frontChat = makeCard('card-front-chat', 'chat', { left: 100, top: 20, width: 420, height: 380 }, 40030, true);
  makeCard('widget-back', 'widget', { left: 140, top: -120, width: 420, height: 420 }, 40010, false);
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'card-front-chat', cardFullscreen: null };

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport: vp,
    layer,
    state,
    initialEnabled: true,
    initialWidgetTitleEditButton: true,
    initialFocusTabPolicyEnabled: true,
    initialOccludedBarDim: true,
    initialTopClamp: true,
    initialActiveBarHead: true,
  });
  ctrl.syncNow();

  const host = doc.getElementById('egd-card-chrome-layer');
  const backItem = ctrl.getItemForCard('widget-back');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1');

  const dimItem = host.children.find(n => n.classList.contains('egd-card-chrome-dim-item') && n.getAttribute('data-dim-card-id') === 'widget-back');
  assert.ok(dimItem, 'BACKBARDIM + TOPCLAMP creates dimmed bar for top-clamped occluded back card');
  const dimBar = dimItem.querySelector('.egd-card-chrome-dim-bar');
  assert.equal(dimBar.style.top, '172px');
  assert.equal(dimBar.style.bottom, 'auto');
  assert.equal(dimItem.getAttribute(CardChromeLayer.CARD_CHROME_TOP_CLAMPED_ATTR), '1');

  // Enter Focus View on frontChat
  frontChat.classList.add('egd-card-fullscreen');
  state.cardFullscreen = { cardId: 'card-front-chat', mode: 'focus', split: null };
  ctrl.syncNow();

  const editBtn = backItem.querySelector('.egd-card-chrome-btn-edit-title');
  assert.ok(editBtn);
  assert.equal(editBtn.getAttribute('tabindex'), '-1', 'FOCUSTAB excludes N4FIX2 widget title edit button during focus view');
  const dimDuringFocus = host.children.find(n => n.classList.contains('egd-card-chrome-dim-item') && n.getAttribute('data-dim-card-id') === 'widget-back');
  assert.equal(dimDuringFocus, undefined, 'BACKBARDIM suppresses background card dim bar during focus view');

  // Exit Focus View
  frontChat.classList.remove('egd-card-fullscreen');
  state.cardFullscreen = null;
  ctrl.syncNow();

  const visibleBtns = [editBtn, ...backItem.querySelectorAll('.egd-card-chrome-btn').filter(b => b !== editBtn && !b.hidden)];
  const zeroStops = visibleBtns.filter(b => b.getAttribute('tabindex') === '0');
  assert.equal(zeroStops.length, 1, 'exactly one roving Tab stop after focus exit');
  assert.equal(zeroStops[0], editBtn);
  const dimAfterExit = host.children.find(n => n.classList.contains('egd-card-chrome-dim-item') && n.getAttribute('data-dim-card-id') === 'widget-back');
  assert.ok(dimAfterExit, 'BACKBARDIM restored after returning to desk');
  ctrl.destroy();
});

test('ALLFLAGS 3: EGD-DESIGN-V9-ACTIVEBAR sits after EGD-DESIGN-V9-TOPCLAMP and before EGD-DESIGN-VIRTUAL-END', () => {
  const css = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const topClampIdx = css.indexOf('/* EGD-DESIGN-V9-TOPCLAMP-BEGIN */');
  const activeBarIdx = css.indexOf('/* EGD-DESIGN-V9-ACTIVEBAR-BEGIN */');
  const virtualEndIdx = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  // 임시 이름 (Lane R10FIX, R10 L1(나)): 17856 은 CSS 동결 줄 번호이므로 문자 오프셋이 아니라 줄 번호로 비교한다
  // (표식이 없을 때 slice(0, -1) 이 통과하지 않도록 topClampIdx >= 0 도 함께 확인).
  assert.ok(topClampIdx >= 0 && css.slice(0, topClampIdx).split('\n').length > 17856 && activeBarIdx > topClampIdx && virtualEndIdx > activeBarIdx);
});
