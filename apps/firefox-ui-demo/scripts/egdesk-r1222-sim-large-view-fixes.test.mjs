import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function between(from, to) {
  const start = surface.indexOf(from), end = surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return surface.slice(start, end);
}
function desk(largeCardId) {
  const log = [], state = { cardFullscreen: largeCardId ? { cardId: largeCardId } : null };
  const scope = { state, log, card: {}, cloneJson: value => value, browserState: { uri: 'https://example.com/quote' }, url: 'https://example.com/found', boardNotice: text => log.push(['notice', text]),
    exitCardFullscreen: (card, options) => { log.push(['end large view', options]); state.cardFullscreen = null; },
    spawnBrowserCard: (uri, options) => { log.push(['open', uri, state.cardFullscreen?.cardId || null]); return { id: 'copy', options }; } };
  const make = (body, result) => Function(...Object.keys(scope), `${between('  function openCardInFront(', '\n  }\n')}\n  }\n${body}\nreturn ${result};`)(...Object.values(scope));
  return { log, make };
}
const ended = ['end large view', { preserveCamera: true }];

test('복제: the large view ends before the copy opens, so the ring, the bar and the page belong to one card', () => {
  const body = between('    const duplicateBrowser = ', '    const focusBrowserMenuReturn');
  const large = desk('quote');
  assert.equal(large.make(body, 'safeDuplicateBrowser')().id, 'copy');
  assert.deepEqual(large.log, [ended, ['open', 'https://example.com/quote', null]]);
  const normal = desk(null);
  normal.make(body, 'safeDuplicateBrowser')();
  assert.deepEqual(normal.log, [['open', 'https://example.com/quote', null]], 'an ordinary copy is unchanged');
});

test('검색: a page opened from the search ends the large view the same way', () => {
  const large = desk('quote');
  const run = large.make('const run = () => ' + between("openCardInFront(() => spawnBrowserCard(url, { openMode: 'new', applySiteDefault: true })", '),\n') + ');', 'run');
  assert.equal(run().id, 'copy');
  assert.deepEqual(large.log.map(row => row[0]), ['end large view', 'open']);
});

test('설정: asked for from a large view it ends that view first; a large view that shows Settings already stays', () => {
  const body = between('  function spawnSettingsCard(', '\n    const id = `egd-settings-card-');
  const ask = (cardFullscreen, openId, options = {}, flags = {}) => {
    const log = [], card = openId ? { id: openId } : null, state = { cardFullscreen, surface: {}, agenda: {}, ...flags };
    const scope = { state, singletonSourceRef: () => ({}), findOpenCardBySourceRef: () => card, focusOpenSourceCard: () => { log.push('focus'); return card; },
      exitCardFullscreen: (which, how) => { log.push(['end large view', how]); state.cardFullscreen = null; }, revealOpenCanvasCard: () => log.push('reveal') };
    Function(...Object.keys(scope), `${body}\n  }\nspawnSettingsCard(${JSON.stringify(options)});`)(...Object.values(scope));
    return log;
  };
  const end = ['end large view', { preserveCamera: true, skipFocusRestore: true }];
  assert.deepEqual(ask({ cardId: 'chat' }, null), [end, 'focus'], 'a new Settings card');
  assert.deepEqual(ask({ cardId: 'chat' }, 'settings', { tab: 'account' }), [end, 'focus', 'reveal'], 'one that is open somewhere on the desk');
  assert.deepEqual(ask({ cardId: 'chat', split: { cardId: 'quote' } }, 'settings'), [end, 'focus', 'reveal']);
  assert.deepEqual(ask({ cardId: 'chat', split: { cardId: 'settings' } }, 'settings'), ['focus', 'reveal'], 'beside the chat it stays');
  assert.deepEqual(ask({ cardId: 'settings' }, 'settings'), ['focus', 'reveal']);
  assert.deepEqual(ask(null, 'settings'), ['focus', 'reveal']);
  assert.deepEqual(ask({ cardId: 'chat' }, null, {}, { agenda: { restoreInProgress: true } }), ['focus'], 'putting a desk back is not a request');
  assert.deepEqual(ask({ cardId: 'chat' }, null, { openMode: 'new' }), []);
});

test('설정: in the side panel it comes forward there, and the large view beside it stays', () => {
  const body = between('  function spawnSettingsCard(', '\n    const id = `egd-settings-card-');
  const ask = (cardFullscreen, pinned, flags = {}) => {
    const log = [], card = { id: 'settings' }, state = { cardFullscreen, surface: {}, agenda: {}, ...flags };
    const scope = { state, singletonSourceRef: () => ({}), findOpenCardBySourceRef: () => card, focusOpenSourceCard: () => { log.push('focus'); return card; },
      sideDockInstance: { isPinned: which => pinned && which === card }, transitionFocusForTargetCard: which => { log.push(['panel tab', which.id]); return true; },
      exitCardFullscreen: () => { log.push('end large view'); state.cardFullscreen = null; }, revealOpenCanvasCard: () => log.push('reveal') };
    Function(...Object.keys(scope), `${body}\n  }\nspawnSettingsCard({ tab: 'account' });`)(...Object.values(scope));
    return log;
  };
  const inPanel = ['focus', ['panel tab', 'settings'], 'reveal'];
  assert.deepEqual(ask({ cardId: 'chat' }, true), inPanel, 'the chat stays large beside the panel');
  assert.deepEqual(ask(null, true), inPanel, 'without a large view the tab comes forward as well');
  assert.deepEqual(ask({ cardId: 'chat' }, false), ['end large view', 'focus', 'reveal'], 'on the desk, behind the large view');
  assert.deepEqual(ask({ cardId: 'chat' }, true, { agenda: { restoreInProgress: true } }), ['focus', 'reveal'], 'putting a desk back leaves the panel as it was');
});
