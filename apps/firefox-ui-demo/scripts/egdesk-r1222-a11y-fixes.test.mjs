import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function closeCanvasCard(');
const close = source.slice(start, source.indexOf('\n  }', start) + 4);

function desk({ last = false, keyboard = true, owner = 'memo', inside = false, redirect = false, grip = null } = {}) {
  const changes = [];
  const target = id => ({ id, isConnected: true, focus(options) {
    changes.push([id, options.preventScroll]); document.activeElement = this;
  } });
  const viewport = target('viewport');
  const header = target('browser-header');
  const neighbor = { id: 'browser', isConnected: true, querySelector: () => header };
  const button = { isConnected: true, matches: s => s === ':focus-visible' && keyboard,
    closest: s => !inside && s.includes('quickbar') ? { dataset: { cardId: owner } } : null };
  const card = { id: 'memo', isConnected: true, contains: e => inside && button === e,
    remove() {
      this.isConnected = false;
      if (inside) document.activeElement = document.body;
      if (redirect) document.activeElement = target('unrelated');
    } };
  const document = { body: {}, activeElement: button,
    getElementById: id => id === 'egd-canvas-viewport' ? viewport : null,
    querySelector: () => grip && Object.assign(target('grip'), { tabIndex: 0, getClientRects: () => grip }),
    querySelectorAll: () => last ? [card] : [card, neighbor] };
  const context = { document, state: {}, isCardFullscreen: () => false, unregisterSourceRefCard() {},
    syncOntologyPresentationState() {}, markAgendaDirty() {} };
  vm.runInNewContext(close, context);
  assert.equal(context.closeCanvasCard(card), true);
  assert.equal(card.isConnected, false);
  return changes;
}

test('Enter on the owned quickbar restores focus without scrolling before its overlay disappears', () => {
  assert.deepEqual(desk(), [['browser-header', true]]);
});
test('Enter on the last quickbar returns focus to the viewport', () => {
  assert.deepEqual(desk({ last: true }), [['viewport', true]]);
});
test('pointer, another owner and independently moved focus are not captured', () => {
  assert.deepEqual(desk({ keyboard: false }), []);
  assert.deepEqual(desk({ owner: 'other' }), []);
  assert.deepEqual(desk({ redirect: true }), []);
});
test('closing from inside still focuses the adjacent card', () => {
  assert.deepEqual(desk({ inside: true }), [['browser-header', true]]);
});
test('a display-none grip is not focusable, a rendered grip stays first choice', () => {
  assert.deepEqual(desk({ grip: [] }), [['browser-header', true]]);
  assert.deepEqual(desk({ grip: [{}] }), [['grip', true]]);
});
