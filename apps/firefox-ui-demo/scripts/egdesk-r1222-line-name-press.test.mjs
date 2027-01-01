// The name of a line can be pressed where the resize edges of its two cards meet over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');

test('카드 사이가 좁아도 이름표를 누르면 이름표가 눌리고, 벗어나면 카드 모서리가 다시 잡힌다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-line-name-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const page = `<!doctype html><meta charset="utf-8"><html class="egd-design-virtual" data-egd-world-fixed-canvas="1"><body style="margin:0"><style>${read('CSS/eg-desk-surface.uc.css')}
    #desk { position: absolute; inset: 0; isolation: isolate } .egd-card-chrome-resize { position: absolute; pointer-events: auto; z-index: 1 }</style>
    <div id="desk"></div><div id="over" style="position:absolute;inset:0;z-index:99;pointer-events:none"><i class="egd-card-chrome-resize" style="left:0;top:200px;width:900px;height:16px"></i><i class="egd-card-chrome-resize" style="left:0;top:216px;width:900px;height:16px"></i></div>
    <script>${read('resources/EGDeskCanvasConnectors.sys.mjs').replace(/^import .*$/gm, '').replace(/^export /gm, '').replace(/<\/script/g, '<\\/script')}
    const rects = { a: { x: 100, y: 40, width: 300, height: 160 }, b: { x: 100, y: 232, width: 300, height: 160 } };
    window.controller = createCanvasConnectorController({ document, window, canvasLayer: document.getElementById('desk'), getZoom: () => 1, getTargetRect: (kind, id) => rects[id] || null, listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
    controller.store.addConnector({ id: 'link', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, label: '검토' }); controller.syncAll();</script></html>`;
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, page);
  const seen = await withHeadlessGecko(async session => {
    await session.navigate(`file://${file}`);
    return session.call(() => {
      const pill = document.querySelector('.egd-desk-connector-pill');
      pill.style.left = '250px'; pill.style.top = '216px';
      const box = pill.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const kind = (px, py) => { const hit = document.elementFromPoint(px, py); return hit?.closest('.egd-desk-connector-pill') ? 'name' : hit?.closest('.egd-card-chrome-resize') ? 'edge' : 'other'; };
      const move = (px, py, buttons = 0) => { document.elementFromPoint(px, py).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: px, clientY: py, buttons })); return kind(px, py); };
      const far = [box.right + 60, y];
      const out = { covered: kind(x, y), inHand: move(x, y, 1), on: move(x, y), pressed: move(x + 1, y, 1), stays: move(x, box.bottom - 2) };
      move(...far);
      out.off = kind(...far); out.back = kind(x, y);
      // An edge that lies over the name's end only: it steps aside before the hand gets there, so the name stays open on the way to its cross.
      const end = box.right - 2;
      for (const edge of document.querySelectorAll('.egd-card-chrome-resize')) edge.style.cssText = `left:${end - 4}px;top:0;width:8px;height:600px`;
      out.end = kind(end, y); out.toward = move(x, y); out.ahead = kind(end, y); move(...far); out.after = kind(end, y);
      for (const edge of document.querySelectorAll('.egd-card-chrome-resize')) edge.style.cssText = 'left:0;top:200px;width:900px;height:32px';
      pill.setAttribute('data-connector-occluded', 'true');
      out.hidden = move(x, y);
      return out;
    });
  });
  assert.deepEqual(seen, { covered: 'edge', inHand: 'edge', on: 'name', pressed: 'name', stays: 'name', off: 'edge', back: 'edge', end: 'edge', toward: 'name', ahead: 'name', after: 'edge', hidden: 'edge' });
});
