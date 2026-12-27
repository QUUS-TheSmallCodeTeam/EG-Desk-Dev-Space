// An answer is picked up by hand and laid on the Desk: the real gesture, the real place and the real card opening, on a stand-in page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };
const code = cut('  // The empty Desk under the pointer:', '  // Cycle 8. A newer version of a published result');
const SIZE = { width: 560, height: 400 }, BOX = { left: 100, top: 100, width: 400, height: 200 };

function page({ zoom = 1, pan = { x: 0, y: 0 }, reduce = false, open = null } = {}) {
  const listeners = new Map(), timers = new Map(), held = [], drops = [], marks = new Set(), selection = { cleared: 0 };
  let now = 0, ids = 0;
  const node = (extra = {}) => ({ style: {}, isConnected: true, offsetWidth: BOX.width, closest: () => null, setAttribute() {}, removeAttribute() {}, classList: { contains: () => false }, querySelectorAll: () => [], getBoundingClientRect: () => BOX, ...extra });
  const words = node(), link = node({ closest: () => link });
  const bubble = node({ addEventListener: (type, fn) => { bubble.press = fn; }, cloneNode: () => node() });
  const viewport = { contains: hit => hit?.desk === true }, empty = { desk: true, closest: () => null }, card = { desk: true, closest: () => card };
  const doc = { under: empty, getElementById: () => viewport, elementFromPoint: () => doc.under, querySelectorAll: () => (open ? [open] : []), documentElement: { appendChild: sheet => { held.push(sheet); }, setAttribute: name => { marks.add(name); }, removeAttribute: name => { marks.delete(name); } } };
  const window = { setTimeout: (fn, ms) => { timers.set(++ids, { fn, at: now + ms }); return ids; }, clearTimeout: id => timers.delete(id), getSelection: () => ({ removeAllRanges: () => { selection.cleared++; } }),
    addEventListener: (type, fn, { signal }) => { const row = { fn, signal }; listeners.set(type, [...(listeners.get(type) || []), row]); } };
  const el = (tag, props) => { const sheet = node({ ...props, remove() { sheet.isConnected = false; } }); if (!reduce) sheet.animate = frames => { sheet.back = frames; const run = {}; queueMicrotask(() => run.onfinish?.()); return run; }; return sheet; };
  const state = { panTarget: pan, zoomTarget: zoom, activeTool: 'select' };
  const { holdAnswer, answerDropPlacement } = new Function('state', 'window', 'document', 'el', 'prefersReducedMotion', 'viewportToCanvasPoint', 'resolveCanvasCardPlacement', 'Date', `${code}\nreturn { holdAnswer, answerDropPlacement };`)(
    state, window, doc, el, () => reduce, new Function('state', `${cut('  function viewportToCanvasPoint(', '  function activeToolIsShape(')} return viewportToCanvasPoint;`)(state), () => ({ x: 1, y: 1, ...SIZE }), { now: () => now });
  const made = { animate(frames) { made.frames = frames; } };
  holdAnswer(bubble, hand => { drops.push(answerDropPlacement(hand)); return open || made; });
  const send = (type, extra = {}) => { const ev = { type, pointerId: 1, prevented: false, stopped: false, preventDefault() { ev.prevented = true; }, stopImmediatePropagation() { ev.stopped = true; }, ...extra };
    for (const { fn, signal } of listeners.get(type) || []) if (!signal.aborted) fn(ev); return ev; };
  return { held, drops, marks, selection, made, doc, card, words, link, bubble, state, send, busy: ms => { now += ms; },
    press: (target, x = 200, y = 150, extra = {}) => bubble.press({ target, button: 0, isPrimary: true, pointerType: 'mouse', pointerId: 1, clientX: x, clientY: y, ...extra }),
    move: (x, y) => send('pointermove', { clientX: x, clientY: y }), up: (x, y) => send('pointerup', { clientX: x, clientY: y }), key: key => send('keydown', { key }),
    wait: ms => { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } } };
}

test('laid on the empty Desk, the card lies where the hand let go, at 50%, 100% and 150%', () => {
  for (const zoom of [0.5, 1, 1.5]) for (const pan of [{ x: 0, y: 0 }, { x: -340, y: 125 }]) {
    const p = page({ zoom, pan }); p.press(p.words); p.wait(450); p.move(700, 500); p.up(900, 620);
    assert.equal(p.drops.length, 1);
    const [drop] = p.drops, seen = { x: (drop.x + drop.width * 0.25) * zoom + pan.x, y: (drop.y + drop.height * 0.25) * zoom + pan.y };
    assert.ok(Math.abs(seen.x - 900) <= zoom && Math.abs(seen.y - 620) <= zoom, `${zoom}: ${JSON.stringify(seen)}`);
    assert.deepEqual([drop.width, drop.height, drop.inView, p.state], [SIZE.width, SIZE.height, true, { panTarget: pan, zoomTarget: zoom, activeTool: 'select' }], 'the camera stays');
    assert.equal(p.held[0].isConnected, false, 'the sheet is gone: the card lies there');
    assert.equal(p.made.frames.length, 2, 'it settles');
  }
});

test('words are selected as ever: a drag at once, a click, a link and a held key never pick the answer up', () => {
  const p = page(); p.press(p.words); const ev = p.move(230, 150); p.wait(500); p.up(900, 600);
  assert.deepEqual([p.held.length, p.drops.length, p.selection.cleared, ev.prevented, p.send('mousemove').prevented, p.send('selectstart').prevented], [0, 0, 0, false, false, false]);
  p.press(p.words); p.wait(400); p.up(200, 150); p.wait(500);
  p.press(p.link); p.wait(500);
  for (const extra of [{ shiftKey: true }, { button: 2 }, { pointerType: 'touch' }]) { p.press(p.words, 200, 150, extra); p.wait(500); }
  assert.deepEqual([p.held.length, p.drops.length], [0, 0]);
  // Held still, a trembling hand included, it comes up after 450 ms, so a slow hand can still start selecting; the edge around the words comes along at once.
  p.press(p.words); p.move(202, 151); p.wait(449); assert.equal(p.held.length, 0); p.wait(1); assert.deepEqual([p.held.length, p.marks.size], [1, 1]);
  assert.equal(p.send('mousemove').prevented, true, 'no selection while it is held');
  const q = page(); q.press(q.bubble); q.move(208, 150); assert.equal(q.held.length, 1);
});

test('a slow hand selects words: the answer comes up only once the hand is still', () => {
  const p = page(); p.press(p.words);
  for (const x of [201, 202, 203, 204]) { p.wait(300); p.move(x, 150); }
  p.wait(300); assert.equal(p.held.length, 0, '1 px every 0.3 s is a hand on its way'); p.move(205, 150); p.wait(2000); assert.equal(p.held.length, 0); p.up(260, 150);
  const q = page(); q.press(q.words); // a hand that trembles in place still picks it up
  for (let i = 0; i < 5; i++) { q.wait(100); q.move(200 + (i % 2) * 2, 150); }
  assert.equal(q.held.length, 0); q.wait(200); assert.equal(q.held.length, 1);
});

test('a Desk that was busy reads what the hand did before it takes that for holding still', () => {
  const p = page(); p.press(p.words); p.busy(700); p.wait(0); assert.equal(p.held.length, 0); p.move(230, 150); p.wait(500); assert.equal(p.held.length, 0); p.up(230, 150);
  const q = page(); q.press(q.words); q.busy(700); q.wait(0); q.wait(450); assert.equal(q.held.length, 1, 'held still all along, it comes up');
});

test('beside the words the answer comes along at once, and a plain press there only lets go of what was selected', () => {
  const p = page(); p.doc.caretPositionFromPoint = () => ({ offsetNode: { nodeType: 1 }, offset: 0 }); p.doc.createRange = () => ({}); // nothing is written there
  p.press(p.words); p.up(200, 150); assert.deepEqual([p.held.length, p.selection.cleared], [0, 1]);
  p.press(p.words); p.move(208, 150); assert.equal(p.held.length, 1, 'no waiting'); p.up(900, 620); assert.equal(p.drops.length, 1);
  const { state, ...q } = page(); Object.assign(q.doc, { caretPositionFromPoint: p.doc.caretPositionFromPoint, createRange: p.doc.createRange }); q.press(q.link); q.move(230, 150); assert.equal(q.held.length, 0, 'a link stays a link');
});

test('only the select tool picks an answer up: a highlight across the words and the Desk drawn along with Space are left alone', () => {
  for (const other of [{ activeTool: 'highlight' }, { activeTool: 'hand' }, { panModifier: true }, { canvasConnectors: { isConnectMode: () => true } }]) {
    const p = page(); Object.assign(p.state, other);
    p.press(p.bubble); p.move(230, 150); p.up(900, 600); p.press(p.words); p.wait(500); p.up(200, 150);
    assert.deepEqual([p.held.length, p.drops.length], [0, 0], JSON.stringify(other));
  }
  const p = page(); p.press(p.words); p.state.panModifier = true; p.wait(500); assert.equal(p.held.length, 0, 'Space pressed while the hand rests');
});

test('Escape, the conversation and another card take nothing: the sheet goes back', async () => {
  const p = page(); p.press(p.words); p.wait(450); p.move(700, 500);
  const esc = p.key('Escape'); assert.deepEqual([esc.prevented, esc.stopped], [true, true], 'nothing else closes with it');
  assert.match(p.held[0].back[1].translate, /^90px 90px$/, 'to where it lay, its margin around it'); await null; assert.equal(p.held[0].isConnected, false);
  p.up(700, 500); assert.equal(p.drops.length, 0);
  assert.equal(p.key('Escape').stopped, false, 'Escape is free again');
  for (const under of [p.card, null, { desk: false, closest: () => null }]) { p.doc.under = under; p.press(p.words); p.wait(450); p.move(300, 300); p.up(300, 300); }
  assert.equal(p.drops.length, 0);
});

test('held, it lies as much higher as a card in hand and follows the hand: no lean, no growing, the same shadow; with less motion it lies flat', () => {
  for (const reduce of [false, true]) {
    const p = page({ reduce }); p.press(p.words); p.wait(450); p.move(206, 150); p.move(260, 170);
    const { translate, rotate, scale, boxShadow } = p.held[0].style;
    assert.deepEqual([translate, rotate, scale, boxShadow], [reduce ? '150px 110px' : '150px 107px', undefined, undefined, 'var(--egdv-shadow-lift, var(--egd-card-shadow-active))']);
    p.up(900, 600); assert.deepEqual([p.drops.length, p.made.frames], [1, reduce ? undefined : [{ boxShadow, translate: '0 -3px' }, { translate: '0 0' }]]);
  }
});

test('the answer that already has its card brings that card to where it was laid; the camera does not move', () => {
  const open = { classList: { contains: () => false }, getBoundingClientRect: () => ({ left: 40, top: 60 }) }, p = page({ open });
  p.press(p.words); p.wait(450); p.move(700, 500); p.up(900, 620);
  assert.deepEqual([p.held[0].back[1].translate, p.held[0].back[1].opacity], [p.held[0].back[0].translate, 0], 'the sheet fades where it was laid: the card comes there');
  const docked = { ...open, classList: { contains: name => name === 'egd-side-dock-card' } }, q = page({ open: docked });
  q.press(q.words); q.wait(450); q.move(700, 500); q.up(900, 620);
  assert.match(q.held[0].back[1].translate, /^30px 50px$/, 'in the side panel it stays: the sheet goes to it');
  const steps = [], at = { x: 10, y: 20, width: 300, height: 200, zIndex: 3 };
  const move = (card, fullscreen = false) => new Function('isCardFullscreen', 'persistentEntityGeometry', 'state', 'applyPersistentEntityGeometry', 'markAgendaDirty', 'cardTravel', `${cut('  function bringCardToDrop(', '  // Cycle 8. A newer version')} return bringCardToDrop;`)(
    () => fullscreen, () => at, { canvasLayoutHistory: { record: step => steps.push(step) }, canvasConnectors: { syncAll: () => steps.push('lines') } }, (_card, geometry) => steps.push(geometry), what => steps.push(what), () => () => steps.push('travels'))(
    { id: 'c', dataset: {}, ...card }, { x: 500, y: 400, width: 560, height: 400, dropped: { atX: 0.5, atY: 0.25 } });
  assert.equal(move(open), true);
  const after = { ...at, x: 630, y: 450 };
  assert.deepEqual(steps, [{ label: 'move', items: [{ id: 'c', before: at, after }] }, after, 'lines', 'move-card', 'travels'], 'one step to undo, held at the same point of it, its size kept, the lines drawn to it along');
  steps.length = 0; assert.deepEqual([move(docked), move(open, true), move({ ...open, dataset: { jointManaged: 'true' } })], [false, false, false]); assert.deepEqual(steps, []);
  const reveals = [], brought = [], spawn = new Function('ChatState', 'makeSourceRef', 'focusOpenSourceCard', 'revealOpenCanvasCard', 'bringCardToDrop', `${cut('  function spawnResultCard(', '  // Phase 1 (Briefing-as-Principle)')} return spawnResultCard;`)(
    ChatState, () => ({}), () => open, card => reveals.push(card), (card, place) => brought.push(place));
  const record = ChatState.resultCardRecord({ id: 'room', title: '방', messages: [] }, { id: 'm', role: 'assistant', status: 'complete', content: '답', answerId: 'a', runId: 'r', conversationId: 'c' }, { now: 1 });
  const place = { dropped: { atX: 0, atY: 0 } };
  assert.ok(record); assert.equal(spawn({ record, workPlacement: place }), open); assert.deepEqual([reveals.length, brought], [0, [place]]);
  assert.equal(spawn({ record }), open); assert.deepEqual([reveals.length, brought.length], [1, 1], 'the button brings it into view as before');
});

test('the drop opens the card through the button\'s own path, at once at the chosen place, and ⌘Z knows it', () => {
  const made = [], place = { x: 5, y: 6, dropped: { atX: 0, atY: 0 } };
  const open = new Function('ChatState', 'codexMessageAuthorLabel', 'boardNotice', 'spawnResultCard', 'state', `${cut('  function openAnswerResultCard(', '  // The empty Desk under the pointer:')} return openAnswerResultCard;`)(
    { resultCardRecord: () => ({ source: {} }) }, () => '', () => {}, options => { made.push(options); return { id: 'card' }; }, { resultCardPlacement: () => { throw new Error('no waiting'); } });
  assert.deepEqual(open({}, {}, { workPlacement: place }), { id: 'card' }); assert.equal(made[0].workPlacement, place);
  const lay = cut('holdAnswer(bubble, hand => {', "              if (message.role === 'user' && ['submitting'").replace(/^holdAnswer\(bubble, /, 'return (').replace(/\);\s*$/, ');');
  const steps = [], run = new Function('reopenOpened', 'openAnswerResultCard', 'answerDropPlacement', 'thread', 'message', lay)(
    () => { steps.push('before'); return id => steps.push(id); }, (thread, message, options) => { steps.push(options.workPlacement); return { id: 'card' }; }, () => place, {}, {});
  run({}); assert.deepEqual(steps, ['before', place, 'card'], 'recorded as opened by the person');
});

test('the new card is the sheet that was in the hand: its width, as high as its words, and the held word stays under the hand', () => {
  const fit = new Function(`${cut('  function fitCardToPaper(', '  // The answer already has its card on the Desk:')} return fitCardToPaper;`)();
  // The words stand 15 px in and 90 px down in the card; its frame takes 30 px of the width and 40 px of the height.
  const lay = (words, { zoom = 1, paper = { width: 350, height: Math.min(words, 420) }, atX = 0.4, atY = 0.5, hidden = false } = {}) => {
    const px = key => parseFloat(card.style[key]), card = { style: {}, get offsetWidth() { return px('width'); }, get offsetHeight() { return px('height'); },
      getBoundingClientRect: () => ({ left: px('left') * zoom, top: px('top') * zoom, width: px('width') * zoom }) };
    const body = { get clientHeight() { return hidden ? 0 : px('height') - 40; }, get scrollHeight() { return Math.max(px('height') - 40, words + 62); } };
    const text = { get offsetWidth() { return px('width') - 30; }, getBoundingClientRect: () => ({ left: (px('left') + 15) * zoom, top: (px('top') + 90) * zoom }) };
    const place = { x: 1000 - atX * 560, y: 700 - atY * 560, width: 560, height: 560, dropped: { atX, atY, ...(paper && { paper }) } };
    Object.assign(card.style, { left: `${place.x}px`, top: `${place.y}px`, width: '560px', height: '560px' });
    fit({ root: card, minSize: { width: 320, height: 140 }, slots: { content: body } }, text, place);
    return ['left', 'top', 'width', 'height'].map(px);
  };
  for (const zoom of [0.5, 1, 1.5]) assert.deepEqual(lay(200, { zoom }), [1000 - 15 - 140, 700 - 90 - 100, 380, 302], `at ${zoom}`);
  assert.deepEqual(lay(20).slice(2), [380, 140], 'a short answer is a short sheet');
  assert.deepEqual(lay(20, { paper: { width: 70, height: 20 }, atY: 0 }), [1000 - 15 - 28, 700 - 90, 320, 140], 'a few words keep a card that can be read and held');
  assert.deepEqual(lay(3000).slice(2), [380, 560], 'a long one is no higher than before and scrolls');
  assert.equal(lay(3000, { atY: 1, paper: { width: 350, height: 600 } })[1], 700 - 548, 'the hand is still on the card');
  for (const usual of [{ paper: null }, { hidden: true }]) assert.deepEqual(lay(200, usual).slice(2), [560, 560], 'nothing to measure: the usual size');
});

test('a hand that starts a little before the first letter selects: only the outer margin of the sheet picks the answer up', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const [, margin, padding] = /\[data-egd-answer-sheet\] > \.egd-codex-bubble-content \{ box-sizing: content-box; margin: ([^;]+); padding: ([^;]+); \}/.exec(css) || [];
  assert.equal(padding, '4px 4px 0'); assert.equal(margin, '-4px -4px 0', 'the words stay where they were and keep their width');
  const [, top, side] = /\[data-egd-answer-sheet\]::before \{[^}]*inset: -(\d+)px -(\d+)px -\d+px;/.exec(css) || [];
  assert.ok(Number(top) > 4 && Number(side) > 4, 'a margin is left to take it by');
});
