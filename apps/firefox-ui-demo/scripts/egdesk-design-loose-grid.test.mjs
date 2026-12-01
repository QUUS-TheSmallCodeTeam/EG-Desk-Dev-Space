// Plan B3 (EGDESK_DESIGN_LOOSE_GRID, default off): looser overview, view layer only. Holds:
// (1) saved geometry and the fit camera are the same on and off; (2) at the fit view no two tiles overlap and none leaves its
// card's screen box (so none leaves the screen); (3) off is the old path: no capability key, no root class, the old place call,
// and every stylesheet rule of the flag sits under the root class outside the look block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOOSE_GRID_CAPABILITY, LOOSE_GRID_CLASS, LOOSE_GRID_GAP, LOOSE_GRID_MAX_SHARE,
  applyLooseGrid, looseGridOn, looseTileInset, looseTileRect,
} from '../overlay/resources/EGDeskLooseGrid.sys.mjs';
import { fitSurfaceCamera, surfaceSemanticLevel } from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');
const css = read('../overlay/CSS/eg-desk-surface.uc.css').replace(/\r\n/g, '\n');
const script = read('../overlay/JS/eg-desk-surface.uc.js');
const bridge = read('../helper/codex-bridge-server.mjs');
const moduleText = read('../overlay/resources/EGDeskLooseGrid.sys.mjs');

// ---- the surface's own geometry helpers, taken from the file (no window is opened) ----
const cut = (start, endMark) => {
  const from = script.indexOf(start);
  assert.ok(from > 0, `found: ${start}`);
  const to = script.indexOf(endMark, from);
  assert.ok(to > from, `found end of: ${start}`);
  return script.slice(from, to);
};
const parsePxSrc = cut('  function parsePxNumber(value, fallback = 0) {', '  function persistentEntityGeometry(entity) {');
const persistSrc = cut('  function persistentEntityGeometry(entity) {', '  function applyPersistentEntityGeometry(');
const screenRectSrc = cut('    const screenRect = (card, zoom, pan) => {', '    const place = (node, screenX');
const placeSrc = cut('    const place = (node, screenX', '    const authorVisible = entry => {');
const branchSrc = cut('        if (typeof looseGridUi !== \'undefined\' && looseGridUi && level === \'outline\' && !marker?.identity) {', '        if (level === \'marker\') visibleMarkers.push');
const makeView = new Function('LooseGrid', 'state', `
  ${parsePxSrc}
  ${persistSrc}
  ${screenRectSrc}
  ${placeSrc}
  const drawTile = (card, proxy, level, marker, zoom, pan, looseGridUi) => {
    const rect = screenRect(card, zoom, pan);
    const px = rect.x, py = rect.y, pw = rect.width, ph = rect.height;
    ${branchSrc}
    return rect;
  };
  return { persistentEntityGeometry, screenRect, drawTile };
`);
const view = makeView({ looseTileRect }, { cardFullscreen: null });

const fakeCard = (id, x, y, width, height) => ({
  id, style: { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px', zIndex: '1', maxHeight: '' },
  classList: { contains: () => false },
});
const fakeProxy = () => ({ style: {} });
/** Screen box of a placed tile: the tile lives inside the card (world units, then cancels the camera scale). */
const tileScreenBox = (rect, proxy, zoom) => ({
  x: rect.x + Number.parseFloat(proxy.style.left) * zoom, y: rect.y + Number.parseFloat(proxy.style.top) * zoom,
  width: Number.parseFloat(proxy.style.width), height: Number.parseFloat(proxy.style.height),
});
const overlap = (a, b) => a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6 && a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
const gapBetween = (a, b) => Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));

// Boards as they are saved: tiled grids with a small or no gap, mixed sizes, one with far-apart groups.
const grid = (cols, rows, w, h, gap, ox = 0, oy = 0) => Array.from({ length: cols * rows }, (_, i) =>
  [ox + (i % cols) * (w + gap), oy + Math.floor(i / cols) * (h + gap), w, h]);
const BOARDS = {
  'tiled 6x4, no gap': grid(6, 4, 480, 360, 0),
  'tiled 5x5, 8px gap': grid(5, 5, 448, 343, 8, -900, 120),
  'tiled 8x3, 24px gap': grid(8, 3, 520, 400, 24),
  'chat column and wide files': [...grid(1, 6, 320, 420, 0), ...grid(3, 4, 720, 300, 12, 340, 0)],
  'two groups far apart': [...grid(3, 3, 480, 360, 4), ...grid(3, 3, 480, 360, 4, 6000, 3000)],
  'small notes 10x6': grid(10, 6, 260, 200, 6),
};
const VIEWPORTS = [{ left: 32, top: 76, width: 1376, height: 760 }, { left: 32, top: 76, width: 2496, height: 1300 }, { left: 32, top: 76, width: 960, height: 560 }];
const fitOf = (cards, available, maxZoom = 0.9) => {
  const rects = cards.map(card => view.persistentEntityGeometry(card));
  const left = Math.min(...rects.map(r => r.x)), top = Math.min(...rects.map(r => r.y));
  const right = Math.max(...rects.map(r => r.x + r.width)), bottom = Math.max(...rects.map(r => r.y + r.height));
  return fitSurfaceCamera({ x: left, y: top, width: right - left, height: bottom - top }, available, maxZoom);
};
// maxZoom below the fit scale gives the same centred view further out (what zooming out from the fit view shows).
const drawBoard = (cards, available, on, maxZoom = 0.9) => {
  const camera = fitOf(cards, available, maxZoom);
  const zoom = camera.zoom;
  const tiles = [];
  for (const card of cards) {
    const proxy = fakeProxy();
    const probe = view.screenRect(card, zoom, camera.pan);
    const level = surfaceSemanticLevel({ width: probe.width, height: probe.height, fontPx: 13 * zoom });
    const rect = view.drawTile(card, proxy, level, null, zoom, camera.pan, on);
    tiles.push({ level, rect, box: tileScreenBox(rect, proxy, zoom) });
  }
  return { camera, zoom, tiles };
};

test('pure: the inset is half the gap, capped by a share of the shorter side, and zero for a bad size', () => {
  assert.equal(LOOSE_GRID_GAP >= 16 && LOOSE_GRID_GAP <= 24, true, 'plan B3: 16~24px');
  assert.equal(looseTileInset(400, 300), LOOSE_GRID_GAP / 2);
  assert.equal(looseTileInset(88, 52), 52 * LOOSE_GRID_MAX_SHARE);
  for (const bad of [[0, 10], [10, 0], [-5, 10], [NaN, 10], [10, Infinity], [undefined, 10]]) assert.equal(looseTileInset(...bad), 0);
  assert.deepEqual(looseTileRect({ x: 10, y: 20, width: 400, height: 300 }), { x: 18, y: 28, width: 384, height: 284 });
  const small = looseTileRect({ x: 0, y: 0, width: 88, height: 52 });
  assert.ok(small.width >= 88 * (1 - 2 * LOOSE_GRID_MAX_SHARE) && small.height >= 52 * (1 - 2 * LOOSE_GRID_MAX_SHARE), 'a small tile keeps most of its box');
});

test('saved values: card geometry and the fit camera are the same with the flag off and on', () => {
  for (const [name, specs] of Object.entries(BOARDS)) for (const available of VIEWPORTS) {
    const make = () => specs.map((spec, i) => fakeCard('c' + i, ...spec));
    const offCards = make(), onCards = make();
    const savedBefore = JSON.stringify(onCards.map(card => [card.style, view.persistentEntityGeometry(card)]));
    const off = drawBoard(offCards, available, false), on = drawBoard(onCards, available, true);
    assert.deepEqual(on.camera, off.camera, `${name}: same fit camera`);
    assert.equal(JSON.stringify(onCards.map(card => [card.style, view.persistentEntityGeometry(card)])), savedBefore, `${name}: drawing does not write the card`);
    assert.deepEqual(onCards.map(card => view.persistentEntityGeometry(card)), offCards.map(card => view.persistentEntityGeometry(card)), `${name}: same saved geometry`);
    assert.deepEqual(on.tiles.map(t => [t.level, t.rect]), off.tiles.map(t => [t.level, t.rect]), `${name}: same level and card screen box`);
  }
});

test('fit view: no two tiles overlap, every tile stays inside its card box and the screen, and tiles are at least the gap apart', () => {
  let outlineSeen = 0;
  for (const [name, specs] of Object.entries(BOARDS)) for (const available of VIEWPORTS) for (const factor of [1, 0.8, 0.6]) {
    const cards = specs.map((spec, i) => fakeCard('c' + i, ...spec));
    const fit = fitOf(cards, available).zoom;
    const off = drawBoard(cards, available, false, fit * factor), on = drawBoard(cards, available, true, fit * factor);
    const edge = { x: available.left, y: available.top, width: available.width, height: available.height };
    on.tiles.forEach((tile, i) => {
      const { box, rect, level } = tile;
      assert.ok(box.x >= rect.x - 1e-6 && box.y >= rect.y - 1e-6 && box.x + box.width <= rect.x + rect.width + 1e-6
        && box.y + box.height <= rect.y + rect.height + 1e-6, `${name}: tile ${i} inside its card's screen box`);
      assert.ok(box.x >= edge.x - 1e-6 && box.y >= edge.y - 1e-6 && box.x + box.width <= edge.x + edge.width + 1e-6
        && box.y + box.height <= edge.y + edge.height + 1e-6, `${name}: tile ${i} inside the screen area`);
      assert.ok(Math.abs((box.x + box.width / 2) - (rect.x + rect.width / 2)) < 1e-6 && Math.abs((box.y + box.height / 2) - (rect.y + rect.height / 2)) < 1e-6, 'same centre');
      if (level !== 'outline') assert.deepEqual(box, off.tiles[i].box, `${name}: only summary tiles change (${level})`);
      else outlineSeen++;
    });
    for (let a = 0; a < on.tiles.length; a++) for (let b = a + 1; b < on.tiles.length; b++) {
      const A = on.tiles[a], B = on.tiles[b];
      assert.equal(overlap(A.box, B.box), false, `${name} x${factor}: tiles ${a} and ${b} do not overlap`);
      if (A.level === 'outline' && B.level === 'outline') {
        const wanted = looseTileInset(A.rect.width, A.rect.height) + looseTileInset(B.rect.width, B.rect.height);
        assert.ok(gapBetween(A.box, B.box) >= wanted - 1e-6, `${name}: gap ${gapBetween(A.box, B.box)} >= ${wanted}`);
        if (Math.min(A.rect.width, A.rect.height, B.rect.width, B.rect.height) >= LOOSE_GRID_GAP / 2 / LOOSE_GRID_MAX_SHARE) {
          assert.ok(gapBetween(A.box, B.box) >= LOOSE_GRID_GAP - 1e-6, `${name}: ordinary tiles are ${LOOSE_GRID_GAP}px apart`);
        }
      }
    }
  }
  assert.ok(outlineSeen > 100, `the boards reach the summary view (${outlineSeen} tiles)`);
});

test('off draws exactly as before: the old place call, the same tile box as the card box', () => {
  assert.match(branchSrc, /\} else place\(proxy, px, py, pw, ph, rect\.x, rect\.y, zoom\);\n\s*$/, 'the old call is the off path, unchanged');
  const card = fakeCard('c', 100, 200, 480, 360), proxy = fakeProxy();
  const rect = view.drawTile(card, proxy, 'outline', null, 0.2, { x: 5, y: 7 }, false);
  assert.deepEqual(proxy.style, { left: '0px', top: '0px', width: rect.width + 'px', height: rect.height + 'px', transform: 'scale(5)' });
  // A briefing tile and a marker keep the old box even when the flag is on.
  for (const [level, marker] of [['outline', { identity: 'x' }], ['marker', null], ['detail', { identity: 'x' }]]) {
    const p = fakeProxy(); view.drawTile(card, p, level, marker, 0.2, { x: 5, y: 7 }, true);
    assert.deepEqual(p.style, proxy.style, `${level} unchanged`);
  }
});

test('the root class and the capability: off touches nothing, on is one class, a late capability redraws the tiles', () => {
  const calls = [];
  const root = { classList: { add: c => calls.push(['add', c]), remove: c => calls.push(['remove', c]), contains: () => false } };
  assert.equal(applyLooseGrid(root, false), false);
  assert.deepEqual(calls, [], 'off on a clean root writes nothing');
  assert.equal(applyLooseGrid(root, true), true);
  assert.deepEqual(calls, [['add', LOOSE_GRID_CLASS]]);
  assert.equal(applyLooseGrid(null, true), true);
  assert.equal(looseGridOn({ capabilities: { [LOOSE_GRID_CAPABILITY]: true } }), true);
  for (const state of [undefined, null, {}, { capabilities: {} }, { capabilities: { [LOOSE_GRID_CAPABILITY]: 'on' } }, { capabilities: { [LOOSE_GRID_CAPABILITY]: 1 } }]) assert.equal(looseGridOn(state), false);
  assert.match(script, /function bridgeLooseGridField\(bridgeState\) \{[\s\S]*?LooseGrid\?\.looseGridOn\(bridgeState\) === true;[\s\S]*?if \(on !== looseGridUi\) \{[\s\S]*?applyLooseGrid\(document\.documentElement, on\);[\s\S]*?state\.refreshSemanticProjections\?\.\(\);[\s\S]*?return \{\};\n  \}/);
  assert.equal((script.match(/\.\.\.bridgeLooseGridField\(bridgeState\),/g) || []).length, 2, 'every state read applies the capability');
  // declared before the first state read and before the tile render uses it (no read before the let)
  assert.ok(script.indexOf('let LooseGrid = null, looseGridUi = false;') > 0);
  assert.ok(script.indexOf('let LooseGrid = null, looseGridUi = false;') < script.indexOf('function bridgeLooseGridField('));
  assert.equal((script.match(/looseGridUi/g) || []).length, 6, 'declared, compared, set, named in two comments, and read by the tile render behind a typeof guard');
  assert.doesNotMatch(moduleText, /\b(setTimeout|clearTimeout|fetch|window|document)\b(?!\.documentElement)/, 'system scope: no window globals in the module');
});

test('storage and arrangement never read the flag', () => {
  assert.doesNotMatch(persistSrc, /loose/i);
  for (const rel of ['../overlay/resources/EGDeskWorkbenchArrange.sys.mjs', '../overlay/resources/EGDeskCanvasLayout.sys.mjs', '../overlay/resources/EGDeskSurfaceState.sys.mjs', '../helper/desk-store.mjs']) {
    let text = ''; try { text = read(rel); } catch { continue; }
    assert.doesNotMatch(text, /LooseGrid|loose-grid|looseGrid|LOOSE_GRID/, rel);
  }
  assert.equal((script.match(/LooseGrid\./g) || []).length, 3, 'the surface uses the module in three places: load, capability, tile');
});

test('bridge: the capability key exists only for EGDESK_DESIGN_LOOSE_GRID=on', () => {
  const line = bridge.split('\n').map(l => l.trim()).filter(l => l.includes('designLooseGrid') && !l.startsWith('//'));
  assert.deepEqual(line, [`...(process.env.EGDESK_DESIGN_LOOSE_GRID === 'on' ? { designLooseGrid: true } : {}),`]);
  const evalWith = env => new Function('process', `return ({ ${line[0]} })`)({ env });
  for (const env of [{}, { EGDESK_DESIGN_LOOSE_GRID: 'off' }, { EGDESK_DESIGN_LOOSE_GRID: '1' }, { EGDESK_DESIGN_LOOSE_GRID: 'true' }]) assert.equal(JSON.stringify(evalWith(env)), '{}');
  assert.deepEqual(evalWith({ EGDESK_DESIGN_LOOSE_GRID: 'on' }), { designLooseGrid: true });
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_DESIGN_LOOSE_GRID',/);
});

test('stylesheet: every rule of the flag is under the root class, outside the look block, and paints only', () => {
  const BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.slice(end + END.length).trim(), '', 'nothing follows the end marker');
  assert.doesNotMatch(css.slice(begin), /egd-design-loose-grid/, 'not inside the look block');
  const FLAG_BEGIN = '/* EGD-FLAG-BEGIN EGDESK_DESIGN_LOOSE_GRID */', FLAG_END = '/* EGD-FLAG-END EGDESK_DESIGN_LOOSE_GRID */';
  const from = css.indexOf(FLAG_BEGIN), to = css.indexOf(FLAG_END) + FLAG_END.length;
  assert.ok(from > 0 && to > from + FLAG_END.length && to < begin, 'one marked flag block before the look block');
  assert.equal(css.indexOf(FLAG_BEGIN, from + 1), -1, 'one begin marker');
  assert.ok(css.slice(to).trimStart().startsWith('/* Round i (L64, EGDESK_BOARD_DRAW)'), 'the block sits next to the Board region rules');
  const block = css.slice(from, to);
  assert.doesNotMatch(css.slice(0, from) + css.slice(to), /egd-design-loose-grid/, 'off: without the block the stylesheet never names the class');
  const rules = readCssRules(block);
  assert.ok(rules.length >= 4, `rules found (${rules.length})`);
  for (const rule of rules) {
    const selector = rule.selector ?? rule.selectors?.join(', ') ?? '';
    for (const part of selector.split(/,(?![^(]*\))/)) assert.match(part.trim(), /^:root\.egd-design-loose-grid /, `scoped: ${part}`);
  }
  const body = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const props = [...body.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:/gm)].map(m => m[1]).filter(p => !['root', 'has', 'not', 'hover', 'prefers-contrast'].includes(p));
  for (const prop of props) assert.ok(['border-color', 'box-shadow', 'background'].includes(prop), `paint only: ${prop}`);
  assert.match(block, /@media \(prefers-contrast: no-preference\)/, "with 'more contrast' the lines stay");
});
