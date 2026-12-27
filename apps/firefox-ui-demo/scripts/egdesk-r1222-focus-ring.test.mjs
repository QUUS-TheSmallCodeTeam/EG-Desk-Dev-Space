// The focus view and the lines around its cards: no line around one card's head after a click, and the chosen one of two is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeSelectionRingState } from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';

const read = path => fs.readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const start = surface.indexOf('  function exitCardFullscreen('), code = surface.slice(start, surface.indexOf('\n  function ', start + 10));

function leave(event, { later = false } = {}) {
  const asked = [], body = {}, html = { classList: { remove() {}, add() {} }, dataset: {} };
  const card = { id: 'web', isConnected: true, classList: { remove() {}, contains: () => false }, querySelectorAll: () => [] };
  const button = { isConnected: true, focus: options => { asked.push(options); document.activeElement = button; } };
  const document = { body, documentElement: html, activeElement: body, getElementById: () => card, querySelector: () => null };
  const state = { surface: {}, cardFullscreen: { cardId: 'web', mode: 'focus', previousActiveElement: button } };
  const window = { event };
  let wait = later;
  const exit = new Function('state', 'document', 'window', 'deskRevealInterceptExit', 'restoreHudAfterCardFullscreen', 'setActiveEntity', 'syncViewportAgendaRail', 'syncAllBrowserCardWheelLocks',
    `${code}\nreturn exitCardFullscreen;`)(state, document, window, () => wait, () => {}, () => {}, () => {}, () => {});
  exit(null, { preserveCamera: true });
  if (later) { assert.equal(asked.length, 0); wait = false; window.event = undefined; exit(null, { preserveCamera: true }); }
  assert.equal(asked.length, 1);
  return asked[0];
}

test('leaving the focus view with the mouse gives the focus back without the keyboard ring', () => {
  assert.equal(leave({ type: 'click', detail: 1 }).focusVisible, false);
  assert.equal(leave({ type: 'click', detail: 1 }, { later: true }).focusVisible, false, 'also when the way out is animated');
});

test('leaving with the keys leaves the ring to Firefox', () => {
  for (const event of [{ type: 'keydown', detail: 0 }, { type: 'click', detail: 0 }, undefined]) assert.equal('focusVisible' in leave(event), false);
});

test('one card that fills the screen has no line; side by side the chosen one of the two has it', () => {
  const card = (id, ...names) => ({ id, isConnected: true, dataset: {}, parentElement: { id: 'egd-canvas-layer' }, classList: { contains: name => ['egd-canvas-card', ...names].includes(name) } });
  const web = card('web', 'egd-card-fullscreen', 'egd-entity-active'), memo = card('memo', 'egd-card-focus-split-secondary');
  const ring = (it, sideBySide) => computeSelectionRingState(it, { activeEntityId: 'web', fullscreenCardId: 'web', sideBySide });
  assert.equal(ring(web, false), null);
  assert.equal(ring(web, true), 'active');
  assert.equal(ring(memo, true), null);
});
