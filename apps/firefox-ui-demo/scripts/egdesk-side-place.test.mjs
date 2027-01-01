// The side panel while nothing stands in it: a place as large as the card that is carried or pointed at, and the sheets one press puts there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSidePlace, seatSize } from '../overlay/resources/EGDeskSidePlace.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (start, end) => { const i = surface.indexOf(start), j = surface.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return surface.slice(i, j); };

// Only what the place touches of a page.
class Node {
  constructor(tag, className = '', ...kids) { Object.assign(this, { tag, className, kids: [], said: {}, dataset: {}, style: {}, on: {}, hidden: false, text: '', box: null }); this.append(...kids); }
  own(kids) { return kids.map(kid => (typeof kid === 'string' ? Object.assign(new Node('text'), { text: kid }) : kid)).map(kid => { kid.leave?.(); kid.parentNode = this; return kid; }); }
  leave() { const at = this.parentNode?.kids.indexOf(this) ?? -1; if (at >= 0) this.parentNode.kids.splice(at, 1); }
  append(...kids) { this.kids.push(...this.own(kids)); }
  prepend(...kids) { this.kids.unshift(...this.own(kids)); }
  replaceChildren(...kids) { this.text = ''; this.kids = this.own(kids); }
  replaceWith(other) { const { parentNode } = this; parentNode.kids[parentNode.kids.indexOf(this)] = Object.assign(other, { parentNode }); }
  get textContent() { return this.text + this.kids.map(kid => kid.textContent).join(''); }
  set textContent(words) { this.kids = []; this.text = words; }
  get firstElementChild() { return this.kids.find(kid => kid.tag !== 'text') || null; }
  is(selector) { return selector === 'span:not([class])' ? this.tag === 'span' && !this.className : this.className.split(' ').includes(selector.slice(1)); }
  querySelectorAll(selector) { return this.kids.flatMap(kid => [...(kid.is(selector) ? [kid] : []), ...kid.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.is(selector) ? this : this.parentNode?.closest(selector) || null; }
  contains(other) { return !!other && (other === this || this.contains(other.parentNode)); }
  setAttribute(name, value) { this.said[name] = value; }
  removeAttribute(name) { delete this.said[name]; }
  toggleAttribute(name, on) { if (on) this.said[name] = ''; else delete this.said[name]; }
  addEventListener(type, act) { this.on[type] = act; }
  getBoundingClientRect() { this.measured = (this.measured || 0) + 1; return this.box; }
}
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const KINDS = [['chat', '대화 옆에 두기'], ['memo', '메모 옆에 두기'], ['ontology', '기억 지도 옆에 두기'], ['brief', 'Agent 브리프 보기']];
const SIZES = { m1: { width: 300, height: 200 }, tall: { width: 400, height: 1200 }, chat: { width: 420, height: 600 }, memo: { width: 240, height: 160 }, ontology: { width: 1760, height: 900 }, brief: { width: 560, height: 560 } };

function desk({ cards = { memo: { id: 'm1' } }, look = true } = {}) {
  const buttons = KINDS.map(([kind, words]) => Object.assign(new Node('button', 'egd-side-dock-quick-btn', new Node('svg', 'egd-ui-icon'), Object.assign(new Node('span'), { text: words })), { dataset: { quickAction: kind, testid: `side-dock-quick-${kind}` } }));
  const box = new Node('div', 'egd-side-dock-empty', new Node('div', 'egd-side-dock-empty-title'), new Node('p', 'egd-side-dock-empty-desc'), new Node('div', 'egd-side-dock-quick-grid', ...buttons)), panel = Object.assign(new Node('aside', '', box), { box: rect(1020, 52, 420, 848) });
  const world = { look, drawn: [] }, byId = { 'egd-side-dock': panel, 'egd-side-dock-empty': box };
  const document = { getElementById: id => byId[id] || null, createElement: tag => new Node(tag) };
  const minis = { sheetOf(card, { type, width, height, size }) { world.drawn.push([card?.id || type, size]); return Object.assign(new Node('svg', 'egd-board-mini'), { of: card?.id || null, size, width, height }); } };
  const place = createSidePlace({ document, minis: () => minis, on: () => world.look, cardOf: kind => cards[kind] || null, sizeOf: (card, kind) => SIZES[card?.id || kind] });
  const open = () => { place.dress(); const seat = box.querySelector('.egd-side-place-seat'); seat.parentNode.box = rect(1038, 120, 384, 600); seat.box = rect(1080, 300, 300, 200); return seat; };
  const to = (type, target, more = {}) => box.on[type]({ type, target, buttons: 0, ...more });
  return { world, box, panel, buttons, place, open, to };
}
const said = seat => ({ size: [seat.style.width, seat.style.height], sheet: seat.kids[0]?.of ?? null, sheets: seat.kids.length, near: 'data-near' in seat.parentNode.parentNode.said });
const EMPTY = { size: ['', ''], sheet: null, sheets: 0, near: false };

test('the place is as large as the card, and no larger than there is room', () => {
  assert.deepEqual(seatSize({ width: 300, height: 200 }, { width: 384, height: 600 }), { width: 300, height: 200 });
  assert.deepEqual(seatSize({ width: 1760, height: 880 }, { width: 384, height: 600 }), { width: 384, height: 192 }, 'a wide one keeps its shape');
  assert.deepEqual(seatSize({ width: 400, height: 1200 }, { width: 384, height: 600 }), { width: 200, height: 600 });
  assert.deepEqual([seatSize({ width: 0, height: 10 }, { width: 1, height: 1 }), seatSize(undefined, { width: 1, height: 1 }), seatSize({ width: 1, height: 1 }, { width: 0, height: 0 })], [null, null, null]);
});

test('the four things to press are the sheets they put there, with the names and the order they had', () => {
  const { box, buttons, open, place, world } = desk(), names = buttons.map(button => button.textContent);
  open();
  assert.deepEqual(buttons.map(button => button.textContent), KINDS.map(([, words]) => words), 'a screen reader hears what it heard');
  assert.deepEqual(names, KINDS.map(([, words]) => words));
  assert.deepEqual(buttons.map(button => button.querySelector('span:not([class])').kids.map(part => [part.className, part.textContent])),
    [[['', '대화'], ['egd-ask-said', ' 옆에 두기']], [['', '메모'], ['egd-ask-said', ' 옆에 두기']], [['', '기억 지도'], ['egd-ask-said', ' 옆에 두기']], [['', 'Agent 브리프'], ['egd-ask-said', ' 보기']]], 'the screen has only the name');
  assert.deepEqual(buttons.map(button => [button.kids[0].of, button.kids[0].size]), [[null, 'pick'], ['m1', 'pick'], [null, 'pick'], [null, 'pick']]);
  assert.deepEqual(buttons.map(button => button.dataset.egdLeads ?? null), [null, 'card:m1', null, null], 'a sheet that lies on the Desk leads there; one that does not leads nowhere');
  assert.deepEqual([box.kids.map(kid => kid.className), box.kids[0].said['aria-hidden']], [['egd-side-place', 'egd-side-dock-empty-title', 'egd-side-dock-empty-desc', 'egd-side-dock-quick-grid'], 'true']);
  open();
  assert.deepEqual([box.querySelectorAll('.egd-side-place').length, buttons.every(button => button.querySelectorAll('.egd-board-mini').length === 1)], [1, true], 'opened again it is the same panel');
  world.look = false; place.dress();
  assert.equal('place' in box.dataset, false, 'without the look it is the panel in words');
});

test('pointed at, or reached by the keyboard, a sheet stands in the place in its own size', () => {
  const { box, buttons: [chat, memo, map], open, to } = desk(), seat = open();
  to('pointerover', memo.kids[1], { relatedTarget: null });
  assert.deepEqual(said(seat), { size: ['300px', '200px'], sheet: 'm1', sheets: 1, near: false });
  to('pointerout', memo, { relatedTarget: chat }); to('pointerover', chat, { relatedTarget: memo });
  assert.deepEqual([said(seat), seat.kids[0].size], [{ size: ['384px', '549px'], sheet: null, sheets: 1, near: false }, 'seat'], 'one that is not on the Desk yet is blank, in the size of a new one');
  to('pointerout', chat, { relatedTarget: box });
  assert.deepEqual(said(seat), EMPTY);
  to('focusin', map, { relatedTarget: memo });
  assert.deepEqual(seat.style, { width: '384px', height: '196px' });
  to('focusout', map, { relatedTarget: null });
  assert.deepEqual(said(seat), EMPTY);
  to('pointerover', memo, { relatedTarget: chat, buttons: 1 });
  assert.deepEqual(said(seat), EMPTY, 'a hand that carries something is not pointing');
});

test('a card that is carried has its place there, and the hand anywhere over the panel puts it in', () => {
  const { panel, open, place, world } = desk(), seat = open(), card = { id: 'm1' };
  assert.equal(place.hold(card, { x: 600, y: 400 }), null);
  assert.deepEqual(said(seat), { size: ['300px', '200px'], sheet: 'm1', sheets: 1, near: false }, 'its place shows as soon as it is carried');
  const drawn = world.drawn.length;
  assert.equal(place.hold(card, { x: 1025, y: 890 }), seat.box, 'far from the place, still over the panel');
  assert.equal(said(seat).near, true);
  for (let x = 1030; x < 1400; x += 10) place.hold(card, { x, y: 500 });
  assert.deepEqual([panel.measured, seat.measured, world.drawn.length], [1, 1, drawn], 'nothing is measured or drawn again on the way');
  assert.equal(place.hold(card, { x: 900, y: 400 }), null);
  assert.equal(said(seat).near, false);
  place.rest();
  assert.deepEqual(said(seat), EMPTY);
  place.hold({ id: 'tall' }, { x: 600, y: 400 });
  assert.deepEqual([seat.style.width, seat.style.height, panel.measured], ['200px', '600px', 2], 'another card, another size; the panel is measured anew for each');
});

test('it is there only while the panel is open and empty, and only with the look', () => {
  const { box, panel, open, place, world } = desk(), at = { x: 1200, y: 400 }, card = { id: 'm1' };
  assert.equal(place.hold(card, at), null, 'not before the panel was opened');
  open(); assert.ok(place.hold(card, at)); place.rest();
  box.hidden = true; assert.equal(place.hold(card, at), null); box.hidden = false;
  panel.hidden = true; assert.equal(place.hold(card, at), null); panel.hidden = false;
  world.look = false; assert.equal(place.hold(card, at), null);
});

test('the window asks the place while a card is carried, and a press takes the card its sheet shows', () => {
  const wiring = between('  function sidePlace() {', '  // What the chosen row of the search leads to'), actions = between("      quickActions: [\n        {\n          id: 'chat',", '      onCardTravel: card => cardTravel([card]),');
  assert.match(wiring, /cardOf: kind => \(kind === 'chat' \? document\.getElementById\(state\.codex\?\.chatCardEntityId \|\| ''\) : kind === 'brief' \? null : document\.querySelector\(`#egd-canvas-layer \.egd-\$\{kind\}-card`\)\)/);
  for (const same of ['document.getElementById(state.codex.chatCardEntityId)', "document.querySelector('#egd-canvas-layer .egd-memo-card')", "document.querySelector('#egd-canvas-layer .egd-ontology-card')"]) assert.ok(actions.includes(same), same);
  const drag = between('    const evaluateDragSnap = ', '    const EDGE_PAN_BLOCK_SELECTOR'), end = between('    const endCardDrag = ', '    const onKeyEvent = ');
  assert.match(drag, /inPlace = !free && forSideDock \? place\?\.hold\(activeDrag\.card, \{ x: clientX, y: clientY \}\) : place\?\.rest\(\)/, 'a card that cannot stand in the panel, or is laid down freely, has no place there');
  for (const over of [drag.slice(0, drag.indexOf('return null;')), between('    const onKeyEvent = ', '        const activeCancelFn = '), between('    const cancelActiveDrag = ', '    const willInterceptDrop = ')]) assert.ok(over.includes('sidePlace()?.rest();'), 'given up, with Esc too, the place is empty again');
  assert.ok(end.indexOf('sidePlace()?.rest()') > 0 && end.includes('travelFrom(drag.card, from, 18 / from.width)'), 'it opens from the place it was let go on');
  assert.ok(end.includes('if (snapZone.inPlace && drag.edgePanned && drag.startPan) state.setCanvasPanTarget?.({ ...drag.startPan });'), 'the Desk lies where it lay, though the hand passed its edge');
  const layers = [], now = { carried: false };
  new Function('escapeLayers', 'sideDockInstance', 'state', 'syncSideDockTriggers', `let sideDockEmptyEscapeId = null; ${between('  function syncSideDockEmptyEscapeLayer(open) {', '\n  }\n')}\n  }\n return syncSideDockEmptyEscapeLayer;`)(
    { push: layer => (layers.push(layer), layer.id), remove() {} }, { isEmptyOpen: () => true }, { dragSnap: { isDragging: () => now.carried } }, () => {})(true);
  assert.deepEqual([layers[0].isOpen(), (now.carried = true, layers[0].isOpen())], [true, false], 'one Esc lets go of the carried card, and the panel stays');
});
