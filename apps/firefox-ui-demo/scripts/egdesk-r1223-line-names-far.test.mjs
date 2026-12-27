import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as ScreenLabels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const js = read('JS/eg-desk-surface.uc.js');
const css = read('CSS/eg-desk-surface.uc.css');
const code = read('resources/EGDeskCanvasConnectors.sys.mjs').replace(/^export /gm, '');

test('the names of lines go and come with the names of cards, once the camera rests', () => {
  const source = js.match(/ {4}const syncFarNames = zoom => \{[\s\S]*?\n {4}\};\n/)[0];
  let syncs = 0;
  const state = { canvasConnectors: { syncAll: () => { syncs += 1; } } };
  const document = { documentElement: { getAttribute: () => '1' } };
  const sync = new Function('state', 'document', 'screenLabelsMod', 'entries', `${source}\nreturn syncFarNames;`)(state, document, () => ScreenLabels, new Map());
  const seen = [1, 0.6, 0.55, 0.54, 0.25, 0.1, 0.6].map(zoom => { sync(zoom); return state.lineNamesFar === true; });
  assert.deepEqual(seen, [false, false, false, true, true, true, false]);
  assert.equal(syncs, 2, 'the lines are drawn again only when that changes');
});

const page = (sheet, source) => {
  const style = document.createElement('style');
  style.textContent = sheet;
  document.head.append(style);
  const root = document.documentElement;
  root.className = 'egd-design-virtual';
  for (const name of ['world-fixed-canvas', 'card-chrome-layer', 'edge-context-bar']) root.setAttribute(`data-egd-${name}`, '1');
  document.body.style.margin = '0';
  const { createCanvasConnectorController } = new Function(`${source}\nreturn { createCanvasConnectorController };`)();
  const viewport = document.createElement('div'), layer = document.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.cssText = 'position:absolute;left:0;top:0;width:1200px;height:800px';
  layer.id = 'egd-canvas-layer';
  layer.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0';
  viewport.append(layer);
  document.body.replaceChildren(viewport);
  const rects = { a: { x: 200, y: 200, width: 400, height: 300 }, b: { x: 2400, y: 200, width: 400, height: 300 } };
  let zoom = 1, far = false;
  const controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => zoom, namesAreFar: () => far,
    clientToWorld: (x, y) => ({ x: x / zoom, y: y / zoom }), getTargetRect: (kind, id) => rects[id] || null,
    listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
  controller.store.addConnector({ id: 'l', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, label: '견적 비교 요청' });
  const card = document.createElement('div');
  card.className = 'egd-canvas-card';
  card.style.cssText = 'position:absolute;left:200px;top:200px;width:400px;height:300px';
  card.innerHTML = '<div class="egd-card-far-name" data-at="above" style="width:90px">견적서</div>';
  layer.append(card);
  const at = (z, isFar) => {
    zoom = z; far = isFar;
    viewport.style.setProperty('--egd-camera-zoom', z);
    layer.style.transform = `scale(${z})`;
    controller.syncAll();
  };
  const look = () => {
    const pill = document.querySelector('.egd-desk-connector-pill'), name = pill.querySelector('.egd-desk-connector-label-btn'), box = pill.getBoundingClientRect(), it = getComputedStyle(pill);
    return { shown: it.clipPath === 'none' && it.display !== 'none', letters: Math.round(parseFloat(getComputedStyle(name).fontSize) * box.width / pill.offsetWidth * 10) / 10, middle: [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] };
  };
  const point = (x, y) => (document.elementFromPoint(x, y) || viewport).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
  const out = {};
  try {
    at(1, false); out.near = look();
    at(0.25, false); out.moving = look();
    at(0.25, true); out.far = look();
    const [x, y] = out.far.middle;
    point(x - 100, y + 2); out.pointed = look();
    point(x - 100, y + 200); out.left = look();
    document.querySelector('.egd-desk-connector-label-btn').focus({ focusVisible: true }); out.focused = look(); document.activeElement.blur();
    at(1, false); out.back = look();
    const paint = getComputedStyle(document.querySelector('.egd-card-far-name')).backgroundColor;
    out.paper = paint !== 'transparent' && !/, 0\)$/.test(paint);
    return out;
  } finally { controller.dispose(); }
};

test('a name of a line too small to read is not shown; pointing at the line or tabbing to it shows it at the size it has at 100%, in its place', async () => {
  const out = await withHeadlessGecko(async session => { await session.setViewport(1200, 900); return session.call(page, css, code); }, { prefix: 'line-names-far-', timeoutMs: 90000 });
  assert.equal(out.near.shown, true);
  assert.equal(out.moving.shown, true, 'nothing changes while the camera moves');
  assert.equal(out.far.shown, false);
  for (const it of [out.pointed, out.focused]) {
    assert.deepEqual([it.shown, it.letters], [true, out.near.letters]);
    assert.ok(Math.hypot(it.middle[0] - out.moving.middle[0], it.middle[1] - out.moving.middle[1]) <= 2, JSON.stringify([it.middle, out.moving.middle]));
  }
  assert.equal(out.left.shown, false);
  assert.deepEqual(out.back, out.near);
  assert.equal(out.paper, true, 'a line behind the name of a card does not show through it');
});

test('the field for a name opened from far away has the size of the name, not of the zoom', () => {
  assert.match(js, /if \(pill\.hasAttribute\?\.\('data-connector-far'\)\) form\.setAttribute\('data-connector-far', ''\);/);
  assert.match(css, /:is\(\.egd-desk-connector-pill, \.egd-conn-inline-edit\)\[data-connector-far\] \{[^}]*scale: calc\(1 \/ var\(--egd-camera-zoom, 1\)\)/);
  assert.match(css, /\.egd-conn-inline-edit\[data-connector-far\] \{ margin-top: calc\(18px \* \(1 \/ var\(--egd-camera-zoom, 1\) - 1\)\)/, "and stands as far under the name as at 100%");
});
