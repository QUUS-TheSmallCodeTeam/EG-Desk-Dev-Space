// While a card is dragged, the Desk looks for an open menu or dialog only where it would move by itself: at its edges.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';

const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const from = js.indexOf("    const EDGE_PAN_BLOCK_SELECTOR = '"), to = js.indexOf('    let moveRaf = 0;', from);

function dragging() {
  const card = { isConnected: true }, seen = { looks: 0, moves: [] };
  const world = { menu: null, under: null, frame: null };
  const drag = { card, moved: true, snapCancelled: false, members: [], lastClientX: 700, lastClientY: 450 };
  const names = {
    EdgePan, activeDrag: drag, state: { zoom: 1, pan: { x: 0, y: 0 }, setCanvasPanTarget: at => seen.moves.push(at) },
    cardRect: () => null, applyPersistentEntityGeometry() {},
    window: { innerWidth: 1440, innerHeight: 900, requestAnimationFrame: fn => { world.frame = fn; return 1; }, cancelAnimationFrame() {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    document: { querySelectorAll: () => { seen.looks += 1; return world.menu ? [world.menu] : []; }, elementFromPoint: () => world.under },
  };
  const loop = new Function(...Object.keys(names), `${js.slice(from, to)}\nreturn edgePanLoop;`)(...Object.values(names));
  let at = 0;
  const frames = count => { for (let i = 0; i < count; i++) { const run = world.frame; world.frame = null; run?.(at += 16); } };
  return { drag, seen, world, loop, frames };
}

test('a drag across the middle of the Desk never searches it for an open menu, and keeps running', () => {
  const d = dragging();
  d.world.menu = { isConnected: true, getAttribute: () => null };
  d.loop.start(); d.frames(60);
  assert.equal(d.seen.looks, 0);
  assert.equal(d.loop.isRunning(), true);
  assert.deepEqual(d.seen.moves, []);
});

test('at the edge the Desk moves, but not under an open menu or beneath a panel', () => {
  const d = dragging();
  d.drag.lastClientX = 1438;
  d.loop.start(); d.frames(3);
  assert.equal(d.seen.moves.length, 3);
  d.world.menu = { isConnected: true, getAttribute: () => null };
  d.frames(3);
  assert.equal(d.seen.moves.length, 3);
  assert.equal(d.loop.isRunning(), false);
  d.world.menu = null; d.world.under = { closest: () => ({}) };
  d.loop.start(); d.frames(3);
  assert.equal(d.seen.moves.length, 3);
  d.world.under = null;
  d.loop.start(); d.frames(2);
  assert.equal(d.seen.moves.length, 5);
});
