// The Desk meets a card opened by a page's link before that card has its title. The real title lookup runs; the card is a small stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const from = source.indexOf('    const watchTitle = entry => {'), to = source.indexOf('    const screenRect = (card, zoom, pan) => {', from);

function desk() {
  assert.ok(from > 0 && to > from);
  const watched = [];
  class MutationObserver { constructor(told) { this.told = told; } observe(node) { watched.push({ node, told: this.told }); } }
  const request = () => {};
  const api = new Function('titles', 'request', 'MutationObserver', `${source.slice(from, to)}\nreturn { watchTitle, titleFor };`)(
    { browser: '.egd-card-page-title' }, request, MutationObserver);
  const card = { title: null, querySelector: query => (query === '.egd-card-page-title' ? card.title : null), getAttribute: () => null };
  return { ...api, card, watched, request, entry: { card, kind: 'browser', titleNode: null } };
}

test('a card that gets its title after the Desk met it is called by that title, not by the name of its kind', () => {
  const { titleFor, card, entry } = desk();
  assert.equal(titleFor(entry), 'browser');
  card.title = { textContent: '국립중앙박물관' };
  assert.equal(titleFor(entry), '국립중앙박물관');
});

test('a title found late is watched from then on, once', () => {
  const { titleFor, watchTitle, card, entry, watched, request } = desk();
  watchTitle(entry);
  assert.equal(watched.length, 0);
  card.title = { textContent: '국립중앙박물관' };
  titleFor(entry); titleFor(entry); watchTitle(entry);
  assert.deepEqual(watched.map(({ node, told }) => [node === card.title, told === request]), [[true, true]]);
  card.title.textContent = 'e뮤지엄';
  assert.equal(titleFor(entry), 'e뮤지엄');
});
