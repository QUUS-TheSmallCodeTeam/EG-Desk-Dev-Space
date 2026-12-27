import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const extract = name => {
  const start = source.indexOf(`  function ${name}(`);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};
function prepare({ top = false, linked = false } = {}) {
  const { doc, body, win } = createStrictMockDom();
  const el = (tag, attrs = {}, text) => {
    const node = doc.createElement(tag);
    if (attrs.onclick) node.addEventListener('click', attrs.onclick);
    if (text) node.textContent = text;
    return node;
  };
  const root = el('div'), bar = el('div'), chart = el('div'), anchor = el('button');
  chart.id = 'chart'; bar.id = 'egd-edge-context-bar';
  for (const node of [root, bar, chart]) body.appendChild(node);
  (top ? bar : root).appendChild(anchor);
  root._memoRecord = { id: 'memo', links: linked ? [{ targetViewId: 'chart', label: '업체별 견적' }] : [] };
  const menu = root._memoLinkMenu = el('div'), list = root._memoRelinkList = el('div');
  for (const node of [menu, list]) { root.appendChild(node); node.hidden = true; }
  const selections = [];
  const scope = { document: doc, window: win, el, MemoLink, AbortController, cardLabelForViewportRail: () => '업체별 견적',
    syncMemoLinkUi() {}, memoAnchorCandidates: () => [{ id: 'chart', label: '업체별 견적', rect: { x: 0, y: 0, width: 320, height: 200 } }],
    persistentEntityGeometry: () => ({ x: 0, y: 230, width: 240, height: 160 }),
    relinkMemoTo: (memo, target, mode) => selections.push([target.id, mode]) };
  const toggle = Function(...Object.keys(scope), `let memoRelink = null;\n${['toggleMemoLinkMenu','toggleMemoRelink','renderMemoRelinkList'].map(extract).join('\n')}\nreturn toggleMemoLinkMenu;`)(...Object.values(scope));
  toggle(root, anchor);
  return { root, bar, anchor, menu, list, selections, win };
}
for (const top of [false, true]) test(`first link opens real choices in the invoking layer (top=${top})`, () => {
  const { root, bar, anchor, menu, list, selections, win } = prepare({ top });
  assert.ok(menu.hidden && !list.hidden);
  assert.equal(list.parentNode === (top ? bar : root), true);
  assert.equal(list.firstChild.textContent, '업체별 견적');
  assert.equal(anchor.getAttribute('aria-expanded'), 'true');
  win.dispatchEvent({ type: 'mousedown', target: list.firstChild, button: 0 });
  list.firstChild.click();
  assert.deepEqual(selections, [['chart', 'link']]);
  assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  assert.ok(list.hidden && list.parentNode === root);
});

test('an existing link retains unlink and add, both readable on the fixed bar', () => {
  const { root, bar, menu, list, win } = prepare({ top: true, linked: true });
  assert.ok(!menu.hidden && list.hidden && menu.parentNode === bar);
  assert.deepEqual(menu.children.map(b => b.textContent), ['업체별 견적 연결 끊기', '다른 창도 잇기…']);
  menu.children[1].click();
  assert.ok(menu.hidden && menu.parentNode === root && !list.hidden && list.parentNode === bar);
  win.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(list.hidden && list.parentNode === root);
});

import { computeCanvasConnectorPath, resolveConnectorPillPlacement, resolveConnectorPillClearOfObstacles, buildNarrowGapOuterBridgeGeom } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

function verticalBridge(gap, zoom, reverse = false, other = []) {
  const chart = { x: 4100, y: 160, width: 326, height: 230 };
  const memo = { x: gap < 0 ? 4135 : 4100, y: 390 + gap, width: 252, height: 160 };
  const [fromRect, toRect] = reverse ? [chart, memo] : [memo, chart];
  const geom = computeCanvasConnectorPath(fromRect, toRect);
  const context = { fromRect, toRect, zoom, worldFixed: true, cardRects: [chart, memo, ...other] };
  const pill = resolveConnectorPillPlacement(geom, geom.midpoint, context);
  const placement = resolveConnectorPillClearOfObstacles(pill, geom, context);
  return { chart, memo, path: buildNarrowGapOuterBridgeGeom(geom, placement, fromRect, toRect, other), placement };
}
for (const zoom of [.36, 1]) for (const gap of [24, -51]) test(`both ends of stacked cards stay visible at zoom ${zoom}, gap ${gap}`, () => {
  for (const reverse of [false, true]) {
    const { chart, memo, path, placement } = verticalBridge(gap, zoom, reverse);
    assert.ok(['left', 'right'].includes(placement.outerSide), JSON.stringify(placement));
    const [x0,y0,x1,y1,x2,y2,x3,y3] = path.d.match(/-?\d+(?:\.\d+)?/g).map(Number);
    for (let i = 1; i < 100; i++) {
      const t = i / 100, u = 1 - t;
      const component = (a,b,c,d) => a*u*u*u + 3*b*t*u*u + 3*c*t*t*u + d*t*t*t;
      const x = component(x0,x1,x2,x3), y = component(y0,y1,y2,y3);
      for (const r of [chart, memo]) assert.ok(!(x > r.x && x < r.x+r.width && y > r.y && y < r.y+r.height), path.d);
    }
  }
});
test('a clear gap keeps the direct path and a blocked left aisle uses the free right aisle', () => {
  assert.ok(!verticalBridge(130, 1).placement.outerEscaped);
  const left = { x: 3800, y: 300, width: 280, height: 400 };
  assert.equal(verticalBridge(24, 1, false, [left]).placement.outerSide, 'right');
});

import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

test('floating chat uses the dock hint only while it is the drop target', async () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const result = await withHeadlessGecko(session => session.call(sheet => {
    const csp = document.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy'; csp.content = "default-src 'none'; style-src 'unsafe-inline'";
    document.head.append(csp);
    const style = document.createElement('style'); style.textContent = sheet; document.head.append(style);
    document.documentElement.className = 'egd-design-virtual';
    document.body.innerHTML = '<div id="egd-side-dock"></div><div id="egd-canvas-layer"><div class="egd-canvas-card egd-chat-card"></div></div>';
    const card = document.querySelector('.egd-chat-card'), dock = document.querySelector('#egd-side-dock');
    const read = (node, on) => {
      node.classList.toggle('egd-chat-drop-active', on);
      const s = getComputedStyle(node, '::before');
      return [s.content, s.pointerEvents, s.backgroundColor, s.color, s.fontWeight];
    };
    return [read(dock, true), read(card, false), read(card, true), read(card, false), read(card, true), read(card, false)];
  }, css), { prefix: 'chat-drop-hint-', timeoutMs: 30000 });
  const [dock, before, over, outside, back, drop] = result;
  assert.equal(dock[0], '"놓으면 이 내용으로 질문"');
  assert.deepEqual(over, dock); assert.deepEqual(back, dock);
  assert.notEqual(before[0], dock[0]); assert.deepEqual(outside, before); assert.deepEqual(drop, before);
});

import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

for (const beside of [true, false]) test(`arrow move survives selection sync and memo reload (attached=${beside})`, () => {
  const target = { id: 'chat', rect: { x: 1390, y: 102, width: 420, height: 600 } };
  const cards = beside ? [target] : [];
  const record = MemoState.createMemoRecord({ id: 'memo', seq: 1, point: { x: 1854, y: 150 }, target: cards[0], text: '처음' });
  const memo = { id: 'memo', isConnected: true, style: { left: '1854px', top: '150px' }, _memoRecord: record, dataset: {},
    classList: { contains: () => false }, querySelector: s => s === 'textarea' ? { value: '키보드로 씀' } : null };
  const listeners = [], layer = memo.parentNode = {};
  const scope = {
    window: { addEventListener: (name, listener) => listeners.push(listener) },
    document: { getElementById: id => id === memo.id ? memo : null },
    layer, state: { canvasGroups: [], canvasSnapEnabled: false }, SurfaceKeys, CanvasLayout, MemoState,
    cardOf: () => memo, mayGroup: () => true, isCardFullscreen: () => false,
    MOVE_KEY_TARGET_SELECTOR: '.egd-card-header', keyStatus: {}, history: CanvasLayout.createLayoutHistory(),
    rectOf: n => ({ x: parseFloat(n.style.left), y: parseFloat(n.style.top), width: 240, height: 160 }),
    applyPersistentEntityGeometry: (n, p) => Object.assign(n.style, { left: `${p.x}px`, top: `${p.y}px` }),
    memoAnchorCandidates: () => cards, updateMemoRecord: (n, next) => { n._memoRecord = next; },
    markAgendaDirty() {}, scheduleGroupFrames() {},
  };
  const listener = marker => {
    const start = source.indexOf("window.addEventListener('keydown', ev => {", source.indexOf(marker));
    return source.slice(start, source.indexOf('\n    }, true);', start) + 14);
  };
  const code = [extract('repinMemoCard'), extract('syncMemoCardPosition'), listener('document.documentElement.appendChild(keyStatus);'),
    listener('// Sync Layer-2 chrome bar, overlays, frames, and connectors immediately after a window-header keyboard move')].join('\n');
  const sync = Function(...Object.keys(scope), `${code}\nreturn syncMemoCardPosition;`)(...Object.values(scope));
  const event = { key: 'ArrowDown', target: { matches: () => true }, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  for (const fn of listeners) fn(event);
  assert.equal(memo.style.top, '174px');
  sync(memo);
  assert.equal(memo.style.top, '174px');
  const saved = MemoState.normalizeMemoRecord(JSON.parse(JSON.stringify(memo._memoRecord)));
  assert.equal(MemoState.memoPosition(saved, cards).y, 174);
  assert.equal(saved.anchor.cardId, cards[0]?.id);
  assert.equal(saved.text, '키보드로 씀');
  assert.equal(scope.history.size().undo, 1);
});
