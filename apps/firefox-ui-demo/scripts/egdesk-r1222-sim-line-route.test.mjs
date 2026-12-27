// A line keeps to one side of its cards at every zoom and wherever the desk is moved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const code = fs.readFileSync(new URL('../overlay/resources/EGDeskCanvasConnectors.sys.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
const page = source => {
  const { createCanvasConnectorController } = new Function(`${source}\nreturn { createCanvasConnectorController };`)();
  document.documentElement.className = 'egd-design-virtual';
  document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
  document.documentElement.setAttribute('data-egd-edge-context-bar', '1');
  const layer = document.createElement('div');
  document.body.replaceChildren(layer);
  const a = { x: 130, y: 546, width: 252, height: 164 }, quote = { x: 130, y: 112, width: 602, height: 402 };
  const out = [];
  for (const [name, b] of Object.entries({ chart: { x: 404, y: 546, width: 326, height: 232 }, far: { x: 460, y: 546, width: 326, height: 232 }, below: { x: 130, y: 726, width: 300, height: 200 } })) {
    const row = { name, sides: [] };
    for (const label of ['설치비', '']) for (const zoom of [0.38, 0.6, 0.98, 1, 1.2, 1.7]) for (const top of [0, 540]) {
      const rects = { a, b, quote };
      const controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => zoom, clientToWorld: (x, y) => ({ x: x / zoom, y: y / zoom }),
        getSafeTopWorldY: () => top, getSafeLeftWorldX: () => 0, getTargetRect: (kind, id) => rects[id] || null,
        listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
      controller.store.addConnector({ id: 'link', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, label });
      controller.syncAll();
      const [x0, y0, , y1] = layer.querySelector('.egd-desk-connector-path').getAttribute('d').match(/-?[\d.]+/g).map(Number);
      row.sides.push(`${label}|${y0 === a.y ? 'top' : y0 === a.y + a.height ? 'bottom' : 'side'}|${Math.sign(y1 - y0)}|${x0 < a.x + 60 ? 'l' : 'r'}`);
      controller.dispose();
    }
    out.push({ name, named: [...new Set(row.sides.slice(0, 12))], quiet: [...new Set(row.sides.slice(12))] });
  }
  return out;
};

test('배율을 바꾸거나 책상을 옮겨도 이은 선은 같은 쪽으로 돈다', async () => {
  const out = await withHeadlessGecko(async session => { await session.setViewport(1200, 900); return session.call(page, code); }, { prefix: 'line-route-', timeoutMs: 60000 });
  for (const row of out) assert.deepEqual([row.named.length, row.quiet.length], [1, 1], JSON.stringify(row));
});
