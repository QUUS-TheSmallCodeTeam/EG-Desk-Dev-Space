// While a button is held down on a card the desk does not move: a card half under a bar used to glide away under the pointer, and the press was lost.
// The real functions run; only the page is a small stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const block = source.slice(source.indexOf('  // EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN'), source.indexOf('  // EGD-DESIGN-V9-AMBIENTCHROME-JS-END'));

function desk() {
  const handlers = {}, timers = [], pans = [];
  const listen = (type, fn) => (handlers[type] ||= []).push(fn);
  const node = (id, box, classes = []) => ({ id, isConnected: true, hidden: false, dataset: {}, style: {}, getAttribute: () => null, hasAttribute: () => false, setAttribute() {}, removeAttribute() {},
    classList: { contains: name => classes.includes(name), add() {}, remove() {} }, contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] }) });
  const card = node('card', [26, 96, 260, 164], ['egd-canvas-card']);
  const inCard = field => ({ closest: sel => (sel.startsWith('textarea') ? (field ? card : null) : sel.includes('.egd-canvas-card') ? card : null), getBoundingClientRect: card.getBoundingClientRect });
  const byId = { 'egd-preset-bag': node('egd-preset-bag', [14, 79, 64, 341]) };
  const state = { activeEntityId: 'card', pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, surface: {}, agenda: {}, codex: {}, setCanvasPanTarget: pan => pans.push(pan) };
  const document = { documentElement: node('root', [0, 0, 0, 0]), activeElement: null, getElementById: id => byId[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener: listen, removeEventListener() {} };
  const window = { innerWidth: 1280, innerHeight: 720, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), addEventListener: listen, removeEventListener() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {} };
  const api = new Function('state', 'document', 'window', 'Element', 'designVirtualWatch', `${block}\nreturn { bridgeAmbientDeskChromeField, ambientChromeOnCardFocus };`)(state, document, window, Object, { isOn: () => true });
  Object.assign(state.codex, api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } }));
  const send = (type, event = {}) => { for (const fn of handlers[type] || []) fn(event); };
  const turn = () => { for (const { fn, ms } of timers.splice(0)) if (!ms) fn(); };
  return { card, pans, api, send, turn, press: (field = false) => { send('pointerdown', { button: 0, target: inCard(field), clientX: 40, clientY: 200 }); api.ambientChromeOnCardFocus(card); } };
}

test('a card half under a bar stays where it is while a button on it is held, and is brought clear once after it is let go', () => {
  const { pans, press, send, turn } = desk();
  press();
  turn();
  assert.deepEqual(pans, [], 'nothing moves under the pointer');
  send('pointerup');
  assert.deepEqual(pans, [], 'nor before the click, which comes in the same turn');
  turn();
  assert.deepEqual(pans, [{ x: 64, y: 0 }]);
  turn();
  assert.equal(pans.length, 1);
});

test('a press that is taken away moves nothing later, and the next focus works as before', () => {
  for (const end of ['pointercancel', 'deactivate']) {
    const { api, card, pans, press, send, turn } = desk();
    press();
    send(end);
    send('pointerup');
    turn();
    assert.deepEqual(pans, [], end);
    api.ambientChromeOnCardFocus(card);
    assert.deepEqual(pans, [{ x: 64, y: 0 }], `${end}: focus without a press`);
  }
});

test('a card closed by its own button is not brought back into view', () => {
  const { card, pans, press, send, turn } = desk();
  press();
  send('pointerup');
  card.isConnected = false;
  turn();
  assert.deepEqual(pans, []);
});

test('a pressed field is still brought up at once', () => {
  const { pans, press } = desk();
  press(true);
  assert.equal(pans.length, 1);
});

test('the first press in a web page, which takes the focus out of this window, still holds the desk until it is let go', () => {
  const { pans, press, send, turn } = desk();
  press();
  send('blur');
  turn();
  assert.deepEqual(pans, [], 'nothing moves under the pointer');
  send('pointerup');
  turn();
  assert.deepEqual(pans, [{ x: 64, y: 0 }]);
});
