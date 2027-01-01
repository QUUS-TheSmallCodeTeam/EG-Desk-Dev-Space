// While one writes in a memo, the card under it shows through where the hand rests on it. Nothing is moved, and the memo is whole again as the hand leaves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSeeThrough, overlapOf, watchSeeThrough, SEE_THROUGH_ATTRIBUTE, SEE_THROUGH_GONE_MS, SEE_THROUGH_REST_MS } from '../overlay/resources/EGDeskSeeThrough.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });

function desk({ zoom = 1 } = {}) {
  const card = (left, top, width, height) => {
    const attributes = new Map(), styles = new Map();
    return { isConnected: true, offsetWidth: width / zoom, attributes, styles, at: box(left, top, width, height), getBoundingClientRect() { return this.at; },
      setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
      style: { setProperty: (name, value) => styles.set(name, value), removeProperty: name => styles.delete(name) } };
  };
  const timers = new Map(); let id = 0, caret = null;
  const seeThrough = createSeeThrough({ caret: () => caret, setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimer: key => timers.delete(key) });
  const pass = ms => { for (const [key, timer] of [...timers]) if (timer.ms <= ms) { timers.delete(key); timer.fn(); } };
  const memo = card(400, 200, 360, 220), page = card(700, 240, 560, 460), other = card(100, 600, 200, 100);
  return { ...seeThrough, memo, page, other, timers, pass, setCaret: at => { caret = at; }, state: () => memo.attributes.get(SEE_THROUGH_ATTRIBUTE) || '' };
}

test('the part of the memo that lies on the card under the hand is measured in the memo itself', () => {
  assert.deepEqual(overlapOf(box(400, 200, 360, 220), box(700, 240, 560, 460)), { left: 700, top: 240, right: 760, bottom: 420, x: 300, y: 40, width: 60, height: 180 });
  assert.deepEqual(overlapOf(box(400, 200, 360, 220), box(700, 240, 560, 460), 0.5), { left: 700, top: 240, right: 760, bottom: 420, x: 600, y: 80, width: 120, height: 360 });
  assert.equal(overlapOf(box(0, 0, 100, 100), box(99, 0, 100, 100)), null); assert.equal(overlapOf(box(0, 0, 100, 100), null), null);
});

test('it opens for a hand that rests, not for one that passes over', () => {
  const d = desk(); d.writing(d.memo);
  d.hand(d.page, 1000, 500); assert.equal(d.state(), '');
  d.hand(null, 1300, 500); d.pass(SEE_THROUGH_REST_MS); assert.equal(d.state(), '', 'only passed over');
  d.hand(d.page, 1000, 500); d.hand(d.page, 1001, 500); d.pass(SEE_THROUGH_REST_MS); assert.equal(d.state(), 'in');
  assert.deepEqual([...d.memo.styles], [['--egdv-see-x', '300px'], ['--egdv-see-y', '40px'], ['--egdv-see-width', '60px'], ['--egdv-see-height', '180px']]);
});

test('it stays while the hand is on what shows there, and the memo is whole again after the hand is gone', () => {
  const d = desk(); d.writing(d.memo); d.hand(d.page, 1000, 500); d.pass(SEE_THROUGH_REST_MS);
  d.hand(d.memo, 730, 300); assert.equal(d.state(), 'in', 'over the part that is seen through');
  d.hand(d.memo, 500, 300); assert.equal(d.state(), 'out', 'over the memo itself');
  d.pass(SEE_THROUGH_GONE_MS); assert.equal(d.state(), ''); assert.equal(d.memo.styles.size, 0, 'nothing is left on the memo');
  d.hand(d.other, 150, 650); d.pass(SEE_THROUGH_REST_MS); assert.equal(d.state(), '', 'a card the memo does not lie on');
});

test('one goes on writing beside it; where the cursor is in that part, the letters come first until the hand moves', () => {
  const d = desk(); d.writing(d.memo); d.hand(d.page, 1000, 500); d.pass(SEE_THROUGH_REST_MS);
  d.setCaret(box(450, 300, 0, 18)); d.typed(); assert.equal(d.state(), 'in');
  d.setCaret(box(740, 300, 0, 18)); d.typed(); assert.equal(d.state(), '');
  d.pass(SEE_THROUGH_REST_MS); assert.equal(d.state(), ''); d.typed(); assert.equal(d.state(), '');
  d.hand(d.page, 1010, 500); d.pass(SEE_THROUGH_REST_MS); assert.equal(d.state(), 'in');
  d.setCaret(null); d.typed(); assert.equal(d.state(), '', 'a cursor that cannot be found may be there');
});

test('a press ends it at once, and so does leaving the words', () => {
  const d = desk(); d.writing(d.memo); d.hand(d.page, 1000, 500); d.pass(SEE_THROUGH_REST_MS); d.stop();
  assert.deepEqual([d.state(), d.memo.styles.size, d.timers.size], ['', 0, 0]);
  d.hand(d.page, 1000, 500); d.pass(SEE_THROUGH_REST_MS); d.hand(null, 0, 0); assert.equal(d.state(), 'out'); d.writing(null); assert.deepEqual([d.state(), d.timers.size], ['', 0]);
  d.hand(d.page, 1000, 500); assert.equal(d.timers.size, 0, 'nothing is being written');
});

test('the hand is followed only while a memo is being written in', () => {
  const heard = new Map(), said = [], window = { addEventListener: (type, fn) => heard.set(type, fn), removeEventListener: type => heard.delete(type) };
  const memo = {}, seeThrough = { writing: node => said.push(['writing', node]), hand: (...at) => said.push(['hand', ...at]), typed: () => said.push(['typed']), stop: () => said.push(['stop']) };
  watchSeeThrough(window, seeThrough, { memoOf: node => (node === 'words' ? memo : null), cardOf: node => node });
  assert.equal(heard.has('pointermove'), false);
  heard.get('focusin')({ target: 'words' }); heard.get('pointermove')({ target: 'page', clientX: 3, clientY: 4 });
  heard.get('pointermove')({ target: 'page', buttons: 1 }); heard.get('pointermove')({ target: 'page', pointerType: 'touch' });
  heard.get('keyup')({}); heard.get('pointerdown')({}); heard.get('focusout')({}); assert.equal(heard.has('pointermove'), false);
  heard.get('focusin')({ target: 'a button' }); assert.equal(heard.has('pointermove'), false);
  assert.deepEqual(said, [['writing', memo], ['hand', 'page', 3, 4], ['typed'], ['stop'], ['writing', null], ['writing', null]]);
});

test('the styles change neither the place nor the size of the memo', () => {
  const from = css.indexOf('@keyframes egdv-see-through'), part = css.slice(from).split(/\n\/\* (?:---- |EGD-DESIGN-)/)[0];
  assert.ok(from > 0); assert.doesNotMatch(part, /(?:^|[\s;{])(?:left|top|width|height|transform|translate|z-index|opacity|pointer-events):/);
  assert.match(part, /mask-composite: subtract, add;/); assert.match(part, /\[data-egd-motion="reduce"\][^{]+\{ animation-name: none; \}/);
});
