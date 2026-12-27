// Sending a card to the side panel, or back out to the Desk, is one step of the person's: ⌘Z and ⇧⌘Z go over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const surface = read('../overlay/JS/eg-desk-surface.uc.js');
const helper = read('./egdesk-side-dock-focus-stage.test.mjs');
const miniDOM = new Function(`${helper.slice(helper.indexOf('function miniDOM()'), helper.indexOf('\ntest('))}\nreturn miniDOM;`)();
const slice = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `not found: ${from}`);
  return surface.slice(start, end);
};

function desk(...ids) {
  const { doc, canvas, el } = miniDOM();
  const history = CanvasLayout.createLayoutHistory(), cards = new Map(), opened = [];
  const add = (id, left = 100) => {
    const card = el('div', { id, class: 'egd-canvas-card' });
    Object.assign(card.style, { left: `${left}px`, top: '200px', width: '252px', height: '164px' });
    Object.defineProperty(card, 'isConnected', { configurable: true, get: () => cards.get(id) === card });
    canvas.appendChild(card); cards.set(id, card);
    return card;
  };
  ids.forEach((id, i) => add(id, 100 + i * 300));
  const state = { canvasLayoutHistory: history, canvasGroups: [] };
  state.groupableCanvasIds = () => [...cards.values()].filter(card => !card._sideDockSnapshot).map(card => card.id);
  const document = { getElementById: id => cards.get(id) || null, querySelectorAll: () => [...cards.values()] };
  const box = {}, later = [];
  const settle = () => { while (later.length) later.shift()(); };
  const dock = SideDock.createSideDock({ window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} }, document: doc, el, deskIcon: () => el('span'),
    onRequestCanvasHost: () => canvas, onCardLeft: (card, place) => box.recordSideDockStep(card, false, place), onLayoutChosen: (from, to) => box.recordSideDockLayoutStep(from, to) });
  const deps = { state, document, window: { innerWidth: 1440, innerHeight: 900, setTimeout: fn => { later.push(fn); } }, sideDockInstance: dock, deskSideDock: () => dock, CanvasLayout, isCardFullscreen: () => false, exitFocusSplit() {}, exitCardFullscreen() {}, syncSideDockTriggers() {}, markAgendaDirty() {},
    reopenOpened: () => { const before = new Set(cards.values()); return () => { for (const card of cards.values()) if (!before.has(card)) opened.push(card.id); }; } };
  Object.assign(box, new Function(...Object.keys(deps), `
    const reopenSession = { batches: [], batch: null, hand: null };
    ${slice('  // Everything one press closes is one step for the person.', '  // The button and the key that bring back the last closed card')}
    ${slice('  const cardFold = card =>', '  // Rows of the room menu that stand')}
    ${slice('  function reopenCaptureRelations(card) {', '  // The window asked first and stayed open')}
    ${slice('  // Going into the side panel, or back out to the Desk', "  // The pin on a card's head stays pressed")}
    return { reopenBatchRun, cardMenuRows, recordSideDockStep, applySideDockStep, ...(typeof recordSideDockLayoutStep === 'function' ? { recordSideDockLayoutStep, applySideDockLayoutStep } : {}), pinCardToSideDock, pinOpenedCardToSideDock, reopenCaptureRelations, reopenRestoreRelations };`)(...Object.values(deps)));
  const go = verb => { const result = history[verb](() => null); return result.extra?.sideDockLayout ? box.applySideDockLayoutStep(result.extra.sideDockLayout) : result.extra?.sideDock ? box.applySideDockStep(result.extra.sideDock) : result.status; };
  const look = () => ({ panel: dock.listEntries().map(entry => entry.id), active: dock.activeEntry()?.id || null, mode: dock.getLayoutMode() });
  return { ...box, settle, cards, add, dock, state, history, opened, look, undo: () => go('undo'), redo: () => go('redo'),
    press: verb => box.reopenBatchRun(verb === 'redo', () => go(verb)) };
}
const at = card => [card.style.left, card.style.top, card.style.width, card.style.height];

test('사이드 패널로 보낸 카드는 ⌘Z 한 번에 원래 자리로, ⇧⌘Z로 다시 패널로 간다', () => {
  const d = desk('memo-a', 'memo-b', 'chart-a');
  const memo = d.cards.get('memo-a'), was = at(memo);
  d.history.record({ label: 'move', items: [{ id: 'memo-b', before: { x: 0, y: 0, width: 9, height: 9 }, after: { x: 5, y: 0, width: 9, height: 9 } }] });
  d.pinCardToSideDock(d.cards.get('chart-a'));
  assert.equal(d.pinCardToSideDock(memo, { preferStack: true }), true);
  assert.deepEqual(d.look(), { panel: ['chart-a', 'memo-a'], active: 'memo-a', mode: 'stack' });
  assert.equal(d.undo(), true);
  assert.deepEqual(d.look(), { panel: ['chart-a'], active: 'chart-a', mode: 'tabs' });
  assert.deepEqual(at(memo), was);
  assert.equal(d.redo(), true);
  assert.deepEqual(d.look(), { panel: ['chart-a', 'memo-a'], active: 'memo-a', mode: 'stack' });
  d.undo(); d.undo();
  assert.deepEqual(d.look().panel, []);
  assert.deepEqual([d.history.top().label, d.history.size()], ['move', { undo: 1, redo: 2 }], 'the older step waits its turn, and going over a step adds none');
});

test('`선택 N개 사이드 패널에 고정`은 ⌘Z 한 번에 모두 제자리로, ⇧⌘Z 한 번에 모두 패널로 간다', () => {
  const d = desk('memo-a', 'memo-b', 'chart-a', 'chart-b'), cards = [...d.cards.values()], three = cards.slice(0, 3), was = cards.map(at), pinned = {};
  for (const card of cards) card.querySelector = selector => (selector.startsWith('.egd-desk-window-pin-side') ? pinned : null);
  d.history.record({ label: 'move', items: [{ id: 'chart-b', before: { x: 0, y: 0, width: 9, height: 9 }, after: { x: 5, y: 0, width: 9, height: 9 } }] });
  d.pinCardToSideDock(cards[3]);
  const before = d.look();
  d.cardMenuRows(three[0], three).find(row => row.label === '선택 3개 사이드 패널에 고정').run();
  const after = d.look();
  assert.deepEqual([...after.panel].sort(), ['chart-a', 'chart-b', 'memo-a', 'memo-b']);
  for (let i = 0; i < 2; i += 1) {
    d.press('undo');
    assert.deepEqual([d.look(), three.map(at)], [before, was.slice(0, 3)], '전에 혼자 보낸 카드는 패널에 그대로 있다');
    d.press('redo');
    assert.deepEqual(d.look(), after);
  }
  d.press('undo'); d.press('undo');
  assert.deepEqual([d.look().panel, d.history.top().label], [[], 'move'], '따로 한 일은 따로 되돌린다');
  // One of them taken out by hand since: that is a step of its own, on top.
  d.press('redo'); d.press('redo'); d.dock.unpinCard('memo-b', { focus: false });
  d.press('undo'); assert.deepEqual(d.look().panel, after.panel);
  d.press('undo'); assert.deepEqual(d.look(), before);
});

test('패널에서 책상으로 내보낸 카드는 ⌘Z로 패널의 제자리로 돌아간다', () => {
  const d = desk('memo-a', 'memo-b', 'chart-a');
  for (const card of d.cards.values()) d.pinCardToSideDock(card);
  d.dock.selectTab('memo-a');
  const before = d.look();
  d.dock.unpinCard('memo-a', { focus: false });
  assert.deepEqual(d.look().panel, ['memo-b', 'chart-a']);
  assert.equal(d.undo(), true);
  assert.deepEqual(d.look(), before);
  assert.equal(d.redo(), true);
  assert.deepEqual(d.look().panel, ['memo-b', 'chart-a']);
});

test('패널의 대화 목록에서 방을 집어 책상에 놓은 뒤 ⌘Z 두 번이면 카드는 패널에 넣기 전 자리에 있다', () => {
  const d = desk('chat-a', 'memo-a'), chat = d.cards.get('chat-a'), was = at(chat), laid = ['500px', '300px', '252px', '164px'];
  d.pinCardToSideDock(chat);
  Object.assign(chat._sideDockSnapshot, { left: laid[0], top: laid[1] });
  chat._egdLaidRoom = { roomId: 'r', home: { left: was[0], top: was[1] }, laid: { left: laid[0], top: laid[1] } };
  d.dock.unpinCard(chat, { focus: false });
  delete chat._egdLaidRoom;
  assert.deepEqual(at(chat), laid);
  d.undo(); assert.deepEqual(d.look().panel, ['chat-a']);
  d.redo(); assert.deepEqual(at(chat), laid, '⇧⌘Z lays it there again');
  d.undo(); d.undo(); assert.deepEqual(at(chat), was);
});

test('책상으로 꺼낼 때 책상이 비켜 움직였으면 ⌘Z에 책상도 제자리로 온다. 그 뒤 손으로 옮긴 책상은 그대로 둔다', () => {
  for (const [searched, stays] of [[{ x: -2600, y: 13 }, { x: -2600, y: 13 }], [{ x: -1990, y: 13 }, { x: -1990, y: 13 }], [null, { x: 0, y: 40 }]]) {
    const far = desk('memo-a');
    Object.assign(far.state, { panTarget: { x: 0, y: 40 }, zoomTarget: 1, setCanvasPanTarget: pan => { far.state.panTarget = pan; } });
    far.pinCardToSideDock(far.cards.get('memo-a'));
    far.dock.unpinCard('memo-a', { focus: false });
    far.state.panTarget = { x: -2000, y: 13 }; // its place was far out of sight: the Desk went there with it
    far.settle();
    if (searched) far.state.panTarget = searched; // and then a search went on to another card, near or far
    far.undo();
    assert.deepEqual([far.state.panTarget, far.look().panel], [stays, ['memo-a']], searched ? '찾기로 간 자리는 그대로 둔다' : '카드가 멀리 있었어도 책상이 돌아온다');
    far.redo(); assert.deepEqual(far.state.panTarget, searched || { x: -2000, y: 13 });
    far.undo(); assert.deepEqual(far.state.panTarget, stays);
  }
  for (const moved of [false, true]) {
    const d = desk('memo-a'), pans = [];
    Object.assign(d.state, { panTarget: { x: 0, y: 40 }, zoomTarget: 1, canvasUserCameraRevision: 3, setCanvasPanTarget: pan => { pans.push(pan); d.state.panTarget = pan; } });
    d.pinCardToSideDock(d.cards.get('memo-a'));
    d.undo(); assert.deepEqual(pans, [], 'only into the panel and back: the Desk never moved');
    d.redo();
    d.dock.unpinCard('memo-a', { focus: false });
    d.state.panTarget = { x: 0, y: 13 }; // brought clear of the Dock
    d.settle();
    if (moved) d.state.canvasUserCameraRevision += 1;
    d.undo();
    assert.deepEqual(d.state.panTarget, { x: 0, y: moved ? 13 : 40 });
    assert.deepEqual(d.look().panel, ['memo-a']);
    d.redo(); assert.deepEqual(d.state.panTarget, { x: 0, y: 13 }, 'and there again with it');
    d.undo(); assert.deepEqual(d.state.panTarget, { x: 0, y: moved ? 13 : 40 });
  }
});

test('묶음에 있던 카드는 패널에서 돌아오면 다시 그 묶음에 있다', () => {
  const d = desk('memo-a', 'memo-b', 'chart-a');
  d.state.canvasGroups = [{ id: 'egd-group-a', viewIds: ['memo-a', 'memo-b', 'chart-a'] }];
  d.pinCardToSideDock(d.cards.get('chart-a'));
  d.state.canvasGroups = CanvasLayout.pruneCanvasGroups(d.state.canvasGroups, d.state.groupableCanvasIds()).groups;
  assert.equal(d.state.canvasGroups[0].viewIds.length, 2);
  d.undo();
  assert.deepEqual([...d.state.canvasGroups[0].viewIds].sort(), ['chart-a', 'memo-a', 'memo-b']);
});

test('한 번 눌러 새로 열고 패널에 넣은 카드는 연 것 하나만 한 걸음이다', () => {
  const d = desk('memo-a');
  d.pinOpenedCardToSideDock(() => d.add('map-a'));
  assert.deepEqual([d.look().panel, d.opened, d.history.size().undo], [['map-a'], ['map-a'], 0]);
  d.pinOpenedCardToSideDock(() => d.cards.get('memo-a'));
  assert.deepEqual([d.look().panel, d.opened, d.history.size().undo], [['map-a', 'memo-a'], ['map-a'], 1], 'a card that was already open is only sent');
});

test('패널에서 닫은 카드는 다시 열면 패널에 있고, 그 앞 걸음도 되돌아간다', () => {
  const d = desk('memo-a', 'memo-b');
  const old = d.cards.get('memo-a'), was = at(old);
  d.pinCardToSideDock(old); d.pinCardToSideDock(d.cards.get('memo-b'));
  const before = d.look(), record = { id: 'memo-a' };
  const session = { relations: new Map([[record, JSON.parse(JSON.stringify(d.reopenCaptureRelations(old)))]]), stack: [] };
  d.dock.removeTab('memo-a', { restoreCard: false }); old.remove();
  assert.equal(d.history.size().undo, 2, 'a close is not a card sent out');
  const view = d.add('memo-a');
  d.reopenRestoreRelations(session, record, view);
  assert.deepEqual(d.look(), before);
  d.undo(); d.undo();
  assert.deepEqual([d.look().panel, at(view)], [[], was]);
});

test('끌어다 패널에 놓은 카드는 자리만 되돌리고 크기는 건드리지 않는다', () => {
  const drop = slice('      if (snapZone && drag.card?.isConnected) {', "        if (snapZone.zone === 'focus'");
  assert.match(drop, /applyPersistentEntityGeometry\(drag\.card, \{ x: drag\.start\.x, y: drag\.start\.y \}\)/);
});

test('패널 나누기를 바꾼 것도 한 걸음이라, 끝까지 되돌렸다 다시 실행하면 바꾼 뒤 모습이다', () => {
  const d = desk('memo-a', 'memo-b');
  d.pinCardToSideDock(d.cards.get('memo-a')); d.pinCardToSideDock(d.cards.get('memo-b'), { preferStack: true });
  const toggle = d.dock.getElement().querySelector('[data-testid="side-dock-layout-toggle"]');
  const press = () => toggle.dispatch('click');
  const looks = [d.look()];
  press(); looks.push(d.look()); press(); looks.push(d.look()); press(); looks.push(d.look());
  assert.deepEqual(looks.map(look => look.mode), ['stack', 'tabs', 'stack', 'tabs']);
  for (let i = 0; i < 2; i += 1) {
    for (const look of looks.slice(0, -1).reverse()) { assert.equal(d.undo(), true); assert.deepEqual(d.look(), look); }
    d.undo(); d.undo(); assert.deepEqual([d.look().panel, d.history.size()], [[], { undo: 0, redo: 5 }]);
    d.redo(); d.redo();
    for (const look of looks) { assert.deepEqual(d.look(), look); if (look !== looks.at(-1)) assert.equal(d.redo(), true); }
  }
  d.dock.setLayoutMode('stack'); assert.equal(d.history.size().undo, 5, 'the panel changed without a press adds no step');
  assert.equal(d.undo(), 'stale'); assert.equal(d.look().mode, 'stack', 'and is not overwritten');
});
test('패널 나누기를 바꾼 뒤 접어 둔 패널은 ⌘Z로 되돌릴 때 펴져서 보인다', () => {
  const d = desk('memo-a', 'memo-b');
  d.pinCardToSideDock(d.cards.get('memo-a')); d.pinCardToSideDock(d.cards.get('memo-b'));
  const toggle = d.dock.getElement().querySelector('[data-testid="side-dock-layout-toggle"]');
  toggle.dispatch('click');
  d.dock.setCollapsed(true); d.undo();
  assert.deepEqual([d.look().mode, d.dock.isCollapsed()], ['tabs', false]);
});
