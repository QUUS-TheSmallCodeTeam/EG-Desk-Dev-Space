import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const dragSource = source.slice(source.indexOf('  function installCardDragSnapAndEdgePan('));
function section(text, from, until) {
  const begin = text.indexOf(from), end = text.indexOf(until, begin + from.length);
  assert.ok(begin >= 0 && end > begin, from);
  return text.slice(begin, end);
}

// Use the surface's placement, shape observer, frame queue, drop prediction and release
// handlers together. Only the layout and hit tests are deterministic stand-ins.
const harness = new vm.Script(`(() => {
  ${section(source, '    // --- the pointer gesture:', "    window.addEventListener('pointerdown', ev => {")}
  ${section(source, '    let shapeRide = null;', "    // The card's own press focus")}
  ${section(dragSource, '    let moveRaf = 0;', '    const onPointerDown = (ev) => {')}
  ${section(dragSource, '    const onPointerMove = (ev) => {', '    const onKeyEvent = (ev) => {')}
  ${section(dragSource, '    const willInterceptDrop =', '    state.dragSnap = {')}
  state.dragSnap = { willInterceptDrop };
  return { beginGesture, syncShapeRide, onPointerMove, endGesture, endCardDrag };
})()`);

function exercise(moves, { type = 'pointerup', resize = false, follow = false } = {}) {
  const start = { x: 100, y: 90, width: 300, height: 200 };
  const card = { id: 'a', isConnected: true, dataset: {}, classList: { contains: () => false }, rect: { ...start } };
  const shape = { id: 'shape', isConnected: true, rect: { x: 40, y: 30 } };
  const events = [], history = [], hits = [];
  let press, frame;
  const ctx = {
    activeDrag: resize ? null : { card, start, members: [], startClientX: 100, startClientY: 90 },
    window: {
      innerWidth: 1200, addEventListener: (key, fn) => { if (key === 'pointerdown') press = fn; },
      requestAnimationFrame: fn => { frame = fn; return 1; }, cancelAnimationFrame: () => { frame = null; },
    },
    document: { getElementById: () => card },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    state: { canvasGroups: [] }, canvasMarquee: null,
    CanvasLayout: { expandCanvasGroupSelection: (_, ids) => ids },
    rectOf: node => ({ ...node.rect }), cardRect: node => ({ ...node.rect }),
    liveCards: () => [card], liveRegions: () => [], minCardSize: () => ({}), selectedCards: () => [],
    followShapesFor: () => follow ? [shape] : [],
    applyPersistentEntityGeometry: (node, patch) => Object.assign(node.rect, patch),
    history: { startGesture() {
      const step = [];
      history.push(step);
      return { commit() { step.push('commit'); return true; }, cancel() { step.push('cancel'); } };
    } },
    focusViewBar() {}, fadeGuides() {}, scheduleGroupFrames() {}, markAgendaDirty() {},
    dragSnapPreview: null, edgePanLoop: null, isEligibleForChatDrop: () => true,
    setCanvasChatDropHighlight: (_, next) => next, setDraggedCardOverChat() {}, isSideDockChatDropTarget: () => false,
    findCanvasChatDropTarget: ({ clientX }) => clientX === 400 ? {} : null,
    evaluateDragSnap(ev) {
      hits.push(ev.clientX);
      return ctx.activeDrag.snapZone = ev.clientY === 40 ? { zone: 'focus' } : null;
    },
    enterCardFocusView: () => events.push('focus'), discussCanvasCardInChat: () => events.push('chat'),
  };
  const api = harness.runInNewContext(ctx);
  api.beginGesture(card, resize ? 'resize' : 'move');
  press();
  Object.assign(card.rect, { x: 200, y: 150 }, resize ? { width: 460, height: 320 } : {});
  api.syncShapeRide();
  for (const move of moves) {
    api.onPointerMove({ clientX: move === 'chat' ? 400 : 300, clientY: move === 'focus' ? 40 : 200, altKey: move === 'alt' });
  }
  // Placement and snap are registered in this order. No frame between the last move and release.
  for (const event of [{ type }, { type: 'mouseup' }]) {
    api.endGesture(event);
    api.endCardDrag(event);
  }
  assert.ok(!frame);
  return { card: card.rect, shape: shape.rect, step: history.at(-1), events, hits };
}

for (const [moves, result] of [
  [['plain'], 'commit'], [['chat'], 'chat'], [['focus'], 'focus'],
  [['plain', 'chat'], 'chat'], [['chat', 'plain'], 'commit'], [['focus', 'plain'], 'commit'],
  [['chat', 'alt'], 'commit'], [['alt', 'chat'], 'chat'], [['plain', 'chat', 'plain'], 'commit'],
]) {
  for (const type of ['pointerup', 'mouseup']) {
    test(`${type}: ${moves.join(' to ')} uses last queued movement once`, () => {
      const { step, card, events, hits } = exercise(moves, { type });
      assert.deepEqual(step, [result === 'commit' ? 'commit' : 'cancel']);
      assert.deepEqual(events, result === 'commit' ? [] : [result]);
      assert.equal(card.x, result === 'commit' ? 200 : 100);
      assert.equal(hits.length, Math.min(moves.length, 2));
    });
  }
}

for (const type of ['pointerup', 'pointercancel']) {
  test(`resize ${type} preserves the correct full geometry`, () => {
    const { card, step } = exercise([], { type, resize: true });
    const cancel = type === 'pointercancel';
    assert.deepEqual(card, cancel ? { x: 100, y: 90, width: 300, height: 200 } : { x: 200, y: 150, width: 460, height: 320 });
    assert.deepEqual(step, [cancel ? 'cancel' : 'commit']);
  });
}

for (const [move, type] of [['plain', 'pointerup'], ['plain', 'pointercancel'], ['chat', 'pointerup'], ['focus', 'pointerup']]) {
  test(`shape follows card through ${move} ${type}`, () => {
    const { shape, card, step } = exercise([move], { type, follow: true });
    const commit = move === 'plain' && type === 'pointerup';
    assert.deepEqual(step, [commit ? 'commit' : 'cancel']);
    assert.deepEqual(shape, commit ? { x: 140, y: 90 } : { x: 40, y: 30 });
    assert.equal(card.x, commit ? 200 : 100);
  });
}

test('pointercancel discards pending chat and does not deliver on compatibility mouseup', () => {
  const { events, step, hits } = exercise(['plain', 'chat'], { type: 'pointercancel' });
  assert.deepEqual(events, []);
  assert.deepEqual(step, ['cancel']);
  assert.deepEqual(hits, [300]);
});
