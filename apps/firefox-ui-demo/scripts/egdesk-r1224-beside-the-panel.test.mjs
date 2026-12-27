// What stands on the Desk stays put while one of its cards is in the side panel: the memo tied to it, its address bar, and the view after a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };

function desk({ docked }) {
  const seat = { left: 2146, top: 2056, width: 960, height: 640 };
  const card = { id: 'web', dataset: {}, classList: { contains: name => name === 'egd-canvas-card' || (docked && name === 'egd-side-dock-card') }, ...(docked && { _sideDockSnapshot: seat }), place: seat };
  const document = { getElementById: id => (id === 'egd-canvas-layer' ? { children: docked ? [] : [card] } : id === 'web' ? card : null), querySelectorAll: () => (docked ? [card] : []) };
  const geometry = node => ({ x: node.place.left, y: node.place.top, width: node.place.width, height: node.place.height, zIndex: 1 });
  return new Function('document', 'MemoState', 'state', 'persistentEntityGeometry', 'cardLabelForViewportRail',
    `${cut('  function memoAnchorCandidates() {', '  // Any press brings a card to the front.')}\n${cut('  function syncMemoCardPosition(', '  function syncMemoTether(')}\nreturn { syncMemoCardPosition, memoAnchorCandidates };`)(document, MemoState, {}, geometry, () => '견적서');
}
const memo = left => ({ isConnected: true, dataset: {}, style: { left, top: '2675px' }, querySelector: () => null, _memoRecord: { anchor: { kind: 'card', cardId: 'web', x: 0.7832, y: 0.9666, at: { x: 2898, y: 2675 } }, links: [] } });

test('a memo dragged along with its card to the panel goes back beside the card\'s place, and still belongs to it', () => {
  const root = memo('4250px');
  desk({ docked: true }).syncMemoCardPosition(root);
  assert.deepEqual([root.dataset.memoAnchor, root.style.left, root.style.top], ['attached', '2898px', '2675px']);
  const beside = memo('2898px');
  desk({ docked: false }).syncMemoCardPosition(beside);
  assert.deepEqual([beside.dataset.memoAnchor, beside.style.left], ['attached', '2898px'], 'the same place as with the card on the Desk');
});

test('the empty place of a card in the panel takes no new memo', () => {
  assert.deepEqual(desk({ docked: true }).memoAnchorCandidates(), []);
});

test('in the panel the address of a web card keeps its size, however far the Desk is', () => {
  const scales = [], card = { _sideDockSnapshot: null };
  const fit = new Function('card', 'canvasZoom', 'header', `let lastPresentationZoom = null;\n${cut('    const fitHeadToZoom = () => {', '    // Measures, and returns what is left to write')}\nreturn fitHeadToZoom;`)(card, () => 0.5, { style: { setProperty: (_, value) => scales.push(value) } });
  fit(); card._sideDockSnapshot = { left: '0px' }; fit(); card._sideDockSnapshot = null; fit();
  assert.deepEqual(scales, ['2', '1', '2']);
});

test('a Desk that came back with its own view is not slid aside for the panel that was open too', () => {
  const run = deskViewRestored => {
    const later = [], moves = [], card = { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 240, right: 940, width: 700 }) };
    const state = { deskViewRestored, panTarget: { x: 0, y: 0 }, zoomTarget: 1, setCanvasViewportTarget: view => moves.push(view) };
    new Function('readSurfacePref', 'SideDock', 'deskSideDock', 'syncSideDockTriggers', 'sideDockInstance', 'safeViewportRect', 'state', 'document', 'window', `${cut('  function restoreSideDockSession() {', '  function syncSideDockEmptyEscapeLayer(')}\nreturn restoreSideDockSession;`)(
      () => ({ pinnedCards: [{ id: 'a' }] }), {}, () => ({ restoreSavedSession: () => ({ restored: 1 }) }), () => {}, { isVisible: () => true, getSide: () => 'right' },
      () => ({ left: 100, right: 600 }), state, { querySelectorAll: () => [card] }, { requestAnimationFrame: fn => later.push(fn), setTimeout: fn => later.push(fn) })();
    for (const fn of later) fn();
    return moves.length;
  };
  assert.equal(run(true), 0);
  assert.ok(run(undefined) > 0, 'without a view of its own it still makes room');
  assert.match(source, /pan: snapshot\.desk\.pan,[\s\S]{0,220}state\.deskViewRestored = true;/);
});
