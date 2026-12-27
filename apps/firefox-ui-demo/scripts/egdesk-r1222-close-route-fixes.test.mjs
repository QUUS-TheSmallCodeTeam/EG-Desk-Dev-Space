import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};

function shortcut() {
  const listeners = [];
  const closed = [];
  const document = { activeElement: null, getElementById: id => cards[id] || null };
  const card = { id: 'memo-1', isConnected: true, hidden: false, classList: { contains: name => name === 'egd-canvas-card' } };
  const cards = { 'memo-1': card };
  const window = {
    addEventListener(type, handler, capture) { listeners.push({ type, handler, capture }); },
    removeEventListener(type, handler, capture) {
      const at = listeners.findIndex(l => l.type === type && l.handler === handler && l.capture === capture);
      if (at >= 0) listeners.splice(at, 1);
    },
  };
  const state = { activeEntityId: 'memo-1' };
  const context = { window, document, state, servicesRef: () => ({ appinfo: { OS: 'Darwin' } }),
    closeCanvasCard: c => { closed.push(c.id); return true; }, toggleHUD() {} };
  vm.runInNewContext(`${fn('installDeskCloseShortcut')}\ninstallDeskCloseShortcut();`, context);
  const fire = (type, event = {}) => {
    const sent = { type, prevented: false, stopped: false, preventDefault() { this.prevented = true; },
      stopImmediatePropagation() { this.stopped = true; }, ...event };
    for (const l of listeners.filter(entry => entry.type === type)) l.handler(sent);
    return sent;
  };
  return { listeners, closed, fire, window, document };
}
const commandW = { key: 'w', code: 'KeyW', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, repeat: false };

test('a child document unloading does not release the close shortcut, so Command W still closes the card and never the window', () => {
  const h = shortcut();
  h.fire('unload', { target: { nodeName: '#document', documentURI: 'about:blank' } });
  const key = h.fire('keydown', commandW);
  assert.equal(key.prevented, true, 'the native window close must stay consumed');
  assert.equal(key.stopped, true);
  assert.deepEqual(h.closed, ['memo-1']);
});

test('the window unloading itself still releases every listener', () => {
  for (const pick of [h => h.document, h => h.window, () => undefined]) {
    const h = shortcut();
    h.fire('unload', { target: pick(h) });
    assert.equal(h.listeners.length, 0);
  }
});

function closeFocused({ previousCamera, focused = true, surface = {}, tour = null, animator = true, spawnBack = false } = {}) {
  const moves = [];
  const card = { id: 'brief', isConnected: true, contains: () => false, remove() { this.isConnected = false; }, _spawnBack: spawnBack };
  const state = { surface, cardFullscreen: focused
    ? { cardId: 'brief', previousCamera, suspendedTourBriefId: tour, _focusStageApplied: animator } : null,
  setCanvasViewportTarget: (camera, options) => moves.push(['jump', camera, options?.immediate === true]) };
  const exits = [];
  const context = { state, console, TAG: 'test', document: { activeElement: null, body: {}, querySelectorAll: () => [] },
    isCardFullscreen: c => state.cardFullscreen?.cardId === c.id,
    exitCardFullscreen: (c, options) => { exits.push(options); state.cardFullscreen = null; },
    focusStageAnimateExit: camera => { moves.push(['glide', camera]); return true; },
    spawnBackOnClose() {}, unregisterSourceRefCard() {}, syncOntologyPresentationState() {}, markAgendaDirty() {} };
  vm.runInNewContext(fn('closeCanvasCard'), context);
  assert.equal(context.closeCanvasCard(card), true);
  assert.equal(card.isConnected, false);
  return { moves: JSON.parse(JSON.stringify(moves)), exits: JSON.parse(JSON.stringify(exits)) };
}
const before = { pan: { x: -3000, y: -2000 }, zoom: 1 };

test('closing a magnified card returns the Desk to where it was seen from', () => {
  const glide = closeFocused({ previousCamera: before });
  assert.deepEqual(glide.moves, [['glide', before]]);
  assert.deepEqual(glide.exits, [{ restoreRect: false }], 'the closed card itself is not put back');
  assert.deepEqual(closeFocused({ previousCamera: before, animator: false }).moves, [['jump', before, true]]);
});

test('a card that was not magnified, the first browser and a paused tour keep their own camera', () => {
  assert.deepEqual(closeFocused({ previousCamera: before, focused: false }).moves, []);
  assert.deepEqual(closeFocused({ previousCamera: before, surface: { initialBrowserFocus: true } }).moves, []);
  assert.deepEqual(closeFocused({ previousCamera: before, tour: 'b1' }).moves, []);
  for (const bad of [null, { pan: { x: NaN, y: 0 }, zoom: 1 }, { pan: { x: 0, y: 0 }, zoom: 0 }]) {
    assert.deepEqual(closeFocused({ previousCamera: bad }).moves, []);
  }
});
