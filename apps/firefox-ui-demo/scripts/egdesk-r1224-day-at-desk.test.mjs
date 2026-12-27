// What stopped a slow hand during a day at the desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const read = rel => fs.readFileSync(new URL(`../overlay/${rel}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = name => { const i = surface.indexOf(`  function ${name}(`); assert.ok(i > 0, name); return surface.slice(i, surface.indexOf('\n  }\n', i) + 5); };
const card = (kind, more) => ({ id: `egd-${kind}-card-7`, classList: { contains: name => name === `egd-${kind}-card` }, querySelector: () => null, dataset: {}, ...more });

test('the line under a found card says where it came from, never a record id', () => {
  const line = Function('ChatState', 'formatMessageTime', `${cut('cardSubtitleForRailSearch')}return cardSubtitleForRailSearch;`)(ChatState, () => '오전 7:03');
  const _sourceRef = { type: 'result', id: 'thr-1/thr-1/turn-1' };
  assert.equal(line(card('result', { _sourceRef, _resultRecord: { text: '두 견적을 비교했어요.', source: { threadTitle: '견적', author: 'Codex', answeredAt: 1 } } })), '출처 · 견적 대화 · Codex의 답변 · 오전 7:03');
  assert.equal(line(card('evidence', { _sourceRef })), '캔버스 카드');
  assert.equal(line(card('evidence', {})), '캔버스 카드');
  assert.equal(line(card('memo', { _sourceRef })), '메모 카드');
});

test('the line that says what to press next goes when the tool is put down; a later line stays', () => {
  const from = surface.indexOf('    let guide = null;\n    const syncBarState'), to = surface.indexOf('    // After Esc the focus ring', from);
  assert.ok(from > 0 && to > from);
  const button = () => ({ setAttribute() {}, classList: { toggle() {} } });
  let notice = null, connecting = true;
  const state = { activeTool: 'select', canvasConnectors: { isConnectMode: () => connecting } };
  const say = text => { notice = { firstChild: { textContent: text }, remove() { notice = null; } }; };
  const { guideWhile, syncBarState } = Function('state', 'document', 'boardDoneNotice', 'connectBtn', 'highlightBtn', 'widgetBtn', 'widgetMenuEl',
    `${surface.slice(from, to)}return { guideWhile, syncBarState };`)(state, { getElementById: () => notice }, say, button(), button(), button(), null);
  guideWhile('연결할 카드', () => connecting);
  syncBarState(); assert.equal(notice?.firstChild.textContent, '연결할 카드', 'the tool is still in hand');
  connecting = false; syncBarState(); assert.equal(notice, null);
  connecting = true; guideWhile('연결할 카드', () => connecting); say('선을 이었습니다.');
  connecting = false; syncBarState(); assert.equal(notice?.firstChild.textContent, '선을 이었습니다.');
  assert.equal((surface.match(/if \(next(?:Tool === 'highlight')?\) guideWhile\(/g) || []).length, 2, 'both tools that wait for a hand say it this way');
});

test('when the desk slides to a new card outside the view, the back button remembers where it was; a card already in view remembers nothing', () => {
  const calls = [], rect = { x: 1600, y: 80, width: 720, height: 640 }, card = { isConnected: true, dataset: {}, classList: { contains: () => false } };
  const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, agenda: {}, surface: {}, rememberCanvasReturnView: () => calls.push('remember'), setCanvasPanTarget: pan => calls.push(pan) };
  const SurfaceState = { revealRectPan: () => ({ x: -508, y: 0 }) };
  const reveal = Function('state', 'window', 'persistentEntityGeometry', 'safeViewportRect', 'SurfaceState', `${cut('revealPlacedCanvasCard')}return revealPlacedCanvasCard;`)(
    state, { setTimeout: run => run() }, () => rect, () => ({}), SurfaceState);
  reveal(card, { ...rect, inView: true }); assert.deepEqual(calls, []);
  reveal(card, { ...rect, inView: false }); assert.deepEqual(calls, ['remember', { x: -508, y: 0 }]);
});

test('a press on the bare desk takes the keys back from the search field, and from nothing else in the bar', () => {
  const from = surface.indexOf('      const held = document.activeElement;\n      if (held?.closest?.(\'.egd-desk-connector-pill'), to = surface.indexOf('      // Round i (L64)', from);
  assert.ok(from > 0 && to > from);
  const press = Function('document', surface.slice(from, to));
  const inside = (...names) => { const node = { left: false, blur() { node.left = true; }, closest: list => (list.split(', ').some(name => names.includes(name)) ? node : null) }; press({ activeElement: node }); return node.left; };
  assert.equal(inside('.egd-rail-search', '#egd-desk-rail'), true);
  assert.equal(inside('.egd-desk-connector-pill'), true);
  assert.equal(inside('#egd-desk-rail'), false);
  press({ activeElement: null });
});

test('묶기 pressed with no card picked says so and the line leaves on its own', () => {
  const start = surface.indexOf('onclick: () => {', surface.indexOf("testid: 'design-tool-frame'")) + 'onclick: () => {'.length;
  const press = surface.slice(start, surface.indexOf('\n      },\n    });\n\n    const memoBtn', start));
  const leaves = [], stays = [];
  new Function('document', 'state', 'closeWidgetMenu', 'boardNotice', 'boardDoneNotice', press)(
    { querySelectorAll: () => [] }, {}, () => {}, text => stays.push(text), text => leaves.push(text));
  assert.deepEqual({ leaves, stays }, { leaves: ['묶을 카드를 먼저 골라 주세요. Shift를 누른 채 카드 머리를 누르면 여러 카드를 함께 고릅니다.'], stays: [] });
});
