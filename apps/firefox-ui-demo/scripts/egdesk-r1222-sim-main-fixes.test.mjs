import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function source(name) {
  const start = surface.indexOf(`\n  function ${name}(`) + 1;
  assert.ok(start > 0, name);
  return surface.slice(start, surface.indexOf('\n  }\n', start) + 4);
}

test('the pin on a card in the side panel is a pressed button: pressing it again sends the card back to the desk', () => {
  const calls = [], pinned = new Set();
  const scope = {
    sideDockInstance: { isPinned: card => pinned.has(card), unpinCard: (card, options) => { calls.push(['unpin', card, options]); pinned.delete(card); return true; } },
    pinCardToSideDock: card => { calls.push(['pin', card]); pinned.add(card); return true; },
    syncSideDockTriggers: () => calls.push(['sync']),
  };
  const toggle = Function(...Object.keys(scope), `${source('toggleCardSideDockPin')}\nreturn toggleCardSideDockPin;`)(...Object.values(scope));
  assert.equal(toggle('chart'), true);
  assert.equal(toggle('chart'), true);
  assert.deepEqual(calls, [['pin', 'chart'], ['unpin', 'chart', { focus: true }], ['sync']]);
  assert.equal(pinned.size, 0);
  // Both heads (window cards and chat cards) use it.
  assert.equal(surface.split('toggleCardSideDockPin(').length - 1, 3);
});

test('the lists behind 연결 call a card by the name on its head, not by its kind', () => {
  const head = (cls, inner) => ({ isConnected: true, classList: { contains: name => name === cls }, querySelector: q => (inner[q] ? { textContent: inner[q] } : null) });
  const page = head('egd-browser-card', { '.egd-card-page-title': '하늘테크 견적서' });
  const label = Function('cardLabelForViewportRail', `${source('presentationBadgeLabel')}\nreturn presentationBadgeLabel;`)(() => '브라우저');
  assert.equal(label(page), '하늘테크 견적서');
  // The two lists ask for that name.
  assert.match(source('renderMemoRelinkList'), /headName\(row\)/);
  assert.match(source('renderMemoRelinkList'), /presentationBadgeLabel\(card\)/);
  assert.match(source('toggleMemoLinkMenu'), /presentationBadgeLabel/);
});

test('a list under a memo stands above it only where the bottom bar or the window edge would cover its last rows', () => {
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const opensUp = ({ list, memo, dock }) => {
    const seen = [];
    const scope = { window: { innerHeight: 900 }, document: { getElementById: () => dock && { getBoundingClientRect: () => dock } } };
    Function(...Object.keys(scope), `${source('openMemoListInView')}\nreturn openMemoListInView;`)(...Object.values(scope))(
      { getBoundingClientRect: () => memo }, { getBoundingClientRect: () => list, setAttribute: name => seen.push([name, true]), removeAttribute: name => seen.push([name, false]) });
    return seen.at(-1)[1];
  };
  const dock = rect(549, 843, 342, 44);
  assert.equal(opensUp({ list: rect(262, 755, 184, 102), memo: rect(208, 583, 254, 166), dock }), false, 'beside the bar: it hangs under the memo');
  assert.equal(opensUp({ list: rect(600, 755, 184, 102), memo: rect(560, 583, 254, 166), dock }), true, 'the bar would cover the last row');
  assert.equal(opensUp({ list: rect(262, 830, 184, 102), memo: rect(208, 650, 254, 166), dock }), true, 'the window ends before the list does');
  assert.equal(opensUp({ list: rect(600, 755, 184, 360), memo: rect(560, 300, 254, 440), dock }), false, 'no room above: it stays');
});
