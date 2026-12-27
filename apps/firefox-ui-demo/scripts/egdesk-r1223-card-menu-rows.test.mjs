// The menu of a card leaves out what the card's own row or the bar over the desk already offers at that moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => { const at = source.indexOf(from); assert.ok(at >= 0, from); return source.slice(at, source.indexOf(to, at)); };

function shows({ card = { id: 'a' }, bar = { open: '1', id: 'a' }, full = false } = {}) {
  const node = bar && { hidden: bar.hidden === true, getAttribute: name => ({ 'data-open': bar.open, 'data-card-id': bar.id })[name] ?? null };
  const body = cut('  function contextBarShowsCard(card) {', '\n  }\n') + '\n  }';
  return new Function('document', 'isCardFullscreen', `${body}\nreturn contextBarShowsCard;`)({ getElementById: () => node }, () => full)(card);
}

test('the bar counts only while it is open for this very card', () => {
  assert.equal(shows(), true);
  assert.equal(shows({ bar: { open: '0', id: 'a' } }), false, 'waiting while the card is out of view');
  assert.equal(shows({ bar: { open: '1', id: 'b' } }), false, 'another card is chosen: the keyboard opens a menu without choosing');
  assert.equal(shows({ bar: { open: '1', id: null } }), false, 'several cards are chosen');
  assert.equal(shows({ bar: { open: '1', id: 'a', hidden: true } }), false);
  assert.equal(shows({ bar: null }), false);
  assert.equal(shows({ full: true }), false, 'the focus view has no such bar');
  assert.equal(shows({ card: null }), false);
});

test('the browser menu has no reload row, and its focus view row stands in only when the bar is not there', () => {
  const rows = cut("item('홈', browserState.homeUrl", "item('북마크 관리…'");
  assert.doesNotMatch(rows, /새로고침|중지/);
  assert.match(rows, /'egd-initial-browser-focus'\) \|\| \(typeof contextBarShowsCard === 'function' && contextBarShowsCard\(card\)\) \? \[\] : \[item\(isCardFullscreen\(card\) \? '집중 보기 종료' : '집중 보기'/);
});

test('no row of the conversation menus only shuts the menu', () => {
  const room = cut('const menuChildren = [', "class: 'egd-codex-thread-menu',");
  assert.match(room, /대화방 삭제/);
  assert.doesNotMatch(room, /'닫기'/);
  assert.doesNotMatch(cut('const renderMessageMenu = ', 'const renderResendMenuItems'), /'닫기'/);
  assert.match(source, /const dualChatMenuItem = !\(typeof contextBarShowsCard === 'function' && contextBarShowsCard\(activeChatCard\)\)/);
});
