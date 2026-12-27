// A room is picked up from the list and laid on the Desk: the real gesture, and what it does with the one Chat card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };
const BOX = { left: 700, top: 100, width: 300, height: 60 };

function page() {
  const listeners = new Map(), timers = [], held = [], laid = [];
  const node = (extra = {}) => ({ style: {}, isConnected: true, offsetWidth: BOX.width, closest: () => null, setAttribute(name) { this.mark = name; }, removeAttribute() {}, classList: { contains: () => false }, querySelectorAll: () => [], getBoundingClientRect: () => BOX, ...extra });
  const row = node({ closest: () => row, cloneNode: () => node(), addEventListener: (type, fn) => { row.press = fn; } });
  const face = node({ closest: () => row }), menu = node({ closest: () => menu });
  const doc = { desk: true, getElementById: () => ({ contains: () => doc.desk, focus: () => { doc.activeElement = 'the Desk'; } }), elementFromPoint: () => node(), querySelectorAll: selector => { doc.asked = selector; return []; }, documentElement: { appendChild: sheet => held.push(sheet), setAttribute() {}, removeAttribute() {} } };
  const window = { AbortController, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: id => { if (id) timers[id - 1] = null; }, getSelection: () => null,
    addEventListener: (type, fn, { signal }) => listeners.set(type, [...(listeners.get(type) || []), { fn, signal }]) };
  const el = (tag, props) => { const sheet = node({ ...props, remove() { sheet.isConnected = false; }, animate: () => ({}) }); return sheet; };
  const { hold, glide } = new Function('window', 'document', 'el', 'prefersReducedMotion', 'ambientChromeHeldPress', 'state', `${cut('  // The empty Desk under the pointer:', '  // The card lies under the hand as the sheet did')}\nreturn { hold: holdAnswer, glide: () => ambientChromeHeldPress };`)(window, doc, el, () => false, 'its card', { activeTool: 'select' });
  hold(row, hand => { laid.push(hand); return node(); }, { row: true, cards: '.egd-chat-card' });
  const send = (type, extra = {}) => { const ev = { type, pointerId: 1, prevented: false, stopped: false, preventDefault() { ev.prevented = true; }, stopImmediatePropagation() { ev.stopped = true; }, ...extra };
    for (const { fn, signal } of listeners.get(type) || []) if (!signal.aborted) fn(ev); return ev; };
  return { held, laid, glide, doc, row, face, menu, send, flush: () => { for (const timer of timers.splice(0)) if (timer?.ms === 0) timer.fn(); },
    press: target => row.press({ target, button: 0, isPrimary: true, pointerType: 'mouse', pointerId: 1, clientX: 760, clientY: 130, timeStamp: 0 }),
    move: (x, y) => send('pointermove', { clientX: x, clientY: y }), up: (x, y) => send('pointerup', { clientX: x, clientY: y }) };
}

test('a plain press opens the room as ever; its menu is not a handle', () => {
  const p = page();
  assert.notEqual(p.row.mark, 'data-egd-answer-sheet');
  p.press(p.face); p.move(762, 131); p.up(762, 131);
  assert.deepEqual([p.held.length, p.laid.length, p.send('click').stopped, p.glide()], [0, 0, false, 'its card']);
  p.press(p.menu); p.move(400, 300);
  assert.equal(p.held.length, 0);
});

test('a hand that shook while it pressed did press; held long, or drawn farther and brought back, it did not', () => {
  const p = page(); p.press(p.face); p.move(768, 136); assert.equal(p.held.length, 1);
  assert.equal(p.up(766, 134).stopped, false);
  assert.deepEqual([p.held[0].isConnected, p.laid.length, p.send('click').stopped, p.glide()], [false, 0, false, 'its card']);
  p.doc.desk = false; p.press(p.face); p.move(768, 136); p.send('pointerup', { clientX: 766, clientY: 134, timeStamp: 1500 });
  assert.deepEqual([p.send('click').stopped, p.glide()], [true, null]);
  p.flush(); p.press(p.face); p.move(790, 150); p.up(762, 131);
  assert.deepEqual([p.laid.length, p.send('click').stopped], [0, true]);
});

test('drawn away, the row comes along at once and is laid where it is let go', () => {
  const p = page(); p.doc.activeElement = p.row; p.press(p.face); assert.equal(p.doc.activeElement, p.row); p.move(740, 160); assert.equal(p.held.length, 1);
  assert.equal(p.doc.activeElement, 'the Desk', 'the next ⌘Z is for the Desk');
  assert.equal(p.glide(), null, 'the Desk stays where it is: this was no press on the Chat card');
  p.move(300, 400); p.up(300, 400);
  assert.deepEqual(p.laid, [{ clientX: 300, clientY: 400, atX: 0.2, atY: 0.5 }]);
  assert.equal(p.doc.asked, '.egd-chat-card');
});

test('let go over the list, or taken back with Escape, nothing opens: the click of that press is no press', () => {
  const p = page(); p.doc.desk = false; p.press(p.face); p.move(760, 200); p.up(760, 130);
  assert.equal(p.laid.length, 0);
  assert.equal(p.send('click').stopped, true);
  p.flush(); assert.equal(p.send('click').stopped, false, 'the next press opens the room again');
  p.doc.desk = true; p.press(p.face); p.move(500, 300);
  assert.equal(p.send('keydown', { key: 'Escape' }).stopped, true);
  p.up(500, 300); assert.equal(p.laid.length, 0);
});

const lay = env => new Function(...Object.keys(env), `${cut('  function layRoomOnDesk(', '  // Cycle 8. A newer version')}\nreturn { layRoomOnDesk, applyChatRoomStep };`)(...Object.values(env));
const base = steps => ({ state: { codex: { chatCardEntityId: 'c' }, codexBridge: { selectThread: id => steps.push(`room ${id}`), setHudView: view => steps.push(view) } }, document: { getElementById: () => null },
  reopenOpened: () => id => steps.push(`one step ${id}`), detachCodexChatFromHud: (x, y, options) => { steps.push(options.workPlacement); return { id: 'c' }; }, answerDropPlacement: (hand, kind) => `${kind} at ${hand.clientX}`,
  bringCardToDrop: (card, place, extra) => { steps.push(place, extra); return true; }, isCardFullscreen: () => false, viewportToCanvasPoint: (x, y) => ({ x, y }), deskSideDock: () => ({ unpinCard: card => steps.push(`out of the panel with ${card._egdLaidRoom.roomId}, from ${Object.values(card._egdLaidRoom.home)} to ${Object.values(card._egdLaidRoom.laid)}`) }), setActiveEntity: () => {}, cardZ: 1 });
const hand = { clientX: 300, clientY: 400, atX: 0.5, atY: 0.5 };

test('from the panel the room opens as the card at that place, and that is one step', () => {
  const steps = [], { layRoomOnDesk } = lay(base(steps));
  assert.equal(layRoomOnDesk(() => { steps.push('opens'); return 'r'; }, hand).id, 'c');
  assert.deepEqual(steps, ['opens', 'chat at 300', 'one step c']);
});

test('the Chat card already there is not opened twice: it comes, and ⌘Z puts back the card and the list', () => {
  const steps = [], card = { isConnected: true, style: {} }, env = { ...base(steps), document: { getElementById: () => card } }, { layRoomOnDesk, applyChatRoomStep } = lay(env);
  assert.equal(layRoomOnDesk(() => 'r', hand), card);
  assert.deepEqual(steps, ['chat at 300', { before: { chatRoom: '' }, after: { chatRoom: 'r' } }]);
  steps.length = 0; applyChatRoomStep(''); applyChatRoomStep('r'); assert.deepEqual(steps, ['list', 'room r']);
  assert.match(source, /if \(typeof result\.extra\?\.chatRoom === 'string'\) applyChatRoomStep\(result\.extra\.chatRoom\);/);
  steps.length = 0; card._sideDockSnapshot = { left: '7px', top: '8px', width: '400px', height: '600px' };
  layRoomOnDesk(() => 'r', hand);
  assert.deepEqual([steps, card._sideDockSnapshot.left, card._sideDockSnapshot.top], [['out of the panel with r, from 7px,8px to 100px,100px'], '100px', '100px']);
  assert.equal('_egdLaidRoom' in card, false);
});

test('the step out of the side panel carries the list, and the step out of the window carries the room', () => {
  assert.match(source, /extra\.before\.chatRoom = ''; extra\.after\.chatRoom = drawn\.roomId;/);
  assert.match(source, /else if \(token\.fromPanel && state\.hudOpen && state\.hudApp === 'chat'\) \{ toggleHUD\(null\); applyChatRoomStep\(token\.fromPanel\); \}/);
});
