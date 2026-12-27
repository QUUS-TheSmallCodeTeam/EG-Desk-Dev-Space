// Zooming out by hand stops while the Desk can still be seen, and showing every card leaves the open minimap clear.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };

function zoomer(cards, zoom = 1) {
  const state = { zoom, zoomTarget: zoom, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, surface: {} };
  const env = { state, layer: { querySelectorAll: () => cards }, persistentEntityGeometry: card => card, SurfaceState, frame: 0, ZOOM_MIN: 0.01, ZOOM_MAX: 4,
    safeViewportRect: () => ({ left: 100, top: 100, width: 1200, height: 700 }), scheduleAnimate() {} };
  const zoomBy = new Function(...Object.keys(env), `${cut('    const zoomCanvasByFactor = ', '    const zoomCanvasByWheel = ')}\nreturn zoomCanvasByFactor;`)(...Object.values(env));
  return { state, pinch: (factor, times = 1) => { for (let i = 0; i < times; i++) zoomBy(factor, 700, 400); return state.zoomTarget; } };
}
const card = (x, y, width = 600, height = 400) => ({ x, y, width, height });

test('pinching out goes down to 5% and no further, and comes back at once', () => {
  const z = zoomer([card(0, 0), card(700, 0)]);
  assert.ok(Math.abs(z.pinch(0.9, 17) - 0.9 ** 17) < 1e-9, 'every zoom on the way is as before');
  assert.equal(z.pinch(0.9, 80), 0.05);
  const pan = { ...z.state.panTarget };
  z.pinch(0.5);
  assert.deepEqual(z.state.panTarget, pan, 'at the stop the Desk does not slide either');
  assert.ok(z.pinch(1.25) > 0.06);
  assert.equal(zoomer([]).pinch(0.5, 20), 0.05);
});

test('a Desk spread wider than that is still seen whole', () => {
  const zoom = zoomer([card(0, 0), card(59400, 0)]).pinch(0.9, 80);
  assert.ok(Math.abs(zoom - 1200 / 60000) < 1e-9, String(zoom));
});

test('from a zoom below the stop, zooming out does not zoom in', () => {
  assert.equal(zoomer([card(0, 0)], 0.02).pinch(0.9), 0.02);
});

test('"열린 창 전체 보기" keeps the cards clear of the open minimap, on either side; elsewhere the area is as before', () => {
  const area = (map, options) => {
    const window = { innerWidth: 1280, innerHeight: 720 };
    const document = { documentElement: {}, getElementById: id => id === 'egd-desk-minimap' && map ? { getBoundingClientRect: () => map } : null };
    return new Function('window', 'document', 'state', `${cut('  function safeViewportRect(', '  // The visible safe area in world px')}\nreturn safeViewportRect;`)(window, document, {})(options);
  };
  const right = { left: 962, right: 1208, width: 246 }, left = { left: 72, right: 318, width: 246 };
  assert.equal(area(right, { avoidMinimap: true }).right, 962 - 24);
  assert.equal(area(left, { avoidMinimap: true }).left, 318 + 24);
  for (const [map, options] of [[null, { avoidMinimap: true }], [{ left: 0, right: 0, width: 0 }, { avoidMinimap: true }], [right, {}]]) assert.deepEqual([area(map, options).left, area(map, options).right], [24, 1256]);
  assert.match(cut("    zoomFitButton.addEventListener('click'", '\n    });'), /safeViewportRect\(\{[^}]*avoidMinimap: true/);
});
