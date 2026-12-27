// Highlights inside a card: which words a stroke marks, and following them when the page gets another size. No Firefox needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../overlay/resources/EGDeskCardHighlight.sys.mjs';

const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });

const word = (text, top, height, left = 0) => [...text].map((c, i) => ({ c, r: rect(left + i * 10, top, 10, height) }));
const marked = (chars, top, bottom) => H.strokeChars(chars, { left: 0, right: 500, top, bottom }).map(c => c.c).join('');

test('a stroke marks the words it covers, and a thin one the words it runs through', () => {
  const lines = [...word('first', 0, 20), ...word('second', 20, 20)];
  for (const at of [3, 10, 17]) assert.equal(marked(lines, at - 1, at + 1), 'first', `thin at ${at}`);
  assert.equal(marked(lines, 0, 20), 'first');
  assert.equal(marked(lines, 0, 40), 'firstsecond');
  assert.equal(marked(lines, 60, 62), '');
});

test('a thin stroke between two lines whose boxes touch or overlap marks one of them', () => {
  assert.equal(marked([...word('first', 0, 24), ...word('second', 20, 24)], 21.5, 22), 'first');
  assert.equal(marked([...word('first', 0, 24), ...word('second', 20, 24)], 22.4, 23), 'second');
  assert.equal(marked([...word('first', 0, 20), ...word('second', 20, 20)], 19.5, 20.5), 'first');
});

test('a stroke over one line does not reach into a taller line it only touches', () => {
  assert.equal(marked([...word('note', 0, 12), ...word('TITLE', 12, 40)], 0, 28), 'note');
});

test('small and large characters of one amount are marked together', () => {
  assert.equal(marked([...word('1', 0, 10), ...word('200', 0, 40, 10)], 2, 9), '1200');
});

class Observer { observe() {} disconnect() {} }
function page() {
  const listeners = {};
  const win = { MutationObserver: Observer, ResizeObserver: Observer, addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: (type, fn) => { if (listeners[type] === fn) delete listeners[type]; },
    setTimeout, clearTimeout, requestAnimationFrame: fn => { fn(); return 0; }, cancelAnimationFrame() {}, getComputedStyle: () => ({ overflowX: 'visible', overflowY: 'visible', visibility: 'visible' }) };
  const body = { tagName: 'BODY', isConnected: true, parentElement: null, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => rect(0, 0, 800, 600) };
  body.ownerDocument = { defaultView: win, body, documentElement: {} };
  body.children = [{ tagName: 'IMG', parentElement: body, children: [], isConnected: true, getBoundingClientRect: () => rect(0, 100, 100, 100) }];
  return { body, listeners };
}

test('a page that got another size tells its boxes again even when none of them moved', () => {
  const { body, listeners } = page(), told = [];
  const follower = H.createAnchorFollower(body, { page: () => 'u', report: list => told.push(list) });
  const at = follower.follow([{ id: 'x', anchor: { page: H.textHash('u'), path: [0], tag: 'IMG', part: [0, 0, 1, 1] } }]);
  listeners.scroll();
  assert.equal(told.length, 0, 'nothing moved and nothing changed size');
  listeners.resize();
  assert.deepEqual(told, [at]);
  follower.stop();
  assert.equal(listeners.resize, undefined);
});

test('a thin stroke through marked words chooses their highlight; one over other words does not', () => {
  const shape = { hidden: false, _cardAnchor: { at: 40, length: 10 }, getBoundingClientRect: () => rect(100, 100, 100, 20) };
  const card = { querySelectorAll: () => [shape] }, document = { defaultView: {}, querySelectorAll: () => [] };
  const h = H.createCardHighlights({ document, askPage: () => null });
  const line = (left, right, top = 109) => ({ left, right, top, bottom: top + 2 });
  assert.equal(h.repeats(line(102, 196), card, { at: 41, length: 9 }), shape);
  assert.equal(h.repeats(line(102, 130), card, { at: 41, length: 3 }), null);
  assert.equal(h.repeats(line(102, 196, 130), card, { at: 80, length: 9 }), null);
});

// One paragraph of 10x20 characters, wrapped at its width.
function paragraph(text, width) {
  const { body, listeners } = page(), doc = body.ownerDocument, view = { width };
  const at = i => { const per = view.width / 10; return rect(i % per * 10, 100 + Math.floor(i / per) * 20, 10, 20); };
  const node = { data: text, length: text.length, parentElement: body, isConnected: true };
  body.ownerDocument = doc; body.contains = n => n === node || n === body;
  doc.elementsFromPoint = () => [body];
  doc.createTreeWalker = () => { let left = [node]; return { nextNode: () => left.shift() || null }; };
  doc.createRange = () => { let a = 0, b = 0; return { setStart: (_, i) => { a = i; }, setEnd: (_, i) => { b = i; }, selectNodeContents() { a = 0; b = text.length; },
    getBoundingClientRect: () => at(a), getClientRects: () => H.linesOf(Array.from({ length: b - a }, (_, i) => at(a + i))).map(r => rect(r.left, r.top, r.right - r.left, r.bottom - r.top)) }; };
  return { body, listeners, view };
}

test('words marked on one line and wrapped since are marked line by line, without the words around them', () => {
  const { body, listeners, view } = paragraph('aaaaaaMARKEDbbbbbbbbbbbb', 240), told = [];
  const anchor = H.cleanAnchor(JSON.parse(JSON.stringify(H.captureAnchor(body, { left: 58, top: 98, right: 122, bottom: 122 }, { page: 'u' }))));
  assert.deepEqual([anchor.at, anchor.length, anchor.line], [6, 6, true]);
  const follower = H.createAnchorFollower(body, { page: () => 'u', report: list => told.push(list[0].box) });
  assert.deepEqual(follower.follow([{ id: 'x', anchor }])[0].box, { left: 58, top: 98, right: 122, bottom: 122 });
  view.width = 80; listeners.resize();
  assert.deepEqual(told.at(-1), { left: 0, top: 98, right: 80, bottom: 142,
    lines: [{ left: 58, top: 98, right: 80, bottom: 122 }, { left: 0, top: 118, right: 42, bottom: 142 }] });
  view.width = 240; listeners.resize();
  assert.equal(told.at(-1).lines, undefined, 'one plain box again when it fits on one line');
  const older = { ...anchor }; delete older.line;
  view.width = 80;
  assert.equal(follower.follow([{ id: 'x', anchor: older }])[0].box.lines, undefined, 'a record from before is drawn as before');
  follower.stop();
});

test('the card paints each line of a wrapped mark where the page says it is', async () => {
  const browser = { getBoundingClientRect: () => rect(0, 0, 800, 600), addEventListener() {} }, shapes = [];
  const card = { isConnected: true, offsetWidth: 800, clientLeft: 0, clientTop: 0, classList: { contains: c => c === 'egd-browser-card' }, dataset: {}, _xulBrowser: browser,
    getBoundingClientRect: () => rect(0, 0, 800, 600), querySelectorAll: () => shapes, querySelector: () => null, appendChild: s => shapes.push(s) };
  const box = { left: 0, top: .1, right: .5, bottom: .2 };
  let answer = [{ id: 'm', box: { ...box, lines: [{ left: .25, top: .1, right: .5, bottom: .15 }, { left: 0, top: .15, right: .125, bottom: .2 }] } }];
  const h = H.createCardHighlights({ document: { defaultView: { MutationObserver: Observer }, querySelectorAll: () => [] }, askPage: async () => answer });
  const shape = { id: 'm', style: {}, dataset: {}, addEventListener() {} };
  await h.attach(card, shape, { page: 1, at: 0, length: 3, before: 0, hash: 1, leadHash: 1, pad: [0, 0, 0, 0] });
  const fill = 'linear-gradient(var(--egd-mark-highlight), var(--egd-mark-highlight))';
  assert.equal(shape.style.background, `${fill} 200px 0px / 200px 30px no-repeat, ${fill} 0px 30px / 100px 30px no-repeat`);
  answer = [{ id: 'm', box }]; await h.refresh(card);
  assert.equal(shape.style.background, '', 'back to the plain fill');
});
