// Seen from far away a desk was a sheet of blanks: with every window in view (about 10%) the name of a frame was 3.5px high and that of a card 1px.
// A card still shrinks as a whole. What only names it keeps its size on the screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Labels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('CSS/eg-desk-surface.uc.css'), js = read('JS/eg-desk-surface.uc.js');
const { FRAME_NAME, CARD_NAME, frameNameBox, nameTextWidth, placeCardNames, placeFrameNames } = Labels;
const ZOOMS = [0.05, 0.0962, 0.18, 0.25, 0.4, 0.8];
const LONG = '하늘테크 설치 현장 점검과 사후 관리 계획';
const meets = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the name of a frame keeps one size on the screen, stays inside the width of its frame and never comes down onto a card', () => {
  for (const zoom of ZOOMS) {
    for (const width of [2568, 700, 300]) {
      const box = frameNameBox({ zoom, headRoom: 96, width, height: 1000, text: LONG });
      assert.ok(box.height * zoom >= FRAME_NAME.tightHeight, `${zoom}: ${box.height * zoom}px high`);
      assert.ok(box.x + box.width <= width - FRAME_NAME.inset + 1e-6, `${zoom}: not wider than a frame of ${width}`);
      assert.ok(box.y + box.height <= 96 + 1e-6, `${zoom}: ends over the first card`);
    }
  }
  const at = (zoom, width = 2568) => frameNameBox({ zoom, headRoom: 96, width, text: LONG }).nameOnly;
  assert.deepEqual([0.0962, 0.39, 0.4, 0.8, 1].map(zoom => at(zoom)), [true, true, false, false, false], 'the buttons go while there is no room for them');
  assert.equal(at(0.8, 250), true, 'nor where the frame is too narrow');
});

test('a folded frame is named even when its tile is smaller than the name', () => {
  const box = zoom => frameNameBox({ zoom, folded: true, width: 240, height: 84, text: '지난 분기 정리' });
  assert.equal(box(0.44).nameOnly, false, 'the tile holds its name');
  const cut = (zoom, text) => frameNameBox({ zoom, folded: true, width: 240, height: 84, text }).cut;
  assert.deepEqual([cut(1, LONG), cut(0.5, '지난 분기 정리'), cut(0.5, LONG)], [false, false, true], 'its title is written larger the further off one is, and says when it is longer than the tile');
  assert.ok(box(0.0962).nameOnly && box(0.0962).width * 0.0962 >= nameTextWidth('지난 분기 정리', FRAME_NAME.fontPx));
});

test('of two frame names in one place the one on top stays, and a name keeps off the cards of its neighbour', () => {
  const frame = (frameId, y, more = {}) => ({ frameId, zoom: 0.05, headRoom: 96, width: 2568, height: 1056, x: 0, y, text: LONG, cardIds: [`${frameId}-card`], ...more });
  const under = { id: 'a-card', x: 24, y: 96, width: 1000, height: 960 };
  const fits = (frames, cards = []) => [...placeFrameNames({ frames, cards })].map(([id, { fit }]) => `${id}:${fit}`).sort();
  assert.deepEqual(fits([frame('a', 0), frame('b', 1320)], [under]), ['a:', 'b:'], 'with room between the rows nothing changes');
  assert.deepEqual(fits([frame('a', 0), frame('b', 1230)], [under]), ['a:', 'b:tight'], 'it takes the lower box');
  assert.deepEqual(fits([frame('a', 0), frame('b', 60)]), ['a:none', 'b:'], 'the last one is on top');
  const names = placeFrameNames({ frames: [frame('a', 0), frame('b', 1230)], cards: [under] });
  assert.ok(!meets(names.get('b').box, under));
});

test('close under the cards of another frame a name goes down to its own cards, and at no zoom under the card above', () => {
  const own = { id: 'own', x: 24, y: 1096, width: 1000, height: 560 };
  const place = (zoom, ...cards) => placeFrameNames({ frames: [{ frameId: 'b', zoom, headRoom: 96, width: 2568, height: 700, x: 0, y: 1000, text: '납품 일정', cardIds: ['own'] }], cards: [own, ...cards] }).get('b');
  const above = (gap, more = {}) => ({ id: 'above', x: 24, y: 400, width: 1000, height: 696 - gap, ...more });
  for (const gap of [60, 30, 15]) for (const zoom of [2, 1, 0.8, 0.63, 0.5, 0.4, 0.3, 0.25, 0.18, 0.0962, 0.05]) {
    const { fit, box } = place(zoom, above(gap)), z = Math.min(1, zoom), says = `${gap} apart at ${zoom}: ${fit} ${JSON.stringify(box)}`, under = (above(gap).y + above(gap).height - box.y) * z;
    assert.ok(!meets(box, own), says);
    if (gap * z >= FRAME_NAME.tightHeight) assert.ok(under <= 0.01, says);
    else if (zoom < 0.63) assert.ok(fit === 'over' && under <= FRAME_NAME.tightHeight - gap * z + 0.01, `${says}: on the edge of the card above, by no more than is missing`);
  }
  const rowAt = (zoom, gap) => { const { box, fit } = place(zoom, above(gap)); return [box.nameOnly, fit]; };
  assert.deepEqual([rowAt(1, 60), rowAt(0.8, 60), rowAt(1, 30), rowAt(0.25, 60)], [[false, 'low'], [false, 'low'], [true, 'low'], [true, 'tight']], 'the buttons stay as long as the row fits between the two');
  for (const other of [above(60, { x: 2000, width: 500 }), above(60, { y: 1020, height: 300 }), above(200)]) assert.deepEqual([place(1, other).fit, place(1, other).box.y], ['', 1000 + FRAME_NAME.rowTop], 'a card beside it, on it or further up moves nothing');
});

const card = (id, x, y, more = {}) => ({ id, x, y, width: 93, height: 62, z: 1, text: 90, ...more });

test('a card outside a frame is named above it; where another card stands there, on its own top edge', () => {
  // The two pairs of the real desk: one card right under another, and two side by side.
  const spots = placeCardNames({ cards: [card('top', 0, 100), card('under', 0, 164), card('left', 300, 109), card('right', 395, 100, { text: 80 })] });
  assert.deepEqual([...spots].map(([id, { at, near }]) => `${id}:${at}:${near}`).sort(), ['left:above:false', 'right:above:false', 'top:above:false', 'under:inside:false']);
  assert.equal(spots.get('under').width, 90, 'the whole name');
});

test('a name may be wider than a small card, but not over what lies beside it', () => {
  const alone = placeCardNames({ cards: [card('one', 0, 100, { width: 40 })] }).get('one');
  const beside = placeCardNames({ cards: [card('one', 0, 100, { width: 40 }), card('next', 45, 60, { width: 40, height: 80 })] }).get('one');
  assert.deepEqual([alone.at, alone.width, beside.at, beside.width], ['above', 90, 'above', 40]);
});

test('under another card a small card is named too: on its own top edge, and out beside it as far as nothing lies there', () => {
  // Two new memos (240 x 160) at 10%, the one right under the other.
  const memo = (id, x, y, more) => card(id, x, y, { width: 24, height: 16, text: 51, title: 9, ...more });
  const one = memo('one', 0, 100), two = memo('two', 0, 117, { z: 2 });
  const at = (...cards) => { const { at: place, near, width } = placeCardNames({ cards }).get('two'); return near ? 'waits' : `${place} ${width}`; };
  assert.equal(at(one, two), 'inside 51', 'the whole name');
  assert.equal(at(one, two, memo('far', 60, 117)), 'inside 51', 'what lies further off takes nothing from it');
  for (const z of [1, 3]) assert.equal(at(one, two, memo('next', 40, 110, { z })), 'waits', 'no card beside it is written over, not even one that lies lower');
  assert.equal(at(one, { ...two, width: 30 }, memo('next', 40, 110)), 'inside 26', 'then it keeps to its card, as long as two letters show');
  assert.equal(at(one, { ...two, height: 10 }, memo('below', 0, 128)), 'waits', 'and a card so low that the name hangs out under it writes over none there');
  assert.equal(at({ ...two, width: 12, height: 8 }, memo('next', 13, 117, { width: 12, height: 8, z: 3 })), 'waits', 'half a letter over a card says nothing');
});

test('it is known of a name that it is cut, how much of it keeps to its own card, and which cards lie on that card', () => {
  const one = more => card('one', 0, 100, { width: 40, ...more }), next = card('next', 45, 60, { width: 40, height: 80, z: 3 }), at = (...cards) => { const { cut, rest, front } = placeCardNames({ cards }).get('one'); return [cut, rest, front]; };
  assert.deepEqual(at(one()), [false, 90, null], 'all of it shows');
  assert.deepEqual(at(one(), next), [true, 40, null], 'the card beside it lies on nothing of its card: this one may come to the front');
  assert.deepEqual(at(one(), next, card('lid', 20, 120, { z: 7 }), card('lid2', 30, 130, { z: 9 })), [true, 40, 6], 'and here only as far as under the lowest card that lies on it');
  assert.deepEqual(at(one({ inFrame: true })), [false, 40 - CARD_NAME.inset, null], 'a name that waits reaches out of its card, and only the part on the card is there to press');
  assert.equal(at(card('open', 0, 70), one({ width: 24, height: 24, folded: true }))[1], 0, 'under a tile none of it is');
});

test('a folded card is named on the bare desk or waits for the pointer: no name lies on the picture of its tile', () => {
  // A tile is 96 wide on the canvas: 24px at 25%.
  const tile = more => card('tile', 0, 100, { width: 24, height: 24, text: 65, folded: true, ...more }), at = (...cards) => { const { at: place, near, width } = placeCardNames({ cards }).get('tile'); return [place, near, width]; };
  assert.deepEqual(at(tile()), ['above', false, 65], 'like a card that is open, and wider than its tile');
  assert.deepEqual(at(card('open', 0, 30), tile()), ['inside', true, 65], 'with a card in that place it waits, and then all of it is seen');
  assert.deepEqual(at(tile(), card('open', 26, 70, { z: 0 })), ['above', false, 24], 'it writes over no other card');
  assert.deepEqual(at(card('open', 0, 30), tile({ folded: false })), ['inside', false, 65], 'an open card has its title there');
});

test('of two names in one place the picked card keeps it, then the card on top; the other waits for the pointer', () => {
  const pair = more => placeCardNames({ cards: [card('low', 0, 100, { z: 1, width: 30 }), card('high', 4, 102, { z: 2, width: 30 })].map((it, i) => ({ ...it, ...more[i] })) });
  const shown = spots => [...spots].filter(([, { near }]) => !near).map(([id]) => id);
  assert.equal(shown(pair([{}, {}]))[0], 'high');
  assert.equal(shown(pair([{ picked: true }, {}]))[0], 'low');
  const buried = placeCardNames({ cards: [card('low', 0, 100, { z: 1 }), card('high', 0, 100, { z: 2 })] });
  assert.deepEqual([buried.get('high').near, buried.get('low').near], [false, true]);
});

test('a name on its card covers the whole title it repeats; above the card it is as wide as its letters', () => {
  const file = more => card('file', 0, 164, { width: 200, text: 36, title: 51.4, ...more }), at = (...cards) => placeCardNames({ cards }).get('file');
  for (const it of [at(file({ inFrame: true })), at(card('top', 0, 100), file())]) assert.ok(it.at === 'inside' && CARD_NAME.inset + it.width >= 51.4, JSON.stringify(it));
  assert.equal(at(file()).width, 36);
  assert.equal(at(file({ inFrame: true, title: 20 })).width, 36, 'a title that ends under the letters asks for nothing');
  assert.ok(at(card('top', 0, 100), file({ width: 40 }), card('next', 40, 164)).width <= 40 - CARD_NAME.inset * 2, 'and with a card beside it never over the edge of its own');
});

test('in a frame the name of the frame stands for its cards until one is pointed at; a frame name is never covered', () => {
  assert.equal(placeCardNames({ cards: [card('in', 0, 100, { inFrame: true })] }).get('in').near, true);
  assert.equal(placeCardNames({ cards: [card('out', 0, 100)], taken: [{ x: 0, y: 80, width: 100, height: 16 }] }).get('out').at, 'inside');
});

test('no two names that show meet, and no name above a card lies on another card, however the cards lie', () => {
  let seed = 7;
  const next = max => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  for (let round = 0; round < 40; round += 1) {
    const cards = Array.from({ length: 40 }, (_, i) => card(`c${i}`, next(1200), next(600), { width: 20 + next(120), height: 14 + next(90), z: i, picked: i === 3, text: 20 + next(170) }));
    const spots = placeCardNames({ cards });
    const boxes = cards.filter(it => !spots.get(it.id).near).map(it => {
      const { at, width } = spots.get(it.id);
      return at === 'above' ? { it, at, x: it.x, y: it.y - CARD_NAME.gap - CARD_NAME.height, width, height: CARD_NAME.height }
        : { it, at, x: it.x + CARD_NAME.inset, y: it.y + CARD_NAME.inset, width, height: CARD_NAME.height };
    });
    boxes.forEach((box, i) => {
      for (const other of boxes.slice(i + 1)) assert.ok(!meets(box, other), `round ${round}: ${box.it.id} and ${other.it.id}`);
      const { it } = box, right = { ...box, x: it.x + it.width, width: box.x + box.width - it.x - it.width }, under = { ...box, y: it.y + it.height, height: box.y + box.height - it.y - it.height };
      for (const other of cards) if (other !== it) {
        const over = box.at === 'above' || other.z > it.z ? meets(box, other) : (right.width > 0 && meets(right, other)) || (under.height > 0 && meets(under, other));
        assert.ok(!over, `round ${round}: ${it.id} ${box.at} over ${other.id}`);
      }
      assert.ok(box.width >= Math.min(it.text, CARD_NAME.fontPx * 2), `round ${round}: ${it.id} shows ${box.width}px of its name`);
    });
  }
});

function pageDocument({ fixed = true } = {}) {
  const element = tag => {
    const attrs = new Map(), kids = [], names = new Set();
    const node = {
      tagName: tag.toUpperCase(), style: { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } }, dataset: {}, hidden: false, children: kids, childNodes: kids, parentNode: null, isConnected: true, textContent: '',
      classList: { add: (...list) => list.forEach(name => names.add(name)), remove: (...list) => list.forEach(name => names.delete(name)), contains: name => names.has(name),
        toggle: (name, on = !names.has(name)) => { if (on) names.add(name); else names.delete(name); return on; } },
      get className() { return [...names].join(' '); }, set className(value) { names.clear(); for (const name of String(value).split(/\s+/)) if (name) names.add(name); },
      setAttribute(name, value) { attrs.set(name, String(value)); }, getAttribute: name => attrs.get(name) ?? null, hasAttribute: name => attrs.has(name), removeAttribute: name => { attrs.delete(name); },
      appendChild(child) { child.remove?.(); child.parentNode = node; kids.push(child); return child; }, append(...list) { list.forEach(child => node.appendChild(child)); },
      insertBefore(child) { return node.appendChild(child); }, removeChild(child) { kids.splice(kids.indexOf(child), 1); child.parentNode = null; return child; }, remove() { node.parentNode?.removeChild(node); },
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true, contains: () => false, closest: () => null, querySelector: () => null, querySelectorAll: () => [],
    };
    return node;
  };
  const doc = { createElement: element, createElementNS: (_, tag) => element(tag), addEventListener() {}, removeEventListener() {}, getElementById: () => null, defaultView: { CustomEvent: class { constructor(type) { this.type = type; } } } };
  doc.documentElement = element('html');
  doc.body = doc.documentElement.appendChild(element('body'));
  if (fixed) doc.documentElement.setAttribute('data-egd-world-fixed-canvas', '1');
  return doc;
}
function framesOn(doc, { asked = [] } = {}) {
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({ frames: [
    { frameId: 'open', label: '납품 일정', bounds: { x: 0, y: 0, width: 2568, height: 1056 }, cardIds: ['a', 'b'] },
    { frameId: 'folded', label: '지난 분기 정리', bounds: { x: 0, y: 1400, width: 2568, height: 1056 }, cardIds: ['c'], collapsed: true },
  ] });
  const rects = { a: { x: 24, y: 96, width: 1000, height: 936 }, b: { x: 1060, y: 120, width: 1000, height: 900 }, c: { x: 24, y: 1496, width: 1000, height: 936 } };
  const controller = EntityFrames.createEntityFrameController(doc, { store, container: doc.body, autoMacroFold: false, getCardRect: id => { asked.push(id); return rects[id] || null; } });
  controller.syncAll();
  return { controller, rects, root: id => doc.body.children.find(node => node.getAttribute('data-frame-id') === id) };
}

test('a zoom reads no card: the room over the first card is measured once and again only after the cards moved', () => {
  const asked = [], { controller, rects, root } = framesOn(pageDocument(), { asked });
  controller.syncZoomLod(0.8);
  asked.length = 0;
  for (const zoom of [0.6, 0.4, 0.25, 0.1, 0.05, 0.3]) controller.syncZoomLod(zoom);
  assert.deepEqual(asked, []);
  assert.equal(root('open').style['--egd-frame-head'], '96px');
  assert.equal(root('open').getAttribute('data-egd-name-only'), 'true');
  rects.a = { ...rects.a, y: 60 };
  controller.syncAll();
  assert.equal(root('open').style['--egd-frame-head'], '60px');
  controller.syncZoomLod(1);
  assert.equal(root('open').getAttribute('data-egd-name-only'), null, 'at 100% the header is as it was');
});

test('the lines are told where a name stands, and without the world-fixed canvas nothing changes', () => {
  const { controller } = framesOn(pageDocument());
  controller.syncZoomLod(0.1);
  assert.deepEqual(controller.listNames().map(({ frameId, folded }) => [frameId, folded]), [['open', false], ['folded', true]]);
  const box = controller.getNameBox('open');
  assert.ok(box.y + box.height <= 96 && Math.abs(box.height * 0.1 - FRAME_NAME.height) < 1e-9, JSON.stringify(box));
  assert.equal(controller.setNameFit('open', { fit: 'tight', room: 140 }), true, 'drawn in another place now');
  assert.ok(Math.abs(controller.getNameBox('open').height * 0.1 - FRAME_NAME.tightHeight) < 1e-9);
  assert.equal(controller.setNameFit('open', { fit: 'tight', room: 140 }), false, 'nothing moved');
  controller.syncZoomLod(1);
  assert.equal(controller.getNameBox('open').height, FRAME_NAME.rowHeight, 'the room is kept: at another zoom the name stands right for that one');

  const before = framesOn(pageDocument({ fixed: false }));
  before.controller.syncZoomLod(0.1);
  assert.deepEqual([before.controller.listNames(), before.controller.getNameBox('open'), before.root('open').getAttribute('data-egd-name-only')], [[], null, null]);
  assert.match(js, /getFrameNameBox: frameId => state\.entityFrames\?\.controller\?\.getNameBox\?\.\(frameId\)/);
});

test('the cards are named while the camera is still on its way out: once, for the zoom it goes to, and not while that zoom is being turned', () => {
  const cut = (from, to) => { const first = js.indexOf(from), last = js.indexOf(to, first); assert.ok(first > 0 && last > first, from); return js.slice(first, last); };
  // moves: { at: the frame it happens in, to: the zoom the camera is sent to from there }
  const glide = ({ step, turn = 0, from = 0.8, moves = [{ at: 0, to: 0.0962 }] }) => {
    let clock = 1000, next = null, frame = 0; const placed = [];
    const state = { pan: { x: 0, y: 0 }, panTarget: { x: 900, y: 700 }, zoom: from, zoomTarget: from };
    const window = { requestAnimationFrame: fn => { next = fn; return 1; }, cancelAnimationFrame() { next = null; } };
    const start = new Function('state', 'window', 'performance', 'syncFarNames', 'apply', `
      const PAN_SMOOTHING = 0.24, ZOOM_SMOOTHING = 0.22, ZOOM_MIN = 0.01, ZOOM_MAX = 4;
      ${cut('    let namesGoal = ', '    const promoteFocusedCardSemanticDetail')}
      state.placeNamesAhead = placeNamesAhead;
      ${cut('    let frame = 0;\n    const animateToTargets = () => {', '    const setCanvasPanTarget = ')}
      return scheduleAnimate;`)(state, window, { now: () => clock }, zoom => placed.push({ zoom, frame, from: state.zoom }), () => {});
    for (; frame < 400; frame += 1) {
      const move = moves.find(it => it.at === frame);
      if (move) { if (move.jump) state.zoom = move.jump; state.zoomTarget = move.to; start(); }
      if (!next) { if (moves.some(it => it.at > frame)) continue; break; }
      const fn = next; next = null; clock += step; if (frame < turn) state.zoomTarget *= 0.985; fn();
    }
    return { placed, goal: state.zoomTarget, frames: frame };
  };
  for (const step of [16, 150]) {
    const { placed, goal, frames } = glide({ step });
    assert.equal(placed.length, 1, `${step}ms a frame: once`);
    assert.ok(placed[0].zoom === goal && placed[0].frame * step <= 150, `${step}ms a frame: ${JSON.stringify(placed[0])} of ${frames * step}ms`);
  }
  const turning = glide({ step: 16, turn: 60 });
  assert.ok(turning.placed.length === 1 && turning.placed[0].frame >= 60 && turning.placed[0].zoom === turning.goal, JSON.stringify(turning.placed));
  assert.deepEqual(glide({ step: 16, from: 0.0962, moves: [{ at: 0, to: 1 }] }).placed, [], 'on the way in the names stay until the camera has come to rest');
  const again = glide({ step: 16, moves: [{ at: 0, to: 0.0962 }, { at: 200, jump: 0.95, to: 0.0962 }] });
  assert.deepEqual(again.placed.map(it => it.zoom), [0.0962, 0.0962], 'and once more for the next glide to the same zoom');
  const back = glide({ step: 16, moves: [{ at: 0, to: 0.0962 }, { at: 14, to: 0.6 }, { at: 200, to: 0.3 }] });
  assert.deepEqual(back.placed.map(it => it.zoom), [0.0962, 0.3], 'turned round on the way: nothing is placed for the way in, the next way out has its own');
  // Whichever way it went, the last word is said at rest: that picture places the names for the zoom it is seen at.
  assert.match(js, /if \(state\._minimapGlideMoving !== true [^\n]*\) syncFarNames\(zoom\);/);
  for (const part of ["for (const [frameId, place] of places)", "keepBox(entry, spot);"]) assert.ok(js.includes(`if (!ahead) ${part}`), `at rest only: ${part}`);
  assert.match(js, /if \(!ahead\) \{\n[^\n]*moved = true;\n[^\n]*state\.lineNamesFar = lineNamesFar;/, 'the lines hear of it at rest only');
});

test('a glide cut short by a move at once is at rest: the desk is told so before the picture, and that picture places the names', () => {
  const first = js.indexOf('    const setCanvasPanTarget = '), last = js.indexOf('    let lastConnectorSyncZoom = state.zoom;', first);
  assert.ok(first > 0 && last > first);
  for (const gliding of [true, false]) for (const how of ['setCanvasPanTarget', 'setCanvasViewportTarget']) {
    const calls = [], state = { pan: { x: 0, y: 0 }, panTarget: { x: 9, y: 9 }, zoom: 0.3, zoomTarget: 0.0962 };
    const moves = new Function('state', 'window', 'SurfaceState', 'prefersReducedMotion', 'viewport', 'perfZoomCompositeFrame', 'apply', 'scheduleAnimate', `
      const ZOOM_MIN = 0.01, ZOOM_MAX = 4; let frame = ${gliding ? 7 : 0};
      ${js.slice(first, last)}
      return { setCanvasPanTarget, setCanvasViewportTarget };`)(state, { cancelAnimationFrame: () => calls.push('cut') }, { cameraMoveImmediate: options => options.immediate === true }, () => false, {},
      (node, settled) => calls.push(settled ? 'at rest' : 'moving'), () => calls.push('picture'), () => calls.push('glide'));
    moves[how](how === 'setCanvasPanTarget' ? { x: 1, y: 2 } : { zoom: 0.95, pan: { x: 1, y: 2 } }, { immediate: true });
    // Going into the large view of a card moves the camera at once in every picture, and says itself when it is moving.
    assert.deepEqual(calls, gliding ? ['cut', 'at rest', 'picture'] : ['picture'], `${how}, ${gliding ? 'in a glide' : 'no glide under way'}`);
  }
});

test('on the way out of the large view of a card no picture places the names, the last one does', () => {
  const first = js.indexOf('  function deskRevealAnimateTo('), last = js.indexOf('  function deskRevealZoomStep(', first);
  assert.ok(first > 0 && last > first);
  let clock = 0, next = null, pictures = 0; const placed = [], reveal = { focusCamera: { zoom: 1 } };
  const state = { pan: { x: 0, y: 0 }, zoom: 1.12, entityFrames: { controller: { listNames: zoom => { placed.push(zoom); return []; }, setNameFit() {} } } };
  const root = { classList: { add() {}, remove() {} }, getAttribute: () => null };
  const names = new Function('state', 'document', 'screenLabelsMod', 'entries', `${js.match(/ {4}const syncFarNames = zoom => \{[\s\S]*?\n {4}\};\n/)[0]} return syncFarNames;`)(state, { documentElement: root }, () => Labels, new Map());
  state.setCanvasViewportTarget = camera => { pictures += 1; state.zoom = camera.zoom; names(camera.zoom); };
  new Function('state', 'deskReveal', 'window', 'performance', 'document', 'DeskReveal', `
    const deskRevealTransitionOn = () => true, deskRevealInFocusContext = () => true, prefersReducedMotion = () => false;
    const deskRevealClearTimers = () => {}, deskRevealCaptureFocusCamera = () => {}, deskRevealSyncVisuals = () => {}, deskRevealCommit = () => {}, deskRevealResetState = () => {}, deskRevealClearStyleVars = () => {};
    ${js.slice(first, last)} deskRevealAnimateTo({ pan: { x: 0, y: 0 }, zoom: 0.25 });`)(state, reveal, { requestAnimationFrame: fn => { next = fn; return 1; } }, { now: () => clock }, { documentElement: root, getElementById: () => null },
    { DESK_REVEALING_CLASS: 'x', REVEAL_DURATION_MS: 240, interpolateRevealCamera: (from, to, t) => ({ pan: to.pan, zoom: from.zoom + (to.zoom - from.zoom) * t }) });
  while (next) { const fn = next; next = null; clock += 16; fn(clock); }
  assert.ok(pictures > 10 && state.zoom === 0.25, `${pictures} pictures`);
  assert.deepEqual(placed, [0.25]);
});

// A card on the desk with its far name, enough of a page for the rules about presses.
function pressable(...classes) {
  const list = (...names) => ({ contains: name => names.includes(name) });
  const it = { id: 'web-1', isConnected: true, dataset: {}, classList: list('egd-canvas-card', ...classes), parentElement: { id: 'egd-canvas-layer' }, querySelector: () => null, querySelectorAll: () => [], children: [] };
  const part = name => { const node = { classList: list(name), parentElement: it, closest: selector => (selector.split(', ').includes(`.${name}`) ? node : selector === '.egd-canvas-card' ? it : null) }; return node; };
  return { it, name: part('egd-card-far-name'), body: part('egd-card-body') };
}
const CANVAS_NAMES_SOURCE = () => `(() => { ${read('resources/EGDeskCardChromeLayer.sys.mjs').match(/const CANVAS_NAME_SELECTOR = .*\n/)[0]} return ${String(ChromeLayer.letNamesThroughResizeZones)}; })()`;
const pressDoc = { documentElement: { getAttribute: name => (name === 'data-egd-edge-context-bar' ? '1' : null), classList: { contains: () => false } } };

test('the name over a card is pressed like the title of the card: a drag moves the card, a double click opens it', () => {
  const { name, body } = pressable('egd-browser-card');
  assert.equal(ChromeLayer.isOption1VisibleTitleTarget(name, pressDoc), true);
  assert.equal(ChromeLayer.isOption1VisibleTitleTarget(body, pressDoc), false, 'the body is not the title');
  assert.equal(ChromeLayer.isOption1VisibleTitleTarget(pressable('egd-card-collapsed').name, pressDoc), false, 'a minimized card is held by its tile');
});

test('a move by that name can be taken back with ⌘Z like a move by the title, and Shift picks the card', () => {
  const at = js.indexOf('    // The name of an open conversation is not in the window header'), { it, name, body } = pressable('egd-browser-card'), started = [];
  let press;
  const picked = new Function('window', 'document', 'cardChromeLayerModule', 'cardOf', 'state', 'beginGesture', 'isCardFullscreen', 'selectedCards', 'CanvasLayout',
    `let shiftPick = null; const cardChromeLayerOn = () => true; ${js.slice(at, js.indexOf('    }, true);\n', at) + 14)} return () => shiftPick;`)(
    { addEventListener: (_, fn) => { press = fn; } }, pressDoc, ChromeLayer, () => it, {}, (card, mode) => started.push([card.id, mode]), () => false, () => [], { expandCanvasGroupSelection: (_, ids) => ids });
  press({ target: body, button: 0 });
  assert.deepEqual(started, []);
  press({ target: name, button: 0 });
  assert.deepEqual(started, [['web-1', 'move']], 'the step the history keeps begins here');
  press({ target: name, button: 0, shiftKey: true, preventDefault() {} });
  assert.deepEqual([started.length, picked().card], [1, it]);
});

test('the lowest pixels of a name are the name too: a resize zone lying over it lets the pointer through, and takes it back beside the name', async t => {
  const through = ChromeLayer.letNamesThroughResizeZones;
  assert.equal(typeof through, 'function');
  const layerSource = read('resources/EGDeskCardChromeLayer.sys.mjs');
  for (const type of ['pointerover', 'pointermove']) assert.ok(layerSource.includes(`hit.addEventListener('${type}', namesAndZones.onZone);`), type);
  assert.match(layerSource, /hit\.addEventListener\('mousedown', \(ev\) => \{\s*if \(namesAndZones\.onZone\(ev\)\) return;[\s\S]{0,160}startResizeForCard\(/, 'and a press that comes without a move before it does not resize');
  // A card at 25% with its name 4px over it and the zones as the layer draws them: 8px out of the card, corners 10px. Beside it a frame name that ends at a card.
  const page = `
    document.body.innerHTML = '<style>div { position: absolute; }</style><div id="egd-canvas-viewport" style="inset: 0"></div>';
    const view = document.getElementById('egd-canvas-viewport');
    const box = (parent, name, x, y, w, h) => { const node = document.createElement('div'); node.className = name; node.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px'; parent.append(node); return node; };
    const card = box(view, 'egd-canvas-card', 100, 100, 200, 120); box(card, 'egd-card-far-name', 0, -18, 90, 14);
    box(view, 'egd-canvas-card', 400, 100, 200, 120); box(view, 'egd-entity-frame-header', 403, 83, 120, 16);
    box(box(view, 'egd-canvas-card', 700, 100, 200, 120), 'egd-desk-port', 93, 113, 14, 14);
    // Behind a card in front, the button that closes a card: 6px of it lie under the edge of the one in front.
    const close = document.createElement('button'); close.className = 'close'; close.style.cssText = 'position:absolute;left:200px;top:10px;width:28px;height:28px';
    box(view, 'egd-canvas-card', 960, 60, 240, 120).append(close); box(view, 'egd-canvas-card', 1100, 100, 160, 120);
    const host = box(view, 'layer', 0, 0, 0, 0);
    for (const x of [100, 400]) { box(host, 'egd-card-chrome-resize n', x + 8, 92, 184, 8); box(host, 'egd-card-chrome-resize nw', x - 10, 90, 12, 12); } box(host, 'egd-card-chrome-resize s', 708, 220, 184, 8);
    box(host, 'egd-card-chrome-resize n', 1108, 92, 144, 8);
    const zones = (${CANVAS_NAMES_SOURCE()})({ doc: document, win: window, host, isBusy: () => window.busy === true });
    for (const zone of document.querySelectorAll('.egd-card-chrome-resize')) for (const type of ['pointerover', 'pointermove']) zone.addEventListener(type, zones.onZone);
    window.meet = (x, y) => { const send = type => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y })); send('pointermove'); send('pointermove'); return document.elementFromPoint(x, y).className.split(' ').pop(); };
    window.idle = () => [...document.querySelectorAll('.egd-card-chrome-resize')].every(node => node.style.pointerEvents === '');
    window.stop = () => zones.close();`;
  let seen;
  try {
    seen = await withHeadlessGecko(async session => {
      await session.setViewport(1280, 720);
      await session.exec(page);
      const at = (x, y) => session.call((x, y) => window.meet(x, y), x, y);
      const out = { bottom: [], beside: [] };
      for (const y of [95, 94, 90, 84]) out.bottom.push(await at(140, y));
      for (const [x, y] of [[101, 95], [101, 91], [188, 95]]) out.bottom.push(await at(x, y));
      for (const y of [98, 95, 90]) out.bottom.push(await at(440, y));
      for (const [x, y] of [[240, 95], [140, 98], [94, 95], [560, 95]]) out.beside.push(await at(x, y));
      out.button = [await at(1174, 95), await at(1194, 95)];
      out.point = [await at(800, 225), await at(800, 221), await at(780, 225), await at(820, 225)];
      // Seen only while the pointer is on its card: it stays as the pointer goes out over it, and is gone again beside it.
      out.held = await session.call(() => {
        const point = document.querySelector('.egd-desk-port'), zone = document.elementFromPoint(780, 225), send = (type, x, from = null) => document.elementFromPoint(x, 225).dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: 225, relatedTarget: from }));
        document.head.insertAdjacentHTML('beforeend', '<style>.egd-desk-port { clip-path: circle(0%); }</style>');
        const hidden = window.meet(800, 225), outs = [];
        // From the point itself, or from its card in one quick move that touched the point nowhere.
        for (const from of [point, point.parentElement]) { send('pointerover', 800, from); outs.push(document.elementFromPoint(800, 225).className); send('pointermove', 780); outs.push(point.style.clipPath); }
        return [zone === document.elementFromPoint(800, 225), hidden, ...outs];
      });
      out.idle = await session.call(() => window.idle());
      out.busy = await session.call(() => { window.busy = true; const got = window.meet(140, 95); window.busy = false; return got; });
      out.after = await session.call(() => { const name = window.meet(140, 95); window.stop(); return [name, window.idle()]; });
      return out;
    }, { prefix: 'egdesk-far-names-edge-', timeoutMs: 120000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(seen.bottom, [...Array(7).fill('egd-card-far-name'), ...Array(3).fill('egd-entity-frame-header')], 'down to its lowest pixel, ends included');
  assert.deepEqual(seen.beside, ['n', 'n', 'nw', 'n'], 'beside the name and between the name and the card the edge is there to resize');
  assert.deepEqual(seen.button, ['close', 'n'], 'a button seen beside the edge is pressed; beside the button the edge resizes');
  assert.deepEqual(seen.point, ['egd-desk-port', 'egd-desk-port', 's', 's'], 'the point a line is drawn from is taken whole; beside it the edge resizes');
  assert.deepEqual(seen.held, [true, 's', 'egd-desk-port', '', 'egd-desk-port', ''], 'gone out over from its card, the point is still there to take');
  assert.equal(seen.idle, true, 'the zones are back once the pointer has left the name');
  assert.equal(seen.busy, 'n', 'a resize under way is not let go');
  assert.deepEqual(seen.after, ['egd-card-far-name', true], 'nothing stays behind when the layer goes');
});

test('the stylesheet draws the sizes the places are worked out with', () => {
  const rules = readCssRules(css);
  const value = (end, name) => rules.filter(({ selectors }) => selectors.some(it => it.includes('[data-egd-world-fixed-canvas="1"]') && it.endsWith(end)))
    .flatMap(({ declarations }) => declarations).filter(([key]) => key === name).at(-1)?.[1];
  const nameOnly = '.egd-entity-frame[data-egd-name-only="true"] > .egd-entity-frame-header', tight = '.egd-entity-frame[data-egd-name-fit="tight"] > .egd-entity-frame-header', far = '.egd-canvas-card .egd-card-far-name';
  assert.deepEqual([value(nameOnly, '--egdv-name-h'), value(nameOnly, '--egdv-name-gap'), value(tight, '--egdv-name-h'), value(far, 'height')],
    [`${FRAME_NAME.height}px`, `${FRAME_NAME.gap}px`, `${FRAME_NAME.tightHeight}px`, `${CARD_NAME.height}px`]);
  assert.match(value(far, 'font'), new RegExp(`^600 ${CARD_NAME.fontPx}px/${CARD_NAME.height}px`));
  assert.equal(value('.egd-entity-frame-title::before', 'width'), `min(100%, ${FRAME_NAME.tileWidth}px)`, 'of a long title the part in the tile is there to press');
});

const KINDS = [...new Set([js, ...['Terminal', 'Ontology', 'FileCard'].map(name => read(`resources/surface/EGDeskSurface${name}.mjs`))]
  .flatMap(source => [...source.matchAll(/spawnDeskWindowShell\(\{[^]{0,400}?className: ['"`](egd-[a-z-]+)|class: 'egd-canvas-card (?:egd-desk-window )?(egd-[a-z-]+)/g)].map(it => it[1] || it[2])))];
const contrast = (...colors) => {
  const [a, b] = colors.map(color => color.match(/[\d.]+/g).slice(0, 3).map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)).sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};
const TITLE_ZOOMS = [0.635, 0.6, 0.57, 0.53, 0.5, 0.45, 0.4, 0.3, 0.2];
// The same page in the real engine: the frames' own controller, the function that names the cards, and the stylesheet.
const inScope = (file, names) => `(() => { ${read(file).replace(/^import .*$/gm, '').replace(/^export /gm, '')}\nreturn { ${names} }; })()`;
const farNames = js.match(/ {4}const syncFarNames = zoom => \{[\s\S]*?\n {4}\};\n/)?.[0] || 'const syncFarNames = () => {};';
const pageScript = `
  const { SCREEN_LABELS_WORLD_FIXED_ATTR, frameNameBox, ...labels } = ${inScope('resources/EGDeskScreenLabels.sys.mjs', Object.keys(Labels).join(', '))};
  const EntityFrames = (() => { const setSystemTimeout = (...a) => setTimeout(...a), clearSystemTimeout = id => clearTimeout(id);
    ${read('resources/EGDeskEntityFrames.sys.mjs').replace(/^import .*$/gm, '').replace(/^export /gm, '')}\nreturn { createEntityFrameStore, createEntityFrameController }; })();
  const layer = document.getElementById('egd-canvas-layer'), rects = {};
  const frames = [['견적 비교와 발주 준비', 0], ['납품 일정', 1272], [${JSON.stringify(LONG)}, 2544]].map(([label, y], i) => ({ frameId: 'f' + i, label, bounds: { x: 0, y, width: 2568, height: 1056 }, cardIds: ['a' + i, 'b' + i] }));
  frames.push({ frameId: 'f4', label: '견적 요청', bounds: { x: 0, y: 6000, width: 1248, height: 696 }, cardIds: ['d4'] }, { frameId: 'f5', label: '발주 확인', bounds: { x: 0, y: 6636, width: 1248, height: 620 }, cardIds: ['d5'] });
  frames.push({ frameId: 'f3', label: '지난 분기 정리', bounds: { x: 0, y: 3816, width: 2568, height: 1056 }, cardIds: ['c'], collapsed: true });
  const entries = new Map(), SHORT = { a0: ['파일', 59, 11], b0: ['Codex', 60, 13], a1: ['메모', 59, 11], b1: ['세금', 62, 12], a2: ['홈', 56, 13.75], w2: ['지도', 56, 13.75] }; // where the cards of the desk start their titles, and how large
  const put = (id, name, x, y, width, height) => {
    const card = document.createElement('div'); card.id = id; card.className = 'egd-canvas-card ' + (/^(a1|m)/.test(id) ? 'egd-memo-card' : 'egd-browser-card'); card.style.cssText = 'position:absolute;left:' + x + 'px;top:' + y + 'px;width:' + width + 'px;height:' + height + 'px;z-index:' + (entries.size + 2);
    const title = document.createElement('div'); title.className = 'egd-desk-window-title'; title.style.cssText = 'position:absolute;top:10px;white-space:nowrap;left:' + (SHORT[id] || [0, 62])[1] + 'px;font-size:' + (SHORT[id] || [0, 0, id === 'w1' ? 11 : 13])[2] + 'px'; title.textContent = (SHORT[id] || [name])[0]; card.append(title); layer.append(card);
    rects[id] = { x, y, width, height }; entries.set(card, { card, titleNode: title, authorVisible: true, rect: { visualWorld: { x, y, width, height } } });
  };
  for (const { frameId, bounds } of frames.slice(0, 3)) for (const [id, x] of [['a', 24], ['b', 1300]]) put(id + frameId[1], id === 'a' ? '납기 비교' : '발주까지 남은 일', x, bounds.y + 96, 1200, 936);
  put('d4', '견적 요청서', 24, 6096, 1200, 576); put('d5', '발주서', 24, 6732, 1200, 500);
  put('m1', '메모 #1', 10400, 0, 240, 160); put('m2', '메모 #2', 10400, 170, 240, 160);
  const fold = (id, name, x, y) => {
    put(id, name, x, y, 620, 420);
    const card = document.getElementById(id), entry = entries.get(card);
    card.innerHTML = '<div class="egd-card-header"><span class="egd-widget-card-title" style="font-size:14px">' + name + '</span></div><div class="egd-minimized-tile"><span class="egd-minimized-tile-icon"></span><span class="egd-minimized-tile-title">' + name + '</span><div class="egd-minimized-tile-actions"><button class="egd-minimized-tile-btn">+</button><button class="egd-minimized-tile-btn">x</button></div></div>';
    card.classList.add('egd-widget-card', 'egd-card-collapsed'); card.style.width = card.style.height = ''; entry.titleNode = card.querySelector('.egd-minimized-tile-title');
  };
  fold('p1', '월별 발주량', 12000, 0); put('o1', '거래처 순위', 13400, 0, 620, 420); fold('p2', '부품 단가', 13400, 440); fold('p3', '설치 인원', 13520, 440); fold('p4', '점검 항목', 13400, 550); // p2 in a block of tiles, each one in front of the one before
  put('w1', '설치 현장 예약', 3400, -400, 965, 640); put('w2', '바다산업 납품 조회', 3400, 262, 965, 640); put('w3', '하늘테크 견적서 2026-1219', 6800, 90, 965, 640); put('w4', '설비 자재 단가표', 7785, 0, 965, 640);
  const store = EntityFrames.createEntityFrameStore(); store.hydrate({ frames });
  const framesLayer = document.createElement('div'); framesLayer.id = 'egd-entity-frames-layer'; layer.prepend(framesLayer);
  const controller = EntityFrames.createEntityFrameController(document, { store, container: framesLayer, autoMacroFold: false, getCardRect: id => rects[id] || null }); controller.syncAll();
  const state = { pureZoom: true, entityFrames: { controller } }, screenLabelsMod = () => ({ SCREEN_LABELS_WORLD_FIXED_ATTR, frameNameBox, ...labels });
  const isCardFullscreen = () => false, titleFor = () => '', parsePxNumber = (value, fallback) => Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback;
  const el = (tag, attrs) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value); return node; };
  ${farNames}
  // Names without room: two cards side by side, two tiles side by side, two cards of one frame, and a folded frame beside a card.
  window.block = () => {
    put('q1', '바다산업 납품 조회', 0, 12000, 620, 420); put('q2', '거래처 순위', 640, 11900, 620, 420);
    fold('q3', '설치 인원 배치', 2000, 12000); fold('q4', '점검 항목', 2120, 12000);
    put('q5', '하늘테크 설치 일정표', 4024, 12096, 620, 420); put('q6', '발주서', 4664, 12096, 620, 420); put('q7', '견적 요청서', 6300, 12000, 620, 420);
    store.hydrate({ frames: [...frames, { frameId: 'f6', label: '대성 납품', bounds: { x: 4000, y: 12000, width: 1308, height: 540 }, cardIds: ['q5', 'q6'] }, { frameId: 'f7', label: ${JSON.stringify(LONG)}, bounds: { x: 6000, y: 12000, width: 700, height: 500 }, cardIds: ['q8'], collapsed: true }] });
    controller.syncAll();
    document.querySelector('#q1 > .egd-desk-window-title').tabIndex = document.querySelector('#q3 > .egd-minimized-tile').tabIndex = 0;
    const own = [...document.querySelectorAll('.egd-entity-frame')].find(root => root.querySelector('.egd-entity-frame-title').textContent === ${JSON.stringify(LONG)} && root.dataset.collapsed === 'true'); own.id = 'f7';
    const all = document.createElement('style'); all.id = 'all'; all.media = 'not all'; all.textContent = '.egd-card-far-name, #f7::after, #f7 .egd-entity-frame-title { pointer-events: auto !important; }'; document.head.append(all);
  };
  // How a name is drawn now: where, how much of it, whether it is the one in front along its whole length, and what takes a press at its far end.
  window.drawn = id => {
    const root = document.getElementById(id), name = root.querySelector('.egd-card-far-name') || root.querySelector(root.hasAttribute('data-egd-name-only') ? '.egd-entity-frame-header' : '.egd-entity-frame-title'), tail = getComputedStyle(root, '::after'), extra = id === 'f7' && tail.content !== 'none' ? parseFloat(tail.width) : 0;
    const { x, y, width: own, height } = name.getBoundingClientRect(), width = Math.max(own, extra), letters = root.querySelector('.egd-entity-frame-title') || name, all = document.getElementById('all');
    const at = part => document.elementFromPoint(x + part, y + height / 2), end = at(width - 3)?.closest('.egd-canvas-card, .egd-entity-frame')?.id || '';
    all.media = 'all'; const front = [3, width / 2, width - 3].map(part => { const hit = at(part); return !!hit && (hit === root || hit === name || name.contains(hit)); }); all.media = 'not all';
    const need = document.createElement('span'); need.textContent = letters.textContent; need.style.cssText = 'position:absolute;white-space:nowrap;font:' + getComputedStyle(letters).font; document.body.append(need); const text = need.getBoundingClientRect().width; need.remove();
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, width: Math.round(width), shown: getComputedStyle(name).visibility === 'visible', whole: extra ? extra >= text + 12 : letters.scrollWidth <= letters.clientWidth, front: front.every(Boolean), edge: extra ? parseFloat(tail.borderTopWidth) > 0 : / 0px 0px 0px [1-9][\\d.]*px$/.test(getComputedStyle(name).boxShadow), end };
  };
  window.boxes = () => JSON.stringify([...document.querySelectorAll('.egd-canvas-card, .egd-entity-frame')].map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [node.id, x, y, width, height]; }));
  // The next Tab goes to this card or frame.
  window.before = id => { const start = document.getElementById('start') || document.createElement('button'); start.id = 'start'; document.getElementById(id).before(start); start.focus(); };
  // A name that stands on its card, for every kind of card and for one that is folded to its tile.
  window.grounds = kinds => [...kinds, 'egd-widget-card egd-card-collapsed'].map(kind => {
    const card = document.createElement('div'), name = document.createElement('span');
    document.documentElement.setAttribute('data-egd-card-chrome-subbar', '1');
    card.className = 'egd-canvas-card egd-desk-window ' + kind; card.style.transition = 'none'; name.className = 'egd-card-far-name'; name.dataset.at = 'inside';
    if (kind.includes('collapsed')) card.setAttribute('data-egd-min-tile-host', 'visible');
    card.append(name); layer.append(card);
    const { color, backgroundColor } = getComputedStyle(name), under = getComputedStyle(card).backgroundColor;
    card.remove(); document.documentElement.removeAttribute('data-egd-card-chrome-subbar');
    return [kind, color, backgroundColor, under];
  });
  window.look = (zoom, y = 0, x = 0) => {
    layer.style.transformOrigin = '0 0'; layer.style.transform = 'translate(' + (20 - x * zoom) + 'px, ' + (200 - y * zoom) + 'px) scale(' + zoom + ')'; document.getElementById('egd-canvas-viewport').style.setProperty('--egd-camera-zoom', String(zoom));
    controller.syncZoomLod(zoom); syncFarNames(zoom);
    const box = node => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; };
    const text = node => { const size = parseFloat(getComputedStyle(node).fontSize) * (box(node).height / node.offsetHeight); return { ...box(node), size, name: node.textContent, cut: node.scrollWidth > node.clientWidth }; };
    const cards = [...entries.keys()].map(card => ({ id: card.id, ...box(card) }));
    return { cards, frames: [...document.querySelectorAll('.egd-entity-frame')].map(root => ({ ...text(root.querySelector('.egd-entity-frame-title')), id: root.dataset.frameId || root.getAttribute('data-egd-frame-id') || '', fit: root.getAttribute('data-egd-name-fit') || '', only: root.hasAttribute('data-egd-name-only'), folded: root.dataset.collapsed === 'true', frame: box(root),
        top: [0.1, 0.5, 0.9].map(part => { const at = box(root.querySelector('.egd-entity-frame-header')); return !!document.elementFromPoint(at.x + at.width * part, at.y + 1.5)?.closest('.egd-entity-frame-header'); }), box: box(root.querySelector('.egd-entity-frame-header')),
        buttons: [...root.querySelectorAll('button')].filter(button => button.getClientRects().length).length })),
      titles: [...entries].map(([card, { titleNode }]) => { const range = document.createRange(), name = card.querySelector('.egd-card-far-name:not([hidden])'); range.selectNodeContents(titleNode); const own = range.getBoundingClientRect(), over = name?.getBoundingClientRect();
        return { name: titleNode.textContent, px: parseFloat(getComputedStyle(titleNode).fontSize) * zoom, at: name?.dataset.at || '', ground: name?.dataset.at === 'inside' ? getComputedStyle(name).backgroundColor + (getComputedStyle(name).backgroundColor === getComputedStyle(card).backgroundColor ? '' : ' on ' + getComputedStyle(card).backgroundColor) : '', out: name?.dataset.at === 'inside' ? Math.max(over.left - own.left, own.right - over.right) : 0 }; }),
      names: [...document.querySelectorAll('.egd-card-far-name')].filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible').map(node => ({ card: node.closest('.egd-canvas-card').id, tile: Boolean(node.closest('.egd-minimized-tile')), at: node.dataset.at, cut: node.scrollWidth > node.clientWidth, seen: seenAt(node), ...text(node) })) };
  };
  // What is there on the screen, not what was meant: is it the name that lies at its first, middle and last letter?
  const seenAt = node => { const { x, y, width, height } = node.getBoundingClientRect(); return [3, width / 2, width - 3].map(part => document.elementFromPoint(x + part, y + height / 2) === node); };
  window.open1 = () => { const card = document.getElementById('p1'); card.classList.remove('egd-card-collapsed'); card.style.width = '620px'; card.style.height = '420px'; card.querySelector('.egd-minimized-tile').hidden = true; };
  // The folded card that waits, pointed at.
  window.pointed = () => {
    const card = document.getElementById('p2'), name = card.querySelector('.egd-card-far-name'); card.classList.add('egd-entity-active');
    const box = name.getBoundingClientRect(), tile = card.getBoundingClientRect(), got = { visible: getComputedStyle(name).visibility, press: getComputedStyle(name).pointerEvents, cut: name.scrollWidth > name.clientWidth, over: Math.max(0, tile.bottom - box.top) };
    name.style.pointerEvents = 'auto'; got.seen = seenAt(name); name.style.pointerEvents = '';
    card.classList.remove('egd-entity-active'); return got;
  };`;

test('in the real engine every name can be read from 5% to 80%, and no name lies on a card or on another name', async t => {
  let seen;
  try {
    seen = await withHeadlessGecko(async session => {
      await session.setViewport(1280, 720);
      await session.exec(`document.documentElement.className = 'egd-design-virtual'; document.documentElement.setAttribute('data-egd-world-fixed-canvas', '1');
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style);
        document.body.innerHTML = '<div id="egd-canvas-viewport"><div id="egd-canvas-layer"></div></div>'; new Function(${JSON.stringify(pageScript)})();`);
      const out = {};
      for (const zoom of [...ZOOMS, ...TITLE_ZOOMS]) out[zoom] = await session.call(at => window.look(at), zoom);
      out.grounds = await session.call(kinds => window.grounds(kinds), KINDS);
      out.folds = [];
      for (const zoom of [0.63, 0.6, 0.4, 0.25, 0.1, 0.05]) out.folds.push([zoom, await session.call(at => window.look(at, 0, 11950), zoom), await session.call(() => window.pointed())]);
      await session.call(() => window.open1());
      out.opened = await session.call(at => window.look(at, 0, 11950), 0.4);
      out.close = [];
      for (const zoom of [1, 0.8, 0.63, 0.5, 0.4, 0.3, 0.25, 0.18, 0.0962, 0.05]) out.close.push([zoom, await session.call(at => window.look(at, 6700), zoom)]);
      return out;
    }, { prefix: 'egdesk-far-names-', timeoutMs: 120000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const touches = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
  for (const zoom of ZOOMS) {
    const { cards, frames, names } = seen[zoom];
    for (const it of frames) {
      assert.ok(it.size >= 10.99, `${zoom}: "${it.name}" is ${it.size.toFixed(1)}px on the screen`);
      if (!it.folded) assert.ok(it.box.width <= it.frame.width + 0.5, `${zoom}: "${it.name}" stays in the width of its frame`);
      for (const other of cards) if (it.fit !== 'over') assert.ok(!touches(it.box, other), `${zoom}: "${it.name}" lies on ${other.id}`);
      for (const other of frames) assert.ok(other === it || !touches(it.box, other.box), `${zoom}: "${it.name}" lies on "${other.name}"`);
      if (zoom < 0.39) assert.equal(it.buttons, 0, `${zoom}: no button too small to press`);
    }
    if (zoom < 0.65) {
      assert.deepEqual(names.map(it => it.card).sort(), ['m1', 'm2', 'o1', 'p1', 'w1', 'w2', 'w3', 'w4'], `${zoom}: the cards outside a frame are named, a folded one as well where the desk is bare`);
      for (const it of names) if (it.card[0] === 'm') assert.equal(it.cut, false, `${zoom}: "${it.name}" shows all of its ${it.width.toFixed(0)}px`);
      for (const it of names) {
        assert.ok(Math.abs(it.size - CARD_NAME.fontPx) < 0.1, `${zoom}: "${it.name}" is ${it.size.toFixed(1)}px`);
        for (const other of [...cards.filter(other => other.id !== it.card), ...frames.map(other => other.box), ...names.filter(other => other !== it)]) assert.ok(!touches(it, other), `${zoom}: "${it.name}" lies on ${other.id || other.name}`);
      }
    } else assert.deepEqual(names, [], `${zoom}: the card says its own name, also the one with the smallest title: a second name would lie on it`);
  }
  // On its card a name lies over the title it repeats. It comes only when that title is too small, whatever its size, and then none of the title looks out beside it.
  for (const zoom of TITLE_ZOOMS) for (const { name, px, at, out, ground } of seen[zoom].titles) {
    assert.equal(at !== '', px < CARD_NAME.readablePx, `${zoom}: "${name}" is ${px.toFixed(1)}px on the screen`);
    assert.ok(out <= 0.5, `${zoom}: "${name}" looks out ${out.toFixed(1)}px beside its name`);
    assert.ok(!ground.includes(' on '), `${zoom}: the name "${name}" has the ground of its card: ${ground}`);
  }
  assert.ok(new Set(seen[0.4].titles.map(it => it.ground).filter(Boolean)).size > 1, 'a memo has another ground than a page');
  // A terminal is dark in the light look too, and a folded card has no ground of its own: the letters are read on every kind of card.
  assert.ok(KINDS.length >= 14 && KINDS.includes('egd-terminal-card') && KINDS.includes('egd-memo-card'), KINDS.join(' '));
  for (const [kind, letters, ground] of seen.grounds) assert.ok(/^rgb\(/.test(ground) && contrast(letters, ground) >= 4.5, `${kind}: ${letters} on ${ground}, ${contrast(letters, ground).toFixed(1)}:1`);
  // A folded card is no wider than its tile, and its name is seen all the same. Under another card it waits, and pointed at it stands under the tile, in front of the tiles around it.
  for (const [zoom, { names }, pointed] of seen.folds) {
    const it = names.find(({ card: id }) => id === 'p1');
    assert.deepEqual([it?.at, it?.seen, it?.cut], ['above', [true, true, true], false], `${zoom}: the name of the folded card is seen from its first to its last letter`);
    assert.equal(it.tile, true, 'it is a part of the tile: a press, a drag and a double press on it do what they do there');
    assert.ok(!names.some(({ card: id }) => id === 'p2'), `${zoom}: no name on the picture of a tile`);
    assert.deepEqual([pointed.visible, pointed.seen, pointed.cut], ['visible', [true, true, true], false], `${zoom}: pointed at, it is there`);
    assert.ok(pointed.over <= 1 && pointed.press === 'none', `${zoom}: the picture and the buttons stay free, and the cards around it take their own presses`);
  }
  const opened = seen.opened.names.find(({ card: id }) => id === 'p1');
  assert.deepEqual([opened?.tile, opened?.at, opened?.seen], [false, 'above', [true, true, true]], 'opened again, the card has its name back');
  // Two frames whose cards stand 60 apart: the whole height of the lower one's name is seen, and it covers of the card above no more than it lacks.
  for (const [zoom, { cards, frames }] of seen.close) {
    const it = frames.find(({ name }) => name === '발주 확인'), above = cards.find(({ id }) => id === 'd4'), own = cards.find(({ id }) => id === 'd5'), covered = above.y + above.height - it.box.y;
    assert.deepEqual(it.top, [true, true, true], `${zoom}: the top edge of "${it.name}" is seen (${it.fit}, ${covered.toFixed(1)}px under or over the card above)`);
    assert.ok(covered <= Math.max(0, FRAME_NAME.tightHeight - 60 * zoom) + 0.6 && !touches(it.box, own) && it.size >= 10.99, `${zoom}: ${it.fit} ${covered.toFixed(1)}px, ${it.size.toFixed(1)}px letters`);
    assert.equal(it.only, 60 * zoom < FRAME_NAME.rowHeight + FRAME_NAME.rowGap, `${zoom}: the buttons stay while the row fits`);
  }
});

test('pointed at, or reached with Tab, a card or a folded frame shows its whole name over what stands beside it, and moves nothing', async t => {
  const seen = {}, forced = {};
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(1280, 720);
      await session.exec(`document.documentElement.className = 'egd-design-virtual'; document.documentElement.setAttribute('data-egd-world-fixed-canvas', '1');
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style);
        document.body.innerHTML = '<div id="egd-canvas-viewport"><div id="egd-canvas-layer"></div></div>'; new Function(${JSON.stringify(pageScript)})(); window.block();`);
      const drawn = id => session.call(id => window.drawn(id), id), boxes = () => session.call(() => window.boxes());
      for (const [id, zoom, x, y, from = 0] of [['q1', 0.1, 50, 230], ['q3', 0.4, 840, 260], ['q5', 0.1, 450, 235], ['f7', 0.1, 626, 214], ['f7', 0.5, 150, 262, 5800]]) {
        await session.mouseMove(1270, 700); await session.call((at, from) => { window.look(at, 11900, from); }, zoom, from);
        const it = seen[`${id} at ${zoom}`] = { rest: await drawn(id), still: await boxes() };
        await session.mouseMove(x, y); it.pointed = await drawn(id); it.moved = await boxes() !== it.still;
        // On to the far end of the name, where another card lies under it.
        await session.mouseMove(it.pointed.x + it.pointed.width - 3, it.pointed.y + 7); it.over = await drawn(id);
        await session.mouseMove(1270, 700); it.left = await drawn(id);
        if (id === 'q5') continue;
        await session.call(id => window.before(id), id); await session.pressKey('Tab'); it.reached = await drawn(id);
        it.ring = await session.call(() => { const own = getComputedStyle(document.activeElement), probe = document.createElement('i'); probe.style.outline = 'var(--egd-focus-outline)'; document.body.append(probe); const { outlineWidth, outlineStyle, outlineColor } = getComputedStyle(probe), set = [outlineWidth, outlineStyle, outlineColor]; probe.remove(); return [[own.outlineWidth, own.outlineStyle, own.outlineColor], set]; });
        await session.call(() => document.activeElement.blur()); it.gone = await drawn(id);
      }
      // A screen set to forced colours draws no shadow, and the edge of a name is one.
      await session.setEmulatedMedia([{ name: 'forced-colors', value: 'active' }]);
      for (const [id, zoom, x, y, from] of [['q1', 0.1, 50, 230, 0], ['f7', 0.5, 150, 262, 5800]]) {
        await session.mouseMove(1270, 700); await session.call((at, from) => { window.look(at, 11900, from); }, zoom, from);
        const line = () => session.call(id => { const own = getComputedStyle(document.querySelector('#' + id + ' :is(.egd-card-far-name, .egd-entity-frame-title)'), '::after'); return own.content !== 'none' && parseFloat(own.borderTopWidth) > 0; }, id);
        const rest = await line(); await session.mouseMove(x, y); forced[id] = [rest, await line()];
      }
    }, { prefix: 'egdesk-far-names-pointed-', timeoutMs: 120000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(forced, { q1: [false, true], f7: [false, true] }, 'in forced colours too a name has its edge while it is pointed at');
  for (const [key, { rest, pointed, moved, over, left, reached = pointed, gone = rest, ring }] of Object.entries(seen)) {
    const [id] = key.split(' '), says = `${key}: ${JSON.stringify({ rest, pointed, over, left, reached, gone })}`;
    assert.ok(rest.shown === (id !== 'q5') && !(rest.shown && rest.whole), `cut, or waiting in its frame. ${says}`);
    for (const it of [pointed, reached]) assert.deepEqual([it.shown, it.whole, it.front, it.x, it.y, it.edge], [true, true, true, rest.x, rest.y, true], `all of the name, in front, from the same first letter, and with an edge: a name it covers in part does not read on from it. ${says}`);
    assert.notEqual(pointed.end, id, `under the added part the pointer meets what lies there. ${says}`);
    assert.equal(moved, false, `no card moves. ${says}`);
    // q1 takes the focus only here; a tile and a folded frame do so on the desk.
    if (ring && id !== 'q1') assert.deepEqual(ring[0], ring[1], `the edge of the name is not the ring of the focus: that one stays as it is everywhere. ${key}`);
    for (const it of [over, left, gone]) assert.deepEqual(it, rest, `it is gone with the pointer. ${says}`);
  }
});

test('the keyboard brings the whole name wherever it stops in a card, in a web page and on an area to scroll too, but not where one types, nor does a press', async t => {
  const TYPED = { input: '<input>', textarea: '<textarea></textarea>', editable: '<div contenteditable="true">a</div>' }, STOPS = { button: '<button>a</button>', link: '<a href="#a">a</a>', select: '<select><option>a</select>', summary: '<details><summary>a</summary></details>',
    item: '<div tabindex="0">a</div>', scroll: '<div style="overflow:auto"><p style="height:4000px">a</p></div>' };
  const focused = css.match(/\.egd-canvas-card:is\(\[data-egd-far-named="near"\], \[data-egd-far-named="cut"\]\):is\(:hover, :focus-visible, (.*)\) \.egd-card-far-name \{/)[1], seen = {};
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(1280, 720);
      await session.exec(`document.documentElement.className = 'egd-design-virtual'; document.documentElement.setAttribute('data-egd-world-fixed-canvas', '1');
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style);
        document.body.innerHTML = '<div id="egd-canvas-viewport"><div id="egd-canvas-layer"></div></div>'; new Function(${JSON.stringify(pageScript)})(); window.block();
        window.look(0.1, 11900, 0); document.querySelector('#q1 > .egd-desk-window-title').removeAttribute('tabindex');`);
      const now = () => session.call(() => [document.getElementById('q1').matches(':focus-within'), window.drawn('q1').whole]);
      for (const [kind, html] of Object.entries({ ...STOPS, ...TYPED })) {
        await session.mouseMove(1270, 700);
        const [x, y] = await session.call(html => {
          document.getElementById('it')?.remove(); const holder = document.createElement('div'); holder.id = 'it'; holder.innerHTML = html; document.getElementById('q1').append(holder);
          const it = holder.querySelector('summary') || holder.firstElementChild; it.style.cssText += ';position:absolute;z-index:9;left:60px;top:200px;width:500px;height:200px'; window.before('q1');
          const box = it.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2];
        }, html);
        const it = seen[kind] = { none: await now() }; await session.pressKey('Tab'); it.reached = await now(); await session.call(() => document.activeElement.blur());
        if (kind !== 'select') await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'egdesk-mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
        await session.mouseMove(1270, 700); it.pressed = await now();
        // A press leaves the focus of a few kinds where it was on a Mac.
        if (!it.pressed[0] && kind !== 'scroll') { await session.call(() => { const holder = document.getElementById('it'); (holder.querySelector('summary') || holder.firstElementChild).focus({ focusVisible: false }); }); it.pressed = await now(); }
        await session.call(() => document.activeElement.blur());
      }
      // The terminal is a page in a frame of the card: what is pressed or typed there does not bring the name.
      await session.call(() => { document.getElementById('it')?.remove(); const holder = document.createElement('div'); holder.id = 'it'; holder.innerHTML = '<iframe style="position:absolute;z-index:9;left:60px;top:200px;width:500px;height:200px" srcdoc="<button>a</button>"></iframe>'; document.getElementById('q1').append(holder); });
      for (let i = 0; i < 50 && !await session.call(() => !!document.querySelector('#it iframe').contentDocument?.querySelector('button')); i++) await new Promise(resolve => setTimeout(resolve, 100));
      seen.frame = { none: await now() }; await session.pressKey('Tab'); seen.frame.reached = await now(); await session.call(() => document.activeElement.blur());
      const [fx, fy] = await session.call(() => { window.before('q1'); const box = document.querySelector('#it iframe').getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; });
      await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'egdesk-mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', origin: 'viewport', x: Math.round(fx), y: Math.round(fy), duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
      await session.mouseMove(1270, 700); seen.frame.pressed = await now(); seen.frame.active = await session.call(() => document.activeElement.localName); await session.call(() => document.activeElement.blur());
      await session.call(() => document.querySelector('#it iframe').focus({ focusVisible: false })); seen.frame.called = await now(); await session.call(() => document.activeElement.blur());
      // The page of a web card is an element of the browser itself: here the one this page is in.
      await session.send('Marionette:SetContext', { value: 'chrome' });
      seen.page = (await session.send('WebDriver:ExecuteScript', { sandbox: 'system', args: [focused], script: `const [focused] = arguments, page = window.gBrowser.selectedBrowser;
        return Object.fromEntries(['KEY', 'MOUSE'].map(by => { Services.focus.clearFocus(window); const none = page.parentElement.matches(focused); Services.focus.setFocus(page, Services.focus['FLAG_BY' + by]); return [by, [none, document.activeElement === page, page.parentElement.matches(focused)]]; }));` })).value;
    }, { prefix: 'egdesk-far-names-stops-', timeoutMs: 120000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { page, frame, ...kinds } = seen, says = JSON.stringify(seen);
  for (const [kind, { none, reached, pressed }] of Object.entries(kinds)) {
    assert.deepEqual([none, reached], [[false, false], [true, kind in STOPS]], `${kind}: reached with Tab. ${says}`);
    assert.deepEqual(pressed, [kind !== 'scroll', false], `${kind}: pressed, and the pointer gone. ${says}`);
  }
  assert.deepEqual(page, { KEY: [false, true, true], MOUSE: [false, true, false] }, `a web page. ${says}`);
  assert.equal(frame.active, 'iframe', `a page in a frame is pressed. ${says}`);
  for (const how of ['none', 'pressed', 'called']) assert.equal(frame[how][1], false, `a page in a frame, ${how}. ${says}`);
});
