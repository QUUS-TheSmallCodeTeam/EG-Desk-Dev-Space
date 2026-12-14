// Round 20261215 Main fix (임시 이름 파일): the card chrome bar title of a window-shell card (widget, result, brief, …)
// is the card's title text, not the whole identity box (kind badge + title + Board label run together).
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCardTitle } from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

function fakeCard({ badge = '', title = null, board = '' } = {}) {
  const identity = { textContent: `${badge}${title ?? ''}${board}` };
  const strong = title === null ? null : { textContent: title };
  const nodes = {
    '.egd-desk-window-identity strong': strong,
    '.egd-desk-window-identity': identity,
    // Like the real DOM, a selector list returns the first match in document order: the identity box comes before its strong child.
    '.egd-desk-window-identity strong, .egd-desk-window-identity': identity,
  };
  return { dataset: { deskWindowKind: 'widget' }, classList: { contains: () => false }, getAttribute: () => null,
    querySelector: sel => (Object.hasOwn(nodes, sel) ? nodes[sel] : null) };
}

test('a widget card shows its title in the chrome bar without the kind badge or the Board label', () => {
  const card = fakeCard({ badge: '도식', title: 'EG-Desk 격리 캡처 · 구조 및 검증 흐름', board: '소속 없음' });
  assert.equal(extractCardTitle(card, 'widget'), 'EG-Desk 격리 캡처 · 구조 및 검증 흐름');
});

test('without a title element the identity text is still used', () => {
  const card = fakeCard({ badge: '', title: null, board: '' });
  card.querySelector = sel => (sel === '.egd-desk-window-identity' ? { textContent: '  창 이름  ' } : null);
  assert.equal(extractCardTitle(card, 'widget'), '창 이름');
});
