// Flag EGDESK_DESIGN_ARRANGE_GAP (default off): wider clear space for arranging actions. Holds:
// (1) off is the old path: no capability key, the same call arguments, byte-identical results;
// (2) on: the cards an arranging action places stand at least the set screen pixels apart at the scale of that moment,
//     stay inside the visible width, and the whole arrangement is on screen at the fit scale computed afterwards;
// (3) opening a saved Board never reads the flag: its members keep their saved coordinates relative to each other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ARRANGE_GAP_CAPABILITY, ARRANGE_GAP_MIN_ZOOM, ARRANGE_GAP_WORLD_BASE,
  arrangeGapPx, arrangeGapWorld, growOccupied, parseArrangeGapFlag,
} from '../overlay/resources/EGDeskArrangeGap.sys.mjs';
import { arrangeInVisibleArea, snapCanvasRect, CANVAS_GAP_PX } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { fitSurfaceCamera, placeCanvasView, placeBesideOpener } from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');
const script = read('../overlay/JS/eg-desk-surface.uc.js');
const bridge = read('../helper/codex-bridge-server.mjs');
const cut = (start, endMark) => {
  const from = script.indexOf(start);
  assert.ok(from > 0, `found: ${start}`);
  const to = script.indexOf(endMark, from + start.length);
  assert.ok(to > from, `found end of: ${start}`);
  return script.slice(from, to);
};

const gapBetween = (a, b) => Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));
const minGap = rects => { let min = Infinity; for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) min = Math.min(min, gapBetween(rects[i], rects[j])); return min; };
const union = rects => {
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
  return { x, y, width: Math.max(...rects.map(r => r.x + r.width)) - x, height: Math.max(...rects.map(r => r.y + r.height)) - y };
};
const grid = (cols, rows, w, h, gap, ox = 0, oy = 0) => Array.from({ length: cols * rows }, (_, i) =>
  ({ id: 'c' + i, rect: { x: ox + (i % cols) * (w + gap), y: oy + Math.floor(i / cols) * (h + gap), width: w, height: h } }));
// Boards as people leave them: docked at the old 24, touching, overlapping, mixed sizes.
const BOARDS = {
  'docked 3x3 at 24': grid(3, 3, 1440, 900, 24),
  'touching 4x2': grid(4, 2, 1200, 800, 0, -600, 240),
  'overlapping 3x2': grid(3, 2, 1000, 700, -120),
  'mixed sizes': [...grid(2, 2, 1440, 900, 24), ...grid(3, 1, 620, 680, 8, 0, 1900).map((item, i) => ({ ...item, id: 'm' + i }))],
  'small notes 5x4': grid(5, 4, 420, 300, 6),
};
const VIEWPORTS = [{ left: 32, top: 76, width: 1376, height: 760 }, { left: 32, top: 76, width: 2496, height: 1300 }, { left: 32, top: 76, width: 960, height: 560 }];
const PX = [16, 24, 32, 48];
// The visible world box of a camera (what safeWorldBox() gives the tidy action).
const visibleOf = (camera, available) => ({
  left: (available.left - camera.pan.x) / camera.zoom, top: (available.top - camera.pan.y) / camera.zoom,
  right: (available.left + available.width - camera.pan.x) / camera.zoom, bottom: (available.top + available.height - camera.pan.y) / camera.zoom,
});

test('flag text: only "on" and the whole numbers 16~48 turn it on; the bridge and the module read it the same way', () => {
  const src = bridge.match(/^const parseArrangeGapFlag = .+$/m)?.[0];
  assert.ok(src, 'the bridge has its parser');
  const bridgeParse = new Function(`${src}; return parseArrangeGapFlag`)();
  const values = [undefined, null, '', 'off', 'ON', 'true', '1', '0', '15', '16', '24', '32', '48', '49', '024', '24px', '24.0', ' 24', '-24', '1e1', 'on ', 24, true];
  for (const value of values) assert.equal(bridgeParse(value), parseArrangeGapFlag(value), `value ${String(value)}`);
  assert.deepEqual(['on', '16', '24', '48'].map(parseArrangeGapFlag), [24, 16, 24, 48]);
  for (const value of [undefined, '', 'off', 'ON', '1', 'true', '15', '49', '24px', 24, true]) assert.equal(parseArrangeGapFlag(value), null, `off: ${String(value)}`);
  assert.match(bridge, /\.\.\.\(parseArrangeGapFlag\(process\.env\.EGDESK_DESIGN_ARRANGE_GAP\) \? \{ designArrangeGap: parseArrangeGapFlag\(process\.env\.EGDESK_DESIGN_ARRANGE_GAP\) \} : \{\}\),/);
  assert.equal(bridge.split('designArrangeGap').length, 2, 'the key is written in one line only');
});

test('capability: a missing key, true, a string or a number out of range is off', () => {
  for (const caps of [undefined, {}, { [ARRANGE_GAP_CAPABILITY]: true }, { [ARRANGE_GAP_CAPABILITY]: '24' }, { [ARRANGE_GAP_CAPABILITY]: 15 }, { [ARRANGE_GAP_CAPABILITY]: 49 }, { [ARRANGE_GAP_CAPABILITY]: 24.5 }])
    assert.equal(arrangeGapPx({ capabilities: caps }), null);
  assert.equal(arrangeGapPx(null), null);
  assert.equal(arrangeGapPx({ capabilities: { [ARRANGE_GAP_CAPABILITY]: 32 } }), 32);
});

test('world gap: off is the old 24 at every scale; on is the screen value at the camera scale, never under 24, bounded far out', () => {
  assert.equal(ARRANGE_GAP_WORLD_BASE, CANVAS_GAP_PX);
  for (const zoom of [0.05, 0.29, 0.5, 1, 2, NaN, 0, undefined]) for (const off of [null, undefined, 0, 15, 49, 'on', true]) assert.equal(arrangeGapWorld(off, zoom), 24);
  assert.equal(arrangeGapWorld(24, 1), 24, 'at 100% "on" is the old rule');
  assert.equal(arrangeGapWorld(24, 2), 24);
  assert.equal(arrangeGapWorld(16, 1), 24, 'never tighter than the old rule');
  assert.equal(arrangeGapWorld(24, 0.29), 83);
  assert.equal(arrangeGapWorld(48, 0.5), 96);
  assert.equal(arrangeGapWorld(48, 0.01), 192, 'stops growing below the floor scale');
  assert.equal(arrangeGapWorld(24, NaN), 24);
  for (const px of PX) for (const zoom of [0.25, 0.29, 0.4, 0.62, 0.85, 1, 1.5]) assert.ok(arrangeGapWorld(px, zoom) * zoom >= px, `${px}px at ${zoom}`);
});

test('off: the tidy action, a new card, a card beside its opener and docking give byte-identical results', () => {
  for (const [name, items] of Object.entries(BOARDS)) for (const available of VIEWPORTS) {
    const camera = fitSurfaceCamera(union(items.map(item => item.rect)), available, 0.9);
    const visible = visibleOf(camera, available);
    // What the surface passes when off: no gap key at all.
    const offSpread = (ui => ui != null ? { gap: arrangeGapWorld(ui, camera.zoom) } : {})(arrangeGapPx({ capabilities: {} }));
    assert.deepEqual(offSpread, {});
    const before = JSON.stringify(items);
    const old = JSON.stringify(arrangeInVisibleArea({ items, groups: [], visible, obstacles: [] }));
    assert.equal(JSON.stringify(arrangeInVisibleArea({ items, groups: [], visible, obstacles: [], ...offSpread })), old, name);
    assert.equal(JSON.stringify(arrangeInVisibleArea({ items, groups: [], visible, obstacles: [], gap: arrangeGapWorld(null, camera.zoom) })), old, name);
    assert.equal(JSON.stringify(items), before, 'the input is not written');
    const occupied = items.map(item => ({ ...item.rect }));
    assert.equal(growOccupied(occupied, arrangeGapWorld(null, camera.zoom)), occupied, 'off: the very same list');
    const size = { width: 600, height: 400 };
    const safe = visible;
    assert.equal(JSON.stringify(placeCanvasView({ size, safe, occupied: growOccupied(occupied, 24), gap: 24 })), JSON.stringify(placeCanvasView({ size, safe, occupied, gap: 24 })));
    assert.equal(JSON.stringify(placeBesideOpener({ size, opener: occupied[0], safe, occupied: occupied.slice(1), gap: arrangeGapWorld(null, camera.zoom) })),
      JSON.stringify(placeBesideOpener({ size, opener: occupied[0], safe, occupied: occupied.slice(1), gap: 24 })));
  }
  const dock = { rect: { x: 330, y: 3, width: 300, height: 200 }, candidates: [{ id: 'a', x: 0, y: 0, width: 300, height: 200 }] };
  assert.equal(JSON.stringify(snapCanvasRect({ ...dock, ...{} })), JSON.stringify(snapCanvasRect(dock)));
});

test('on: after the tidy action the cards are at least the set screen pixels apart, inside the visible width, and all on screen at the fit scale', () => {
  const rows = [];
  for (const [name, items] of Object.entries(BOARDS)) for (const available of VIEWPORTS) for (const px of PX) {
    const camera = fitSurfaceCamera(union(items.map(item => item.rect)), available, 0.9);
    const zoom = camera.zoom;
    if (zoom < ARRANGE_GAP_MIN_ZOOM) continue; // below the floor scale the world gap is bounded on purpose
    const visible = visibleOf(camera, available);
    const world = arrangeGapWorld(px, zoom);
    const old = arrangeInVisibleArea({ items, groups: [], visible, obstacles: [] });
    const wide = arrangeInVisibleArea({ items, groups: [], visible, obstacles: [], gap: world });
    assert.equal(wide.placements.length, items.length);
    // Sizes are kept; nobody is dropped.
    const byId = new Map(items.map(item => [item.id, item.rect]));
    for (const placed of wide.placements) { assert.equal(placed.width, byId.get(placed.id).width); assert.equal(placed.height, byId.get(placed.id).height); }
    const least = minGap(wide.placements);
    assert.ok(least >= world, `${name}: world gap ${least} >= ${world}`);
    assert.ok(least * zoom >= px, `${name}: ${(least * zoom).toFixed(1)} screen px >= ${px} at ${(zoom * 100).toFixed(0)}%`);
    assert.ok(least >= minGap(old.placements), 'never tighter than the old result');
    // Not pushed out sideways: every card ends inside the visible box's right edge (the block wraps there).
    for (const placed of wide.placements) {
      assert.ok(placed.x >= visible.left - 1e-6, `${name}: left edge`);
      assert.ok(placed.x + placed.width <= visible.right + 1e-6, `${name}: right edge ${placed.x + placed.width} <= ${visible.right}`);
      assert.ok(placed.y >= visible.top - 1e-6, `${name}: top edge`);
    }
    // Fit view afterwards: the whole arrangement is on screen, and the gap seen there is wider than what the old rule shows at its own fit view.
    const fitWide = fitSurfaceCamera(union(wide.placements), available, 0.9), fitOld = fitSurfaceCamera(union(old.placements), available, 0.9);
    for (const placed of wide.placements) {
      const sx = placed.x * fitWide.zoom + fitWide.pan.x, sy = placed.y * fitWide.zoom + fitWide.pan.y;
      assert.ok(sx >= available.left - 0.01 && sy >= available.top - 0.01, `${name}: on screen (left/top)`);
      assert.ok(sx + placed.width * fitWide.zoom <= available.left + available.width + 0.01 && sy + placed.height * fitWide.zoom <= available.top + available.height + 0.01, `${name}: on screen (right/bottom)`);
    }
    const seenWide = least * fitWide.zoom, seenOld = minGap(old.placements) * fitOld.zoom;
    if (world > 24) assert.ok(seenWide > seenOld, `${name}: ${seenWide.toFixed(1)} > ${seenOld.toFixed(1)} screen px at the fit view`);
    rows.push({ name, px, zoom, world, seenWide, seenOld, fitRatio: fitWide.zoom / fitOld.zoom });
  }
  assert.ok(rows.length >= 30, `cases ${rows.length}`);
  // The fit view after arranging keeps most of the set value (the cards get a little smaller because the block is larger).
  const worst = rows.filter(row => row.world > 24).reduce((min, row) => Math.min(min, row.seenWide / row.px), Infinity);
  assert.ok(worst >= 0.5, `least share of the set value seen at the fit view afterwards: ${worst.toFixed(2)}`);
});

test('on: a new card and a card beside its opener keep the wider clear space; growing the occupied boxes equals passing the gap', () => {
  for (const zoom of [0.29, 0.5, 1]) for (const px of PX) {
    const world = arrangeGapWorld(px, zoom);
    const occupied = grid(3, 2, 1440, 900, 24).map(item => item.rect);
    const safe = { left: -200, top: -200, right: -200 + 1376 / zoom, bottom: -200 + 760 / zoom };
    const size = { width: 720, height: 480 };
    const grown = placeCanvasView({ size, safe, occupied: growOccupied(occupied, world), gap: 24 });
    assert.equal(JSON.stringify(grown), JSON.stringify(placeCanvasView({ size, safe, occupied, gap: world })));
    const spot = { x: grown.x, y: grown.y, ...size };
    for (const rect of occupied) assert.ok(gapBetween(spot, rect) >= world, `new card ${gapBetween(spot, rect)} >= ${world}`);
    assert.equal(occupied.every((rect, i) => JSON.stringify(rect) === JSON.stringify(grid(3, 2, 1440, 900, 24)[i].rect)), true, 'existing cards are not written');
    const beside = placeBesideOpener({ size, opener: occupied[0], safe, occupied: occupied.slice(1), gap: world });
    assert.ok(beside);
    for (const rect of occupied) assert.ok(gapBetween({ x: beside.x, y: beside.y, ...size }, rect) >= world);
  }
  const docked = snapCanvasRect({ rect: { x: 398, y: 3, width: 300, height: 200 }, candidates: [{ id: 'a', x: 0, y: 0, width: 300, height: 200 }], gap: arrangeGapWorld(48, 0.5), zoom: 0.5 });
  assert.equal(docked.x, 396, 'dragging docks at the wider gap');
});

test('surface: the flag is read only by arranging actions, and each of them falls back to the old arguments when off', () => {
  // Every reader of the value, by the function it sits in.
  const uses = script.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => /arrangeGapUi|arrangeGapWorldNow|ArrangeGap\b/.test(line));
  // Round n (Main): ONTOLINK2's beside-the-chat placement for a memory window opened from a receipt is a new-window placement too, so it reads the gap (14).
  // 2026-12-23: a web card opened behind (⌘-click) takes the free spot nearest its opener, so that search keeps the same gap from the cards around it (15).
  assert.equal(uses.length, 15, uses.map(([n, line]) => `${n}: ${line.trim().slice(0, 80)}`).join('\n'));
  assert.match(script, /const from = persistentEntityGeometry\(opener\), gap = Math\.ceil\(arrangeGapWorldNow\(\)\);/, 'and off it is the old 24');
  const tidy = cut('    const arrangeSelection = () => {', '    // --- [그룹으로 묶기]');
  assert.match(tidy, /visible: safeWorldBox\(\), obstacles,\n\s+\.\.\.\(typeof arrangeGapUi !== 'undefined' && arrangeGapUi != null \? \{ gap: arrangeGapWorldNow\(\) \} : \{\}\) \}\);/);
  const fresh = cut('  function resolveCanvasCardPlacement(kind, options = {}) {', '  // Cycle 12 (EGDeskWorkPlacement.sys.mjs).');
  assert.match(fresh, /arrangeGapUi != null && ArrangeGap \? ArrangeGap\.growOccupied\(list, arrangeGapWorldNow\(\)\) : list\)/);
  assert.match(fresh, /const placed = SurfaceState\.placeCanvasView\(\{ size, safe, occupied, anchor, gap: 24 \}\);/, 'the placement call itself is the old one');
  const beside = cut('  function resolveBesideOpenerPlacement(kind, opener, options = {}) {', '  function resolveCanvasCardPlacement(');
  assert.match(beside, /gap: typeof arrangeGapWorldNow === 'function' \? arrangeGapWorldNow\(\) : 24 \}\)/);
  const now = cut('  function arrangeGapWorldNow() {', '  // Flag EGDESK_DESIGN_QUIET_EMPTY');
  assert.match(now, /if \(arrangeGapUi == null \|\| !ArrangeGap\) return 24;/);
  const field = cut('  function bridgeArrangeGapField(bridgeState) {', '  // Round l (L127)');
  assert.doesNotMatch(field, /state\.|document|refresh|schedule|markAgendaDirty|applyPersistentEntityGeometry/, 'remembering the value moves and draws nothing');
  assert.match(field, /return \{\};/);
  // arrangeGapWorldNow with the surface's own text: off -> 24 whatever the scale, on -> the module's value at the camera scale.
  const make = new Function('ArrangeGap', 'state', 'ui', `let arrangeGapUi = ui; ${now} return arrangeGapWorldNow;`);
  const Module = { arrangeGapWorld };
  assert.equal(make(Module, { zoom: 0.29 }, null)(), 24);
  assert.equal(make(null, { zoom: 0.29 }, 24)(), 24);
  assert.equal(make(Module, { zoom: 0.29 }, 24)(), 83);
  assert.equal(make(Module, { zoomTarget: 0.5, zoom: 0.29 }, 24)(), 48, 'the scale the camera is going to, as safeViewportWorldRect does');
  assert.equal(make(Module, {}, 24)(), 24);
});

test('opening a saved Board, restoring a Desk and the fit camera never read the flag', () => {
  const open = cut('  function openBoardSnapshot(snapshot, options = {}) {', '\n  function ');
  assert.doesNotMatch(open, /arrangeGap|ArrangeGap/);
  assert.match(open, /SurfaceState\.placeCanvasView\(\{ size: saved, safe: safeViewportWorldRect\(\), occupied, gap: 24 \}\)/, 'the Board region takes its spot by the old rule, as one block');
  for (const rel of ['../overlay/resources/EGDeskSurfaceState.sys.mjs', '../overlay/resources/EGDeskCanvasLayout.sys.mjs', '../overlay/resources/EGDeskWorkbenchArrange.sys.mjs',
    '../overlay/resources/EGDeskCompositionChoice.sys.mjs', '../overlay/resources/EGDeskWorkPlacement.sys.mjs', '../overlay/resources/EGDeskLooseGrid.sys.mjs'])
    assert.doesNotMatch(read(rel), /ArrangeGap|arrangeGap/i, rel);
  const moduleText = read('../overlay/resources/EGDeskArrangeGap.sys.mjs');
  assert.doesNotMatch(moduleText.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*\*.*?\*\//gs, ''), /document|window|setTimeout|fetch|Services|import /, 'pure module');
  // A saved Board's members: the same saved coordinates go in and come out whatever the flag says, because no reader of them takes the flag.
  const saved = grid(3, 3, 1440, 900, 24).map(item => item.rect);
  const before = JSON.stringify(saved);
  for (const px of [null, 24, 48]) { arrangeGapWorld(px, 0.29); growOccupied(saved, arrangeGapWorld(px, 0.29)); }
  assert.equal(JSON.stringify(saved), before);
  assert.equal(fitSurfaceCamera(union(saved), VIEWPORTS[0], 0.9).zoom, fitSurfaceCamera(union(JSON.parse(before)), VIEWPORTS[0], 0.9).zoom);
});
