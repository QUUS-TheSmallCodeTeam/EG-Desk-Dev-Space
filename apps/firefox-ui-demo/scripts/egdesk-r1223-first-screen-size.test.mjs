// The first Browser is born the size of the window. When the window changes it must keep filling it, or strips of Desk show around it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const surface = await readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = surface.indexOf('\n  function syncCardFullscreenLayout(');
const source = surface.slice(start, surface.indexOf('\n  }\n', start) + 4);

function desk({ initial = true, left = '0px', others = 0, win = [1440, 900] } = {}) {
  const card = { id: 'b1', isConnected: true, style: { left, top: '0px', width: '1366px', height: '768px', zIndex: '7' } };
  const state = {
    surface: { initialBrowserFocus: initial },
    cardFullscreen: { cardId: 'b1', mode: 'focus', rect: { left, top: '0px', width: '1366px', height: '768px', zIndex: '2' } },
    setCanvasViewportTarget(camera) { state.camera = camera; },
  };
  const document = {
    getElementById: id => (id === 'b1' ? card : null),
    querySelectorAll: () => Array.from({ length: 1 + others }),
    documentElement: { classList: { remove() {} } },
  };
  const safeViewportRect = () => ({ left: 0, top: 0, width: win[0], height: win[1] });
  const applyCardRect = (node, rect) => Object.assign(node.style, rect);
  const parsePxNumber = (value, fallback) => (Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback);
  const run = new Function('state', 'document', 'safeViewportRect', 'applyCardRect', 'parsePxNumber', 'SurfaceState', 'ZOOM_MAX', 'syncViewportAgendaRail',
    `${source}\nreturn syncCardFullscreenLayout;`)(state, document, safeViewportRect, applyCardRect, parsePxNumber, SurfaceState, 4, () => {});
  run({ reframe: true });
  return { state, card };
}

test('the first Browser fills the window after the window changes size', () => {
  for (const win of [[1440, 900], [1100, 900], [1728, 1080], [900, 700]]) {
    const { state, card } = desk({ win });
    assert.deepEqual([card.style.width, card.style.height], [`${win[0]}px`, `${win[1]}px`]);
    assert.deepEqual(state.camera, { zoom: 1, pan: { x: 0, y: 0 } });
    assert.equal(card.style.zIndex, '7', 'the stacking order stays');
    assert.equal(state.cardFullscreen.rect.width, `${win[0]}px`, 'leaving for the Desk keeps the size that was seen');
  }
});

test('a card a person placed, a Desk with other cards, and an ordinary focus view keep their size', () => {
  for (const options of [{ left: '40px' }, { others: 2 }, { initial: false }]) {
    const { card, state } = desk(options);
    assert.deepEqual([card.style.width, card.style.height], ['1366px', '768px']);
    assert.equal(state.cardFullscreen.rect.width, '1366px');
  }
});
