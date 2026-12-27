// After a restart a terminal waits as a card with one button. Pressed in the side panel, the new terminal opens there, not out on the Desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return surface.slice(a, b); };
const reopen = (view, inPanel) => {
  const calls = [], panel = { getPinnedCard: id => (id === inPanel?.id ? inPanel : null), unpinCard: (card, o) => calls.push(['unpin', card, o]) };
  new Function('sideDockInstance', 'pinCardToSideDock', 'view', `${cut('  function keepReopenedCardInSidePanel(', '\n  }\n')}\n  }\nkeepReopenedCardInSidePanel(view);`)(panel, card => calls.push(['pin', card]), view);
  return calls;
};

test('옆 패널에서 새 터미널 세션 열기를 누르면 그 자리에서 열린다', () => {
  const waiting = { id: 't', isConnected: false }, opened = { id: 't', isConnected: true };
  assert.deepEqual(reopen(opened, waiting), [['unpin', waiting, { focus: false, restoreToHost: false }], ['pin', opened]]);
  assert.match(cut('  function mountBoardMember(', '  function keepReopenedCardInSidePanel('), /keepReopenedCardInSidePanel\(view\);\n    return view;/);
});

test('책상 위의 것과 이미 옆 패널에 있는 것은 그대로 둔다', () => {
  const opened = { id: 't', isConnected: true };
  assert.deepEqual(reopen(opened, null), []);
  assert.deepEqual(reopen(opened, opened), []);
  assert.deepEqual(reopen(opened, { id: 't', isConnected: true }), []);
});

test("다시 열기를 기다리는 카드의 탭은 '카드'가 아니라 그 카드의 이름을 말한다", () => {
  const title = new Function(`${cut('  function focusSwitcherCardTitle(card) {', "\n    if (card.classList.contains('egd-browser-card')")}\n  }\nreturn focusSwitcherCardTitle;`)();
  assert.equal(title({ _savedBoardMember: {}, querySelector: () => ({ textContent: '터미널' }) }), '터미널');
});
