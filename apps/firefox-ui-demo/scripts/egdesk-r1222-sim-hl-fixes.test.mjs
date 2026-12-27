import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as Highlight from '../overlay/resources/EGDeskCardHighlight.sys.mjs';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => { try { return fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8'); } catch { return ''; } };
const source = read('JS/eg-desk-surface.uc.js');

async function inPage(t, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-hl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, `<!doctype html><html data-egd-edge-context-bar="1"><meta charset="utf-8"><body style="margin:0;font:16px/20px monospace">
<div id="egd-canvas-layer"><div id="chart" class="egd-canvas-card" data-widget-type="chart" style="position:absolute;left:40px;top:40px;width:400px;height:200px">
<div class="egd-card-body" style="padding:0 10px;height:200px;overflow:auto"><p id="intro">first words</p><p><span>total </span><b id="sum">12,800,000</b> won and some more words that wrap</p><div style="height:600px"></div></div></div></div>
<script type="module">${read('resources/EGDeskCardHighlight.sys.mjs')}
window.H = { createCardHighlights, captureAnchor, cleanAnchor, findText, textHash };</script>
<script type="module">${read('resources/EGDeskEdgeContextBar.sys.mjs')}
window.B = { createEdgeContextBar };</script></body></html>`);
  return withHeadlessGecko(async session => { await session.setViewport(900, 700); await session.navigate(`file://${file}`); return session.call(fn); });
}

test('a highlight inside a card stays on its words through move, resize, scroll and a rebuilt card, and leaves when the words do', async t => {
  const out = await inPage(t, async () => {
    const frames = async () => { await new Promise(r => setTimeout(r, 260)); for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
    const card = document.getElementById('chart'), body = card.firstElementChild, sum = () => document.getElementById('sum').getBoundingClientRect();
    const h = window.H.createCardHighlights({ document, askPage: () => null });
    const shape = document.createElement('div'); shape.id = 's1'; shape.className = 'egd-canvas-shape'; shape.style.position = 'absolute';
    const r = sum(), box = { left: r.left - 3, top: r.top - 2, right: r.right + 3, bottom: r.bottom + 2 };
    const anchor = await h.capture(card, box);
    await h.attach(card, shape, anchor);
    const off = () => { if (shape.hidden) return 'hidden'; const a = shape.getBoundingClientRect(), b = sum(); return Math.max(...['left', 'top', 'right', 'bottom'].map((k, i) => Math.abs(a[k] - (b[k] + [-3, -2, 3, 2][i])))) < 1.5; };
    const o = { text: JSON.stringify(anchor).includes('800'), drawn: off() };
    card.style.left = '200px'; card.style.top = '90px'; await frames(); o.moved = off();
    card.style.width = '150px'; await frames(); o.narrow = off(); card.style.width = '400px';
    body.scrollTop = 30; await frames(); o.scrolled = off();
    body.scrollTop = 500; await frames(); o.scrolledAway = off(); body.scrollTop = 0;
    document.getElementById('intro').textContent = 'other words before'; await frames(); o.wordsBefore = off();
    // Taller words above by a late style, with no change inside the card: seen on a restart, one table row off.
    const late = document.createElement('style'); late.textContent = '#intro{height:52px}'; document.head.appendChild(late); await frames(); o.lateLayout = off();
    body.innerHTML = body.innerHTML; await frames(); o.rebuilt = off();
    document.getElementById('sum').textContent = '99'; await frames(); o.changed = off();
    document.getElementById('sum').textContent = '12,800,000'; await frames(); o.returned = off();
    o.repeat = h.repeats(box, card, anchor) === shape;
    return o;
  });
  assert.deepEqual(out, { text: false, drawn: true, moved: true, narrow: true, scrolled: true, scrolledAway: 'hidden', wordsBefore: true, lateLayout: true, rebuilt: true, changed: 'hidden', returned: true, repeat: true });
});

test('a thin stroke through an amount marks the whole height of its words, not a line across them', async t => {
  const out = await inPage(t, async () => {
    const card = document.getElementById('chart'), r = document.getElementById('sum').getBoundingClientRect();
    const h = window.H.createCardHighlights({ document, askPage: () => null });
    const o = {};
    for (const [name, at] of [['high', 0.25], ['middle', 0.5], ['low', 0.75]]) {
      const shape = document.createElement('div'); shape.id = name; shape.className = 'egd-canvas-shape'; shape.style.position = 'absolute';
      const y = r.top + r.height * at, box = { left: r.left - 4, top: y - 1, right: r.right + 4, bottom: y + 1 }, anchor = await h.capture(card, box);
      await h.attach(card, shape, anchor);
      const a = shape.getBoundingClientRect();
      o[name] = [anchor?.length, a.top <= r.top + 0.6 && a.bottom >= r.bottom - 0.6, h.repeats(box, card, anchor) === shape];
      shape.remove();
    }
    return o;
  });
  assert.deepEqual(out, { high: [10, true, true], middle: [10, true, true], low: [10, true, true] });
});

test('the same words in another room or page are not marked, and a malformed saved place is refused', async t => {
  const out = await inPage(t, async () => {
    const card = document.getElementById('chart'); card.className = 'egd-canvas-card egd-chat-card'; card.firstElementChild.classList.add('egd-codex-messages');
    let room = 'a';
    const h = window.H.createCardHighlights({ document, askPage: () => null, chatRoom: () => room });
    const shape = document.createElement('div'); shape.id = 's1'; shape.className = 'egd-canvas-shape'; shape.style.position = 'absolute';
    const r = document.getElementById('sum').getBoundingClientRect();
    await h.attach(card, shape, await h.capture(card, r));
    const seen = [shape.hidden]; room = 'b'; await h.refresh(card); seen.push(shape.hidden); room = 'a'; await h.refresh(card); seen.push(shape.hidden);
    return { seen, bad: [null, {}, { page: 1, at: -1, length: 2, before: 0, hash: 1, leadHash: 1, pad: [0, 0, 0, 0] }, { page: 1, path: ['x'], part: [0, 0, 1, 1] }].map(window.H.cleanAnchor) };
  });
  assert.deepEqual(out, { seen: [false, true, false], bad: [null, null, null, null] });
});

test('the bar of a drawn highlight carries its name and one working way to delete it, and nothing that only a window can do', async t => {
  const out = await inPage(t, () => {
    const shape = document.createElement('div'); shape.className = 'egd-canvas-shape egd-canvas-shape-highlight'; shape.id = 'egd-shape-3'; shape.title = '강조';
    document.getElementById('egd-canvas-layer').appendChild(shape);
    let gone = 0;
    const bar = window.B.createEdgeContextBar({ document, getSelectedCards: () => [shape], resolveCard: () => shape, actions: { onDelete: () => { gone++; } } });
    bar.sync();
    const buttons = [...bar.getElement().querySelectorAll('button')], title = bar.getElement().querySelector('.egd-ecb-title')?.textContent;
    buttons.at(-1).click();
    return { title, buttons: buttons.map(b => b.textContent), gone };
  });
  assert.deepEqual(out, { title: '강조', buttons: ['지우기'], gone: 1 });
});

function stroke({ to, holds = () => true, anchor = { at: 1 }, repeated = null }) {
  const listeners = [], shapes = [], undo = [], attached = [], chosen = [];
  const on = (type, fn, capture) => listeners.push({ type, fn, capture: capture === true });
  const card = { id: 'c', isConnected: true, style: { zIndex: '40007' }, getBoundingClientRect: () => ({ left: 100, top: 100, right: 400, bottom: 300 }) };
  const state = { activeTool: 'highlight', panTarget: { x: 0, y: 0 }, zoomTarget: 1, zoom: 1, canvasConnectors: { isConnectMode: () => false }, recordAtomicUndoGroup: (...a) => undo.push(a),
    cardHighlights: { holds: (c, ...p) => holds(...p), capture: async () => anchor, repeats: () => repeated, attach: async (c, s, a) => { attached.push([c.id, a]); return true; } } };
  const layer = { appendChild: s => shapes.push(s), contains: () => true, querySelectorAll: () => [card] }, viewport = { addEventListener: on };
  const ctx = { state, Date, SurfaceState, layer, viewport, window: { addEventListener: on }, marquee: { style: {} }, document: { documentElement: { dataset: {} }, querySelectorAll: () => [], getElementById: () => null },
    setActiveEntity: s => chosen.push(s), finishCanvasLabelEdits() {}, resetWheelSession() {}, syncPanModeCursor() {}, shapeTypeForTool: () => 'highlight', activeToolIsShape: () => true, canvasMarquee: null,
    createCanvasShape: type => { const s = { type, id: 's', isConnected: true, style: {}, classList: { add() {}, remove() {} }, getBoundingClientRect: () => ({}), remove() { s.isConnected = false; shapes.splice(shapes.indexOf(s), 1); } }; return s; },
    updateCanvasShapeGeometry: (s, start, current) => Object.assign(s, { start, current }), updateCanvasPathGeometry() {}, serializeShapeState: s => ({ id: s.id }), markAgendaDirty() {}, viewportToCanvasPoint: (x, y) => ({ x, y }) };
  const slice = (from, end) => { const i = source.indexOf(from); return source.slice(i, source.indexOf(end, i)); };
  vm.runInNewContext(slice('    const beginCanvasPan = (ev) => {', '    // Global wheel capture:'), ctx);
  const fire = (type, x, y, buttons = 1) => {
    const inside = x >= 100 && x <= 400 && y >= 100 && y <= 300;
    const ev = { type, target: inside ? { closest: s => (s.includes('.egd-canvas-card') ? card : null) } : viewport, clientX: x, clientY: y, button: 0, buttons, preventDefault() {}, stopPropagation() { this.stopped = true; } };
    for (const capture of [true, false]) if (capture || !ev.stopped) for (const l of listeners) if (l.type === type && l.capture === capture) l.fn(ev);
  };
  fire('mousedown', 150, 150); fire('mousemove', ...to); const z = shapes[0].style.zIndex; fire('mouseup', ...to, 0);
  return new Promise(r => setTimeout(() => r({ shapes, undo, attached, chosen: chosen.at(-1), z }), 5));
}
const inside = (...points) => points.every(p => p.x <= 400 && p.y <= 300);

test('a stroke that begins and ends in one card is seen while drawn, kept in that card and undone in one step', async () => {
  const s = await stroke({ to: [220, 170], holds: inside });
  assert.deepEqual([s.attached, s.undo.length, s.shapes.length, s.z], [[['c', { at: 1 }]], 1, 1, '40007']);
  assert.match(s.shapes[0].id, /^s-h\w+$/, 'two windows never give two highlights one id');
  assert.deepEqual({ ...s.shapes[0].current }, { x: 220, y: 170 });
});
test('a stroke that leaves the card, or a card that cannot hold one, stays a Desk highlight', async () => {
  const out = await stroke({ to: [520, 170], holds: inside });
  assert.deepEqual([out.attached.length, out.undo.length, out.z], [0, 1, '39980']);
  const refused = await stroke({ to: [220, 170], anchor: null });
  assert.deepEqual([refused.attached.length, refused.undo.length, { ...refused.shapes[0].start }], [0, 1, { x: 88, y: 88 }]);
});
test('marking the same place again chooses the highlight already there instead of painting darker', async () => {
  const old = { id: 'old' }, s = await stroke({ to: [220, 170], repeated: old });
  assert.deepEqual([s.shapes.length, s.undo.length, s.chosen], [0, 0, old]);
});

test('deleting a highlight is one step that undo brings back and redo takes away again', () => {
  const cut = (from, to) => { const i = source.indexOf(from); return source.slice(i, source.indexOf(to, i)); };
  const live = new Map(), make = id => ({ id, isConnected: true, classList: { contains: c => c === 'egd-canvas-shape' }, remove() { this.isConnected = false; live.delete(id); } });
  live.set('egd-shape-3', make('egd-shape-3'));
  const recorded = [], state = { recordAtomicUndoGroup: (...a) => recorded.push(a) };
  const document = { querySelectorAll: () => [...live.values()], getElementById: id => live.get(id) || null };
  vm.runInNewContext(`${cut('  function deleteSelectedEntities() {', '  function clampNumber(')}\ndeleteSelectedEntities();`,
    { state, document, Date, setActiveEntity() {}, markAgendaDirty() {}, serializeShapeState: s => ({ id: s.id, type: 'highlight' }) });
  assert.deepEqual([live.size, recorded.length], [0, 1]);
  const shapes = JSON.parse(JSON.stringify(recorded[0][1].before.createdShapes));
  assert.deepEqual(shapes, [{ id: 'egd-shape-3', type: 'highlight' }]);
  vm.runInNewContext(cut('    state.applyAtomicUndoGroup = (payload) => {', '\n    };\n') + '\n    };', { state, document, restoreShapeFromState: s => live.set(s.id, make(s.id)), refreshDeskMinimap() {}, scheduleDeskSessionSave() {} });
  state.applyAtomicUndoGroup({ atomicUndoGroup: true, direction: 'undo', createdShapes: shapes });
  assert.equal(live.size, 1);
  state.applyAtomicUndoGroup({ atomicUndoGroup: true, direction: 'redo', removeShapeIds: ['egd-shape-3'] });
  assert.equal(live.size, 0);
});

const saved = (id, at) => ({ id, type: 'highlight', sourceRef: null, runtimeState: { transform: '' }, cardAnchor: { page: 1, at, length: 3, before: 0, hash: at, leadHash: at, pad: [0, 0, 0, 0] } });
const deskOf = (shapes, x = 0, more = {}) => ({ version: 1, savedAt: 1, desk: {}, agenda: { id: 'desk', memberCardIds: [] },
  cards: [{ id: 'c1', type: 'browser', geometry: { x, y: 0, width: 300, height: 200, zIndex: 10 }, sourceRef: null, runtimeState: { uri: 'https://example.test/' }, ...(shapes ? { shapes } : {}) }], shapes: [], ...more });
// Two windows open the same record; each changes its own copy and saves in turn.
function twoWindows(first, one, two) {
  let raw = JSON.stringify(first);
  const copies = new Map(), refused = [];
  const open = () => {
    const desk = JSON.parse(raw), recovery = Recovery.createDeskRecoveryStore({ read: k => copies.get(k) ?? null, write: (k, v) => copies.set(k, v), listKeys: () => [...copies.keys()] });
    const guard = Recovery.createDeskWindowGuard({ read: () => raw, recovery, notify: kept => refused.push(kept) });
    return { desk, save: vm.runInNewContext(`(${persist})`, { SurfaceState: { canPersistDeskSession: () => true }, state: { surface: {}, codex: {} }, document: { getElementById: () => ({}) },
      deskStoreSync: () => ({ windowGuard: guard, saveDesk() {} }), DESK_SESSION_PREF: 'desk', noteDeskRecord() {}, serializeDeskSnapshot: () => JSON.parse(JSON.stringify(desk)),
      writeSurfacePref: (_, snapshot) => { raw = JSON.stringify(snapshot); return true; } }) };
  };
  const a = open(), b = open();
  one(a.desk.cards[0], a.desk); a.save(); two(b.desk.cards[0], b.desk); b.save(); a.save(); b.save();
  return { cards: JSON.parse(raw).cards.map(c => [c.geometry.x, (c.shapes || []).map(s => s.id).sort()]), refused: refused.length };
}
const persistAt = source.indexOf('  function persistDeskSession('), persist = source.slice(persistAt, source.indexOf('\n  }', persistAt) + 4);
const move = x => card => { card.geometry.x = x; }, rest = () => {};

test('two windows: highlights on one card are joined one by one, and the card is never split over them', () => {
  const none = deskOf(), one = deskOf([saved('s1', 1)]);
  const add = (...marks) => card => { card.shapes = [...(card.shapes || []), ...marks]; }, wipe = card => { delete card.shapes; };
  assert.deepEqual(twoWindows(none, add(saved('s1', 1)), add(saved('s2', 9))), { cards: [[0, ['s1', 's2']]], refused: 0 }, 'different words');
  assert.deepEqual(twoWindows(one, move(50), move(100)), { cards: [[100, ['s1']]], refused: 0 }, 'the marked card moved in both');
  assert.deepEqual(twoWindows(one, wipe, rest), { cards: [[0, []]], refused: 0 }, 'deleted in the first, nothing in the second');
  assert.deepEqual(twoWindows(one, rest, wipe), { cards: [[0, []]], refused: 0 }, 'deleted in the second, nothing in the first');
  assert.deepEqual(twoWindows(one, wipe, move(70)), { cards: [[70, []]], refused: 0 }, 'deleted in one, moved in the other');
});

test('a highlight inside a card is saved without the place it is drawn at, so scrolling its page saves the same record', () => {
  const at = source.indexOf('  function cardAnnotationField(card) {'), body = source.slice(at, source.indexOf('\n  }\n', at) + 4);
  let y = 5;
  const env = { surfaceZones: {}, state: { cardHighlights: { marksOf: () => [{}] } }, serializeShapeState: () => ({ ...saved('s1', 1), geometry: { x: 10, y, width: 50, height: 20, zIndex: 0 }, cardId: 'c1' }) };
  const field = () => JSON.parse(JSON.stringify(vm.runInNewContext(`${body}\ncardAnnotationField({})`, env)));
  const before = field(); y = -400;
  assert.deepEqual(before, { shapes: [saved('s1', 1)] });
  assert.deepEqual(field(), before);
  // So a window that only scrolled has nothing to say against a window that deleted.
  assert.deepEqual(twoWindows(deskOf(before.shapes), card => { delete card.shapes; }, card => { card.shapes = field().shapes; }), { cards: [[0, []]], refused: 0 });
});

test('a recovery copy that differs only in place is the same card, and one with a highlight the Desk lacks is kept apart', () => {
  const ids = (incoming, current) => Recovery.prepareDeskRecoveryMerge(incoming, current).cards.map(c => c.id === 'c1');
  assert.deepEqual(ids(deskOf([saved('s1', 1)]), deskOf([saved('s1', 1)], 40)), [true]);
  assert.deepEqual(ids(deskOf([saved('s1', 1)]), deskOf(undefined, 40)), [false]);
});

test('an older record with no highlights inside cards, or with Desk highlights only, is joined as before', () => {
  const desk = { id: 'egd-shape-3', type: 'highlight', geometry: { x: 5, y: 5, width: 90, height: 40, zIndex: 39980 }, sourceRef: null, runtimeState: { transform: '' } };
  let kept;
  const out = twoWindows(deskOf(undefined, 0, { shapes: [desk] }), move(30), (card, d) => { kept = d.shapes; });
  assert.deepEqual([out, kept], [{ cards: [[30, []]], refused: 0 }, [desk]]);
  assert.deepEqual(Recovery.prepareDeskRecoveryMerge(deskOf(), deskOf(undefined, 40)).cards, deskOf().cards);
});

const follow = `const card = document.getElementById('chart'), body = card.firstElementChild;
  const frames = async () => { await new Promise(r => setTimeout(r, 260)); for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
  const mark = async (h, r, change = a => a) => { const s = document.createElement('div'); s.id = 'm' + Math.random(); s.className = 'egd-canvas-shape'; s.style.position = 'absolute';
    await h.attach(card, s, change(await h.capture(card, r))); return s; };
  const on = (s, r) => { if (s.hidden) return 'hidden'; const a = s.getBoundingClientRect(); return Math.abs(a.top - r.top) < 2 && Math.abs(a.left - r.left) < 2; };`;
const inFollow = (t, code) => inPage(t, new Function(`return (async () => { ${follow}\n${code} })()`));

test('a highlight on a picture is not given to another picture that takes its place', async t => {
  const out = await inFollow(t, `
    const pic = (c, alt = '') => '<img alt="' + alt + '" style="display:block;width:60px;height:30px" src="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2260%22 height=%2230%22><rect width=%2260%22 height=%2230%22 fill=%22' + c + '%22/></svg>">';
    body.innerHTML = pic('red') + pic('blue'); await frames();
    const h = window.H.createCardHighlights({ document, askPage: () => null }), at = i => body.children[i].getBoundingClientRect();
    const s = await mark(h, at(1)), old = await mark(h, at(1), a => { const { what, ...rest } = a; return rest; });
    const o = { drawn: on(s, at(1)) };
    body.insertAdjacentHTML('afterbegin', pic('green')); await frames(); o.inserted = on(s, at(1)); o.oldRecord = on(old, at(1));
    body.firstElementChild.remove(); await frames(); o.back = on(s, at(1));
    body.children[1].alt = 'other'; await frames(); o.otherWords = on(s, at(1));
    return o;`);
  assert.deepEqual(out, { drawn: true, inserted: 'hidden', oldRecord: true, back: true, otherWords: 'hidden' });
});

test('a highlight the page does not answer for is hidden until the page answers again', async t => {
  const out = await inFollow(t, `
    card.className = 'egd-canvas-card egd-browser-card'; delete card.dataset.widgetType; card._xulBrowser = body;
    const s = document.createElement('div'); s.id = 's1'; s.className = 'egd-canvas-shape'; s.style.position = 'absolute';
    let answer = [{ id: 's1', box: { left: .1, top: .1, right: .3, bottom: .2 } }];
    const h = window.H.createCardHighlights({ document, askPage: async () => answer });
    await h.attach(card, s, { page: 1, at: 0, length: 3, before: 0, hash: 1, leadHash: 1, pad: [0, 0, 0, 0] });
    const seen = [s.hidden], here = answer;
    for (const next of [[], here, null]) { answer = next; await h.refresh(card); seen.push(s.hidden); }
    answer = here; await h.refresh(card); body.dispatchEvent(new CustomEvent('egd-highlights-moved', { detail: [] })); seen.push(s.hidden);
    return seen;`);
  assert.deepEqual(out, [false, true, false, true, true]);
});

test('short words marked in one row never move to the same words in another row', async t => {
  const out = await inFollow(t, `
    const row = (name, sum) => '<tr><td>' + name + '</td><td><i>₩</i><b>' + sum + '</b></td></tr>';
    body.innerHTML = '<p>견적 안내 첫 줄</p><table>' + row('제어반 교체', '9,000') + row('배송비', '3,000') + '</table><p id="end">끝</p>';
    const h = window.H.createCardHighlights({ document, askPage: () => null }), sum = i => body.querySelectorAll('b')[i].getBoundingClientRect();
    const s = await mark(h, sum(1)), o = { drawn: on(s, sum(1)) }, tb = body.querySelector('tbody');
    tb.insertAdjacentHTML('afterbegin', row('센서', '1,000')); await frames(); o.rowAbove = on(s, sum(2));
    tb.insertAdjacentHTML('beforeend', row('할인', '3,000')); await frames(); o.sameBelow = on(s, sum(2));
    const mine = body.querySelectorAll('b')[2]; mine.textContent = ''; await frames(); o.cleared = on(s, sum(3));
    mine.textContent = '3,000'; await frames(); o.returned = on(s, sum(2));
    return o;`);
  assert.deepEqual(out, { drawn: true, rowAbove: true, sameBelow: true, cleared: 'hidden', returned: true });
});

test('a short place is found only after its own words, also in an older record; a long one is still found by itself', () => {
  const anchor = (text, at, length) => { const before = Math.min(32, at); return { at, length, before, hash: Highlight.textHash(text, at, at + length), leadHash: Highlight.textHash(text, at - before, at + length) }; };
  const text = '합계 12,000원 배송비 3,000원 합계 9,000원 끝', a = anchor(text, text.indexOf('3,000'), 5);
  assert.equal(Highlight.findText(text, a), a.at);
  assert.equal(Highlight.findText(text.replace('배송비 3,000원', '배송비 무료') + ' 할인 3,000원', a), -1);
  const talk = '네 알겠습니다 네 확인', first = anchor(talk, 0, 1);
  assert.equal(Highlight.findText(talk, first), 0);
  assert.equal(Highlight.findText('안녕하세요 네 ' + talk, first), -1);
  const long = '이번 견적에는 설치비와 시운전 비용이 모두 포함되어 있습니다', b = anchor('앞 줄 ' + long, 4, long.length);
  assert.equal(Highlight.findText('바뀐 앞의 줄 ' + long, b), 8);
});

test('a highlight on a picture without an address goes to no other picture when one is put before it', async t => {
  const out = await inFollow(t, `
    const h = window.H.createCardHighlights({ document, askPage: () => null }), o = {}, box = 'display:block;width:60px;height:30px;';
    const kinds = { canvas: () => '<canvas width="60" height="30" style="' + box + '"></canvas>', svg: () => '<svg width="60" height="30" style="' + box + '"></svg>', video: () => '<video style="' + box + '"></video>',
      painted: c => '<div style="' + box + 'background-image:linear-gradient(' + c + ',' + c + ')"></div>', wrapped: () => '<div><canvas width="60" height="30" style="' + box + '"></canvas></div>' };
    for (const [name, pic] of Object.entries(kinds)) {
      body.innerHTML = '<section>' + pic('red') + pic('blue') + '</section>'; await frames();
      const list = body.firstElementChild, at = i => list.children[i].getBoundingClientRect(), s = await mark(h, at(1)), seen = [on(s, at(1))];
      list.insertAdjacentHTML('afterbegin', pic('green')); await frames(); seen.push(on(s, at(1)));
      list.firstElementChild.remove(); await frames(); seen.push(on(s, at(1)));
      o[name] = seen; s.remove();
    }
    return o;`);
  const kept = [true, 'hidden', true];
  assert.deepEqual(out, { canvas: kept, svg: kept, video: kept, painted: kept, wrapped: kept });
});

test('a picture without an address is told by the words by it, so another row elsewhere does not hide its highlight', async t => {
  const out = await inFollow(t, `
    const row = name => '<li><canvas width="60" height="30" style="display:block;width:60px;height:30px"></canvas>' + name + '</li>';
    body.innerHTML = '<ul style="margin:0">' + row('하늘테크') + row('바다산업') + '</ul>'; await frames();
    const h = window.H.createCardHighlights({ document, askPage: () => null }), ul = body.firstElementChild, at = i => ul.children[i].firstElementChild.getBoundingClientRect();
    const s = await mark(h, at(1)), o = { drawn: on(s, at(1)) };
    ul.insertAdjacentHTML('beforeend', row('한빛전기')); await frames(); o.after = on(s, at(1));
    ul.insertAdjacentHTML('afterbegin', row('새 업체')); await frames(); o.before = on(s, at(1));
    ul.firstElementChild.remove(); await frames(); o.back = on(s, at(1));
    ul.insertAdjacentHTML('afterbegin', row('바다산업')); ul.insertBefore(ul.children[2], ul.children[1]); ul.children[2].remove(); await frames(); o.twin = on(s, at(1));
    return o;`);
  assert.deepEqual(out, { drawn: true, after: true, before: 'hidden', back: true, twin: 'hidden' });
});

test('a picture whose address is only signed anew keeps its highlight; another picture number does not', async t => {
  const out = await inFollow(t, `
    const pic = (q, alt = '견적 도면') => '<img alt="' + alt + '" style="display:block;width:60px;height:30px" src="about:blank/plan.png' + q + '">';
    body.innerHTML = pic('?id=1&sig=aaaaaaaaaaaaaaaa'); await frames();
    const h = window.H.createCardHighlights({ document, askPage: () => null }), at = () => body.children[0].getBoundingClientRect(), s = await mark(h, at()), o = { drawn: on(s, at()) };
    const show = async html => { body.innerHTML = html; await frames(); return on(s, at()); };
    o.signedAgain = await show(pic('?id=1&sig=bbbbbbbbbbbbbbbb'));
    o.otherNumber = await show(pic('?id=2&sig=bbbbbbbbbbbbbbbb'));
    o.otherWords = await show(pic('?id=1&sig=bbbbbbbbbbbbbbbb', '다른 도면'));
    o.two = await show(pic('?id=1&sig=cccccccccccccccc') + pic('?id=1&sig=bbbbbbbbbbbbbbbb'));
    return o;`);
  assert.deepEqual(out, { drawn: true, signedAgain: true, otherNumber: 'hidden', otherWords: 'hidden', two: 'hidden' });
});
