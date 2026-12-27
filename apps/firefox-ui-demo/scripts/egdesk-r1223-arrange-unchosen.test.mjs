import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeInVisibleArea } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const rect = (id, x, y, width, height) => ({ id, x, y, width, height });
const over = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0
  && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0;
const overlaps = (placements, others) => placements.flatMap((item, index) =>
  [...others, ...placements.slice(index + 1)].filter(other => over(item, other)).map(other => `${item.id}/${other.id}`));
const visible = { left: 112, top: 60, right: 1426, bottom: 832 };
const desk = [rect('browser', 146, 112, 602, 402), rect('chat', 776, 112, 530, 590), rect('memo-c', 420, 800, 254, 162)];
const chosen = [rect('memo-a', 146, 546, 254, 166), rect('chart', 420, 546, 326, 232), rect('memo-b', 146, 740, 254, 162)];

test('a crowded desk: arranging three chosen cards never puts one behind a card that was not chosen', () => {
  const result = arrangeInVisibleArea({ items: chosen, visible, obstacles: desk });
  assert.deepEqual(result.placements.map(item => item.id).sort(), ['chart', 'memo-a', 'memo-b']);
  assert.deepEqual(overlaps(result.placements, desk), []);
  for (const item of result.placements) {
    const from = chosen.find(card => card.id === item.id);
    assert.deepEqual([item.width, item.height], [from.width, from.height], 'sizes stay');
  }
});

test('a crowded desk: chosen cards piled on each other come apart into the free spots that are left', () => {
  const small = [rect('p', 160, 560, 200, 70), rect('q', 180, 580, 200, 70), rect('r', 200, 600, 200, 70)];
  const room = { left: 100, top: 60, right: 1426, bottom: 832 };
  const others = [desk[0], desk[1], rect('mid', 420, 640, 330, 260)];
  const result = arrangeInVisibleArea({ items: small, visible: room, obstacles: others });
  assert.deepEqual(overlaps(result.placements, others), []);
  for (const item of result.placements) assert.ok(item.x >= room.left && item.y >= room.top && item.x + 200 <= room.right && item.y + 70 <= room.bottom, `${item.id} in view`);
});

test('a crowded desk: a group still moves as one block', () => {
  const groups = [{ id: 'g', viewIds: ['memo-a', 'memo-b'] }];
  const { placements } = arrangeInVisibleArea({ items: chosen, groups, visible, obstacles: desk });
  const at = id => placements.find(item => item.id === id);
  assert.deepEqual([at('memo-b').x - at('memo-a').x, at('memo-b').y - at('memo-a').y], [0, 194]);
  assert.deepEqual(overlaps(placements, desk), []);
});

test('with room for all of them the chosen cards still pack as one block of rows', () => {
  const { placements } = arrangeInVisibleArea({ items: chosen, visible: { left: 112, top: 60, right: 3000, bottom: 1600 }, obstacles: desk });
  const at = id => placements.find(item => item.id === id);
  assert.equal(at('memo-a').y, at('chart').y);
  assert.equal(at('chart').x - at('memo-a').x, 254 + 24);
  assert.deepEqual(overlaps(placements, desk), []);
});

test('a crowded desk: chosen cards that cover nothing are not nudged when there is no room to pack them', () => {
  const result = arrangeInVisibleArea({ items: chosen, visible: { ...visible, chromeTopInset: 32 }, obstacles: desk });
  assert.equal(result.changed, false);
});

test('no room in view: a chosen card piled on the others goes to the nearest free spot with its title in view, not behind a card', () => {
  const piled = [chosen[0], chosen[1], { ...chosen[2], x: 206, y: 630 }];
  const result = arrangeInVisibleArea({ items: piled, visible: { ...visible, chromeTopInset: 32 }, obstacles: desk });
  assert.deepEqual(overlaps(result.placements, desk), []);
  const memo = result.placements.find(item => item.id === 'memo-b');
  assert.ok(memo.y + 48 <= visible.bottom && memo.x >= visible.left, 'title row in view');
});

test('a desk seen from far away: arranging many chosen cards among many others does not hold the window up', () => {
  let seed = 7;
  const between = (low, high) => Math.round(low + (seed = (seed * 16807) % 2147483647) / 2147483647 * (high - low));
  const cards = (count, name) => Array.from({ length: count }, (_, index) => rect(`${name}${index}`, between(0, 11400), between(0, 7500), between(180, 600), between(60, 420)));
  const [many, others] = [cards(120, 'chosen'), cards(120, 'other')];
  const started = performance.now();
  const result = arrangeInVisibleArea({ items: many, visible: { left: 0, top: 0, right: 12000, bottom: 8000 }, obstacles: others });
  const took = performance.now() - started;
  assert.equal(result.placements.length, 120);
  assert.ok(took < 4000, `took ${Math.round(took)}ms`); // tens of seconds before, well under half a second now
});
