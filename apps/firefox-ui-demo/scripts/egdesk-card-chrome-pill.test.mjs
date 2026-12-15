// Lane P7CHROME-D (임시 이름: EGDESK_CARD_CHROME_PILL, capability cardChromePill, root attribute data-egd-card-chrome-pill="1",
// CSS block EGD-DESIGN-V9-CHROMEPILL, default off). With the card chrome layer on the connector pill body already keeps one screen
// size (EGD-DESIGN-V9-SCREENLABELS). This flag holds the two pill parts that still followed the zoom: a pill placed below its line
// and the label edit field opened from a pill. Off is the base (negative control); on is pinned rule by rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read('overlay/CSS/eg-desk-surface.uc.css');
const js = read('overlay/JS/eg-desk-surface.uc.js');
const bridge = read('helper/codex-bridge-server.mjs');
const realEngine = read('helper/egdesk-real-engine-check.mjs');
const moduleSrc = read('overlay/resources/EGDeskCanvasConnectors.sys.mjs');

const BEGIN = '/* EGD-DESIGN-V9-CHROMEPILL-BEGIN */';
const END = '/* EGD-DESIGN-V9-CHROMEPILL-END */';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
const ON = ':root.egd-design-virtual[data-egd-card-chrome-layer="1"][data-egd-card-chrome-pill="1"]';
const ZOOMS = [0.25, 0.4, 1, 2];

// ---- small fake DOM: enough for createCanvasConnectorController.syncAll and the label click ----
class FakeNode {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentElement = null; this.attrs = new Map();
    this.style = {}; this.className = ''; this.id = ''; this.textContent = ''; this.dataset = {}; this.listeners = new Map(); this.type = '';
  }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n.tagName === 'html'; }
  get firstChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(c) { c.remove(); c.parentElement = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.remove(); c.parentElement = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  removeChild(c) { c.remove(); return c; }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(x => x !== this); this.parentElement = null; } }
  replaceChildren() { for (const c of [...this.children]) c.remove(); }
  addEventListener(type, fn) { const list = this.listeners.get(type) || []; list.push(fn); this.listeners.set(type, list); }
  removeEventListener() {}
  dispatch(type) { for (const fn of this.listeners.get(type) || []) fn({ type, stopPropagation() {}, preventDefault() {} }); }
  get classList() {
    const n = this;
    return {
      add: (...c) => { n.className = [...new Set([...String(n.className).split(/\s+/).filter(Boolean), ...c])].join(' '); },
      remove: (...c) => { n.className = String(n.className).split(/\s+/).filter(x => x && !c.includes(x)).join(' '); },
      contains: c => String(n.className).split(/\s+/).includes(c),
    };
  }
  querySelectorAll(sel) {
    const cls = sel.replace(/^\./, '');
    const out = [];
    const walk = x => { for (const c of x.children) { if (String(c.className).split(/\s+/).includes(cls)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeDoc({ pillAttr = null } = {}) {
  const html = new FakeNode('html');
  if (pillAttr !== null) html.setAttribute(Connectors.CONNECTOR_PILL_SCREEN_ROOT_ATTR, pillAttr);
  html.setAttribute('data-egd-card-chrome-layer', '1');
  html.className = 'egd-design-virtual';
  const doc = { documentElement: html, createElement: tag => new FakeNode(tag), createElementNS: (_ns, tag) => new FakeNode(tag) };
  const layer = new FakeNode('div');
  layer.id = 'egd-canvas-layer';
  html.appendChild(layer);
  return { doc, layer, html };
}

// Same geometry as the lane's headless capture: centred horizontal, centred vertical, tight lifted, tight dropped below (an upper card blocks the lift).
const RECTS = new Map([
  ['a', { x: 100, y: 100, width: 460, height: 300 }],
  ['b', { x: 840, y: 100, width: 460, height: 300 }],
  ['c', { x: 100, y: 520, width: 460, height: 300 }],
  ['d', { x: 840, y: 520, width: 300, height: 220 }],
  ['e', { x: 1240, y: 520, width: 300, height: 220 }],
  ['f', { x: 700, y: 1000, width: 300, height: 220 }],
  ['g', { x: 1150, y: 1000, width: 300, height: 220 }],
  ['h', { x: 1020, y: 860, width: 110, height: 150 }],
]);
const CONNS = [
  { id: 'conn-h', from: { kind: 'card', id: 'a', side: 'right' }, to: { kind: 'card', id: 'b', side: 'left' }, label: '근거 자료', state: 'idle' },
  { id: 'conn-v', from: { kind: 'card', id: 'a', side: 'bottom' }, to: { kind: 'card', id: 'c', side: 'top' }, label: '기억 반영', state: 'active' },
  { id: 'conn-s', from: { kind: 'card', id: 'd', side: 'right' }, to: { kind: 'card', id: 'e', side: 'left' }, label: '짧은 연결', state: 'done' },
  { id: 'conn-b', from: { kind: 'card', id: 'f', side: 'right' }, to: { kind: 'card', id: 'g', side: 'left' }, label: '아래 배치', state: 'idle' },
];

function renderWith(mod, { pillAttr = null } = {}) {
  const { doc, layer } = makeDoc({ pillAttr });
  const edits = [];
  let ctrl = null;
  ctrl = mod.createCanvasConnectorController({
    document: doc,
    window: {},
    canvasLayer: layer,
    getTargetRect: (_kind, id) => RECTS.get(id) || null,
    listTargets: () => [...RECTS.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
    // stands in for the surface's openInlineLabelEditor: a field in the connectors layer at pill top + 18 canvas px
    onLabelEdit: item => {
      const pill = layer.querySelectorAll('.egd-desk-connector-pill').find(p => p.getAttribute('data-connector-id') === item.id);
      const form = doc.createElement('div');
      form.className = 'egd-conn-inline-edit';
      form.setAttribute('data-connector-id', item.id);
      form.style.left = pill.style.left;
      form.style.top = `${Math.round((parseFloat(pill.style.top) || 0) + 18)}px`;
      ctrl.ensureLayer().appendChild(form);
      edits.push(form);
    },
  });
  for (const c of CONNS) assert.equal(ctrl.store.addConnector({ ...c, direction: 'forward', kind: 'causal' }).ok, true, c.id);
  ctrl.syncAll();
  const pills = new Map(layer.querySelectorAll('.egd-desk-connector-pill').map(p => [p.getAttribute('data-connector-id'), p]));
  return { ctrl, layer, pills, edits };
}

// The current module with every P7CHROME-D line taken out: the lane's header block, its helper in the controller, and its three marked lines.
// No history is read; the stripped source is checked to carry nothing of the lane before it is used as the off reference.
const stripLane = src => {
  let out = src;
  const hStart = out.indexOf('// 임시 이름 (Lane P7CHROME-D, EGDESK_CARD_CHROME_PILL, default off)');
  const hClose = out.indexOf('\n}\n', out.indexOf('export function syncConnectorPillScreenAttr('));
  assert.ok(hStart > 0 && hClose > hStart, 'lane header block found');
  out = out.slice(0, hStart) + out.slice(hClose + 4);
  const mStart = out.indexOf('  // 임시 이름 (Lane P7CHROME-D): the label edit field');
  const mEnd = out.indexOf('  function syncAll() {', mStart);
  assert.ok(mStart > 0 && mEnd > mStart, 'lane helper found');
  out = out.slice(0, mStart) + out.slice(mEnd);
  const lines = out.split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes('// 임시 이름 (Lane P7CHROME-D)')) {
      if (lines[i].trim().startsWith('const pillScreenOn') && lines[i + 1] === '') i += 1; // the blank line written with it
      continue;
    }
    kept.push(lines[i]);
  }
  return kept.join('\n');
};

const serialize = node => ({
  tag: node.tagName, cls: node.className, attrs: [...node.attrs.entries()].sort(), style: { ...node.style }, text: node.textContent,
  children: node.children.map(serialize),
});

// calc() evaluator for the block's transforms: only numbers, px, + - * / and the camera zoom variable are allowed.
const evalCalc = (expr, zoom) => {
  const body = expr.replace(/var\(--egd-camera-zoom, 1\)/g, String(zoom)).replace(/px/g, '');
  assert.match(body, /^[\d.\s+\-*/()]+$/, `plain arithmetic only: ${expr}`);
  return Function(`"use strict"; return (${body});`)();
};
const splitTop = s => { const out = []; let depth = 0; let cur = ''; for (const ch of s) { if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; };
// Returns { dy, scale } of a transform made of translate(0, calc(..)) / translate(0, Npx) terms, translateX(-50%) / translate(-50%, -50%) and one scale(calc(..)).
// dy is in canvas px (the outermost translates act in the parent's canvas space).
const readTransform = (transform, zoom) => {
  let dy = 0; let scale = 1;
  for (const term of splitTop(transform)) {
    if (/^translate\(-50%, -50%\)$/.test(term) || /^translateX\(-50%\)$/.test(term)) continue;
    let m = term.match(/^translate\(0, (.+)\)$/);
    if (m) { const v = m[1].startsWith('calc(') ? evalCalc(m[1].slice(5, -1), zoom) : parseFloat(m[1]); dy += v; continue; }
    m = term.match(/^scale\((.+)\)$/);
    if (m) { scale = m[1].startsWith('calc(') ? evalCalc(m[1].slice(5, -1), zoom) : parseFloat(m[1]); continue; }
    assert.fail(`unexpected transform term ${term}`);
  }
  return { dy, scale };
};

// ---- placement rule fixtures: a horizontal span between a left card and a right card at y 500, plus blocking cards ----
const placementGeom = (spanDx, spanDy) => {
  const from = { x: 100, y: 500, side: 'right' };
  const to = { x: 100 + spanDx, y: 500 + spanDy, side: 'left' };
  const midpoint = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  return { geom: { from, to, axis: 'horizontal', midpoint }, pos: midpoint };
};
const sideCards = spanDx => [{ x: 0, y: 400, width: 100, height: 200 }, { x: 100 + spanDx, y: 400, width: 100, height: 200 }];
const upperCard = { x: 110, y: 440, width: 40, height: 32 }; // covers the 1x lift spot (midpoint - 24)
const lowerFarCard = { x: 110, y: 590, width: 40, height: 50 }; // free at midpoint + 24, covers midpoint + 24 / 0.25
const middleCard = { x: 110, y: 484, width: 40, height: 32 }; // sits on the midpoint itself (card rects are at least 40 x 32)
const PLACEMENT_CARD_SETS = [
  () => [],
  spanDx => sideCards(spanDx),
  spanDx => [...sideCards(spanDx), upperCard],
  spanDx => [...sideCards(spanDx), lowerFarCard],
  spanDx => [...sideCards(spanDx), upperCard, lowerFarCard],
  spanDx => [...sideCards(spanDx), upperCard, lowerFarCard, middleCard],
];

test('flag plumbing: default-off bridge key, engine-check entry, one surface line, module names (all 임시 이름)', () => {
  assert.equal(Connectors.CONNECTOR_PILL_SCREEN_FLAG, 'EGDESK_CARD_CHROME_PILL');
  assert.equal(Connectors.CONNECTOR_PILL_SCREEN_CAPABILITY, 'cardChromePill');
  assert.equal(Connectors.CONNECTOR_PILL_SCREEN_ROOT_ATTR, 'data-egd-card-chrome-pill');
  assert.equal(Connectors.CONNECTOR_PILL_PLACEMENT_ATTR, 'data-connector-placement');
  const lines = bridge.split('\n').filter(l => l.includes('EGDESK_CARD_CHROME_PILL') && l.trim().startsWith('...('));
  assert.deepEqual(lines.map(l => l.trim()), ["...(process.env.EGDESK_CARD_CHROME_PILL === 'on' ? { cardChromePill: true } : {}),"], 'only the exact value on adds the key');
  assert.equal((realEngine.match(/'EGDESK_CARD_CHROME_PILL',/g) || []).length, 1);
  const surface = js.split('\n').filter(l => l.includes('syncConnectorPillScreenAttr'));
  assert.equal(surface.length, 1, 'one surface line');
  assert.match(surface[0], /CanvasConnectors\?\.syncConnectorPillScreenAttr\?\.\(document, CanvasConnectors\.isConnectorPillScreenCapEnabled\?\.\(bridgeState\) === true\)\) state\.canvasConnectors\?\.syncAll\?\.\(\)/);
  assert.match(surface[0], /임시 이름 \(Lane P7CHROME-D\)/);
  // the surface still places the label edit field at pill top + 18 canvas px in the connectors layer: the CSS math below depends on it
  assert.match(js, /const hostLayer = controller\.ensureLayer\?\.\(\) \|\| pill;/);
  assert.match(js, /form\.style\.top = `\$\{Math\.round\(\(parseFloat\(pill\.style\.top\) \|\| 0\) \+ 18\)\}px`;/);
});

test('helpers: the capability is on only for true, the marks follow only this root attribute, the writer reports a change once', () => {
  assert.equal(Connectors.isConnectorPillScreenCapEnabled({ capabilities: { cardChromePill: true } }), true);
  for (const s of [null, {}, { capabilities: {} }, { capabilities: { cardChromePill: 'on' } }, { capabilities: { cardChromePill: 1 } }]) {
    assert.equal(Connectors.isConnectorPillScreenCapEnabled(s), false, JSON.stringify(s));
  }
  const { doc, html } = makeDoc();
  assert.equal(Connectors.connectorPillScreenFlagOn(html), false);
  assert.equal(Connectors.syncConnectorPillScreenAttr(doc, false), false, 'already off: no change');
  assert.equal(Connectors.syncConnectorPillScreenAttr(doc, true), true);
  assert.equal(html.getAttribute('data-egd-card-chrome-pill'), '1');
  assert.equal(Connectors.connectorPillScreenFlagOn(html), true);
  assert.equal(Connectors.syncConnectorPillScreenAttr(doc, true), false, 'already on: no second redraw');
  assert.equal(Connectors.syncConnectorPillScreenAttr(doc, false), true);
  assert.equal(html.getAttribute('data-egd-card-chrome-pill'), null);
  assert.equal(Connectors.connectorPillScreenFlagOn(null), false);
  assert.equal(Connectors.syncConnectorPillScreenAttr(null, true), false);
});

test('off (negative control): the pills, the line and the label edit field are those of the module without the lane, node for node', async () => {
  const baseSrc = stripLane(moduleSrc);
  assert.doesNotMatch(baseSrc, /P7CHROME-D|cardChromePill|data-connector-placement|CONNECTOR_PILL_|markInlineEditPlacement|pillScreenOn/, 'nothing of the lane is left');
  assert.equal(moduleSrc.split('\n').length - baseSrc.split('\n').length, 61, 'the lane added 61 lines to the module');
  const Base = await import(`data:text/javascript;base64,${Buffer.from(baseSrc, 'utf8').toString('base64')}`);
  for (const pillAttr of [null, '0']) {
    const cur = renderWith(Connectors, { pillAttr });
    const old = renderWith(Base, { pillAttr });
    assert.deepEqual(serialize(cur.layer), serialize(old.layer), `layer output with root attribute ${pillAttr}`);
    for (const id of ['conn-h', 'conn-v', 'conn-s', 'conn-b']) {
      cur.pills.get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
      old.pills.get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
    }
    assert.equal(cur.edits.length, 4);
    assert.deepEqual(cur.edits.map(serialize), old.edits.map(serialize), 'label edit fields carry no copied marks');
    for (const p of cur.pills.values()) assert.equal(p.getAttribute('data-connector-placement'), null);
    cur.ctrl.dispose(); old.ctrl.dispose();
  }
  // the placement rule and its helpers carry no lane line (the lane wrote nothing inside them)
  const fn = (src, name) => { const from = src.indexOf(`export function ${name}(`); assert.ok(from > 0, name); return src.slice(from, src.indexOf('\n}\n', from)); };
  for (const name of ['layoutConnectorLabelPills', 'computeCanvasConnectorPath']) {
    assert.equal(fn(moduleSrc, name), fn(baseSrc, name), name);
    assert.doesNotMatch(fn(moduleSrc, name), /P7CHROME-D/, name);
  }
  // the placement rule: the lane lines are one default-false option and one branch behind it; with the option absent or false
  // every result equals the base rule's, over a sweep of tight / wide / vertical spans and blocking card sets
  const rule = fn(moduleSrc, 'resolveConnectorPillPlacement');
  assert.equal(rule.split('\n').filter(l => l.includes('// 임시 이름 (Lane P7CHROME-D)')).length, 7, 'seven lane lines in the rule: one option and a six-line branch');
  assert.match(rule, /\n  screenBelow = false, \/\/ 임시 이름 \(Lane P7CHROME-D\)/);
  let compared = 0;
  for (const spanDx of [40, 60, 100, 170, 200]) {
    for (const spanDy of [0, 30]) {
      for (const set of PLACEMENT_CARD_SETS) {
        const { geom, pos } = placementGeom(spanDx, spanDy);
        const cardRects = set(spanDx);
        for (const label of ['아래 배치', '짧은 연결선 이름표']) {
          const want = Base.resolveConnectorPillPlacement(geom, pos, { label, cardRects });
          assert.deepEqual(Connectors.resolveConnectorPillPlacement(geom, pos, { label, cardRects }), want);
          assert.deepEqual(Connectors.resolveConnectorPillPlacement(geom, pos, { label, cardRects, screenBelow: false }), want);
          compared += 1;
        }
      }
    }
  }
  assert.equal(compared, 5 * 2 * PLACEMENT_CARD_SETS.length * 2);
});

test('on: only a pill moved below its line gets data-connector-placement="below"; the lifted and centred pills keep their base marks', () => {
  const { ctrl, pills, edits } = renderWith(Connectors, { pillAttr: '1' });
  const h = pills.get('conn-h'); const v = pills.get('conn-v'); const s = pills.get('conn-s'); const b = pills.get('conn-b');
  assert.equal(h.getAttribute('data-connector-placement'), null);
  assert.equal(v.getAttribute('data-connector-placement'), null);
  assert.equal(s.getAttribute('data-connector-tight'), 'true', 'clear above: the base tight lift stays');
  assert.equal(s.getAttribute('data-connector-placement'), null);
  assert.equal(b.getAttribute('data-connector-tight'), null, 'upper card blocks the lift');
  assert.equal(b.getAttribute('data-connector-placement'), 'below');
  // the canvas positions are the base's: centre = midpoint, tight = midpoint - 24, below = midpoint + 24
  assert.equal(parseFloat(v.style.top), 460);
  assert.equal(parseFloat(s.style.top), 630 - 24);
  assert.equal(parseFloat(b.style.top), 1110 + 24);
  for (const id of ['conn-h', 'conn-s', 'conn-b']) pills.get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
  const byId = new Map(edits.map(e => [e.getAttribute('data-connector-id'), e]));
  assert.equal(byId.get('conn-h').getAttribute('data-connector-tight'), null);
  assert.equal(byId.get('conn-h').getAttribute('data-connector-placement'), null);
  assert.equal(byId.get('conn-s').getAttribute('data-connector-tight'), 'true');
  assert.equal(byId.get('conn-b').getAttribute('data-connector-placement'), 'below');
  ctrl.dispose();
});

test('on: the placement rule checks the dropped spot at 1x and at the lowest zoom, as it checks the lift, because the drop is 24 screen px', () => {
  const { geom, pos } = placementGeom(60, 0);
  const label = '아래 배치';
  const rule = (cardRects, screenBelow) => Connectors.resolveConnectorPillPlacement(geom, pos, { label, cardRects, screenBelow });
  // upper card blocks the lift, nothing under the line: below either way, 24 canvas px under the midpoint
  const plain = [...sideCards(60), upperCard];
  assert.deepEqual(rule(plain, true), rule(plain, false));
  assert.equal(rule(plain, true).placement, 'below');
  assert.equal(rule(plain, true).y, 500 + 24);
  // a card 24 / 0.25 = 96 canvas px under the line: the base still drops onto it at 25 %, the flag keeps the pill on the line
  const far = [...sideCards(60), upperCard, lowerFarCard];
  assert.equal(rule(far, false).placement, 'below');
  assert.deepEqual(rule(far, true), { x: 130, y: 500, tight: false, placement: 'center', maxWidthPx: 64 });
  // a card on the midpoint too: the lift costs less than the screen drop, so the flag lifts (tight, midpoint - 24) where the base dropped
  const crowded = [...far, middleCard];
  assert.equal(rule(crowded, false).placement, 'below');
  assert.deepEqual(rule(crowded, true), { x: 130, y: 500 - 24, tight: true, placement: 'above', maxWidthPx: 64 });
  // wide and vertical spans never reach the branch: the flag changes nothing there
  for (const [dx, dy] of [[200, 0], [100, 150]]) {
    const g = placementGeom(dx, dy);
    const cards = [...sideCards(dx), upperCard, lowerFarCard, middleCard];
    assert.deepEqual(Connectors.resolveConnectorPillPlacement(g.geom, g.pos, { label, cardRects: cards, screenBelow: true }),
      Connectors.resolveConnectorPillPlacement(g.geom, g.pos, { label, cardRects: cards }));
  }
  // the controller hands the flag state (the root attribute read once per sync) to the rule
  const src = moduleSrc.slice(moduleSrc.indexOf('const pillPlacement = resolveConnectorPillPlacement(geom, rawPillPos, {'));
  assert.match(src.slice(0, 260), /cardRects,\n        screenBelow: pillScreenOn, \/\/ 임시 이름 \(Lane P7CHROME-D\)\n      \}\);/);
});

test('CSS: block position and spacing, every selector gated on the layer and this flag, tokens only, nothing hidden', () => {
  assert.ok(css.indexOf(BEGIN) > 17856 * 10, 'the block sits far below the frozen head of the stylesheet');
  assert.ok(css.split('\n').findIndex(l => l === BEGIN) > 17856, 'the block starts after line 17856');
  assert.ok(css.indexOf(BEGIN) > 0 && css.indexOf(END) > css.indexOf(BEGIN));
  // Round rule (Main, same as the widgetc and rail-resize tests): later lanes append their own V9 blocks after this one (CARDEDGE did), so END is
  // followed only by other complete V9 blocks and then the look end, with a blank line after this block and before the look end.
  const pillTail = css.slice(css.indexOf(END) + END.length, css.indexOf(LOOK_END));
  assert.ok(css.indexOf(LOOK_END) > css.indexOf(END) && pillTail.startsWith('\n\n') && pillTail.endsWith('\n\n'), 'one blank line, then the look end or a later V9 block');
  assert.equal(pillTail.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only later V9 blocks sit between this block and the look end');
  assert.match(css.slice(0, css.indexOf(BEGIN)), /-END \*\/\n\n$/, 'one blank line after the block before it');
  assert.match(block, /임시 이름/);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = readCssRules(bare);
  assert.equal(rules.length, 4);
  for (const { selectors } of rules) for (const sel of selectors) assert.ok(sel.startsWith(ON), sel);
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|!important|outline:\s*none/);
  assert.doesNotMatch(bare, /display:|visibility:|opacity:/, 'the 40% and lower display rules are not touched');
  assert.doesNotMatch(block, /\u2014/);
  // the rules the flag builds on are unchanged
  assert.match(css, /:root\.egd-design-virtual\[data-egd-card-chrome-layer="1"\] \.egd-desk-connector-pill,\n:root\.egd-design-virtual\[data-egd-card-chrome-layer="1"\] \.egd-desk-connector-pill\[data-connector-tight="true"\] \{\n  transform: translate\(-50%, -50%\) scale\(calc\(1 \/ var\(--egd-camera-zoom, 1\)\)\);/);
  assert.match(css, /transform: translate\(0, calc\(24px - 24px \/ var\(--egd-camera-zoom, 1\)\)\) translate\(-50%, -50%\) scale\(calc\(1 \/ var\(--egd-camera-zoom, 1\)\)\);/);
  assert.match(css, /scale\(clamp\(1, calc\(1 \/ var\(--egd-camera-zoom, 1\)\), 1\.32\)\)/, 'layer off: the base clamp');
});

test('on: the dropped pill sits 24 screen px under the line and the label edit field keeps one screen size 18 screen px under its pill, at every zoom', () => {
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = readCssRules(bare);
  const decl = sel => Object.fromEntries(rules.find(r => r.selectors.includes(`${ON} ${sel}`)).declarations);
  const below = decl('.egd-desk-connector-pill[data-connector-placement="below"]').transform;
  const edit = decl('.egd-conn-inline-edit');
  const editTight = decl('.egd-conn-inline-edit[data-connector-tight="true"]').transform;
  const editBelow = decl('.egd-conn-inline-edit[data-connector-placement="below"]').transform;
  assert.equal(edit['transform-origin'], 'top center');
  // SCREENLABELS (unchanged) transforms the pill body; the tight one adds a lift.
  const pillCentre = 'translate(-50%, -50%) scale(calc(1 / var(--egd-camera-zoom, 1)))';
  const pillTight = 'translate(0, calc(24px - 24px / var(--egd-camera-zoom, 1))) translate(-50%, -50%) scale(calc(1 / var(--egd-camera-zoom, 1)))';
  for (const zoom of ZOOMS) {
    const mid = 1000; // line midpoint in canvas px
    // canvas top written by the base placement rule (centre / tight above / below) and the field's top = pill top + 18
    const cases = [
      { name: 'centre', pillTop: mid, pillT: pillCentre, editT: edit.transform, expectPill: 0 },
      { name: 'tight', pillTop: mid - 24, pillT: pillTight, editT: editTight, expectPill: -24 },
      { name: 'below', pillTop: mid + 24, pillT: below, editT: editBelow, expectPill: 24 },
    ];
    for (const c of cases) {
      const p = readTransform(c.pillT, zoom);
      const pillCentreCanvas = c.pillTop + p.dy;
      const pillScreen = (pillCentreCanvas - mid) * zoom;
      assert.ok(Math.abs(pillScreen - c.expectPill) < 1e-9, `${c.name} pill centre at zoom ${zoom}: ${pillScreen}`);
      assert.ok(Math.abs(p.scale * zoom - 1) < 1e-9, `${c.name} pill keeps one screen size at zoom ${zoom}`);
      const e = readTransform(c.editT, zoom);
      const editTopCanvas = c.pillTop + 18 + e.dy;
      const gapScreen = (editTopCanvas - pillCentreCanvas) * zoom;
      assert.ok(Math.abs(gapScreen - 18) < 1e-9, `${c.name} field top 18 screen px under the pill centre at zoom ${zoom}: ${gapScreen}`);
      assert.ok(Math.abs(e.scale * zoom - 1) < 1e-9, `${c.name} field keeps one screen size at zoom ${zoom}`);
    }
  }
  // Negative control for the math: without the block (SCREENLABELS only) the field follows the zoom and the dropped pill's gap changes.
  const screenLabelsField = readTransform('translateX(-50%)', 0.25);
  assert.equal(screenLabelsField.scale * 0.25, 0.25, 'layer on, flag off: the field is a quarter size at 25%');
  assert.equal((24 + readTransform(pillCentre, 2).dy) * 2, 48, 'layer on, flag off: a dropped pill sits 48 screen px under the line at 200%');
});
