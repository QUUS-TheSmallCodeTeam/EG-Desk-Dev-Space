import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const plain = file => read(file).replace(/^import .*$/gm, '').replace(/^export /gm, '');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = name => {
  const start = surface.indexOf(`  function ${name}(`);
  return surface.slice(start, surface.indexOf('\n  }\n', start) + 5);
};
const code = `${plain('resources/EGDeskMemoState.sys.mjs')}
return (persistentEntityGeometry, el) => {
  const MemoState = { memoTetherSegment, memoTetherRoute: typeof memoTetherRoute === 'function' ? memoTetherRoute : null };
  const MemoLink = (() => { ${plain('resources/surface/EGDeskSurfaceMemoLink.mjs')}\nreturn { memoLinkLines }; })();
  const memoCards = () => [...document.querySelectorAll('.egd-memo-card')];
  const memoAnchorCandidates = () => [], syncMemoCardPosition = () => {}, parsePxNumber = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
  let memoAnchorObserver = null;
  const syncMemoLinkUi = (root, shared) => syncMemoTether(root, shared);
  ${cut('syncMemoExtraLinkLines')}\n${cut('syncMemoTether')}\n${cut('ensureMemoAnchorObserver')}
  ensureMemoAnchorObserver();
  return { syncMemoTether, stop: () => memoAnchorObserver.disconnect() };
};`;

// The real line code and the real stylesheet in a real page; every point of the line is asked what is painted there.
const page = async (css, source, body) => {
  const style = document.createElement('style');
  style.textContent = `${css}\n.egd-memo-tether { pointer-events: auto !important; height: 5px !important; margin-top: -2.5px !important; }`;
  document.head.append(style);
  document.body.style.margin = '0';
  document.body.innerHTML = '<div id="egd-canvas-layer" style="position:absolute;left:0;top:0;transform:none"></div>';
  const layer = document.getElementById('egd-canvas-layer');
  const geometry = node => ({ x: node.offsetLeft, y: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight, zIndex: Number(node.style.zIndex) });
  const el = (tag, attrs) => { const node = document.createElement(tag); node.className = attrs.class; Object.assign(node.dataset, attrs.data); return node; };
  const lines = new Function(source)()(geometry, el);
  const desk = { layer };
  desk.card = (id, x, y, width, height, z, memo) => {
    const node = document.createElement('div');
    node.id = id;
    node.className = `egd-canvas-card${memo ? ' egd-memo-card' : ''}`;
    node.style.cssText = `position:absolute;box-sizing:border-box;min-width:0;min-height:0;padding:0;border:0;overflow:hidden;left:${x}px;top:${y}px;width:${width}px;height:${height}px;z-index:${z}`;
    if (memo) { node._memoRecord = memo; node.dataset.memoAnchor = 'attached'; }
    layer.append(node);
    return node;
  };
  desk.settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))));
  // [runs of the line that can be seen, does the first one leave the memo, does the last one reach the window]
  desk.seen = (memo, kind = 'link') => {
    const line = layer.querySelector(kind === 'link' ? '[data-kind="link"]' : '[data-testid="memo-tether"]');
    if (!line || line.hidden) return null;
    const a = parseFloat(line.style.transform.slice(7)) * Math.PI / 180, L = parseFloat(line.style.width), x = parseFloat(line.style.left), y = parseFloat(line.style.top);
    const shown = [];
    for (let d = 6; d < L - 6; d += 2) shown.push(document.elementFromPoint(x + Math.cos(a) * d, y + Math.sin(a) * d) === line);
    return [shown.filter((v, i) => v && !shown[i - 1]).length, shown[0], shown.at(-1)];
  };
  try { return await new Function('desk', `return (async () => {${body}})()`)(desk); } finally { lines.stop(); }
};
const css = read('CSS/eg-desk-surface.uc.css');
const onDesk = body => withHeadlessGecko(async g => { await g.setViewport(1200, 900); return g.call(page, css, code, body); }, { prefix: 'memo-line-', timeoutMs: 60000 });
const scene = `
  const quote = desk.card('quote', 130, 60, 600, 400, 5), chart = desk.card('chart', 404, 546, 326, 232, 6);
  const memo = desk.card('memo', 596, 110, 240, 160, 9, { id: 'm', anchor: { kind: 'card', cardId: 'quote' }, links: [{ targetViewId: 'chart' }] });
  const out = {};
  const look = async name => { await desk.settle(); out[name] = desk.seen(memo); };
`;
const whole = [1, true, true];

test('the line of a memo lying on one card and linked to another is seen whole, from the memo to the linked card', async () => {
  const out = await onDesk(`${scene} await look('rest'); return out;`);
  assert.deepEqual(out, { rest: whole });
});

test('it stays whole while the memo moves, while the linked card moves and when another card comes forward, and no card is restacked', async () => {
  const out = await onDesk(`${scene}
    await look('rest');
    for (const x of [500, 380, 300]) { memo.style.left = x + 'px'; await look('memo' + x); }
    for (const x of [500, 640]) { chart.style.left = x + 'px'; await look('chart' + x); }
    quote.style.zIndex = '7'; await look('quoteForward');
    const other = desk.card('other', 430, 330, 300, 190, 20); await look('otherBetween');
    out.stack = [quote, chart, memo, other].map(node => node.style.zIndex);
    return out;`);
  const { stack, ...looks } = out;
  for (const [name, seen] of Object.entries(looks)) assert.deepEqual(seen, whole, name);
  assert.deepEqual(stack, ['7', '6', '9', '20']);
});

test('no line is drawn from a memo nobody can see, and it returns with the memo', async () => {
  const out = await onDesk(`${scene}
    const lid = desk.card('lid', 560, 80, 320, 240, 30);
    await look('buried');
    memo.style.zIndex = '31'; await look('back');
    return out;`);
  assert.deepEqual(out, { buried: null, back: whole });
});

test('a memo carried across another memo\'s line does not break that line', async () => {
  const out = await onDesk(`${scene}
    const second = desk.card('second', 900, 600, 200, 160, 40, { id: 's', anchor: { kind: 'canvas' }, links: [] });
    await look('apart');
    for (const [x, y] of [[760, 420], [700, 440], [560, 440]]) { second.style.left = x + 'px'; second.style.top = y + 'px'; await look('at' + x); }
    return out;`);
  for (const [name, seen] of Object.entries(out)) assert.deepEqual(seen, whole, name);
});
