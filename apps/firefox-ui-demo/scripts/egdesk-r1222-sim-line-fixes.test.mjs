import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const code = read('resources/EGDeskCanvasConnectors.sys.mjs').replace(/^export /gm, '');
const css = read('CSS/eg-desk-surface.uc.css');

// Real layout, real hit testing: the desk, its cards and the controller, without the rest of the app.
const page = (sheet, source, body) => {
  const style = document.createElement('style');
  style.textContent = sheet;
  document.head.append(style);
  document.documentElement.className = 'egd-design-virtual';
  document.body.style.margin = '0';
  const { createCanvasConnectorController } = new Function(`${source}\nreturn { createCanvasConnectorController };`)();
  const viewport = document.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.cssText = 'position:fixed;inset:0';
  const layer = document.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0';
  viewport.append(layer);
  document.body.replaceChildren(viewport);
  const desk = { zoom: 1, rects: {}, viewport, layer, changes: [] };
  desk.controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => desk.zoom,
    clientToWorld: (x, y) => ({ x: x / desk.zoom, y: y / desk.zoom }), onChange: c => desk.changes.push(c.reason),
    getTargetRect: (kind, id) => desk.rects[id] || null,
    listTargets: () => Object.entries(desk.rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
  desk.show = (rects, link, zoom = 1) => {
    desk.zoom = zoom;
    layer.style.transform = `scale(${zoom})`;
    document.documentElement.style.setProperty('--egd-camera-zoom', zoom);
    layer.querySelectorAll('.egd-canvas-card').forEach(card => card.remove());
    desk.rects = rects;
    for (const r of Object.values(rects)) {
      const card = document.createElement('div');
      card.className = 'egd-canvas-card';
      card.style.cssText = `position:absolute;box-sizing:border-box;padding:0;border:0;min-width:0;min-height:0;z-index:10;left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px`;
      layer.append(card);
    }
    for (const c of desk.controller.store.listConnectors()) desk.controller.store.removeConnector(c.id);
    desk.controller.store.addConnector({ id: 'link', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, ...link });
    desk.controller.syncAll();
  };
  desk.pill = () => layer.querySelector('.egd-desk-connector-pill');
  desk.path = () => layer.querySelector('.egd-desk-connector-path');
  desk.at = t => { const p = desk.path().getPointAtLength(desk.path().getTotalLength() * t); return { x: p.x * desk.zoom, y: p.y * desk.zoom }; };
  desk.seat = () => { const r = desk.pill().getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  desk.shown = () => { const s = desk.seat(); return !!document.elementFromPoint(s.x, s.y)?.closest('.egd-desk-connector-pill'); };
  desk.move = (x, y, extra = {}) => (document.elementFromPoint(x, y) || viewport).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, ...extra }));
  desk.away = () => desk.move(1100, 40);
  try { return new Function('desk', body)(desk); } finally { desk.controller.dispose(); }
};
const onDesk = body => withHeadlessGecko(async session => { await session.setViewport(1200, 900); return session.call(page, css, code, body); }, { prefix: 'quiet-line-', timeoutMs: 60000 });
const common = `
  const apart = { a: { x: 80, y: 100, width: 300, height: 200 }, b: { x: 700, y: 420, width: 300, height: 200 } };
  const stacked = gap => ({ a: { x: 300, y: 100, width: 326, height: 230 }, b: { x: 300, y: 330 + gap, width: 252, height: 160 } });
`;

test('an unnamed idle link rests as its line alone, and points anywhere on it bring up its handle', async () => {
  const out = await onDesk(`${common}
    const out = [];
    for (const zoom of [1, 0.6]) {
      desk.show(apart, {}, zoom);
      desk.away();
      const row = { zoom, rest: desk.shown(), hits: [], text: desk.pill().querySelector('.egd-desk-connector-label-btn').textContent };
      for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        desk.away();
        const p = desk.at(t);
        desk.move(p.x + 5, p.y + 5);
        row.hits.push(desk.shown() && desk.pill().querySelector('.egd-conn-remove-btn').getBoundingClientRect().width > 0);
      }
      row.middle = Math.hypot(desk.seat().x - desk.at(0.5).x, desk.seat().y - desk.at(0.5).y);
      desk.away();
      row.after = desk.shown();
      row.repeatsItself = desk.pill().querySelector('.egd-desk-connector-label-btn').title === row.text;
      out.push(row);
    }
    return out;`);
  for (const row of out) {
    assert.deepEqual([row.rest, row.after, row.repeatsItself], [false, false, false], JSON.stringify(row));
    assert.deepEqual(row.hits, [true, true, true, true, true]);
    assert.equal(row.text, '라벨 입력');
    assert.ok(row.middle < 3, JSON.stringify(row));
  }
});

test('the handle stays up on the way to it, even straight across a bend, and a press on the line still reaches the desk', async () => {
  const out = await onDesk(`${common}
    desk.show(apart, {});
    const lost = [];
    for (const t of [0.05, 0.25, 0.75, 0.95]) {
      desk.away();
      const p = desk.at(t);
      desk.move(p.x, p.y);
      const s = desk.seat();
      for (let i = 1; i <= 20; i++) { desk.move(p.x + (s.x - p.x) * i / 20 + (i % 2), p.y + (s.y - p.y) * i / 20); if (!desk.shown()) { lost.push([t, i]); break; } }
    }
    desk.away();
    const p = desk.at(0.2), pressed = [];
    desk.viewport.addEventListener('mousedown', ev => pressed.push(ev.target === desk.viewport || ev.target === desk.layer));
    desk.move(p.x, p.y);
    document.elementFromPoint(p.x, p.y).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: p.x, clientY: p.y }));
    desk.move(p.x + 2, p.y, { buttons: 1 });
    const whileDragging = desk.shown();
    const s = desk.seat();
    document.elementFromPoint(s.x, s.y).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: s.x, clientY: s.y }));
    return { lost, pressed, whileDragging };`);
  assert.deepEqual(out, { lost: [], pressed: [true, true], whileDragging: false });
});

test('a card over the line does not bring up the handle', async () => {
  const out = await onDesk(`${common}
    desk.show({ ...apart, c: { x: 440, y: 230, width: 200, height: 260 } }, { });
    const over = [];
    for (let t = 0.05; t < 1; t += 0.05) { desk.away(); const p = desk.at(t); if (document.elementFromPoint(p.x, p.y)?.closest('.egd-canvas-card')) { desk.move(p.x, p.y); over.push(desk.shown()); } }
    desk.show(stacked(-60), {});
    const p = { x: 420, y: 310 };
    desk.move(p.x, p.y);
    return { over, overlapped: desk.shown() };`);
  assert.ok(!out.over.includes(true));
  assert.equal(out.overlapped, false);
});

test('the keyboard reaches the handle, and the link can be named or cut from there', async () => {
  const out = await onDesk(`${common}
    desk.show(stacked(10), {});
    desk.away();
    const [dot, name, cut] = desk.pill().querySelectorAll('button');
    const out = { rest: desk.shown(), steps: [] };
    for (const button of [dot, name]) { button.focus({ focusVisible: true }); out.steps.push([document.activeElement === button, desk.shown(), cut.getBoundingClientRect().width > 0]); }
    cut.focus({ focusVisible: true });
    out.cutReached = document.activeElement === cut;
    document.activeElement.blur();
    out.left = desk.shown();
    cut.click();
    out.links = desk.controller.store.size();
    return out;`);
  assert.deepEqual(out, { rest: false, steps: [[true, true, true], [true, true, true]], cutReached: true, left: false, links: 0 });
});

test('the connector tool keeps every handle and its cut button up; named links and links with a state never rest', async () => {
  const out = await onDesk(`${common}
    desk.show(apart, {});
    desk.away();
    desk.controller.setConnectMode(true);
    const cut = desk.pill().querySelector('.egd-conn-remove-btn');
    const out = { tool: [desk.shown(), cut.getBoundingClientRect().width > 0] };
    desk.controller.setConnectMode(false);
    out.toolOff = desk.shown();
    for (const link of [{ label: '근거' }, { state: 'active' }, { state: 'done' }, { state: 'blocked' }, { state: 'cancelled' }]) {
      desk.show(apart, link);
      desk.away();
      out[link.label || link.state] = [desk.shown(), desk.pill().querySelector('.egd-desk-connector-label-btn').textContent];
    }
    desk.show(apart, {});
    desk.pill().querySelector('.egd-desk-connector-dot').click();
    out.cycled = desk.shown();
    return out;`);
  assert.deepEqual(out, { tool: [true, true], toolOff: false, 근거: [true, '근거'], active: [true, '진행 중'], done: [true, '완료'], blocked: [true, '막힘'], cancelled: [true, '취소됨'], cycled: true });
});

test('stacked cards keep the short line in view at any gap', async () => {
  const out = await onDesk(`${common}
    const side = [{ x: 0, y: 60, width: 290, height: 700 }, { x: 636, y: 60, width: 300, height: 700 }];
    const covered = () => { let n = 0; for (let i = 1; i < 50; i++) { const p = desk.at(i / 50); if (![desk.viewport, desk.layer].includes(document.elementFromPoint(p.x, p.y))) n++; } return n; };
    const out = [];
    for (const zoom of [1, 0.6]) for (const gap of [6, 12, 23, 30, 60]) { desk.show({ ...stacked(gap), l: side[0], r: side[1] }, {}, zoom); desk.away(); out.push([zoom, gap, covered()]); }
    return out;`);
  for (const [zoom, gap, covered] of out) assert.ok(covered <= 2, JSON.stringify({ zoom, gap, covered }));
});

test('the screen check reads the handle only while it is on screen', async () => {
  const audit = read('resources/EGDeskVisualAudit.sys.mjs').replace(/^export /gm, '');
  const out = await onDesk(`${common}
    const { auditVisualDom } = new Function(${JSON.stringify(audit)} + '\\nreturn { auditVisualDom };')();
    desk.show(apart, {});
    const found = () => auditVisualDom(desk.layer).elements.some(e => e.role === 'connector-pill');
    desk.away();
    const rest = found();
    const p = desk.at(0.3);
    desk.move(p.x, p.y);
    return { rest, pointed: found() };`);
  assert.deepEqual(out, { rest: false, pointed: true });
});
