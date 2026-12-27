// In the focus view the name on the bottom bar follows the card: a terminal that connects, a page that loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const code = surface.slice(surface.indexOf('  let focusTitleHead = null'), surface.indexOf('  function computeFreeMemoPoint()'));

test('집중 보기 중인 카드의 이름이 바뀌면 아래 막대의 이름도 바뀐다', () => {
  const shown = [], watching = new Set();
  class MutationObserver {
    constructor(fn) { this.fn = fn; }
    observe(node) { this.node = node; watching.add(this); }
    disconnect() { watching.delete(this); }
  }
  const change = head => { for (const item of [...watching]) if (item.node === head) item.fn(); };
  const card = name => { const head = {}; return { name, head, querySelector: () => head }; };
  const cards = { term: card('터미널 · 세션 없음'), web: card('새 탭') };
  const state = { cardFullscreen: { mode: 'focus', cardId: 'term' } };
  const sync = new Function('state', 'document', 'window', 'focusSwitcherCardTitle', 'sideDockReservedInsetsNow', 'focusCardSwitcherInstance', 'focusSplitControlsInstance',
    `${code}\nreturn syncFocusCardSwitcher;`)(state, { getElementById: id => cards[id] }, { MutationObserver }, item => item.name, () => ({ left: 0, right: 0 }),
    { sync: ({ visible, currentTitle }) => shown.push(visible ? currentTitle : null) }, null);
  sync();
  cards.term.name = '터미널 · sh';
  change(cards.term.head);
  assert.deepEqual(shown, ['터미널 · 세션 없음', '터미널 · sh']);
  state.cardFullscreen.cardId = 'web';
  sync();
  cards.web.name = '하늘테크 견적서';
  change(cards.web.head);
  assert.equal(shown.at(-1), '하늘테크 견적서');
  assert.equal(watching.size, 1, 'only the card that fills the screen is watched');
  const seen = shown.length;
  change(cards.term.head);
  assert.equal(shown.length, seen);
  state.cardFullscreen = null;
  sync();
  assert.deepEqual([shown.at(-1), watching.size], [null, 0], 'leaving the view stops the watch');
});
