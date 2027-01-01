// Folding a card or a frame, and writing in a memo, are steps of their own: ⌘Z must not skip them and take back something older.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const slice = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `not found: ${from}`);
  return surface.slice(start, end);
};
const cardNode = (id, ...names) => {
  const classes = new Set(['egd-canvas-card', ...names]);
  const card = { id, isConnected: true, classList: { contains: name => classes.has(name), toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
    closest: q => (q === '.egd-canvas-card' ? card : null), querySelector: q => (q.startsWith('.egd-card-dot-min') ? {} : null) };
  card.fold = on => card.classList.toggle('egd-card-collapsed', on);
  card._deskWindowShell = { setCollapsed: card.fold };
  return card;
};
function desk(...nodes) {
  const history = CanvasLayout.createLayoutHistory(), timers = [], frames = new Map();
  const state = { canvasLayoutHistory: history, expandedByActionFrameIds: [], entityFrames: { getFrame: id => frames.get(id) || null } };
  const document = { getElementById: id => nodes.find(node => node.id === id && node.isConnected) || null };
  const api = new Function('state', 'document', 'window', `${slice('  // Folding or opening a card or a frame is one step', '  // Going into the side panel, or back out to the Desk')}
    const onToggle = { ${slice('      onToggleCollapse: (frame, collapsed, meta = {}) => {', '      onCardVisibilityChange:')} };
    const chatHeadCard = card => card, contextBarShowsCard = () => false, isCardFullscreen = () => false, chatHeadAnchor = () => null, deskIcon = () => null, quietEmptyProcedureCount = 0;
    const el = (tag, attrs, label) => ({ label, press: attrs.onclick });
    const listFocusSwitchableCards = () => state.available || [];
    const enterCardFocusView = c => state.focus(c), enterFocusSplit = c => state.split(c), exitCardFullscreen = c => state.exit(c);
    ${slice('  const cardFold = card =>', '  // The head answers the hand')}
    return { watchFoldPress, applyFoldStep, onToggleCollapse: onToggle.onToggleCollapse, cardMenuRows, chatHeadMenuItems };`)(state, document, { setTimeout: fn => timers.push(fn) });
  const run = verb => { const result = history[verb](() => null); return result.extra?.fold ? api.applyFoldStep(result.extra.fold) : result.status; };
  const press = (card, act, type = 'click', key) => { api.watchFoldPress({ type, key, target: card }); act?.(); for (const fn of timers.splice(0)) fn(); };
  return { ...api, state, history, frames, press, undo: () => run('undo'), redo: () => run('redo') };
}

test('선택한 두 장을 우클릭한 카드부터 나란히 보고, 대상이 사라지면 원래 책상을 유지한다', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(id => cardNode(id)), d = desk(a, b, c), calls = [];
  const find = (...cards) => d.cardMenuRows(b, cards).find(row => row.testid === 'placement-split');
  d.state.available = [a, b, c].map(card => ({ card }));
  d.state.focus = card => { calls.push('focus ' + card.id); return true; };
  d.state.split = card => { calls.push('split ' + card.id); return true; };
  d.state.exit = card => calls.push('exit ' + card.id);
  assert.equal(find(b), undefined);
  assert.equal(find(a, b, c), undefined);
  const action = find(a, b);
  assert.equal(action.label, '두 장 나란히 보기');
  assert.deepEqual(calls, []);
  action.run();
  assert.deepEqual(calls.splice(0), ['focus b', 'split a']);
  d.state.available.shift();
  assert.equal(find(a, b), undefined);
  action.run();
  assert.deepEqual(calls, []);
  d.state.available.push({ card: a });
  a.fold(true);
  assert.equal(find(a, b), undefined);
  a.fold(false);
  d.state.split = () => false;
  find(a, b).run();
  assert.deepEqual(calls, ['focus b', 'exit b']);
});

test('접은 카드는 ⌘Z 한 번에 펴지고 ⇧⌘Z로 다시 접힌다', () => {
  const card = cardNode('chart-a'), d = desk(card), folded = () => card.classList.contains('egd-card-collapsed');
  d.history.record({ label: 'move', items: [{ id: 'chart-a', before: { x: 0, y: 0, width: 9, height: 9 }, after: { x: 5, y: 0, width: 9, height: 9 } }] });
  d.press(card, () => card.fold(true));
  assert.equal(d.undo(), true); assert.equal(folded(), false);
  assert.equal(d.redo(), true); assert.equal(folded(), true);
  d.press(card, () => card.fold(false), 'keydown', 'Enter');
  assert.equal(d.undo(), true); assert.equal(folded(), true);
  d.undo();
  assert.deepEqual([folded(), d.history.top().label], [false, 'move'], 'the older step waits its turn');
});

test('차림표의 최소화도 ⌘Z 한 번에 펴지고, 여러 장은 한 번에 함께 펴진다', () => {
  const card = cardNode('chart-a'), d = desk(card), folded = (...cards) => cards.map(one => one.classList.contains('egd-card-collapsed')).join(' ');
  d.history.record({ label: 'move', items: [{ id: 'chart-a', before: { x: 0, y: 0, width: 9, height: 9 }, after: { x: 5, y: 0, width: 9, height: 9 } }] });
  const choose = (desk, label, ...cards) => desk.cardMenuRows(cards[0], cards).find(row => row.label === label).run();
  choose(d, '최소화', card);
  assert.equal(folded(card), 'true');
  assert.equal(d.undo(), true);
  assert.deepEqual([folded(card), d.history.top().label], ['false', 'move'], '그 앞에 한 일은 그대로다');
  assert.equal(d.redo(), true); assert.equal(folded(card), 'true');

  const three = ['a', 'b', 'c'].map(id => cardNode(id)), e = desk(...three);
  choose(e, '선택 3개 최소화', ...three);
  assert.equal(folded(...three), 'true true true');
  assert.equal(e.history.size().undo, 1);
  assert.equal(e.undo(), true); assert.equal(folded(...three), 'false false false');
  assert.equal(e.redo(), true); assert.equal(folded(...three), 'true true true');

  // A conversation: from its list, and from the menu of the open one.
  for (const view of ['list', 'conversation']) {
    const chat = cardNode('chat', 'egd-chat-card'), f = desk(chat);
    f.state.codex = { hudView: view, activeThreadId: 't1' };
    if (view === 'list') choose(f, '최소화', chat);
    else f.chatHeadMenuItems({ id: 't1' }, chat, { closeThreadMenu() {} }).find(item => item?.label === '최소화').press();
    assert.equal(folded(chat), 'true');
    assert.equal(f.undo(), true, view); assert.equal(folded(chat), 'false', view);
  }
});

test('차림표가 카드 안에 있어도 밖에 있어도, 누름이나 Enter로 고른 최소화는 되돌리기의 한 걸음이다', () => {
  // The window watches every press before the row answers it. The menu of an open conversation stands inside its card, the other menu does not.
  const outside = { closest: () => null }, moved = { label: 'move', items: [{ id: 'a', before: { x: 0, y: 0, width: 9, height: 9 }, after: { x: 5, y: 0, width: 9, height: 9 } }] };
  const talk = d => d.chatHeadMenuItems({ id: 't1' }, d.cards[0], { closeThreadMenu() {} }).find(item => item?.label === '최소화').press();
  const row = label => d => d.cardMenuRows(d.cards[0], d.cards).find(one => one.label === label).run();
  for (const [name, ids, view, choose, within] of [
    ['열린 대화의 차림표', ['a'], 'conversation', talk, true],
    ['대화 목록의 차림표', ['a'], 'list', row('최소화'), false],
    ['다른 카드의 차림표', ['a'], null, row('최소화'), false],
    ['여러 장의 차림표', ['a', 'b', 'c'], null, row('선택 3개 최소화'), false],
  ]) for (const by of ['click', 'Enter']) {
    const cards = ids.map(id => (view ? cardNode(id, 'egd-chat-card') : cardNode(id))), d = { ...desk(...cards), cards }, said = `${name}, ${by}`;
    d.state.codex = { hudView: view, activeThreadId: 't1' };
    d.history.record(moved);
    const target = within ? cards[0] : outside, all = () => cards.map(card => card.classList.contains('egd-card-collapsed'));
    if (by === 'click') d.press(target, () => choose(d));
    else d.press(target, () => { d.watchFoldPress({ type: 'click', target }); choose(d); }, 'keydown', 'Enter');
    assert.deepEqual([all().every(Boolean), d.history.size().undo], [true, 2], `${said}: 앞의 이동과 접기 하나`);
    assert.equal(d.undo(), true, said);
    assert.deepEqual([all().some(Boolean), d.history.top().label], [false, 'move'], `${said}: 다음 ⌘Z는 그 앞에 한 일에 닿는다`);
    d.press(cards[0], () => cards[0].fold(true));
    assert.equal(d.history.size().undo, 2, `${said}: 그 뒤에 카드에서 직접 접은 것도 한 걸음이다`);
  }
});

test('카드를 그냥 누르거나 앱이 스스로 편 것은 걸음이 아니고, 그 뒤 ⌘Z가 반대로 접지 않는다', () => {
  const card = cardNode('chart-a'), d = desk(card);
  d.press(card);
  card.fold(true);
  assert.equal(d.history.size().undo, 0);
  d.press(card, () => card.fold(false));
  card.fold(true);
  assert.equal(d.undo(), 'stale');
  const sent = cardNode('memo-a', 'egd-card-collapsed'), e = desk(sent);
  e.press(sent, () => { sent.fold(false); sent._sideDockSnapshot = {}; });
  assert.equal(e.history.size().undo, 0, 'sending a folded card to the panel is the only step there');
});

test('카드 위 막대가 누름을 한 번 더 넘겨도 접기는 한 걸음이다', () => {
  const card = cardNode('chart-a'), d = desk(card);
  d.press(card, () => { d.watchFoldPress({ type: 'click', target: card }); card.fold(true); });
  assert.equal(d.history.size().undo, 1);
  assert.equal(d.undo(), true);
  assert.equal(card.classList.contains('egd-card-collapsed'), false);
  d.press(card, () => card.fold(true));
  assert.equal(d.history.size().undo, 1, 'the next press counts again');
});

test('접은 묶음도 ⌘Z 한 번에 펴지고, 사람이 접은 것만 걸음이 된다', () => {
  const d = desk(), frame = { frameId: 'f-1', collapsed: false };
  d.frames.set('f-1', frame);
  d.state.entityFrames.toggleCollapse = (id, on) => { frame.collapsed = on; d.onToggleCollapse(frame, on, { reason: 'action' }); };
  frame.collapsed = true; d.onToggleCollapse(frame, true, { reason: 'action-collapse', byPerson: true });
  assert.equal(d.undo(), true); assert.equal(frame.collapsed, false);
  assert.equal(d.redo(), true); assert.equal(frame.collapsed, true);
  assert.deepEqual(d.history.size(), { undo: 1, redo: 0 });
  assert.match(fs.readFileSync(new URL('../overlay/resources/EGDeskEntityFrames.sys.mjs', import.meta.url), 'utf8'),
    /reason: liveFrame\.collapsed \? 'action-expand' : 'action-collapse',\s+byPerson: true/, 'the button of the frame says it was a person');
});

test('메모에 쓰고 나온 글은 ⌘Z 한 번에 쓰기 전으로, ⇧⌘Z로 쓴 뒤로 간다', () => {
  const history = CanvasLayout.createLayoutHistory(), timers = [], heard = {};
  const root = { id: 'memo-a', isConnected: true, _memoRecord: { text: '전화로 확인', revision: 1, asks: [], replies: [], updatedAt: 1 } };
  const api = new Function('state', 'document', 'window', 'MemoState', 'updateMemoRecord', `${slice('  // What was written in one visit to a memo', '  // Going into the side panel, or back out to the Desk')}
    return { watchMemoText, applyMemoTextStep };`)({ canvasLayoutHistory: history }, { getElementById: id => (id === root.id ? root : null) }, { setTimeout: fn => timers.push(fn) },
    MemoState, (memo, next) => { memo._memoRecord = next; });
  api.watchMemoText(root, { addEventListener: (type, fn) => { heard[type] = fn; } });
  const visit = (...texts) => { heard.focus(); for (const text of texts) root._memoRecord = MemoState.editMemoText(root._memoRecord, text); heard.blur(); for (const fn of timers.splice(0)) fn(); };
  const run = verb => { const result = history[verb](() => null); return result.extra?.memoText ? api.applyMemoTextStep(result.extra.memoText) : result.status; };
  visit();
  visit('전화로 확인 설', '전화로 확인 설치비');
  assert.equal(history.size().undo, 1, 'only reading is no step, one visit is one step');
  assert.equal(run('undo'), true); assert.equal(root._memoRecord.text, '전화로 확인');
  assert.equal(run('redo'), true); assert.equal(root._memoRecord.text, '전화로 확인 설치비');
  root._memoRecord = MemoState.editMemoText(root._memoRecord, '다른 사람이 고침');
  assert.equal(run('undo'), 'stale', 'newer words are never thrown away');
});
