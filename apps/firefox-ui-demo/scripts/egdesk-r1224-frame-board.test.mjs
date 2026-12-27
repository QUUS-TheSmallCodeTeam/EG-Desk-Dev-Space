// '보드로 저장' in the menu of a group draws the Board around its cards; only the name is left to write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => { const i = source.indexOf(`  function ${name}(`); assert.ok(i >= 0, name); return source.slice(i, source.indexOf('\n  }\n', i) + 5); };

function desk(label, { homes = {}, members = {}, view = { left: 0, top: 0, right: 2000, bottom: 1200 }, only = ['a', 'b', 'login', 'gone'] } = {}) {
  const rects = { a: { x: 100, y: 100, width: 200, height: 100 }, b: { x: 400, y: 150, width: 300, height: 200 }, stray: { x: 320, y: 120, width: 40, height: 40 }, login: { x: 110, y: 110, width: 20, height: 20 } };
  const cards = Object.fromEntries(Object.entries(rects).map(([id, rect]) => [id, { id, rect, dataset: homes[id] ? { projectionId: homes[id] } : {} }]));
  const saved = [], on = {}, made = [], said = [];
  const node = tag => ({ tag, style: {}, classList: { add() {} }, children: [], attrs: {}, listeners: {}, value: '', removeAttribute() {}, focus() {}, select() { this.selected = true; }, remove() { this.gone = true; },
    setAttribute(name, value) { this.attrs[name] = value; }, addEventListener(type, handler) { this.listeners[type] = handler; }, appendChild(child) { this.children.push(child); }, contains(target) { return target === this; }, querySelector(q) { return this.children.find(child => q === `.${child.className}`) || null; } });
  const document = { documentElement: { dataset: {} }, querySelectorAll: () => Object.values(cards), getElementById: id => (id === 'egd-canvas-layer' ? node('layer') : cards[id] || null) };
  const deps = { BoardDraw, document, window: { addEventListener: (type, handler) => { on[type] = handler; }, removeEventListener() {} }, el: (tag, attrs = {}) => { const item = Object.assign(node(tag), { className: attrs.class }); made.push(item); return item; }, deskIcon: () => null, syncBoardDrawBanner() {},
    state: { zoom: 1, boards: { projections: Object.fromEntries(Object.entries(members).map(([id, list]) => [id, { id, members: list.map(viewId => ({ viewId })) }])) }, entityFrames: { getFrame: id => (id === 'frame' ? { label, bounds: { x: 80, y: 60, width: 640, height: 310 }, cardIds: only } : null) } },
    canSaveLocalBoardView: card => card.id !== 'login', persistentEntityGeometry: card => card.rect, boardDrawRegions: () => [], newAgendaId: () => 'board-1',
    saveCurrentAgendaState: options => { saved.push(options); return { cards: options.memberIds }; }, recordBoardMade() {}, boardDoneNotice: text => said.push(text), boardNotice: text => said.push(text), safeViewportWorldRect: () => view,
    addViewToBoard: (card, id) => { if (card.dataset.projectionId !== id) { card.dataset.projectionId = id; said.push(`${card.id} joins ${id}`); } }, saveBoardWithNotice: options => { saved.push(options); return { agenda: { title: '견적' }, cards: [] }; } };
  const open = new Function(...Object.keys(deps), `let boardDrawSession = null;
    ${['boardDrawEnd', 'boardDrawName', 'startBoardAroundFrame', 'boardLeftOut', 'boardDrawCommit'].filter(name => source.includes(`  function ${name}(`)).map(fn).join('\n')}
    return startBoardAroundFrame;`)(...Object.values(deps));
  return { open, saved, said, cards, rects, head: () => made.find(item => item.className === 'egd-board-draw-head'), input: () => made.find(item => item.tag === 'input'), box: () => made.find(item => item.tag === 'div'), press: () => on.mousedown({ target: {} }),
    key: key => made.find(item => item.tag === 'input').listeners.keydown({ key, stopPropagation() {}, preventDefault() {} }) };
}

test('the Board holds the grouped cards only, stands around the whole group and takes the name that was written', () => {
  const w = desk('작업 묶음 1');
  assert.equal(w.open('frame'), true);
  assert.equal(w.input().value, '', 'the number the Desk gave a group is no name for a Board');
  w.input().value = '견적 비교'; w.key('Enter');
  const [{ title, memberIds }] = w.saved;
  assert.deepEqual([title, memberIds], ['견적 비교', ['a', 'b']], 'a card that only lies there is not taken along');
  const { left, top, width, height } = Object.fromEntries(Object.entries(w.box().style).map(([key, value]) => [key, parseFloat(value)]));
  assert.ok(left < 80 && top < 60 && left + width > 720 && top + height > 370);
  assert.equal(w.box().gone, true);
  assert.deepEqual(w.said, ['카드 2개를 보드로 저장했습니다. 보드에 넣을 수 없는 카드 1개는 빠졌습니다.']);
});

test('the box of the Board goes where the group goes: once made, saved again, and after the Desk was closed', () => {
  const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };
  const write = new Function('options', 'memberIds', `${cut('    const safeRegion = options.region', '      cards: views.map(serializeCardState)')} cards: memberIds.map(id => ({ id, type: 'memo' })), shapes: [] };`);
  const box = new Function('BoardDraw', 'SurfaceState', 'document', 'projection', 'rects', `const titleHeightOpt = {}; ${fn('boardDrawnRegion')} ${cut('    const rect = (projection.source?.agenda?.region', '\n')} return rect;`);
  const w = desk('견적', { only: ['a', 'b'] }); w.open('frame'); w.key('Enter');
  const board = snapshot => SurfaceState.planBoardProjection(JSON.parse(JSON.stringify(snapshot)), 'x');
  const around = (projection, dx) => box(BoardDraw, SurfaceState, { getElementById: () => null }, projection, [{ x: 80 + dx, y: 60, width: 640, height: 310 }]);
  let projection = board(write({ ...w.saved[0], agendaId: 'board-1' }, ['a', 'b']));
  const { x, width } = around(projection, 0);
  for (const step of ['made', 'saved again', 'opened again']) {
    if (step === 'saved again') projection = { ...projection, source: SurfaceState.snapshotBoardProjection(projection, {}) };
    if (step === 'opened again') projection = board(projection.source);
    const moved = around(projection, 3000);
    assert.deepEqual([moved.x, moved.width], [x + 3000, width], step);
  }
  // A box drawn by hand keeps its place and grows, as before.
  const drawn = board(write({ agendaId: 'board-2', title: '빈 자리', region: { x: 56, y: 4, width: 688, height: 390 } }, ['a']));
  assert.deepEqual([around(drawn, 3000).x, around(drawn, 3000).width > 3000], [56, true]);
});

test('saved a second time, the same Board takes in what the group has now; no second Board empties it', () => {
  const w = desk('하늘테크 견적', { homes: { a: 'x' }, members: { x: ['a'] } });
  assert.equal(w.open('frame'), true);
  assert.deepEqual(w.saved, [{ projectionId: 'x' }]);
  assert.equal(w.input(), undefined, 'there is no name to write');
  assert.deepEqual(w.said, ['b joins x', '"견적" 보드를 저장했습니다. 보드에 넣을 수 없는 카드 1개는 빠졌습니다.']);
  // After the Desk was closed and opened again: a terminal that has not been started yet is on the Board already, and a card closed since is not on the Desk.
  const again = desk('하늘테크 견적', { homes: { a: 'x', login: 'x' }, members: { x: ['a', 'login', 'closed'] }, only: ['a', 'login'] });
  assert.equal(again.open('frame'), true);
  assert.deepEqual([again.saved, again.said], [[{ projectionId: 'x' }], []]);
  // Only a part of a larger Board was grouped: that part becomes a Board of its own, and it is said that the cards moved.
  const part = desk('하늘테크 견적', { homes: { a: 'x', stray: 'x' }, members: { x: ['a', 'stray'] }, only: ['a', 'b'] });
  part.open('frame'); part.key('Enter');
  assert.deepEqual(part.saved[0].memberIds, ['a', 'b']);
  assert.deepEqual(part.said, ['카드 2개를 보드로 저장했습니다. 다른 보드에 있던 카드 1개는 그 보드에서 이 보드로 옮겼습니다.']);
});

test('the name is written where it can be seen, whichever corner of the group is on the screen', () => {
  const at = view => { const w = desk('견적', { view }); w.open('frame'); const box = w.box().style, head = w.head().style; return [box.left, head.left, box.top, head.top].map(parseFloat).reduce((sum, n, i, all) => (i % 2 ? sum : [...sum, n + all[i + 1]]), []); };
  assert.deepEqual(at({ left: 0, top: 0, right: 2000, bottom: 1200 }), [56, 4], 'its usual corner');
  assert.deepEqual(at({ left: 300, top: 250, right: 900, bottom: 600 }), [300, 250]);
  assert.deepEqual(at({ left: -400, top: -600, right: 200, bottom: 20 }), [-80, -16], 'and not past the right or the lower end either');
});

test('a card that moved while the name was written is still taken; one that closed is counted out; none left makes no Board', () => {
  const w = desk('견적', { only: ['a', 'b'] }); w.open('frame');
  w.rects.a.x = 5000; w.key('Enter');
  assert.deepEqual(w.saved[0].memberIds, ['a', 'b']);
  const gone = desk('견적', { only: ['a', 'b'] }); gone.open('frame'); delete gone.cards.a; gone.key('Enter');
  assert.deepEqual([gone.saved[0].memberIds, gone.said], [['b'], ['카드 1개를 보드로 저장했습니다. 보드에 넣을 수 없는 카드 1개는 빠졌습니다.']]);
  const none = desk('견적', { only: ['a', 'b'] }); none.open('frame'); delete none.cards.a; delete none.cards.b; none.key('Enter');
  assert.deepEqual([none.saved, none.input().attrs['aria-invalid']], [[], 'true']);
});

test('a group of cards no Board can hold says so', () => {
  const w = desk('견적', { only: ['login'] });
  assert.equal(w.open('frame'), false);
  assert.deepEqual([w.said, w.saved], [['이 묶음에는 보드에 넣을 수 있는 카드가 없습니다.'], []]);
});

test('a group the person named hands its name on; pressing elsewhere without touching it makes nothing', () => {
  const kept = desk('하늘테크 견적');
  kept.open('frame');
  assert.deepEqual([kept.input().value, kept.input().selected], ['하늘테크 견적', true]);
  kept.key('Enter');
  assert.equal(kept.saved[0].title, '하늘테크 견적');
  const left = desk('하늘테크 견적');
  left.open('frame'); left.press();
  assert.deepEqual([left.saved, left.box().gone], [[], true]);
  assert.equal(desk('x').open('none'), false);
});

test('the row is in the menu of a group that has cards', () => {
  assert.match(source, /frameId \? \(state\.entityFrames\?\.getFrame\?\.\(frameId\)\?\.cardIds\?\.length \? item\('보드로 저장', [^\n]*'placement-frame-board', \(\) => startBoardAroundFrame\(frameId\)\)/);
});
