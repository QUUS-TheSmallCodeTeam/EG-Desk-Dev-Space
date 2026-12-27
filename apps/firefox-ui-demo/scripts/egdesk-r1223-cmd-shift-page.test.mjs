// Cmd+Shift on a web page presses its link (a new card in front). Everywhere else, and with Shift alone, it still moves the Desk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to, start = 0) => { const i = source.indexOf(from, start); assert.ok(i > 0, from); const j = source.indexOf(to, i); assert.ok(j > i, to); return source.slice(i, j + to.length); };
// The release of Shift with what follows it, up to the blur; and what a card does with a press.
const keys = between("    window.addEventListener('keyup', (ev) => {\n      if (ev.key !== 'Shift') return;", "    window.addEventListener('blur', () => {").replace(/ {4}window\.addEventListener\('blur', \(\) => \{$/, '');
const shell = source.indexOf('    const onRootMouseDown = (ev) => {');
const card = between('    const startPanIfNeeded = (ev) => {', "    root.addEventListener('mousedown', onRootMouseDown, true);", source.lastIndexOf('    const startPanIfNeeded', shell));

function desk() {
  const did = [], on = {};
  const state = { panModifier: false, startCanvasPanDrag: () => did.push('the Desk moves') };
  const env = { state, pan: null, syncPanModeCursor: () => {}, document: { documentElement: { dataset: {} } }, focusCanvasCard: () => did.push('the page is pressed'),
    window: { addEventListener: (type, handler) => { (on[type] ||= []).push(handler); } }, root: { id: 'card', addEventListener: (type, handler) => { on.card = handler; } } };
  new Function(...Object.keys(env), `${keys}\n${card}`)(...Object.values(env));
  const places = { page: ['.egd-browser-card .egd-card-body'], header: ['.egd-card-header'], memo: ['.egd-card-body'], desk: [] };
  // As the Desk does on keydown: Shift held means the Desk is moved.
  const hold = () => { state.panModifier = true; };
  const release = () => on.keyup.forEach(handler => handler({ key: 'Shift' }));
  const press = (place, held = {}) => {
    did.length = 0;
    const ev = { button: 0, metaKey: false, shiftKey: true, ...held, preventDefault() {}, stopPropagation() {}, target: { closest: list => (places[place].some(it => list.split(', ').includes(it)) ? {} : null) } };
    (on.pointerdown || []).forEach(handler => handler(ev));
    if (place === 'desk') { if (state.panModifier) state.startCanvasPanDrag(ev); } else on.card(ev);
    return did.join();
  };
  return { state, hold, release, press };
}
const both = { metaKey: true };

test('Cmd+Shift on a page presses the page instead of moving the Desk', () => {
  const it = desk();
  it.hold();
  assert.equal(it.press('page', both), 'the page is pressed');
  assert.equal(it.press('page', both), 'the page is pressed', 'and again with the keys still down');
});

test('Shift alone on a page, and Cmd+Shift on the head of a card, another card or the bare Desk, move the Desk as before', () => {
  for (const [place, held] of [['page', {}], ['header', both], ['memo', both], ['desk', both]]) {
    const it = desk();
    it.hold();
    assert.equal(it.press(place, held), 'the Desk moves', place);
  }
});

test('with the keys still down, a press elsewhere moves the Desk again; once they are up nothing is left over', () => {
  const it = desk();
  it.hold();
  assert.equal(it.press('page', both), 'the page is pressed');
  assert.equal(it.press('desk', both), 'the Desk moves');
  it.press('page', both);
  it.release();
  assert.equal(it.press('memo', { shiftKey: false }), 'the page is pressed', 'a plain press takes the card');
  assert.equal(it.state.panModifier, false);
});
