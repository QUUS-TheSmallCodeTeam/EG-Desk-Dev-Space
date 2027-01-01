import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const code = read('resources/EGDeskCanvasConnectors.sys.mjs').replace(/^export /gm, '');
const css = read('CSS/eg-desk-surface.uc.css');

// Real widths and real boxes: the desk as it is shown today, without the rest of the app.
const page = (sheet, source, body) => {
  const style = document.createElement('style');
  style.textContent = sheet;
  document.head.append(style);
  const root = document.documentElement;
  root.className = 'egd-design-virtual';
  for (const name of ['world-fixed-canvas', 'card-chrome-layer', 'edge-context-bar']) root.setAttribute(`data-egd-${name}`, '1');
  document.body.style.margin = '0';
  const { createCanvasConnectorController } = new Function(`${source}\nreturn { createCanvasConnectorController };`)();
  const layer = document.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.cssText = 'position:absolute;left:0;top:0';
  document.body.replaceChildren(layer);
  const desk = { rects: {}, moving: false };
  const controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => 1, isCardMoving: () => desk.moving,
    clientToWorld: (x, y) => ({ x, y }), getTargetRect: (kind, id) => desk.rects[id] || null,
    getCardNameBox: (id, rect) => desk.signs?.[id] ? { x: rect.x, y: rect.y - 72, width: desk.signs[id], height: 56 } : null,
    listTargets: () => Object.entries(desk.rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
  desk.put = (rects, links) => {
    desk.rects = rects;
    for (const c of controller.store.listConnectors()) controller.store.removeConnector(c.id);
    links.forEach(([from, to, label, direction = 'forward'], i) => controller.store.addConnector({ id: `l${i}`, from: { kind: 'card', id: from }, to: { kind: 'card', id: to }, label, direction }));
    controller.syncAll();
  };
  desk.move = (id, dx, dy) => { const r = desk.rects[id]; desk.rects[id] = { ...r, x: r.x + dx, y: r.y + dy }; controller.syncAll(); };
  desk.names = () => [...document.querySelectorAll('.egd-desk-connector-pill')].filter(p => p.getAttribute('data-connector-occluded') !== 'true');
  const meet = (a, b, slack) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > slack && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > slack;
  desk.covered = () => {
    const cards = Object.entries(desk.rects).map(([id, r]) => [`card ${id}`, { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height }]);
    const behind = q => cards.some(([, c]) => (q.left + q.right) / 2 > c.left && (q.left + q.right) / 2 < c.right && (q.top + q.bottom) / 2 > c.top && (q.top + q.bottom) / 2 < c.bottom);
    const heads = [...layer.querySelectorAll('.egd-desk-connector-arrow')].map(a => [`arrow of ${a.parentNode.getAttribute('data-connector-id')}`, a.getBoundingClientRect()]).filter(([, q]) => !behind(q));
    return desk.names().flatMap(p => [...heads, ...cards].filter(([what, q]) => meet(p.getBoundingClientRect(), q, what.startsWith('card') ? 3 : 2)).map(([what]) => `${p.getAttribute('data-connector-id')} on ${what}`));
  };
  try { return new Function('desk', body)(desk); } finally { controller.dispose(); }
};
const onDesk = body => withHeadlessGecko(async session => { await session.setViewport(1200, 900); return session.call(page, css, code, body); }, { prefix: 'line-names-', timeoutMs: 90000 });
const random = `
  let seed = 11;
  const r = (a, b) => {
    seed = (seed + 0x6D2B79F5) | 0;
    let q = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    q = (q + Math.imul(q ^ (q >>> 7), 61 | q)) ^ q;
    return Math.round(a + (b - a) * (((q ^ (q >>> 14)) >>> 0) / 4294967296));
  };
  const words = ['견적 비교 요청', '하늘테크 바다산업 한빛전기 견적 비교해서 정리', '확인', '설치비 포함인지 전화로 다시 확인'];
  const layout = () => {
    const rects = {};
    for (const id of 'abcdef') for (let n = 0; n < 40; n++) {
      const q = { x: r(20, 900), y: r(60, 640), width: r(200, 330), height: r(120, 240) };
      if (Object.values(rects).some(p => q.x < p.x + p.width + 16 && p.x < q.x + q.width + 16 && q.y < p.y + p.height + 16 && p.y < q.y + q.height + 16)) continue;
      rects[id] = q;
      break;
    }
    const ids = Object.keys(rects), links = [];
    for (let n = r(2, 5); n > 0; n--) {
      const a = ids[r(0, ids.length - 1)], b = ids[r(0, ids.length - 1)];
      if (a !== b && !links.some(l => l.includes(a) && l.includes(b))) links.push([a, b, words[r(0, 3)], r(0, 4) ? 'forward' : 'bidirectional']);
    }
    return [rects, links];
  };
`;

test('no name lies over an arrowhead, its own or another line\'s, or over a card', async () => {
  const out = await onDesk(`${random}
    const bad = [];
    let names = 0;
    for (let i = 0; i < 300; i++) { const [rects, links] = layout(); desk.put(rects, links); names += desk.names().length; const c = desk.covered(); if (c.length) bad.push([i, ...c]); }
    return { names, bad };`);
  assert.ok(out.names > 500, String(out.names));
  assert.deepEqual(out.bad, []);
});

test('while a card is dragged a name keeps its place on its line, and one that has to leave is seen going there', async () => {
  const out = await onDesk(`${random}
    const jumped = [];
    let steps = 0;
    for (let i = 0; i < 40; i++) {
      const [rects, links] = layout();
      if (!links.length) continue;
      desk.moving = false;
      desk.put(rects, links);
      desk.moving = true;
      let last = {};
      for (let k = 0; k < 60; k++) {
        desk.move(links[0][0], i % 2 ? 4 : -4, i % 5 - 2);
        const now = {};
        for (const p of desk.names()) {
          const id = p.getAttribute('data-connector-id'), mid = p._egdPillBaseMidpoint;
          now[id] = [parseFloat(p.style.left), parseFloat(p.style.top), mid.x, mid.y];
          if (!last[id]) continue;
          steps++;
          const went = Math.hypot(now[id][0] - last[id][0], now[id][1] - last[id][1]) - Math.hypot(mid.x - last[id][2], mid.y - last[id][3]);
          if (went > 20 && !p.getAnimations().some(a => a.playState === 'running')) jumped.push([i, k, id, Math.round(went)]);
        }
        last = now;
      }
    }
    return { steps, jumped };`);
  assert.ok(out.steps > 3000, String(out.steps));
  assert.deepEqual(out.jumped, []);
});

test('let go, every name is where it would be had the desk been opened that way', async () => {
  const out = await onDesk(`${random}
    const seats = () => desk.names().map(p => [p.getAttribute('data-connector-id'), p.style.left, p.style.top].join(' ')).sort();
    const other = [];
    for (let i = 0; i < 30; i++) {
      const [rects, links] = layout();
      if (!links.length) continue;
      desk.put(rects, links);
      desk.moving = true;
      for (let k = 0; k < 40; k++) desk.move(links[0][0], i % 2 ? 4 : -4, 1);
      desk.moving = false;
      desk.move(links[0][0], 0, 0);
      const left = seats();
      desk.put({ ...desk.rects }, links);
      if (JSON.stringify(left) !== JSON.stringify(seats())) other.push(i);
    }
    return other;`);
  assert.deepEqual(out, []);
});

test('a name leaves the edge of a card alone when there is a clear place beside it', async () => {
  const out = await onDesk(`
    const box = (x, y, width, height) => ({ x, y, width, height });
    desk.put({ a: box(445, 554, 266, 229), b: box(790, 264, 287, 208), c: box(226, 122, 273, 188), d: box(798, 621, 239, 201), e: box(57, 431, 224, 152), f: box(496, 358, 227, 124) },
      [["d", "e", "견적 비교 요청"], ["f", "b", "확인"], ["a", "b", "하늘테크 바다산업 한빛전기 견적 비교해서 정리"], ["d", "c", "확인"]]);
    const q = document.querySelector(".egd-desk-connector-pill[data-connector-id=l3]").getBoundingClientRect();
    return Object.entries(desk.rects).filter(([, r]) => Math.min(q.right, r.x + r.width) - Math.max(q.left, r.x) > 0.5 && Math.min(q.bottom, r.y + r.height) - Math.max(q.top, r.y) > 0.5).map(([id]) => id);`);
  assert.deepEqual(out, []);
});

test('a name does not hide behind a card its line only passes while there is room elsewhere along the line', async () => {
  const out = await onDesk(`
    const box = (x, y, width, height) => ({ x, y, width, height });
    const shown = () => [desk.names().filter(p => p.getClientRects().length).map(p => p.textContent.slice(0, -1)), desk.covered()];
    desk.put({ note: box(720, 610, 340, 202), time: box(262, 268, 240, 160), visit: box(126, 154, 240, 160), folder: box(115, 495, 518, 270), page: box(720, 162, 518, 432) }, [["note", "time", "시연 시간"]]);
    const first = shown();
    desk.put({ memo: box(639, 382, 260, 160), graph: box(923, 265, 470, 553), bar: box(195, 265, 420, 290), quad: box(1417, 265, 470, 368) },
      [["memo", "graph", "메모 근거"], ["graph", "bar", "성능 실측"], ["bar", "quad", "우선순위"]]);
    return [first, shown()];`);
  assert.deepEqual(out, [[['시연 시간'], []], [['메모 근거', '성능 실측', '우선순위'], []]]);
});

test('seen from far away, no name of a line lies over the name of a card', async () => {
  const out = await onDesk(`${random}
    const bad = [];
    let names = 0;
    for (let i = 0; i < 200; i++) {
      const [rects, links] = layout();
      desk.signs = Object.fromEntries(Object.entries(rects).filter(([id, r]) => !Object.entries(rects).some(([o, q]) => o !== id && q.x < r.x + 200 && r.x < q.x + q.width && q.y < r.y - 16 && r.y - 72 < q.y + q.height)).map(([id]) => [id, 200]));
      desk.put(rects, links);
      for (const p of desk.names()) {
        names++;
        const b = p.getBoundingClientRect();
        for (const [id, width] of Object.entries(desk.signs)) { const r = rects[id]; if (Math.min(b.right, r.x + width) - Math.max(b.left, r.x) > 1 && Math.min(b.bottom, r.y - 16) - Math.max(b.top, r.y - 72) > 1) bad.push([i, p.getAttribute('data-connector-id'), id].join(' ')); }
      }
    }
    return { names, bad };`);
  assert.ok(out.names > 300, String(out.names));
  assert.deepEqual(out.bad, []);
});
