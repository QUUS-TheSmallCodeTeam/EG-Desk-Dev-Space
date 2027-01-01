import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SIDE_DOCK_TEXT } from '../overlay/resources/EGDeskSideDock.sys.mjs';

const src = readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from); return a < 0 ? '' : src.slice(a, src.indexOf(to, a)); };

function desk({ tool = 'select', fullscreen = null } = {}) {
  const on = {}, made = [];
  const viewport = { addEventListener: (k, f) => { on[k] = f; } }, window = { addEventListener: (k, f) => { on[k] = f; } }, card = {};
  const state = { panModifier: false, activeTool: tool, cardFullscreen: { cardId: fullscreen } };
  new Function('window', 'viewport', 'state', 'isLeftDragHoverEmpty', 'dockAnnotationsHidden', 'reopenOpening', 'spawnMemoAt',
    cut('    let firstPressOnDesk = false;', '    const wantLeftDragShiftCursor = () => {'))(window, viewport, state, t => t === viewport, () => false, () => {}, (x, y) => made.push([x, y]));
  const twice = (first, second, more = {}) => {
    on.mousedown?.({ detail: 1, target: first }); on.mousedown?.({ detail: 2, target: second });
    on.dblclick?.({ target: second, button: 0, clientX: 400, clientY: 300, preventDefault() {}, ...more });
    return made.splice(0);
  };
  return { twice, viewport, card };
}

test('빈 책상을 두 번 누르면 그 자리에 메모가 놓인다', () => {
  const d = desk();
  assert.deepEqual(d.twice(d.viewport, d.viewport), [[400, 300]]);
  assert.deepEqual(d.twice(d.card, d.card), [], '카드 위');
  assert.deepEqual(d.twice(d.card, d.viewport), [], '닫기를 두 번 눌러 카드가 사라진 뒤의 둘째 누름');
  assert.deepEqual(d.twice(d.viewport, d.viewport, { shiftKey: true }), [], '여러 카드를 고르는 손');
  assert.deepEqual(desk({ tool: 'draw' }).twice(d.viewport, d.viewport), [], '그리기 도구');
});

test('화면 밖으로 나가지 않는 자리에 놓고 바로 쓸 수 있게 한다', () => {
  const calls = [];
  const text = { focus: () => calls.push('caret') };
  const make = (x, y) => new Function('viewportToCanvasPoint', 'safeViewportWorldRect', 'memoAnchorCandidates', 'MemoState', 'spawnMemoCard', 'focusCanvasCard', 'comeUpToFoundCard',
    `${cut('  function spawnMemoAt(', '  // ============ Settings Canvas Card')}\nreturn spawnMemoAt;`)(
    (a, b) => ({ x: a, y: b }), () => ({ left: 0, top: 60, right: 1000, bottom: 800 }), () => [], { MEMO_FRAME: { folded: { width: 240, height: 160 } }, memoAnchorAt: () => ({ kind: 'canvas' }) },
    ({ point }) => { calls.push(point); return { querySelector: () => text }; }, () => {}, () => {})(x, y);
  make(400, 300); make(990, 790);
  assert.deepEqual(calls, [{ x: 376, y: 248 }, 'caret', { x: 760, y: 640 }, 'caret']);
});

// A memo laid by two presses, and what the person did before pressing elsewhere. true: it is still there.
function laid(act = () => {}, press = {}) {
  const on = {}, closed = [], dropped = [], elsewhere = { closest: () => null };
  const window = { addEventListener: (k, f, { signal }) => { on[k] = f; signal.addEventListener('abort', () => { delete on[k]; }); } };
  const text = { value: '', editor: { canUndo: false, canRedo: false } }, bar = { closest: selector => selector.startsWith('[data-card-id="memo-1"]') ? bar : null };
  const memo = { id: 'memo-1', isConnected: true, classList: { contains: name => name === 'egd-entity-selected' && !!memo.chosen }, querySelector: () => text, contains: node => node === text, kept: { geometry: { x: 40, y: 60, width: 240, height: 160, zIndex: 3 }, runtimeState: {} } };
  const state = { activeTool: 'select', panModifier: false, canvasConnectors: { list: () => memo.lines || [], isConnectMode: () => !!state.connecting }, entityFrames: { getFrameForCard: () => memo.frame || null } };
  const document = { activeElement: text, getElementById: id => ({ focus: () => { document.activeElement = id; } }) };
  new Function('window', 'document', 'state', 'serializeCardState', 'reopenSelfClosed', 'closeCanvasCard', `${cut('  function takeBackUntouchedMemo(', '  // Two presses on the empty Desk')}\nreturn takeBackUntouchedMemo;`)(
    window, document, state, card => structuredClone(card.kept), card => dropped.push(card), card => { closed.push(card); card.isConnected = false; })(memo);
  const click = (target, more = {}) => { on.mousedown?.({ screenX: 10, screenY: 10 }); on.click?.({ target, button: 0, screenX: 10, screenY: 10, ...more }); };
  act({ memo, text, state, click, bar });
  click(elsewhere, press);
  return { stays: memo.isConnected, memo, state, text, click, elsewhere, dropped, focus: document.activeElement, watched: Object.keys(on).length };
}

test('두 번 눌러 놓은 메모를 비운 채 다른 데를 누르면 메모가 남지 않는다', () => {
  const gone = laid();
  assert.deepEqual([gone.stays, gone.dropped, gone.watched, gone.focus], [false, [gone.memo], 0, 'egd-canvas-viewport'], '⌘Z에도 헛 단계가 남지 않는다');
  assert.equal(laid(({ text, bar, click }) => { click(text); click(bar); }).stays, false, '메모와 그 막대를 눌러 본 것은 떠난 것도, 무엇을 한 것도 아니다');
  assert.equal(laid(({ memo }) => { memo.kept.geometry.zIndex = 9; }).stays, false, '앞으로 온 것은 옮긴 것이 아니다');
});

test('무엇이든 한 메모는 남는다', () => {
  assert.equal(laid(({ text }) => { text.value = '가'; }).stays, true, '한 글자');
  assert.equal(laid(({ text }) => { text.editor.canUndo = true; }).stays, true, '적었다가 지운 글');
  assert.equal(laid(({ text }) => { text.editor.canRedo = true; }).stays, true, '⌘Z로 거둔 글');
  for (const key of ['x', 'height']) assert.equal(laid(({ memo }) => { memo.kept.geometry[key] += 20; }).stays, true, `자리나 크기: ${key}`);
  assert.equal(laid(({ memo }) => { memo.kept.runtimeState = { expanded: true }; }).stays, true, '펼치기·완료·연결');
  assert.equal(laid(({ memo }) => { memo.lines = [{}]; }).stays, true, '선으로 이은 것');
  const left = laid(({ text }) => { text.value = '가'; });
  left.text.value = ''; left.click(left.elsewhere);
  assert.equal(left.memo.isConnected, true, '한 번 남긴 메모는 나중에 비워도 그대로다');
});

test('책상을 끌거나, 여러 카드를 고르거나, 다른 도구를 든 동안에는 거두지 않고, 그 뒤에 누르면 거둔다', () => {
  for (const press of [{ screenX: 60 }, { shiftKey: true }, { metaKey: true }, { button: 2 }]) {
    const d = laid(undefined, press);
    assert.equal(d.stays, true, JSON.stringify(press));
    d.click(d.elsewhere);
    assert.equal(d.memo.isConnected, false);
  }
  const drawing = laid(({ state }) => { state.activeTool = 'connect'; });
  assert.equal(drawing.stays, true, '선을 이으려는 손');
  drawing.state.activeTool = 'select'; drawing.click(drawing.elsewhere);
  assert.equal(drawing.memo.isConnected, false);
});

test('빈 메모의 차림표에서 줄을 고르거나 도구 막대로 잇고 묶어도 메모가 사라지지 않는다', () => {
  const on = selector => { const node = { closest: asked => (asked.includes(selector) ? node : null) }; return node; };
  for (const menu of ['#egd-placement-menu', '#egd-placement-dialog', '.egd-board-menu-view']) {
    assert.equal(laid(({ memo, click }) => { memo.chosen = true; click(on(menu)); assert.equal(memo.isConnected, true, menu); memo.chosen = false; }).stays, true, `${menu}: 그 메모에 한 일이므로 그 뒤에도 남는다`);
    assert.equal(laid(({ memo, click }) => { click(on(menu)); assert.equal(memo.isConnected, true, menu); }).stays, false, `${menu}: 다른 카드의 차림표는 메모에 한 일이 아니다`);
  }
  const tools = on('#egd-canvas-design-bar');
  assert.equal(laid(({ memo, click }) => { click(tools); assert.equal(memo.isConnected, true); }).stays, false, '막대를 눌러만 본 것');
  assert.equal(laid(({ memo, click }) => { click(tools); memo.frame = {}; }).stays, true, '묶기');
  const joining = laid(({ state, click }) => { click(tools); state.connecting = true; });
  assert.equal(joining.stays, true, '커넥터를 켜고 다른 카드를 누르는 동안');
  joining.state.connecting = false; joining.click(joining.elsewhere);
  assert.equal(joining.memo.isConnected, false, '잇지 않고 끝냈다');
});

test('빈 책상과 묶음의 일, 상위 그룹 창에서 누른 것은 메모에 한 일이 아니라 빈 메모가 남지 않는다', () => {
  // `mark`: the row, the menu or the window says that it is about the Desk.
  const row = (menu, mark) => { const node = { closest: asked => (asked.includes(menu) || (mark && asked === '[data-of-desk]') ? node : null) }; return node; };
  const chose = (target, more = {}) => laid(({ memo, click }) => { memo.chosen = true; Object.assign(memo, more); click(target); assert.equal(memo.isConnected, true, '고르는 동안에는 그대로다'); delete memo.frame; }).stays;
  assert.equal(chose(row('#egd-placement-menu', true)), false, '격자 맞춤. 다른 카드와 함께 골라 두었어도 같다');
  assert.equal(chose(row('#egd-placement-dialog', true)), false, '상위 그룹 창');
  assert.equal(chose(row('#egd-placement-menu', false)), true, '메모의 차림표와, 함께 고른 여럿에게 하는 일');
  assert.equal(chose(row('#egd-placement-menu', true), { frame: {} }), true, '묶기로 묶은 메모는 그 묶음을 풀어도 남는다');
});

test('옆 패널과 메모의 단추는 하는 일을 그대로 말하고, 메모 위의 체크 칸은 끝난 일인지 아닌지를 말한다', () => {
  assert.deepEqual(SIDE_DOCK_TEXT.quickActions, { chat: '대화 옆에 두기', memo: '메모 옆에 두기', ontology: '기억 지도 옆에 두기', brief: 'Agent 브리프 보기' });
  for (const words of Object.values(SIDE_DOCK_TEXT.quickActions)) assert.ok(src.includes(`|| '${words}'`), words);
  assert.ok(src.includes("resolve.dataset.barWords = memo.resolved ? '다시 할 일로' : '끝난 일로 표시';"));
  assert.ok(src.includes("designVirtualWatch?.isOn?.() === true ? '끝난 일' : resolve.dataset.barWords;"));
});
