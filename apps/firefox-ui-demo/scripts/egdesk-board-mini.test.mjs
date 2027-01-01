// A Board drawn small says what is on it: its own papers at their own places, with the lines they really have. Nothing is sorted, aligned or made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as BoardMini from '../overlay/resources/EGDeskBoardMini.sys.mjs';
import { BOARD_MINI_SIZES, boardMiniModel, boardMiniSignature, nextOnLine, paperContent } from '../overlay/resources/EGDeskBoardMini.sys.mjs';

const paper = (x, y, width, height, more = {}) => ({ type: 'memo', x, y, width, height, ...more });
const near = (got, want, why, by = 0.6) => assert.ok(Math.abs(got - want) <= by, `${why}: ${got}, not ${want}`);

test('papers keep their places, their sizes and what lies on what', () => {
  for (const size of ['rail', 'list']) {
    const model = boardMiniModel([
      paper(100, 200, 240, 160, { card: 'a', z: 5 }), paper(290, 270, 240, 160, { card: 'b', z: 2 }), paper(900, 90, 480, 320, { card: 'c', z: 9, type: 'browser' }),
    ], { size, open: true });
    assert.deepEqual(model.papers.map(one => one.card), ['b', 'a', 'c'], 'the front one is drawn last');
    const { a, b, c } = Object.fromEntries(model.papers.map(one => [one.card, one])), k = c.w / 480;
    near(a.w, 240 * k, 'one scale for all'); near(a.h, 160 * k, 'one scale for all');
    near(b.x - a.x, 190 * k, 'a step of 190 stays a step of 190'); near(b.y - a.y, 70 * k, 'nothing is lined up');
    near(a.x + a.w - b.x, 50 * k, 'two that overlap on the Desk overlap here');
    assert.ok(model.width <= BOARD_MINI_SIZES[size].width && model.height <= BOARD_MINI_SIZES[size].height, 'it fits its room');
  }
});

test('one small memo stays a small paper; a Board with nothing on it is an empty mat', () => {
  const one = boardMiniModel([paper(5000, -900, 240, 160)], { open: true });
  assert.ok(one.width < BOARD_MINI_SIZES.list.width / 2, `${one.width} wide`);
  assert.equal(one.state, 'open');
  assert.equal(boardMiniModel([paper(0, 0, 240, 160)]).state, 'closed');
  for (const nothing of [[], null, [paper(NaN, 0, 10, 10)], [paper(0, 0, 0, 10)]]) assert.equal(boardMiniModel(nothing, { open: true }).state, 'empty');
});

test('a paper shows the lines it really has, and stays blank where they are not known', () => {
  assert.equal(paperContent('memo', { text: '창고 옮기는 날\n1월 셋째 주' }, 280).rows.length, 2);
  assert.ok(paperContent('memo', { text: '가'.repeat(60) }, 280).rows.length > 2, 'a long line runs on to the next');
  const chart = paperContent('widget', { title: '정산', items: [{ value: 20 }, { value: 80 }, { value: 40 }] }, 400);
  assert.deepEqual(chart.bars.map(([[, length]]) => length), [0.25, 1, 0.5], 'bars are as long as their values');
  const table = paperContent('widget', { rows: [{ label: '한결물류', cells: [{ text: '320만 원' }, { text: '별도' }] }] }, 400);
  assert.equal(table.rows[0].length, 3, 'a table has its columns');
  assert.deepEqual(paperContent('terminal', { text: 'rm' }, 400), {}, 'a kind nobody described stays blank');
  assert.deepEqual(paperContent('browser', {}, 400), {});
});

test('a line on the Desk keeps the way it runs, and a crowd stays drawable', () => {
  const [line] = boardMiniModel([paper(0, 0, 200, 100, { type: 'line', turn: true })], { open: true }).papers;
  assert.deepEqual([line.tone, line.turn], ['line', true]);
  const crowd = Array.from({ length: 200 }, (_, index) => paper(index * 40, (index % 7) * 90, 60 + index, 60, { card: `c${index}` }));
  const model = boardMiniModel(crowd, { open: true }), bare = model.papers.filter(one => one.bare).map(one => one.card);
  assert.equal(bare.length, 140, 'only the largest sixty have their lines drawn');
  assert.ok(!bare.includes('c199') && bare.includes('c0'), 'the small ones lose their lines first');
  assert.equal(boardMiniModel(Array.from({ length: 900 }, (_, index) => paper(index * 40, 0, 60, 60)), { open: true }).papers.length, 400);
});

test('a Board of a hundred memos keeps its shape, and on a crowded Desk the one memo that is gone is still marked', () => {
  const rows = Array.from({ length: 100 }, (_, index) => paper((index % 20) * 260, Math.floor(index / 20) * 190, 240, 160));
  for (const size of ['rail', 'list']) {
    const { papers } = boardMiniModel(rows, { size, open: true });
    assert.deepEqual([papers.length, new Set(papers.map(one => one.y)).size], [100, 5], `${size}: five rows of twenty`);
  }
  const pages = Array.from({ length: 70 }, (_, index) => paper(index * 600, 0, 560, 420, { type: 'browser' }));
  const marked = boardMiniModel([...pages, paper(0, 900, 240, 160, { card: 'gone', changed: 'gone' })], { size: 'both', open: true }).papers.filter(one => one.changed);
  assert.deepEqual(marked.map(one => [one.card, one.bare]), [['gone', undefined]], 'what is not the same goes before what is large');
});

test('the picture is drawn again when a card moves or its words change, and not otherwise', () => {
  const draw = more => boardMiniSignature(boardMiniModel([paper(0, 0, 240, 160, { card: 'a' }), paper(400, 0, 240, 160, { card: 'b', ...more })], { open: true }));
  assert.equal(draw({}), draw({}));
  assert.notEqual(draw({}), draw({ y: 200 }), 'moved');
  assert.notEqual(draw({}), draw({ z: 4, card: 'c' }), 'another card');
  const at = now => boardMiniSignature(boardMiniModel([paper(0, 0, 240, 160)], { open: true, ...now }));
  assert.equal(new Set([at({}), at({ working: true }), at({ waits: true }), at({ working: true, waits: true })]).size, 4, 'work that begins and a wait each show');
  assert.notEqual(draw({ ...paperContent('memo', { text: '하나' }, 240) }), draw({ ...paperContent('memo', { text: '하나\n둘' }, 240) }), 'more is written on it');
});

test('up and down go to the Board drawn above or below, and in a plain column to the next one', () => {
  const box = (name, left, top, width, height) => ({ name, getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
  const list = [box('new', 390, 70, 52, 28), box('more', 450, 70, 28, 28), box('search', 120, 150, 300, 20),
    ...['a', 'b', 'c', 'd', 'e'].map((name, index) => box(name, 90 + (index % 3) * 130, 200 + Math.floor(index / 3) * 140, 124, 108))];
  const from = (name, forward) => nextOnLine(list, list.findIndex(one => one.name === name), forward).name;
  assert.deepEqual(['search', 'a', 'b', 'c'].map(name => from(name, true)), ['a', 'd', 'e', 'e']);
  assert.deepEqual(['a', 'd', 'e'].map(name => from(name, false)), ['search', 'a', 'b']);
  assert.equal(from('d', true), 'new', 'past the last line the list begins again');
  const column = ['x', 'y', 'z'].map((name, index) => box(name, 0, index * 30, 100, 28));
  assert.deepEqual([0, 1, 2].map(at => nextOnLine(column, at, true).name), ['y', 'z', 'x']);
  assert.equal(nextOnLine(column.slice(0, 1), 0, true).name, 'x', 'alone it stays');
});

test('below the last line of the list of Boards there is nothing: another press of the down arrow stays on the Board, and Enter opens it', () => {
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const [, code] = surface.match(/(  function boardSwitcherCalmIsVisible\([^]*?\n  \}\n)/), [, primary] = surface.match(/(  function boardSwitcherCalmPrimaryItems\([^]*?\n  \}\n)/), [, navigate] = surface.match(/(  function boardSwitcherCalmNavigate\([^]*?\n  \}\n)/);
  const press = new Function('BoardMini', `${code}${primary}${navigate} return boardSwitcherCalmNavigate;`)(BoardMini);
  let at = null;
  const item = (name, left, top, width, height) => ({ name, focus() { at = this; }, matches: selector => selector === 'input' && name === 'search', getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
  const walk = (count, keys) => {
    const items = [item('new', 390, 70, 52, 28), item('more', 450, 70, 28, 28), item('search', 120, 150, 300, 20), ...Array.from({ length: count }, (_, i) => item(`board ${i + 1}`, 90 + (i % 3) * 130, 200 + Math.floor(i / 3) * 140, 124, 108))];
    const panel = { dataset: {}, querySelectorAll: () => items, querySelector: () => ({}) };
    at = items[2];
    return keys.map((key) => { press({ key, target: at, currentTarget: panel, preventDefault() {}, stopPropagation() {} }); return at.name; });
  };
  assert.deepEqual(walk(3, ['ArrowDown', 'ArrowDown', 'ArrowDown']), ['board 1', 'board 1', 'board 1'], 'found three, side by side');
  assert.deepEqual(walk(5, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']), ['board 1', 'board 4', 'board 4', 'board 1', 'search', 'new'], 'up it still goes to the search and the buttons over it');
});
