// A Chat folded while reading opens again at the same line, not at its first message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to, at = 0) => {
  const start = source.indexOf(from, at), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};
const place = between('        scrollIntent.place = (target', '        pendingMessageScroll = scrollIntent;');
const kept = between('        msgEl._egdKeptPlace = () => {', '        let syncJumpBottom');
const fold = between('    const setCollapsed = (collapsed, { quiet = false } = {}) => {', '    // Maximize and restore', source.indexOf('  function spawnCodexChatCard('));

// A log of 2000 px seen through 400 px, with a message every 100 px. Out of sight it has no size, and it comes back at 0.
function chat(memory) {
  let folded = false, top = 0;
  const log = { dataset: { threadId: 'room' }, get scrollHeight() { return folded ? 0 : 2000; }, get offsetHeight() { return folded ? 0 : 400; },
    get scrollTop() { return folded ? 0 : top; }, set scrollTop(value) { if (!folded) top = Math.max(0, Math.min(1600, value)); },
    getBoundingClientRect: () => ({ top: 100, height: folded ? 0 : 400 }),
    querySelectorAll: () => Array.from({ length: 20 }, (_, i) => ({ dataset: { messageId: `m${i}` }, getBoundingClientRect: () => ({ top: 100 + i * 100 - top }) })) };
  const card = { classList: { contains: () => folded, toggle: (_, next) => { folded = next; top = 0; } }, querySelector: () => log };
  new Function('msgEl', 'body', 'scrollIntent', `${place}\n${kept}`)(log, { _egdThreadScrollMemory: memory }, { state: { atBottom: true } });
  const setCollapsed = new Function('card', 'isCollapsed', 'isCardFullscreen', 'toggleCardFullscreen', 'syncWindowControls', 'state', 'markAgendaDirty', `${fold}\nreturn setCollapsed;`)(
    card, () => folded, () => false, () => {}, () => {}, {}, () => {});
  return { log, setCollapsed };
}
const after = memory => { const { log, setCollapsed } = chat(memory); setCollapsed(true); setCollapsed(false); return log.scrollTop; };

test('접었다 펴면 읽던 자리에 그대로 있다', () => {
  const at = (id, offset, top) => new Map([['room', { atBottom: false, top, anchor: { id, offset } }]]);
  assert.equal(after(at('m5', -30, 530)), 530);
  assert.equal(after(at('gone', 0, 700)), 700, 'its message is not there any more: the same distance');
});

test('맨 아래를 보고 있었으면 맨 아래로 펴진다', () => {
  assert.equal(after(new Map([['room', { atBottom: true, top: 900 }]])), 1600);
});

test('이 방에서 읽던 자리를 모르면 건드리지 않는다', () => {
  assert.equal(after(new Map()), 0);
  assert.equal(after(undefined), 0);
});
