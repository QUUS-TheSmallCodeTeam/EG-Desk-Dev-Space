// The menu of a Board: what is done day after day lies open, the rest is one press further in, and nothing is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { foldBoardMenu, growInPlace } from '../overlay/resources/EGDeskBoardMenuFold.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const ALL = ['board-save', 'board-save-as', 'board-thread-open', 'board-history', 'board-project-folder', 'board-project-detach', 'joint-propose-from-board', 'board-attach-chat',
  'board-export', 'board-export-json-canvas', 'board-consent', 'board-agent-ask-policy', 'board-review-request', 'board-review-results', 'board-close'];

function desk() {
  const document = { activeElement: null, createElement: tag => node(tag) };
  const node = (tag, testid) => ({
    tag, kids: [], hidden: false, attributes: {}, dataset: testid ? { testid } : {}, on: {},
    append(...more) { this.kids.push(...more); }, contains(other) { return this === other || this.kids.some(kid => kid.contains?.(other)); },
    setAttribute(name, value) { this.attributes[name] = value; }, addEventListener(type, act) { this.on[type] = act; }, focus() { document.activeElement = this; },
  });
  return { document, items: names => names.map(name => node('button', name)) };
}
const names = nodes => nodes.map(node => node.dataset.testid || node.attributes['data-testid'] || 'rest');
const open = (names_, more = {}) => { const { document, items } = desk(), all = items(names_); return { document, all, menu: foldBoardMenu(document, all, more) }; };

test('three things lie open, the rest keeps its order one press further in', () => {
  let turns = 0; const { document, all, menu } = open(ALL, { title: '창고 이전', onFold: () => { turns += 1; } }), [, , , more, rest] = menu.nodes;
  assert.deepEqual(names(menu.nodes), ['board-save', 'board-thread-open', 'board-close', 'board-menu-more', 'rest']);
  assert.deepEqual(names(rest.kids), ALL.filter(name => !['board-save', 'board-thread-open', 'board-close'].includes(name)));
  assert.equal(new Set([...menu.nodes.slice(0, 3), ...rest.kids]).size, all.length, 'every item is still there, once, and the same one');
  assert.deepEqual([rest.hidden, more.attributes['aria-expanded'], names(menu.reach()).length], [true, 'false', 4]);
  more.on.click({ stopPropagation() {} });
  assert.deepEqual([rest.hidden, more.attributes['aria-expanded'], document.activeElement === rest.kids[0]], [false, 'true', true]);
  assert.deepEqual(names(menu.reach()), ['board-save', 'board-thread-open', 'board-close', 'board-menu-more', ...names(rest.kids)]);
  more.on.click({ stopPropagation() {} });
  assert.deepEqual([rest.hidden, document.activeElement === more, turns], [true, true, 2], 'the menu hears that it is longer or shorter');
  assert.deepEqual([more.attributes['aria-label'], more.attributes.role, rest.attributes.role], ['창고 이전 보드 작업 더 보기', 'menuitem', 'group']);
});

test('longer or shorter, the menu stays under the hand that pressed it', () => {
  const menu = { style: {}, height: 494, getBoundingClientRect() { return { height: this.height }; } }, grow = (top, innerHeight) => { growInPlace(menu, top, { innerHeight }); return menu.style.top; };
  assert.equal(grow(120, 900), '120px', 'with room below it only opens downwards');
  assert.equal(grow(580, 900), '398px', 'and goes up no further than the window is short');
  assert.equal(grow(300, 480), '8px', 'its first line is always in the window');
  menu.height = 132;
  assert.equal(grow(580, 900), '580px', 'shorter again, it is back where it was');
});

test('a little room stands where another kind of work begins', () => {
  const { menu } = open(ALL), rest = menu.nodes.at(-1);
  assert.deepEqual(names(rest.kids.filter(item => item.dataset.apart === '')), ['board-project-folder', 'joint-propose-from-board', 'board-export', 'board-consent']);
});

test('a Board without a conversation of its own is taken to one instead', () => {
  const { menu } = open(ALL.filter(name => name !== 'board-thread-open'));
  assert.deepEqual(names(menu.nodes.slice(0, 3)), ['board-save', 'board-attach-chat', 'board-close']);
});

test('the arrow keys open and close the rest where the keyboard is', () => {
  const { document, menu } = open(ALL), [save, , , more, rest] = menu.nodes, press = key => menu.key({ key });
  save.focus();
  assert.deepEqual([press('ArrowRight'), rest.hidden], [false, true], 'not from another line');
  more.focus();
  assert.deepEqual([press('ArrowLeft'), press('ArrowRight'), rest.hidden, document.activeElement === rest.kids[0]], [false, true, false, true]);
  assert.equal(press('ArrowRight'), false);
  rest.kids[3].focus();
  assert.deepEqual([press('ArrowLeft'), rest.hidden, document.activeElement === more], [true, true, true]);
});

test('a short menu stays as it is, and so does the menu of a shared Board or without the look', () => {
  assert.equal(open(['board-save', 'board-save-as', 'board-attach-chat', 'joint-propose-from-board', 'board-close']).menu, null);
  assert.match(surface, /const fold = typeof BoardMenuFold !== 'undefined' && !projection\.jointAccess && pictureLookOn\(\) \? BoardMenuFold\?\.foldBoardMenu\(document, items,/);
  assert.match(surface, /\}, \.\.\.\(fold\?\.nodes \|\| items\)\);/);
  assert.match(surface, /onFold: \(\) => BoardMenuFold\.growInPlace\(menu, pos\.top, window\) \}\) : null;/);
});
