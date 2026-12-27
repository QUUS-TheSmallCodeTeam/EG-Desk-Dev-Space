// The list of rooms, from the production source: one list in one order, and a search and a filter only when there are many rooms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };
const matches = (thread, query) => !query || thread.title.includes(query) || !!thread.said?.includes(query);
const block = `${cut("      const query = (codex.threadQuery || '')", "      const threadRail = el('aside', {")}\nreturn { listedThreads, manyRooms };`;
const list = (threadsList, codex = {}) => new Function('codex', 'threadsList', 'codexThreadMatchesQuery', 'normalizeThreadFilter', 'RailSearchView', 'ChatState', block)(codex, threadsList, matches, value => value || 'all', { textMatch: (text, query) => (text.includes(query) ? 2 : 0) }, {});
const room = (id, fields = {}) => ({ id, title: id, type: 'dm', messages: [], createdAt: 1, updatedAt: 1, unreadCount: 0, ...fields });
const ids = result => result.listedThreads.map(thread => thread.id);

test('what is new comes up, and a pinned room keeps its place however often it speaks', () => {
  const rooms = [room('어제', { updatedAt: 50 }), room('오늘', { updatedAt: 90 }), room('새 글', { updatedAt: 10, unreadCount: 2 }),
    room('고정 둘째', { pinned: true, createdAt: 8, updatedAt: 99, unreadCount: 5 }), room('고정 첫째', { pinned: true, createdAt: 3, updatedAt: 4 })];
  const before = rooms.map(thread => thread.id);
  assert.deepEqual(ids(list(rooms)), ['고정 첫째', '고정 둘째', '새 글', '오늘', '어제']);
  assert.deepEqual(rooms.map(thread => thread.id), before, 'the stored order is not touched');
  rooms[2].unreadCount = 0;
  assert.deepEqual(ids(list(rooms)), ['고정 첫째', '고정 둘째', '오늘', '어제', '새 글'], 'read, it goes back to its time');
});

test('while finding, a room of that name comes before one that only says it', () => {
  const rooms = [room('견적', { said: '바다산업', updatedAt: 90, pinned: true }), room('바다산업 납품', { updatedAt: 10 }), room('회의', { updatedAt: 99 })];
  assert.deepEqual(ids(list(rooms, { threadQuery: '바다' })), ['바다산업 납품', '견적']);
});

test('few rooms need no search; what is narrowed can always be widened again', () => {
  const few = Array.from({ length: 8 }, (_, i) => room(`방 ${i}`)), many = [...few, room('보드', { type: 'group' })];
  assert.equal(list(few).manyRooms, false);
  assert.equal(list(many).manyRooms, true);
  assert.equal(list(few, { threadQuery: '방 3' }).manyRooms, true);
  assert.deepEqual(ids(list(few, { threadQuery: '방 3' })), ['방 3']);
  assert.equal(list(few, { threadFilter: 'group' }).manyRooms, true);
  assert.deepEqual(ids(list(many, { threadFilter: 'group' })), ['보드']);
  assert.equal(ids(list(many, { threadFilter: 'dm' })).length, 8);
});

test('every room is in the one list, and what a row holds back comes with the hand, the keyboard and its open menu', () => {
  assert.equal(source.includes("renderThreadSection('읽지 않음'"), false);
  assert.match(source, /threadRail\.appendChild\(renderThreadSection\(null, listedThreads,/);
  const rest = css.match(/@media ([^\n]+) \{\n  :root\.egd-design-virtual \.egd-codex-thread-item:not\((.+?)\) :is\(([^)]+)\) \{ position: absolute; right: 0; opacity: 0; \}/);
  assert.ok(rest);
  assert.match(rest[1], /hover: hover.*not \(forced-colors: active\).*not \(prefers-contrast: more\)/);
  assert.deepEqual(rest[2].split(', '), [':hover', ':focus-within', '.egd-codex-thread-item-menu-open', ':has([aria-expanded="true"])']);
  assert.equal(rest[3].includes('unread'), false, 'a new message is never held back');
  assert.equal(rest[3].includes('mention'), false);
});
