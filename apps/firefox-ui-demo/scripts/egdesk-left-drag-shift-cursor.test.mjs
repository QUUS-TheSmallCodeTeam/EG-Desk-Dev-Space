// 임시 이름: egdesk-left-drag-shift-cursor.test.mjs (Lane LEFTDRAG-B, 2026-12-15 라운드 재개분). 대표님 승인 전 임시 이름.
// EGDESK_LEFT_DRAG_PAN(임시 이름, 기본 꺼짐) 켬일 때 선택 도구 + 빈 캔버스 위에서 Shift 를 누르고 있으면, 누를 때 선택 사각형이 되는데
// 이동 준비 커서(egd-pan-ready = CSS grab)가 떠서 신호가 어긋났다. 켬 + 선택 도구 + 빈 캔버스(또는 Shift 선택 사각형을 끄는 중)일 때만
// syncPanModeCursor 가 egd-pan-ready 를 걷어 지금 선택 사각형 때의 뷰포트 커서(cursor: default)가 보이게 한다.
// 카드 본문 위 Shift(이동)·⌘·Space·가운데 버튼·손 도구·카드 전체화면 커서는 그대로다.
// 꺼짐은 기준과 같다. 음성 대조는 git show 없이, 이 파일 안의 기준 코드 조각(BASE_SYNC_SRC)과 현재 파일에서 이 레인 구간만 걷어 낸 것으로 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

// 기준 코드 조각: 이 레인 전(int d86aace8)의 syncPanModeCursor 그대로.
const BASE_SYNC_SRC = [
  '  function syncPanModeCursor() {',
  '    const root = document.documentElement;',
  "    root.classList.toggle('egd-pan-ready', !!state.panModifier);",
  "    root.classList.toggle('egd-pan-dragging', !!root.dataset.egdPanDragging);",
  '  }',
].join('\n');
const SYNC_MARK = '(Lane LEFTDRAG-B';
// 포인터 묶음 안 이 레인 구간의 처음과 끝(둘 다 한 번만 나온다).
const BLOCK_MARK_BEGIN = '    // 임시 이름 (Lane LEFTDRAG-B, EGDESK_LEFT_DRAG_PAN 켬일 때만 할 일이 있음)';
const BLOCK_MARK_END = "    window.addEventListener('keyup', leftDragCursorTrack, true); // 임시 이름\n";

function currentSyncSrc() {
  const s = surfaceJs.indexOf('  function syncPanModeCursor() {');
  assert.ok(s > 0, 'syncPanModeCursor found');
  assert.equal(surfaceJs.indexOf('  function syncPanModeCursor() {', s + 1), -1, 'exactly one syncPanModeCursor');
  const e = surfaceJs.indexOf('\n  }\n', s);
  assert.ok(e > s);
  return surfaceJs.slice(s, e + 4);
}

function stripSyncMark(src) {
  return src.split('\n').filter(line => !line.includes(SYNC_MARK)).join('\n');
}

function pointerBlock({ strip = false } = {}) {
  const start = surfaceJs.indexOf('    const beginCanvasPan = (ev) => {');
  const end = surfaceJs.indexOf('\n    // Global wheel capture:', start);
  assert.ok(start > 0 && end > start, 'viewport pointer block must be locatable');
  const block = surfaceJs.slice(start, end + 1);
  if (!strip) return block;
  const b = block.indexOf(BLOCK_MARK_BEGIN);
  const e = block.indexOf(BLOCK_MARK_END, b);
  assert.ok(b > 0 && e > b, 'lane region found');
  return block.slice(0, b) + block.slice(e + BLOCK_MARK_END.length);
}

function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => { for (const n of names) if (n) set.add(n); },
    remove: (...names) => { for (const n of names) set.delete(n); },
    contains: (name) => set.has(name),
    toggle: (name, force) => { const want = force === undefined ? !set.has(name) : !!force; if (want) set.add(name); else set.delete(name); return want; },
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

// 실제 uc.js 의 포인터 묶음(beginCanvasPan ~ Global wheel capture)과 실제 syncPanModeCursor 를 가짜 DOM 에서 돌린다.
// base: true 면 포인터 묶음에서 이 레인 구간을 걷어 내고 syncPanModeCursor 는 기준 조각을 쓴다(= 이 레인 전).
function mount({ flag = null, base = false } = {}) {
  const block = pointerBlock({ strip: base });
  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const region = makeNode('section', { id: 'egd-board-1', class: 'egd-board-region' });
  layer.appendChild(region);
  const card1 = makeNode('div', { id: 'card-1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 260, bottom: 220, width: 160, height: 120 } });
  const card2 = makeNode('div', { id: 'card-2', class: 'egd-canvas-card', rect: { left: 300, top: 110, right: 460, bottom: 230, width: 160, height: 120 } });
  const cards = [card1, card2];
  for (const c of cards) layer.appendChild(c);
  const body = makeNode('div', { class: 'egd-card-body-capture' });
  card1.appendChild(body);
  const frame = makeNode('div', { id: 'frame-1', class: 'egd-brief-spatial-frame' });
  layer.appendChild(frame);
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
  const root = { dataset: {}, classList: makeClassList('') };
  const doc = {
    documentElement: root,
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
    querySelector: (sel) => layer.querySelector(sel),
    getElementById: (id) => cards.find(n => n.id === id) || null,
  };
  const state = {
    activeTool: 'select',
    panModifier: false,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    activeEntityId: null,
    codex: { boardDrawUi: true },
    expandCanvasSelection: (hits) => hits,
  };
  const syncSrc = base ? BASE_SYNC_SRC : currentSyncSrc();
  const realSync = new Function('document', 'state', `${syncSrc}\nreturn syncPanModeCursor;`)(doc, state);
  const log = { syncs: 0 };
  const sync = () => { log.syncs += 1; realSync(); };
  const flagBox = { value: flag };
  const deps = {
    viewport, layer, marquee, window: win, document: doc, state,
    ChromeUtils: { importESModule: () => CanvasMarquee },
    SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: (pts) => pts },
    DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape, .egd-memo-card',
    dockAnnotationsHidden: () => false,
    isCardFullscreen: () => false,
    syncPanModeCursor: sync,
    scheduleAnimate: () => {},
    finishCanvasLabelEdits: () => false,
    setActiveEntity: (entity) => { state.activeEntityId = entity?.id || null; },
    setSelectedEntities: (entities, active) => { state.activeEntityId = active?.id || null; },
    boardDrawBegins: () => false,
    activeToolIsShape: () => ['square', 'ellipse', 'line', 'arrow', 'highlight'].includes(state.activeTool),
    shapeTypeForTool: () => (state.activeTool === 'square' ? 'rect' : state.activeTool),
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    createCanvasShape: () => makeNode('div', { class: 'egd-canvas-shape' }),
    beginCanvasLabelEdit: () => {},
    updateCanvasPathGeometry: () => {},
    updateCanvasShapeGeometry: () => {},
    markAgendaDirty: () => {},
    readSurfacePref: (key) => (key === 'egdesk.leftDragPan' ? flagBox.value : null),
  };
  new Function(...Object.keys(deps), block)(...Object.values(deps));

  // 포인터 묶음 밖의 실제 키 처리기를 그대로 흉내 낸다(uc.js: handleCanvasZoomKeydown 의 Shift 줄, Shift keyup, Space keydown/keyup, 창 blur).
  // 이 레인의 캡처 keydown/keyup 은 포인터 묶음 안에서 먼저 붙으므로 win.fire 로 먼저 돌리고, 그다음 실제 처리기의 일을 한다.
  const key = (k, mods = {}) => ({ key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods });
  const shiftDown = (mods = {}) => { win.fire('keydown', key('Shift', { shiftKey: true, ...mods })); state.panModifier = true; sync(); };
  const shiftUp = (mods = {}) => { win.fire('keyup', key('Shift', { shiftKey: false, ...mods })); state.panModifier = false; sync(); };
  const spaceDown = () => { win.fire('keydown', key(' ', { code: 'Space' })); state.panModifier = true; sync(); };
  const spaceUp = () => { win.fire('keyup', key(' ', { code: 'Space' })); state.panModifier = false; sync(); };
  const modDown = (k, mods) => { win.fire('keydown', key(k, { shiftKey: true, ...mods })); };
  const modUp = (k) => { win.fire('keyup', key(k, { shiftKey: true })); };
  const move = (target, mods = {}) => win.fire('mousemove', { target, clientX: 600, clientY: 400, ...mods });
  const blur = () => { state.cancelLeftDragPan?.(); state.panModifier = false; sync(); };
  const snap = (label) => ({ label, panReady: root.classList.contains('egd-pan-ready'), dragging: root.classList.contains('egd-pan-dragging') });
  return { viewport, layer, region, body, frame, card1, win, root, state, log, flagBox, fireViewport, shiftDown, shiftUp, spaceDown, spaceUp, modDown, modUp, move, blur, snap };
}

// 같은 순서의 입력을 돌려 각 단계의 루트 커서 클래스를 모은다. removedOn: 켬에서만 egd-pan-ready 가 걷혀야 하는 단계.
function runScript(h) {
  const out = [];
  const rec = (label, removedOn = false) => { const s = h.snap(label); s.removedOn = removedOn; out.push(s); };
  const S = { shiftKey: true };
  h.move(h.layer); rec('1 hover empty canvas, no key');
  h.shiftDown(); rec('2 Shift down over empty canvas', true);
  h.move(h.viewport, S); rec('3 Shift, move over viewport', true);
  h.move(h.body, S); rec('4 Shift, move onto card body');
  h.move(h.region, S); rec('5 Shift, move onto board region', true);
  h.modDown('Meta', { metaKey: true }); rec('6 Cmd+Shift over board region');
  h.modUp('Meta'); rec('7 Cmd released', true);
  h.modDown('Alt', { altKey: true }); rec('8 Shift+Option');
  h.modUp('Alt'); rec('9 Option released', true);
  h.modDown('Control', { ctrlKey: true }); rec('10 Shift+Ctrl');
  h.modUp('Control'); rec('11 Ctrl released', true);
  h.move(h.frame, S); rec('12 Shift over spatial frame');
  h.move(h.layer, S); rec('13 Shift back over empty canvas', true);
  h.fireViewport({ button: 0, target: h.layer, clientX: 600, clientY: 400, buttons: 1, shiftKey: true }); rec('14 Shift press on empty canvas', true);
  h.move(h.body, { shiftKey: true, buttons: 1, clientX: 140, clientY: 140 }); rec('15 Shift drag passes over card body', true);
  h.win.fire('mouseup', { shiftKey: true }); rec('16 release over card body, Shift still held');
  h.shiftUp(); rec('17 Shift up');
  h.state.activeTool = 'hand'; h.move(h.layer); h.shiftDown(); rec('18 hand tool + Shift over empty canvas'); h.shiftUp(); h.state.activeTool = 'select';
  h.state.activeTool = 'square'; h.move(h.layer); h.shiftDown(); rec('19 shape tool + Shift over empty canvas'); h.shiftUp(); h.state.activeTool = 'select';
  h.state.cardFullscreen = { cardId: 'card-1' }; h.move(h.layer); h.shiftDown(); rec('20 card fullscreen + Shift over empty canvas'); h.shiftUp(); delete h.state.cardFullscreen;
  h.move(h.layer); h.spaceDown(); rec('21 Space held over empty canvas'); h.spaceUp();
  h.spaceDown(); h.shiftDown(); rec('22 Space then Shift over empty canvas (Shift wins)', true); h.shiftUp(); h.spaceUp();
  const flagBefore = h.flagBox.value;
  h.move(h.layer); h.shiftDown(); rec('23a Shift over empty canvas', true);
  h.flagBox.value = null; h.move(h.layer, S); rec('23b pref removed while Shift held'); h.shiftUp(); h.flagBox.value = flagBefore;
  h.move(h.layer); h.shiftDown(); rec('24a Shift over empty canvas', true);
  h.blur(); rec('24b window blur');
  return out;
}

test('1. off identity (source): outside the one marked line, syncPanModeCursor is byte-identical to the embedded base snippet', () => {
  const src = currentSyncSrc();
  assert.equal(src.split('\n').filter(line => line.includes(SYNC_MARK)).length, 1, 'exactly one lane line');
  assert.equal(stripSyncMark(src), BASE_SYNC_SRC);
  assert.match(src, /\n {4}if \(state\.leftDragShiftMarqueeCursor\?\.\(\) === true\) root\.classList\.remove\('egd-pan-ready'\); \/\/ 임시 이름 \(Lane LEFTDRAG-B/);
});

test('2. the lane region in the pointer block is a pure insertion after the marquee Escape listener, before the wheel capture', () => {
  const block = pointerBlock();
  assert.equal(block.split(BLOCK_MARK_BEGIN).length, 2, 'begin mark once');
  assert.equal(block.split(BLOCK_MARK_END).length, 2, 'end mark once');
  const b = block.indexOf(BLOCK_MARK_BEGIN);
  assert.ok(block.slice(0, b).endsWith("      cancelActiveMarquee({ restore: true });\n      ev.preventDefault();\n      ev.stopPropagation();\n    }, true);\n"), 'right after the Escape listener');
  const e = block.indexOf(BLOCK_MARK_END) + BLOCK_MARK_END.length;
  assert.equal(block.slice(e), '\n', 'nothing else before the wheel capture comment');
  const stripped = pointerBlock({ strip: true });
  for (const name of ['leftDragHover', 'leftDragCursorTrack', 'wantLeftDragShiftCursor', 'leftDragShiftMarqueeCursor']) {
    assert.equal(stripped.includes(name), false, `${name} only inside the lane region`);
  }
});

test('3. flag off (pref unset and "off"): every step equals the base, including the number of syncPanModeCursor calls', () => {
  for (const flag of [null, 'off']) {
    const cur = mount({ flag });
    const base = mount({ flag, base: true });
    const a = runScript(cur);
    const b = runScript(base);
    assert.deepEqual(a, b, `${flag}: class states`);
    assert.equal(cur.log.syncs, base.log.syncs, `${flag}: same number of syncPanModeCursor calls`);
    // 기준 동작 확인: 꺼짐에서 Shift 를 누르면 빈 캔버스 위에서도 grab(egd-pan-ready)이다.
    assert.equal(a.find(s => s.label.startsWith('2 ')).panReady, true);
    assert.equal(a.find(s => s.label.startsWith('14 ')).dragging, true, 'off: Shift press on empty canvas pans (today)');
  }
});

test('4. flag on: egd-pan-ready is removed only for select tool + Shift alone + empty canvas (or a Shift marquee in progress); every other step equals the base', () => {
  const cur = mount({ flag: 'on' });
  const base = mount({ flag: 'on', base: true });
  const a = runScript(cur);
  const b = runScript(base);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i += 1) {
    const { removedOn, ...onState } = a[i];
    const { removedOn: _ignored, ...baseState } = b[i];
    if (removedOn) {
      assert.equal(baseState.panReady, true, `${a[i].label}: base shows grab`);
      assert.equal(onState.panReady, false, `${a[i].label}: lane removes grab (marquee cursor)`);
      assert.equal(onState.dragging, baseState.dragging, `${a[i].label}: grabbing unchanged`);
    } else {
      assert.deepEqual(onState, baseState, `${a[i].label}: unchanged`);
    }
  }
  // 카드 본문 위 Shift(이동)는 grab 그대로, ⌘·Option·Ctrl 를 같이 누르면 grab, Space·손 도구·도형 도구·전체화면도 grab.
  const at = (p) => a.find(s => s.label.startsWith(p));
  for (const p of ['4 ', '6 ', '8 ', '10 ', '12 ', '16 ', '18 ', '19 ', '20 ', '21 ', '23b ']) assert.equal(at(p).panReady, true, at(p).label);
  for (const p of ['2 ', '3 ', '5 ', '13 ', '14 ', '15 ', '22 ', '23a ']) assert.equal(at(p).panReady, false, at(p).label);
  assert.equal(at('14 ').dragging, false, 'on: Shift press on empty canvas is a marquee, not a pan');
  assert.equal(at('17 ').panReady, false);
  assert.equal(at('24b ').panReady, false);
});

test('5. negative control: with the base syncPanModeCursor (no lane line) the flag-on Shift-over-empty steps keep grab, so test 4 would fail without this lane', () => {
  const h = mount({ flag: 'on', base: true });
  h.move(h.layer);
  h.shiftDown();
  assert.equal(h.root.classList.contains('egd-pan-ready'), true);
  // 이 레인 구간만 있고 syncPanModeCursor 줄이 없어도 걷히지 않는다(둘 다 있어야 함).
  const cur = mount({ flag: 'on' });
  cur.state.leftDragShiftMarqueeCursor = undefined;
  cur.move(cur.layer);
  cur.shiftDown();
  assert.equal(cur.root.classList.contains('egd-pan-ready'), true);
});

test('6. key listener order: the lane capture keydown/keyup are registered before handleCanvasZoomKeydown; the real Shift branch is unchanged', () => {
  const laneDown = surfaceJs.indexOf("window.addEventListener('keydown', leftDragCursorTrack, true); // 임시 이름");
  const zoomDown = surfaceJs.indexOf("window.addEventListener('keydown', handleCanvasZoomKeydown, true);");
  assert.ok(laneDown > 0 && zoomDown > laneDown, 'lane keydown listener first');
  assert.match(surfaceJs, /if \(ev\.key === 'Shift'\) \{\n[^\n]*deskPhysicsHandleShiftKey\(true, ev\)\) return;[^\n]*\n {8}state\.panModifier = true;\n {8}syncPanModeCursor\(\);\n {6}\}/);
  assert.match(surfaceJs, /window\.addEventListener\('keyup', \(ev\) => \{\n {6}if \(ev\.key !== 'Shift'\) return;\n[^\n]*\n {6}state\.panModifier = false;\n {6}if \(!pan\) delete document\.documentElement\.dataset\.egdPanDragging;\n {6}syncPanModeCursor\(\);\n {4}\}\);/);
});

test('7. cursor source: no new CSS; the frozen grab rule stays and the fallback is the viewport default cursor used during a marquee today', () => {
  assert.equal(surfaceCss.includes('LEFTDRAG-B'), false, 'no CSS from this lane');
  assert.match(surfaceCss, /:root\.egd-pan-ready #egd-canvas-viewport,\n:root\.egd-pan-ready #egd-canvas-layer,\n:root\.egd-pan-ready #egd-canvas-layer > \*,\n:root\.egd-pan-ready \.egd-canvas-card,\n:root\.egd-pan-ready \.egd-card-header,\n:root\.egd-pan-ready \.egd-card-body-capture \{\n {2}cursor: grab !important;\n\}/);
  assert.match(surfaceCss, /\n#egd-canvas-viewport \{\n(?: {2}[^\n]*\n)*? {2}cursor: default;\n/);
  assert.match(surfaceCss, /\n#egd-canvas-viewport:active \{ cursor: default; \}\n/);
  // 선택 사각형 자체는 클릭을 받지 않는다(커서는 뷰포트 것).
  assert.match(surfaceCss, /\n#egd-selection-marquee \{\n(?: {2}[^\n]*\n)*? {2}pointer-events: none;\n/);
});
