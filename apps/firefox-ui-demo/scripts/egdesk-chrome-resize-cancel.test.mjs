// 임시 이름(승인 대기) (Lane NB-RESIZECANCEL): 크롬 층 리사이즈 취소 정리 (MEMODRAG 남은 위험 2번).
// 끌기를 한 번도 안 한 카드도 리사이즈 시작에서 크롬 층 취소 래퍼를 갖는다. 그래서 리사이즈 도중 _egdCancelDrag 가 오면
// activeResize·_egdLayerChromeResizeActive 가 지워지고, 다음 mouseup 이 취소된 리사이즈를 저장하지 않는다.
// 음성 대조: 시험 안의 기준 조각 (리사이즈 시작이 래퍼 없이 preventDefault 만 부르던 형태). git show 는 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../overlay/resources/EGDeskCardChromeLayer.sys.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `missing ${endMarker}`);
  return text.slice(start, end);
}
const helperSrc = sliceBetween(src, '  const armChromeCancel = (card, ev) => {', '\n  const startDragForCard = (card, ev) => {');
const dragSrc = sliceBetween(src, '  const startDragForCard = (card, ev) => {', '\n  const startResizeForCard = (card, edges, ev) => {');
const resizeSrc = sliceBetween(src, '  const startResizeForCard = (card, edges, ev) => {', '\n  const buildEntry = (card, kind) => {');
const endOpSrc = sliceBetween(src, '  const endActivePointerOp = (commit = true) => {', '\n  const onWindowMouseMove = (ev) => {');
const NEW_LINE = '    armChromeCancel(card, ev); // 임시 이름(승인 대기) (Lane NB-RESIZECANCEL): 끌기를 안 한 카드도 취소 래퍼를 갖게\n';
const baseResizeSrc = resizeSrc.replace(NEW_LINE, '    ev.preventDefault?.();\n'); // 기준 조각: 수정 전 리사이즈 시작

function build(resize) {
  const ctx = { dirty: [], notify: 0 };
  const api = new Function('ctx', `
    let activeDrag = null; let activeResize = null; let dragRectSession = null;
    const enabled = true; const state = {};
    const win = { getComputedStyle: () => ({ minWidth: '320px', minHeight: '250px' }) };
    const focusCard = () => {}; const startPanDrag = () => {};
    const parseNum = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
    const measureResizeStartCssSize = () => ({ width: 400, height: 300 });
    const measureResizeStartCssOrigin = () => ({ left: 10, top: 20 });
    const markAgendaDirty = (...a) => ctx.dirty.push(a); const scheduleSync = () => {};
    ${helperSrc}
    ${resize}
    ${endOpSrc}
    return { startResizeForCard, endActivePointerOp, get activeResize() { return activeResize; },
      move() { if (activeResize) activeResize.moved = true; } };`)(ctx);
  return { api, ctx };
}
function makeCard() {
  const calls = [];
  const card = { id: 'card-1', isConnected: true, classList: { contains: () => false }, style: {},
    _deskWindowShell: { notifyResize: () => calls.push('notifyResize') }, _egdCancelDrag: () => calls.push('orig') };
  return { card, calls, orig: card._egdCancelDrag };
}
const makeEv = () => { const ev = { button: 0, clientX: 5, clientY: 5, pd: 0, sp: 0 }; ev.preventDefault = () => { ev.pd += 1; }; ev.stopPropagation = () => { ev.sp += 1; }; return ev; };

test('resize start on a never-dragged card installs the chrome cancel wrapper; a cancel mid-resize clears the resize and its marker, and the next mouseup saves nothing', () => {
  const { api, ctx } = build(resizeSrc);
  const { card, calls, orig } = makeCard();
  const ev = makeEv();
  api.startResizeForCard(card, { right: true }, ev);
  assert.equal(ev.pd, 1, 'preventDefault once (as before)');
  assert.equal(ev.sp, 1, 'stopPropagation once (as before)');
  assert.equal(card._egdLayerChromeResizeActive, true);
  assert.notEqual(card._egdCancelDrag, orig, 'wrapper installed at resize start');
  assert.equal(card._egdLayerChromeOrigCancel, orig, 'the original cancel is kept');
  api.move();
  card._egdCancelDrag();
  assert.equal(api.activeResize, null, 'cancel ends the resize');
  assert.equal('_egdLayerChromeResizeActive' in card, false, 'marker cleared');
  assert.deepEqual(calls, ['orig'], 'the original cancel still runs once');
  api.endActivePointerOp(true); // the mouseup after the cancel
  assert.deepEqual(ctx.dirty, [], 'the cancelled resize is not saved');
  assert.deepEqual(calls, ['orig'], 'no notifyResize after a cancelled resize');
});

test('negative control (base snippet): without the wrapper the cancel leaves activeResize and the marker, and the next mouseup saves the cancelled resize', () => {
  assert.notEqual(baseResizeSrc, resizeSrc, 'the base form was restored in the snippet');
  const { api, ctx } = build(baseResizeSrc);
  const { card, calls, orig } = makeCard();
  api.startResizeForCard(card, { right: true }, makeEv());
  assert.equal(card._egdCancelDrag, orig, 'base: no wrapper on a never-dragged card');
  api.move();
  card._egdCancelDrag();
  assert.notEqual(api.activeResize, null, 'base: the resize stays active after cancel');
  assert.equal(card._egdLayerChromeResizeActive, true, 'base: the marker stays');
  api.endActivePointerOp(true);
  assert.deepEqual(ctx.dirty.map(a => a[0]), ['resize-card'], 'base: the mouseup saves the cancelled resize');
  assert.deepEqual(calls, ['orig', 'notifyResize']);
});

test('normal resize is unchanged: mouseup commits; the wrapper is installed once per card; a later cancel with no active op only runs the original', () => {
  const { api, ctx } = build(resizeSrc);
  const { card, calls } = makeCard();
  api.startResizeForCard(card, { bottom: true }, makeEv());
  const wrapper = card._egdCancelDrag;
  api.move();
  api.endActivePointerOp(true);
  assert.deepEqual(ctx.dirty.map(a => a[0]), ['resize-card'], 'commit on mouseup as before');
  assert.deepEqual(calls, ['notifyResize']);
  api.startResizeForCard(card, { bottom: true }, makeEv());
  assert.equal(card._egdCancelDrag, wrapper, 'not wrapped twice');
  api.endActivePointerOp(true); // not moved: nothing saved
  assert.equal(ctx.dirty.length, 1);
  card._egdCancelDrag();
  assert.deepEqual(calls, ['notifyResize', 'orig'], 'idle cancel: only the original');
});

test('drag start uses the same wrapper (one install site); the wrapper body is the one ESCIME/MEMODRAG pinned', () => {
  assert.match(dragSrc, /\n    armChromeCancel\(card, ev\); \/\/ 임시 이름\(승인 대기\)/);
  assert.equal(dragSrc.includes('card._egdCancelDrag = '), false, 'no second install site in drag start');
  assert.equal((src.match(/card\._egdCancelDrag = \(\) => \{/g) || []).length, 1, 'one wrapper definition');
  for (const line of ['delete card._egdLayerChromeDragActive;', 'delete card._egdLayerChromeResizeActive; // 임시 이름 (Lane MEMODRAG)',
    "try { card._egdOnChromeDragCancel?.(); } catch {} // 임시 이름 (Lane MEMODRAG)", 'try { card._egdLayerChromeOrigCancel?.(); } catch {}']) {
    assert.ok(helperSrc.includes(line), line);
  }
});
