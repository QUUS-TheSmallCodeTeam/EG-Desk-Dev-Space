// 임시 이름: egdesk-left-drag-pan.test.mjs (Lane LEFTDRAG, 2026-12-15 라운드 재개분)
// 새 플래그(임시 이름) EGDESK_LEFT_DRAG_PAN / egdesk.leftDragPan, 기본 꺼짐.
// 켬: 선택 도구의 빈 캔버스 왼쪽 버튼 끌기 = 캔버스 이동(4px 를 넘게 끌 때만), 선택 사각형 = Shift 끌기.
// 꺼짐: 지금과 같다. 음성 대조는 git show 없이, 이 파일 안의 기준 코드 조각(BASE_RESOLVE_SRC)과 현재 파일만으로 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const marqueeSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasMarquee.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

// 기준 코드 조각: 이 레인 전의 resolveEmptyCanvasMouseDownAction 본문 그대로(int a1f471fc·7bfc191e 의 EGDeskCanvasMarquee.sys.mjs:39-52, 두 커밋에서 같음).
const BASE_RESOLVE_SRC = `
  if (!ev || typeof ev !== 'object') return 'ignore';
  if (ev.button === 1) return 'pan';
  if (ev.button !== 0) return 'ignore';
  if (ctx.boardDrawHandled) return 'board-draw';
  if (ctx.placeOntologyHandled) return 'place-ontology-board-draw';
  if (ev.metaKey) return 'pan';
  const tool = ctx.activeTool || 'select';
  if (ctx.panModifier || tool === 'hand') return 'pan';
  if (tool === 'label') return 'label';
  if (tool === 'pencil') return 'pencil';
  if (ctx.isShapeTool) return 'shape';
  return 'marquee';
`;
const baseResolve = new Function('ev', 'ctx = {}', BASE_RESOLVE_SRC);

const TOOLS = [
  { activeTool: 'select', isShapeTool: false },
  { activeTool: 'hand', isShapeTool: false },
  { activeTool: 'label', isShapeTool: false },
  { activeTool: 'pencil', isShapeTool: false },
  { activeTool: 'square', isShapeTool: true },
  { activeTool: undefined, isShapeTool: false },
];

function* eventGrid() {
  for (const button of [0, 1, 2]) {
    for (let mask = 0; mask < 16; mask += 1) {
      yield { button, shiftKey: !!(mask & 1), altKey: !!(mask & 2), ctrlKey: !!(mask & 4), metaKey: !!(mask & 8) };
    }
  }
}

function* ctxGrid() {
  for (const tool of TOOLS) {
    for (const panModifier of [false, true]) {
      for (const boardDrawHandled of [false, true]) {
        for (const placeOntologyHandled of [false, true]) {
          yield { ...tool, panModifier, boardDrawHandled, placeOntologyHandled };
        }
      }
    }
  }
}

test('1. flag off: resolver output equals the embedded base resolver on every button x modifier x tool x context cell', () => {
  let cells = 0;
  for (const ev of eventGrid()) {
    for (const ctx of ctxGrid()) {
      const base = baseResolve(ev, ctx);
      assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(ev, ctx), base, `unset ${JSON.stringify({ ev, ctx })}`);
      assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(ev, { ...ctx, leftDragPan: false }), base, `false ${JSON.stringify({ ev, ctx })}`);
      // 'on' 같은 문자열·1 은 켬으로 보지 않는다(uc.js 가 boolean 으로 넘김).
      assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(ev, { ...ctx, leftDragPan: 'on' }), base, `string ${JSON.stringify({ ev, ctx })}`);
      cells += 1;
    }
  }
  assert.equal(cells, 3 * 16 * TOOLS.length * 8);
  for (const bad of [null, undefined, 0, 'x']) {
    assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(bad, { leftDragPan: true }), 'ignore');
  }
});

test('2. flag on: select tool swaps plain drag and Shift drag; the modifier table', () => {
  const on = (ev, ctx = {}) => CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 0, ...ev }, { activeTool: 'select', isShapeTool: false, panModifier: false, leftDragPan: true, ...ctx });
  const PENDING = CanvasMarquee.LEFT_DRAG_PAN_PENDING_ACTION;
  assert.equal(PENDING, 'pending-pan');
  // 행: [설명, 이벤트, 문맥, 켬 결과, 꺼짐(기준) 결과]
  const rows = [
    ['plain left', {}, {}, PENDING, 'marquee'],
    ['Shift (key held: panModifier true)', { shiftKey: true }, { panModifier: true }, 'marquee', 'pan'],
    ['Shift (key not seen: panModifier false)', { shiftKey: true }, {}, 'marquee', 'marquee'],
    ['Cmd', { metaKey: true }, {}, 'pan', 'pan'],
    ['Cmd+Shift', { metaKey: true, shiftKey: true }, { panModifier: true }, 'pan', 'pan'],
    ['Space (panModifier, no Shift)', {}, { panModifier: true }, 'pan', 'pan'],
    ['Space held then Shift', { shiftKey: true }, { panModifier: true }, 'marquee', 'pan'],
    ['Option, board draw UI off', { altKey: true }, {}, PENDING, 'marquee'],
    ['Option, board draw handled', { altKey: true }, { boardDrawHandled: true }, 'board-draw', 'board-draw'],
    ['Shift+Option', { shiftKey: true, altKey: true }, { panModifier: true }, 'pan', 'pan'],
    ['Ctrl', { ctrlKey: true }, {}, PENDING, 'marquee'],
    ['Shift+Ctrl', { shiftKey: true, ctrlKey: true }, { panModifier: true }, 'pan', 'pan'],
    ['place-ontology board draw', {}, { placeOntologyHandled: true }, 'place-ontology-board-draw', 'place-ontology-board-draw'],
  ];
  for (const [label, ev, ctx, wantOn, wantOff] of rows) {
    assert.equal(on(ev, ctx), wantOn, `on: ${label}`);
    assert.equal(baseResolve({ button: 0, ...ev }, { activeTool: 'select', isShapeTool: false, panModifier: false, ...ctx }), wantOff, `base: ${label}`);
    assert.equal(on(ev, { ...ctx, leftDragPan: false }), wantOff, `off: ${label}`);
  }
  // 가운데 버튼·오른쪽 버튼
  assert.equal(on({ button: 1 }), 'pan');
  assert.equal(on({ button: 2 }), 'ignore');
});

test('2b. flag on: hand/label/pencil/shape tools and their Shift rows stay exactly as today', () => {
  for (const tool of TOOLS.filter(t => t.activeTool !== 'select' && t.activeTool !== undefined)) {
    for (const ev of eventGrid()) {
      for (const panModifier of [false, true]) {
        const ctx = { ...tool, panModifier };
        assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction(ev, { ...ctx, leftDragPan: true }), baseResolve(ev, ctx),
          `${tool.activeTool} ${JSON.stringify(ev)} panModifier=${panModifier}`);
      }
    }
  }
  // 선택 도구 이름이 비어 있으면(기본값 'select') 선택 도구와 같다.
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 0 }, { leftDragPan: true }), 'pending-pan');
  assert.equal(CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 0, shiftKey: true }, { leftDragPan: true, panModifier: true }), 'marquee');
});

test('2c. negative control: the base resolver ignores leftDragPan, so the flag-on rows above would fail without this lane', () => {
  assert.equal(baseResolve({ button: 0 }, { activeTool: 'select', leftDragPan: true }), 'marquee');
  assert.equal(baseResolve({ button: 0, shiftKey: true }, { activeTool: 'select', panModifier: true, leftDragPan: true }), 'pan');
  assert.notEqual(baseResolve({ button: 0 }, { activeTool: 'select', leftDragPan: true }),
    CanvasMarquee.resolveEmptyCanvasMouseDownAction({ button: 0 }, { activeTool: 'select', leftDragPan: true }));
});

test('3. Shift-only modifier and the click/drag threshold', () => {
  assert.equal(CanvasMarquee.isLeftDragMarqueeModifier({ shiftKey: true }), true);
  for (const extra of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    assert.equal(CanvasMarquee.isLeftDragMarqueeModifier({ shiftKey: true, ...extra }), false, JSON.stringify(extra));
  }
  assert.equal(CanvasMarquee.isLeftDragMarqueeModifier({}), false);
  assert.equal(CanvasMarquee.isLeftDragMarqueeModifier(null), false);
  assert.equal(CanvasMarquee.isLeftDragMarqueeModifier({ shiftKey: 1 }), false);

  assert.equal(CanvasMarquee.LEFT_DRAG_PAN_THRESHOLD_PX, 4);
  const moved = CanvasMarquee.hasLeftDragPanMoved;
  assert.equal(moved(100, 100, 100, 100), false, 'no movement = click');
  assert.equal(moved(100, 100, 104, 100), false, 'exactly 4px = still a click (same > 4 rule as shiftPick/boardMove)');
  assert.equal(moved(100, 100, 100, 96), false);
  assert.equal(moved(100, 100, 102, 103), false, 'hypot 3.6 = click');
  assert.equal(moved(100, 100, 103, 103), true, 'hypot 4.24 = drag');
  assert.equal(moved(100, 100, 105, 100), true);
  assert.equal(moved(100, 100, 95, 100), true);
  assert.equal(moved(100, 100, NaN, 100), false);
  assert.equal(moved(undefined, 100, 110, 100), false);
  assert.equal(moved(0, 0, 8, 0, { thresholdPx: 10 }), false);
  assert.equal(moved(0, 0, 11, 0, { thresholdPx: 10 }), true);
  assert.equal(moved(0, 0, 5, 0, { thresholdPx: -1 }), true, 'bad threshold falls back to 4');
  assert.equal(moved(0, 0, 3, 0, { thresholdPx: Number.NaN }), false);
  // 같은 4px 규칙을 쓰는 기존 코드(바꾸지 않음)가 그대로인지: 카드 Shift+클릭, 보드 이동, 선택 사각형 최소 크기.
  assert.match(surfaceJs, /if \(pick\.moved \|\| Math\.hypot\(ev\.clientX - pick\.x, ev\.clientY - pick\.y\) > 4\) return;/);
  assert.match(surfaceJs, /if \(!drag\.moved && Math\.hypot\(ev\.clientX - drag\.x, ev\.clientY - drag\.y\) <= 4\) return;/);
  assert.match(marqueeSrc, /export function computeMarqueeRect\(startX, startY, endX, endY, \{ minDragPx = 4 \} = \{\}\)/);
});

test('4. flag reader: default off, env overrides pref, pref string/bool/JSON forms', () => {
  const env = (value) => ({ get: (k) => (k === 'EGDESK_LEFT_DRAG_PAN' ? value : '') });
  const prefs = (type, value) => ({
    PREF_BOOL: 128,
    PREF_STRING: 32,
    getPrefType: (k) => (k === 'egdesk.leftDragPan' ? type : 0),
    getBoolPref: (k, d) => (k === 'egdesk.leftDragPan' && type === 128 ? value : d),
    getStringPref: (k, d) => (k === 'egdesk.leftDragPan' && type === 32 ? value : d),
  });
  assert.equal(CanvasMarquee.LEFT_DRAG_PAN_FLAG, 'EGDESK_LEFT_DRAG_PAN');
  assert.equal(CanvasMarquee.LEFT_DRAG_PAN_PREF, 'egdesk.leftDragPan');
  assert.equal(CanvasMarquee.isLeftDragPanEnabled(), false, 'nothing set = off');
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: env(''), prefs: prefs(0, '') }), false);
  for (const v of ['on', 'true', '1', 'yes', 'enabled', ' ON ']) assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: env(v) }), true, v);
  for (const v of ['off', 'false', '0', 'no', 'disabled']) assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: env(v), prefs: prefs(32, 'on') }), false, `env ${v} beats pref on`);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: env('maybe'), prefs: prefs(32, 'on') }), true, 'unreadable env falls through to pref');
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ prefs: prefs(128, true) }), true);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ prefs: prefs(128, false) }), false);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ prefs: prefs(32, 'on') }), true);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ prefs: prefs(32, 'banana') }), false);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ readPref: (k) => (k === 'egdesk.leftDragPan' ? 'on' : null) }), true, 'JSON "on" through readSurfacePref');
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ readPref: () => ({ unreadable: true }), prefs: prefs(32, 'on') }), true, 'plain on (unreadable JSON) falls back to prefs');
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: { get() { throw new Error('x'); } }, readPref() { throw new Error('y'); } }), false);
  // 다른 플래그와 섞이지 않는다.
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled({ env: env('on') }), false);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled({ env: { get: (k) => (k === 'EGDESK_MARQUEE_SHAPE_FOLLOW' ? 'on' : '') } }), false);
});

// ---------------------------------------------------------------------------
// 실제 uc.js 의 캔버스 포인터 묶음(beginCanvasPan ~ Global wheel capture)을 가짜 DOM 에서 돌린다.
// ---------------------------------------------------------------------------
function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => { for (const n of names) if (n) set.add(n); },
    remove: (...names) => { for (const n of names) set.delete(n); },
    contains: (name) => set.has(name),
  };
}

function makeNode(tag, props = {}) {
  const node = {
    tag,
    id: props.id || '',
    dataset: {},
    style: { ...(props.style || {}) },
    classList: makeClassList(props.class || ''),
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    listeners: new Map(),
    _rect: props.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    getBoundingClientRect() { return this._rect; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    addEventListener(type, fn) { const list = this.listeners.get(type) || []; list.push(fn); this.listeners.set(type, list); },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some((part) => {
        const classes = part.split('.').slice(1);
        return classes.length > 0 && classes.every(c => this.classList.contains(c));
      });
    },
    closest(selector) { let cur = this; while (cur) { if (cur.matches?.(selector)) return cur; cur = cur.parentNode; } return null; },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.isConnected && c.matches(selector)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
  };
  return node;
}

function mountPointerBlock({ flag = null } = {}) {
  const start = surfaceJs.indexOf('    const beginCanvasPan = (ev) => {');
  const end = surfaceJs.indexOf('\n    // Global wheel capture:', start);
  assert.ok(start > 0 && end > start, 'viewport pointer block must be locatable');
  const block = surfaceJs.slice(start, end);

  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const region = makeNode('section', { id: 'egd-board-1', class: 'egd-board-region' });
  layer.appendChild(region);
  const card1 = makeNode('div', { id: 'card-1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 260, bottom: 220, width: 160, height: 120 } });
  const card2 = makeNode('div', { id: 'card-2', class: 'egd-canvas-card', rect: { left: 300, top: 110, right: 460, bottom: 230, width: 160, height: 120 } });
  const card3 = makeNode('div', { id: 'card-3', class: 'egd-canvas-card', rect: { left: 900, top: 500, right: 1060, bottom: 620, width: 160, height: 120 } });
  const cards = [card1, card2, card3];
  for (const c of cards) layer.appendChild(c);
  const marquee = makeNode('div', { id: 'egd-selection-marquee', style: { display: 'none' } });

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) { const list = winListeners.get(type) || []; list.push(fn); winListeners.set(type, list); },
    fire(type, ev = {}) {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
      for (const fn of winListeners.get(type) || []) fn(event);
      return event;
    },
  };
  const fireViewport = (ev) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, target: viewport, ...ev };
    for (const fn of viewport.listeners.get('mousedown') || []) fn(event);
    return event;
  };
  const doc = {
    documentElement: { dataset: {} },
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
    querySelector: (sel) => layer.querySelector(sel),
    getElementById: (id) => cards.find(n => n.id === id) || null,
  };
  const state = {
    activeTool: 'select',
    panModifier: false,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    activeEntityId: 'card-1',
    codex: { boardDrawUi: true },
    expandCanvasSelection: (hits) => hits,
  };
  card1.classList.add('egd-entity-selected', 'egd-entity-active');
  const log = { active: [], selected: [], boardDraws: 0, labelEdits: 0, shapes: [], cursorSyncs: 0, animates: 0, prefReads: 0 };
  const flagBox = { value: flag };
  const deps = {
    viewport, layer, marquee, window: win, document: doc, state,
    ChromeUtils: { importESModule: () => CanvasMarquee },
    SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: (pts) => pts },
    DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape, .egd-memo-card',
    dockAnnotationsHidden: () => false,
    isCardFullscreen: () => false,
    syncPanModeCursor: () => { log.cursorSyncs += 1; },
    scheduleAnimate: () => { log.animates += 1; },
    finishCanvasLabelEdits: () => false,
    setActiveEntity: (entity) => {
      for (const c of cards) c.classList.remove('egd-entity-selected', 'egd-entity-active');
      if (entity) { entity.classList.add('egd-entity-selected', 'egd-entity-active'); state.activeEntityId = entity.id; } else state.activeEntityId = null;
      log.active.push(entity?.id || null);
    },
    setSelectedEntities: (entities, active) => {
      for (const c of cards) c.classList.remove('egd-entity-selected', 'egd-entity-active');
      for (const e of entities) e.classList.add('egd-entity-selected');
      if (active) active.classList.add('egd-entity-active');
      state.activeEntityId = active?.id || null;
      log.selected.push({ ids: entities.map(e => e.id), activeId: active?.id || null });
    },
    boardDrawBegins: (ev) => {
      if (ev.altKey && state.activeTool === 'select' && !state.panModifier) { log.boardDraws += 1; return true; }
      return false;
    },
    activeToolIsShape: () => ['square', 'ellipse', 'line', 'arrow', 'highlight'].includes(state.activeTool),
    shapeTypeForTool: () => (state.activeTool === 'square' ? 'rect' : state.activeTool),
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    createCanvasShape: (type) => { const s = makeNode('div', { id: `shape-${log.shapes.length + 1}`, class: 'egd-canvas-shape' }); s.shapeType = type; log.shapes.push(s); return s; },
    beginCanvasLabelEdit: () => { log.labelEdits += 1; },
    updateCanvasPathGeometry: () => {},
    updateCanvasShapeGeometry: () => {},
    markAgendaDirty: () => {},
    // 플래그는 readSurfacePref 로만 넣는다(실제 uc.js 의 pref 읽기와 같은 길). null = pref 없음.
    readSurfacePref: (key) => { if (key === 'egdesk.leftDragPan') { log.prefReads += 1; return flagBox.value; } return null; },
  };
  new Function(...Object.keys(deps), block)(...Object.values(deps));
  const selectedIds = () => cards.filter(c => c.classList.contains('egd-entity-selected')).map(c => c.id);
  return { viewport, layer, region, cards, card1, marquee, win, doc, state, log, flagBox, fireViewport, selectedIds };
}

test('5. production block, flag off (pref unset and pref "off"): plain drag = marquee, Shift(panModifier) = pan, Cmd/middle/Space/hand = pan', () => {
  for (const flag of [null, 'off']) {
    const h = mountPointerBlock({ flag });
    // 맨 끌기 = 선택 사각형(누를 때 선택 해제, 놓을 때 덮인 카드 선택), 카메라 그대로
    h.fireViewport({ button: 0, clientX: 80, clientY: 80, buttons: 1 });
    assert.equal(h.marquee.style.display, 'block', `${flag}: plain mousedown shows marquee`);
    assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
    assert.deepEqual(h.log.active, [null], 'click-time deselect');
    h.win.fire('mousemove', { clientX: 480, clientY: 260, buttons: 1 });
    h.win.fire('mouseup', {});
    assert.deepEqual(h.state.panTarget, { x: 0, y: 0 }, `${flag}: plain drag never pans`);
    assert.deepEqual(h.log.selected.at(-1), { ids: ['card-1', 'card-2'], activeId: 'card-1' });
    // Shift 를 누르고 있음(panModifier) = 이동
    h.state.panModifier = true;
    h.fireViewport({ button: 0, shiftKey: true, clientX: 600, clientY: 400, buttons: 1 });
    assert.equal(h.marquee.style.display, 'none');
    assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true', 'Shift drag pans at mousedown (no threshold)');
    h.win.fire('mousemove', { clientX: 620, clientY: 430, buttons: 1 });
    assert.deepEqual(h.state.panTarget, { x: 20, y: 30 });
    h.win.fire('mouseup', {});
    h.state.panModifier = false;
    // ⌘, 가운데 버튼, 손 도구
    h.fireViewport({ button: 0, metaKey: true, clientX: 200, clientY: 200 });
    h.win.fire('mousemove', { clientX: 210, clientY: 205 });
    h.win.fire('mouseup', {});
    h.fireViewport({ button: 1, clientX: 200, clientY: 200 });
    h.win.fire('mousemove', { clientX: 230, clientY: 220 });
    h.win.fire('mouseup', {});
    assert.deepEqual(h.state.panTarget, { x: 60, y: 55 });
    assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
    assert.ok(h.log.prefReads >= 1, 'flag is read on the real pref path');
  }
});

test('6. production block, flag on: left drag pans only past 4px, anchored at the press point; click deselects without panning', () => {
  const h = mountPointerBlock({ flag: 'on' });
  // 누름: 선택 해제(누를 때), 선택 사각형·이동 표시는 아직 없음
  const down = h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  assert.equal(down.defaultPrevented, true);
  assert.deepEqual(h.log.active, [null], 'deselect at press, same as marquee/pan paths');
  assert.deepEqual(h.selectedIds(), []);
  assert.equal(h.marquee.style.display, 'none', 'no marquee when the flag is on');
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined, 'no grabbing state before the threshold');
  // 4px 이내 떨림: 이동 없음
  h.win.fire('mousemove', { clientX: 603, clientY: 402, buttons: 1 });
  h.win.fire('mousemove', { clientX: 604, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  // 임계값을 넘음: 누른 점 기준 전체 이동량
  h.win.fire('mousemove', { clientX: 606, clientY: 400, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  assert.deepEqual(h.state.panTarget, { x: 6, y: 0 });
  h.win.fire('mousemove', { clientX: 720, clientY: 480, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 120, y: 80 }, 'camera follows the pointer exactly (zoom-independent screen delta, same as beginCanvasPan)');
  h.win.fire('mouseup', {});
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  assert.equal(h.log.selected.length, 0, 'a pan never runs the marquee selection');
  h.win.fire('mousemove', { clientX: 900, clientY: 900, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 120, y: 80 }, 'nothing follows the pointer after release');

  // 클릭(4px 이내에서 놓음): 선택 해제만, 이동 없음
  h.card1.classList.add('egd-entity-selected', 'egd-entity-active');
  h.state.activeEntityId = 'card-1';
  const before = { ...h.state.panTarget };
  h.fireViewport({ button: 0, clientX: 500, clientY: 500, buttons: 1 });
  h.win.fire('mousemove', { clientX: 502, clientY: 503, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, before);
  assert.deepEqual(h.selectedIds(), []);
  assert.equal(h.state.activeEntityId, null);
  // 그 뒤 버튼 없이 움직여도 이동하지 않는다(대기 상태가 남지 않음)
  h.win.fire('mousemove', { clientX: 700, clientY: 700 });
  assert.deepEqual(h.state.panTarget, before);

  // 더블클릭(같은 점 두 번): 이동·선택 사각형 없음, 두 번 다 누를 때 선택 해제
  const activeCalls = h.log.active.length;
  for (const detail of [1, 2]) {
    h.fireViewport({ button: 0, clientX: 520, clientY: 520, detail, buttons: 1 });
    h.win.fire('mouseup', { detail });
  }
  assert.deepEqual(h.state.panTarget, before);
  assert.equal(h.marquee.style.display, 'none');
  assert.equal(h.log.active.length, activeCalls + 2);
});

test('6b. production block, flag on: Shift drag = marquee (same selection and Escape restore as today), other pans unchanged', () => {
  const h = mountPointerBlock({ flag: 'on' });
  // Shift 를 누르고 있음(panModifier true) + 끌기 = 선택 사각형
  h.state.panModifier = true;
  h.fireViewport({ button: 0, shiftKey: true, clientX: 80, clientY: 80, buttons: 1 });
  assert.equal(h.marquee.style.display, 'block');
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  h.win.fire('mousemove', { clientX: 480, clientY: 260, buttons: 1 });
  assert.equal(h.marquee.style.width, '400px');
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 }, 'Shift drag never pans when the flag is on');
  assert.deepEqual(h.log.selected.at(-1), { ids: ['card-1', 'card-2'], activeId: 'card-1' });
  // Escape: 이전 선택 복원(기존 marquee 취소 그대로)
  h.fireViewport({ button: 0, shiftKey: true, clientX: 80, clientY: 80, buttons: 1 });
  h.win.fire('mousemove', { clientX: 1100, clientY: 700, buttons: 1 });
  const esc = h.win.fire('keydown', { key: 'Escape', code: 'Escape' });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(h.marquee.style.display, 'none');
  assert.deepEqual(h.selectedIds(), ['card-1', 'card-2']);
  h.win.fire('mouseup', {});
  h.state.panModifier = false;

  // Space(panModifier, Shift 없음) = 누르자마자 이동(임계값 없음, 지금 그대로)
  h.state.panModifier = true;
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 602, clientY: 401, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 2, y: 1 });
  h.win.fire('mouseup', {});
  h.state.panModifier = false;
  // ⌘ = 바로 이동, 가운데 버튼 = 바로 이동
  h.fireViewport({ button: 0, metaKey: true, clientX: 600, clientY: 400, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 601, clientY: 400, buttons: 1 });
  h.win.fire('mouseup', {});
  h.fireViewport({ button: 1, clientX: 600, clientY: 400, buttons: 4 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 601, clientY: 400, buttons: 4 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 4, y: 1 });
  // 가운데 버튼 이동은 buttons 검사 대상이 아니다(왼쪽 끌기에서 시작한 이동만)
  h.fireViewport({ button: 1, clientX: 600, clientY: 400, buttons: 4 });
  h.win.fire('mousemove', { clientX: 610, clientY: 400, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 14, y: 1 }, 'existing pans keep their old behaviour');
  h.win.fire('mouseup', {});
  // 손 도구 = 바로 이동
  h.state.activeTool = 'hand';
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 601, clientY: 401, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 15, y: 2 });
  // 글상자·연필·도형 도구는 만들기 그대로
  h.state.activeTool = 'label';
  h.fireViewport({ button: 0, clientX: 150, clientY: 150, buttons: 1 });
  assert.equal(h.log.labelEdits, 1);
  h.state.activeTool = 'pencil';
  h.fireViewport({ button: 0, clientX: 150, clientY: 150, buttons: 1 });
  h.win.fire('mousemove', { clientX: 180, clientY: 180, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.equal(h.log.shapes.at(-1).shapeType, 'path');
  h.state.activeTool = 'square';
  h.fireViewport({ button: 0, clientX: 150, clientY: 150, buttons: 1 });
  h.win.fire('mousemove', { clientX: 220, clientY: 210, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.equal(h.log.shapes.at(-1).shapeType, 'rect');
  assert.deepEqual(h.state.panTarget, { x: 15, y: 2 }, 'tools never pan');
  h.state.activeTool = 'select';
  // Option + 끌기(보드 그리기 UI 켬) = 보드 그리기
  h.fireViewport({ button: 0, altKey: true, clientX: 120, clientY: 120, buttons: 1 });
  assert.equal(h.log.boardDraws, 1);
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
});

test('6c. production block, flag on: card targets are untouched, board-region background counts as empty canvas', () => {
  const h = mountPointerBlock({ flag: 'on' });
  // 카드 위 누름: 이 묶음은 아무것도 하지 않는다(카드 이동은 installCanvasPlacementOps 몫)
  const ev = h.fireViewport({ button: 0, target: h.card1, clientX: 150, clientY: 150, buttons: 1 });
  assert.equal(ev.defaultPrevented, false);
  h.win.fire('mousemove', { clientX: 260, clientY: 260, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 });
  assert.deepEqual(h.log.active, []);
  assert.deepEqual(h.selectedIds(), ['card-1'], 'card mousedown keeps selection here');
  // 공간 프레임 위도 그대로(맨 앞에서 빠짐)
  const frame = makeNode('div', { id: 'frame-1', class: 'egd-brief-spatial-frame' });
  h.layer.appendChild(frame);
  h.fireViewport({ button: 0, target: frame, clientX: 150, clientY: 150, buttons: 1 });
  h.win.fire('mousemove', { clientX: 260, clientY: 260, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 });
  // 보드 영역 바탕(isEmptyDeskTarget 이 빈 캔버스로 봄) = 켬에서 이동
  h.fireViewport({ button: 0, target: h.region, clientX: 300, clientY: 300, buttons: 1 });
  h.win.fire('mousemove', { clientX: 340, clientY: 330, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 40, y: 30 });
});

test('6e. production block: shapes, connector pills/ports and their children are not empty canvas, so flag on and off behave the same (the block does nothing)', () => {
  // 도형(.egd-canvas-shape, CSS pointer-events: auto)·연결선 필(.egd-desk-connector-pill)·포트(.egd-desk-port) 위 누름은 isEmptyDeskTarget 이
  // false 라 이 묶음에서 바로 빠진다(도형 이동·포트 끌기·필 단추는 각자 처리기 몫, 이 레인이 안 바꿈). 연결선 선 자체(SVG)는 pointer-events: none
  // 이라 누름이 아래 요소로 간다(빈 캔버스면 빈 캔버스 규칙). Shift 를 누른 행도 같이 본다.
  const run = (flag) => {
    const h = mountPointerBlock({ flag });
    const shape = makeNode('div', { id: 'shape-1', class: 'egd-canvas-shape egd-canvas-shape-rect' });
    const shapeHit = makeNode('path', { class: 'egd-canvas-shape-path-hit' });
    shape.appendChild(shapeHit);
    const labels = makeNode('div', { class: 'egd-canvas-connectors-labels' });
    const pill = makeNode('div', { class: 'egd-desk-connector-pill' });
    const pillBtn = makeNode('button', { class: 'egd-desk-connector-label-btn' });
    pill.appendChild(pillBtn);
    labels.appendChild(pill);
    const port = makeNode('button', { class: 'egd-desk-port' });
    h.card1.appendChild(port);
    h.layer.appendChild(shape);
    h.layer.appendChild(labels);
    const rows = [];
    for (const [name, target] of [['shape', shape], ['shape hit path', shapeHit], ['connector pill', pill], ['pill label button', pillBtn], ['port', port]]) {
      for (const mods of [{}, { shiftKey: true }]) {
        const down = h.fireViewport({ button: 0, target, clientX: 500, clientY: 400, buttons: 1, ...mods });
        h.win.fire('mousemove', { clientX: 610, clientY: 470, buttons: 1, ...mods });
        const mid = { panning: h.doc.documentElement.dataset.egdPanDragging, marquee: h.marquee.style.display };
        h.win.fire('mouseup', {});
        rows.push({ name, shift: !!mods.shiftKey, prevented: down.defaultPrevented, mid, pan: { ...h.state.panTarget }, selected: h.selectedIds(), active: [...h.log.active] });
      }
    }
    return rows;
  };
  const off = run(null);
  const on = run('on');
  assert.equal(on.length, 10);
  assert.deepEqual(on, off, 'flag on = flag off on shape/connector targets');
  for (const r of on) {
    const label = `${r.name}${r.shift ? ' + Shift' : ''}`;
    assert.equal(r.prevented, false, `${label}: block does not take the press`);
    assert.deepEqual(r.pan, { x: 0, y: 0 }, `${label}: no pan`);
    assert.notEqual(r.mid.panning, 'true', `${label}: no pan cursor state`);
    assert.notEqual(r.mid.marquee, 'block', `${label}: no marquee`);
    assert.deepEqual(r.selected, ['card-1'], `${label}: selection kept`);
    assert.deepEqual(r.active, [], `${label}: no setActiveEntity`);
  }
  // 양성 대조: 같은 누름·움직임을 빈 캔버스(layer)에 하면 켬 = 이동, 꺼짐 = 선택 사각형(위 행들이 대상 때문에 빠졌다는 뜻).
  const control = (flag) => {
    const h = mountPointerBlock({ flag });
    h.fireViewport({ button: 0, target: h.layer, clientX: 500, clientY: 400, buttons: 1 });
    h.win.fire('mousemove', { clientX: 610, clientY: 470, buttons: 1 });
    const marquee = h.marquee.style.display;
    h.win.fire('mouseup', {});
    return { pan: { ...h.state.panTarget }, marquee };
  };
  assert.deepEqual(control('on'), { pan: { x: 110, y: 70 }, marquee: 'none' });
  assert.deepEqual(control(null), { pan: { x: 0, y: 0 }, marquee: 'block' });
});

test('6d. production block, flag on: lost mouseup and window blur never leave a pan stuck; fullscreen keeps today\'s rules; pref is read live per press', () => {
  const h = mountPointerBlock({ flag: 'on' });
  // 대기 중 버튼이 떼진 움직임 → 대기 취소, 이후 움직임도 이동 없음
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  h.win.fire('mousemove', { clientX: 650, clientY: 400, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 });
  h.win.fire('mousemove', { clientX: 700, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 0, y: 0 });
  // 이동 중 버튼이 떼진 움직임 → 이동 끝, 커서 상태 해제
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  h.win.fire('mousemove', { clientX: 620, clientY: 400, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 700, clientY: 400, buttons: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  h.win.fire('mousemove', { clientX: 750, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  // 창 blur(state.cancelLeftDragPan) → 대기·이동 모두 멈춤
  assert.equal(typeof h.state.cancelLeftDragPan, 'function');
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  assert.equal(h.state.cancelLeftDragPan(), true);
  h.win.fire('mousemove', { clientX: 700, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  h.fireViewport({ button: 0, clientX: 600, clientY: 400, buttons: 1 });
  h.win.fire('mousemove', { clientX: 610, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 30, y: 0 }, 'moved 10px before the blur');
  assert.equal(h.state.cancelLeftDragPan(), true);
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  h.win.fire('mousemove', { clientX: 700, clientY: 400, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 30, y: 0 }, 'nothing follows the pointer after the blur cancel');
  assert.equal(h.state.cancelLeftDragPan(), false, 'nothing left to cancel');
  // 가운데 버튼 이동은 blur 취소 대상이 아니다(지금 그대로)
  h.fireViewport({ button: 1, clientX: 600, clientY: 400 });
  assert.equal(h.state.cancelLeftDragPan(), false);
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mouseup', {});
  // 카드 전체화면(집중 보기·최대화·두 칸) 중에는 켬이어도 지금 규칙(선택 사각형, Shift = 이동)
  h.state.cardFullscreen = { cardId: 'card-3' };
  h.fireViewport({ button: 0, clientX: 80, clientY: 80, buttons: 1 });
  assert.equal(h.marquee.style.display, 'block', 'fullscreen keeps the marquee');
  h.win.fire('mousemove', { clientX: 300, clientY: 300, buttons: 1 });
  h.win.fire('mouseup', {});
  assert.deepEqual(h.state.panTarget, { x: 30, y: 0 }, 'no pan from the fullscreen marquee');
  h.state.panModifier = true;
  h.fireViewport({ button: 0, shiftKey: true, clientX: 300, clientY: 300, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true', 'fullscreen keeps Shift = pan');
  h.win.fire('mousemove', { clientX: 310, clientY: 300, buttons: 1 });
  h.win.fire('mouseup', {});
  h.state.panModifier = false;
  assert.deepEqual(h.state.panTarget, { x: 40, y: 0 });
  h.state.cardFullscreen = { cardId: null };
  // pref 를 끄면 다음 누름부터 바로 지금 동작(선택 사각형)
  h.flagBox.value = 'off';
  h.fireViewport({ button: 0, clientX: 80, clientY: 80, buttons: 1 });
  assert.equal(h.marquee.style.display, 'block');
  h.win.fire('mouseup', {});
  h.flagBox.value = 'on';
  h.fireViewport({ button: 0, clientX: 80, clientY: 80, buttons: 1 });
  assert.equal(h.marquee.style.display, 'none');
  h.win.fire('mouseup', {});
});

test('7. source wiring: temp-name markers, default off, blur hook, no new dblclick path, existing pan/marquee code kept', () => {
  for (const name of ['LEFT_DRAG_PAN_FLAG', 'LEFT_DRAG_PAN_PREF', 'LEFT_DRAG_PAN_THRESHOLD_PX', 'LEFT_DRAG_PAN_PENDING_ACTION']) {
    assert.match(marqueeSrc, new RegExp(`export const ${name} = [^\\n]+// 임시 이름`), name);
  }
  assert.match(marqueeSrc, /\/\/ 임시 이름 \(Lane LEFTDRAG\): 기본 꺼짐\.[^\n]*\n(?:\/\/[^\n]*\n)*export function isLeftDragPanEnabled/);
  const start = surfaceJs.indexOf('    const beginCanvasPan = (ev) => {');
  const end = surfaceJs.indexOf('\n    // Global wheel capture:', start);
  const block = surfaceJs.slice(start, end);
  assert.match(block, /let pendingLeftPan = null; \/\/ 임시 이름/);
  assert.match(block, /const leftDragPanOn = \(\) => !!canvasMarquee\?\.isLeftDragPanEnabled\?\.\(\{ \/\/ 임시 이름/);
  assert.match(block, /\/\/ 임시 이름 \(Lane LEFTDRAG, 기본 꺼짐\): [^\n]*\n {10}leftDragPan: leftDragPanOn\(\) && !state\.cardFullscreen\?\.cardId,/);
  // The only one: two presses from afar brought the card near, and the double click they make opens nothing else.
  const spent = "      window.addEventListener('dblclick', again => { again.preventDefault(); again.stopImmediatePropagation(); pressed.abort(); }, on);\n";
  assert.equal(block.split(spent).length, 2);
  // And the memo two presses put on the empty Desk: it starts no pan and no marquee.
  const memo = block.slice(block.indexOf('    let firstPressOnDesk = false;'), block.indexOf('    const wantLeftDragShiftCursor = () => {'));
  assert.match(memo, /spawnMemoAt\(ev\.clientX, ev\.clientY\);/);
  assert.doesNotMatch(memo, /beginCanvasPan|pendingLeftPan|marquee/i);
  assert.doesNotMatch(block.replace(spent, '').replace(memo, ''), /dblclick/);
  // 기존 이동·선택 사각형 코드는 그대로 남아 있다.
  assert.match(block, /if \(ev\.button === 1\) \{   \/\/ 휠클릭\(중버튼\) 드래그 = 팬 \(Miro\/Figma 관습\)\n        beginCanvasPan\(ev\);\n        return;\n      \}/);
  assert.match(block, /if \(canvasAction === 'pan'\) \{\n        beginCanvasPan\(ev\);\n        return;\n      \}/);
  assert.match(block, /if \(canvasAction !== 'marquee'\) return;/);
  assert.match(block, /: \(ev\.metaKey \|\| state\.panModifier \|\| state\.activeTool === 'hand' \? 'pan'/, 'module-less fallback is unchanged (flag effectively off)');
  // 창 blur 에서 취소하고, Shift 키는 지금처럼 panModifier 를 켠다(카드 위 Shift 동작 불변).
  assert.match(surfaceJs, /state\.cancelLeftDragPan\?\.\(\); \/\/ 임시 이름 \(Lane LEFTDRAG\)/);
  assert.match(surfaceJs, /if \(ev\.key === 'Shift'\) \{\n[^\n]*deskPhysicsHandleShiftKey\(true, ev\)\) return;[^\n]*\n        state\.panModifier = true;/);
});
