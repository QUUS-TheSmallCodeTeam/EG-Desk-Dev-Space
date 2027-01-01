// Lane P7CHROME-E (임시 이름: EGDESK_CHROME_LAYER_PILL, capability chromeLayerPill, root attribute data-egd-chrome-layer-pill="1",
// host #egd-card-chrome-pill-host, CSS block EGD-DESIGN-V9-CHROMEPILLLAYER, this file name: all 임시 이름, default off).
// With the card chrome layer on, the connector label pills sat in Layer 1 under every chrome bar of Layer 2, so a bar crossing a pill
// (40% vertical pill under card C's bar, P7CHROME-D measurement) took the click. The flag moves the pills' container and the label edit
// field into a host inside Layer 2 that copies the canvas camera transform; the lines stay in Layer 1. Off is the base (negative control,
// against this module with the lane's lines taken out; no history is read); on is pinned piece by piece.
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

const TAG = '// 임시 이름 (Lane P7CHROME-E)';
const BEGIN = '/* EGD-DESIGN-V9-CHROMEPILLLAYER-BEGIN */';
const END = '/* EGD-DESIGN-V9-CHROMEPILLLAYER-END */';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const ON = ':root.egd-design-virtual[data-egd-card-chrome-layer="1"][data-egd-chrome-layer-pill="1"]';

// ---- small fake DOM: enough for createCanvasConnectorController (syncAll, label click, connect mode, dispose) and Layer 2 ----
class FakeNode {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentElement = null; this.attrs = new Map(); this.listeners = new Map();
    this.style = {}; this.className = ''; this.id = ''; this.textContent = ''; this.dataset = {}; this.type = ''; this.hidden = false;
    this.scrollTop = 0; this.scrollLeft = 0;
  }
  get parentNode() { return this.parentElement; }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n.tagName === 'html'; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() { const sib = this.parentElement?.children || []; return sib[sib.indexOf(this) + 1] || null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  getAttributeNames() { return [...this.attrs.keys()]; }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(c) { c.remove(); c.parentElement = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.remove(); c.parentElement = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  removeChild(c) { c.remove(); return c; }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(x => x !== this); this.parentElement = null; } }
  replaceChildren() { for (const c of [...this.children]) c.remove(); }
  addEventListener(type, fn) { const list = this.listeners.get(type) || []; list.push(fn); this.listeners.set(type, list); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(x => x !== fn)); }
  dispatch(type) { for (const fn of this.listeners.get(type) || []) fn({ type, currentTarget: this, stopPropagation() {}, preventDefault() {} }); }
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

const CAMERA = 'translate(-180px, 40px) scale(0.4)';

function makeDoc({ pillLayer = null, pillScreen = null, chromeLayer = true, look = true, layer2 = true, layer2Hidden = false } = {}) {
  const html = new FakeNode('html');
  if (pillLayer !== null) html.setAttribute(Connectors.CHROME_LAYER_PILL_ROOT_ATTR, pillLayer);
  if (pillScreen !== null) html.setAttribute('data-egd-card-chrome-pill', pillScreen); // P7CHROME-D's root attribute
  if (chromeLayer) html.setAttribute('data-egd-card-chrome-layer', '1');
  if (look) html.className = 'egd-design-virtual';
  const viewport = new FakeNode('div');
  viewport.id = 'egd-canvas-viewport';
  html.appendChild(viewport);
  const layer = new FakeNode('div');
  layer.id = 'egd-canvas-layer';
  layer.style.transform = CAMERA;
  viewport.appendChild(layer);
  let l2 = null;
  if (layer2) {
    l2 = new FakeNode('div');
    l2.id = 'egd-card-chrome-layer';
    l2.hidden = layer2Hidden;
    const item = new FakeNode('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', 'c');
    l2.appendChild(item);
    viewport.appendChild(l2);
  }
  const byId = (id) => { let hit = null; const walk = n => { for (const c of n.children) { if (!hit && c.id === id) hit = c; walk(c); } }; walk(html); return hit; };
  const doc = { documentElement: html, createElement: tag => new FakeNode(tag), createElementNS: (_ns, tag) => new FakeNode(tag), getElementById: byId };
  return { doc, html, layer, l2, viewport };
}

// The P7CHROME-D fixture: centred horizontal, centred vertical, tight lifted, tight dropped below (an upper card blocks the lift).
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

function renderWith(mod, opts = {}) {
  const dom = makeDoc(opts);
  const edits = [];
  let ctrl = null;
  ctrl = mod.createCanvasConnectorController({
    document: dom.doc,
    window: {},
    canvasLayer: dom.layer,
    getTargetRect: (_kind, id) => RECTS.get(id) || null,
    getTargetName: opts.getTargetName,
    listTargets: () => [...RECTS.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
    // stands in for the surface's openInlineLabelEditor, including the lane's one changed line (the host first, else the connectors layer)
    onLabelEdit: item => {
      const pill = dom.html.querySelectorAll('.egd-desk-connector-pill').find(p => p.getAttribute('data-connector-id') === item.id);
      const hostLayer = ctrl.ensureLayer?.() || pill;
      const form = dom.doc.createElement('div');
      form.className = 'egd-conn-inline-edit';
      form.setAttribute('data-connector-id', item.id);
      form.style.left = pill.style.left;
      form.style.top = `${Math.round((parseFloat(pill.style.top) || 0) + 18)}px`;
      (ctrl.pillLayerEditHost?.() || hostLayer).appendChild(form);
      edits.push(form);
    },
  });
  for (const c of CONNS) assert.equal(ctrl.store.addConnector({ ...c, direction: 'forward', kind: 'causal' }).ok, true, c.id);
  ctrl.syncAll();
  const pills = () => new Map(dom.html.querySelectorAll('.egd-desk-connector-pill').map(p => [p.getAttribute('data-connector-id'), p]));
  return { ...dom, ctrl, pills, edits };
}

const serialize = node => ({
  tag: node.tagName, id: node.id, cls: node.className, hidden: node.hidden, attrs: [...node.attrs.entries()].sort(), style: { ...node.style }, text: node.textContent,
  children: node.children.map(serialize),
});

// The current module with every P7CHROME-E line taken out: the head block, the controller helper block and the tagged lines.
const stripLane = src => {
  const cut = (text, from, to) => {
    const a = text.indexOf(from);
    const b = text.indexOf(to, a);
    assert.ok(a > 0 && b > a, `block ${from.slice(0, 40)}`);
    let end = b + to.length;
    if (text[end] === '\n') end += 1; // the block's own line end
    if (text[end] === '\n') end += 1; // the blank line written after it
    return text.slice(0, a) + text.slice(end);
  };
  let out = cut(src, '// 임시 이름 (Lane P7CHROME-E, EGDESK_CHROME_LAYER_PILL, default off) HEAD BEGIN', '// 임시 이름 (Lane P7CHROME-E) HEAD END');
  out = cut(out, '  // 임시 이름 (Lane P7CHROME-E) HELPERS BEGIN', '  // 임시 이름 (Lane P7CHROME-E) HELPERS END');
  return out.split('\n').filter(line => !line.includes(TAG)).join('\n');
};
const baseSrc = stripLane(moduleSrc);
const loadBase = () => import(`data:text/javascript;base64,${Buffer.from(baseSrc, 'utf8').toString('base64')}`);

test('flag plumbing: default-off bridge key, engine-check entry, three surface lines, module names (all 임시 이름)', () => {
  assert.equal(Connectors.CHROME_LAYER_PILL_FLAG, 'EGDESK_CHROME_LAYER_PILL');
  assert.equal(Connectors.CHROME_LAYER_PILL_CAPABILITY, 'chromeLayerPill');
  assert.equal(Connectors.CHROME_LAYER_PILL_ROOT_ATTR, 'data-egd-chrome-layer-pill');
  assert.equal(Connectors.CHROME_LAYER_PILL_HOST_ID, 'egd-card-chrome-pill-host');
  // the three Layer 2 values the module may not import (data-URL harnesses load it alone) equal EGDeskCardChromeLayer's own
  const chromeLayerSrc = read('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  assert.match(chromeLayerSrc, new RegExp(`export const CARD_CHROME_LAYER_ID = '${Connectors.CHROME_LAYER_PILL_LAYER2_ID}';`));
  assert.match(chromeLayerSrc, new RegExp(`export const CARD_CHROME_LAYER_ROOT_ATTR = '${Connectors.CHROME_LAYER_PILL_LAYER2_ROOT_ATTR}';`));
  assert.match(chromeLayerSrc, new RegExp(`export const CARD_CHROME_LAYER_LOOK_CLASS = '${Connectors.CHROME_LAYER_PILL_LOOK_CLASS}';`));
  const lines = bridge.split('\n').filter(l => l.includes('EGDESK_CHROME_LAYER_PILL') && l.trim().startsWith('...('));
  assert.deepEqual(lines.map(l => l.trim()), ["...(process.env.EGDESK_CHROME_LAYER_PILL === 'on' ? { chromeLayerPill: true } : {}),"], 'only the exact value on adds the key');
  assert.equal((realEngine.match(/'EGDESK_CHROME_LAYER_PILL',/g) || []).length, 1);
  const surface = js.split('\n').filter(l => l.includes('Lane P7CHROME-E'));
  assert.equal(surface.length, 3, 'three surface lines');
  assert.match(surface[0], /^      try \{ if \(CanvasConnectors\?\.syncChromeLayerPillAttr\?\.\(document, CanvasConnectors\.isChromeLayerPillCapEnabled\?\.\(bridgeState\) === true\)\) state\.canvasConnectors\?\.syncAll\?\.\(\); \} catch \{\} \/\/ 임시 이름 \(Lane P7CHROME-E\)/);
  // camera apply(): the hook sits after the canvas transform write and the chrome layer's same-frame sync, inside apply()
  const applyStart = js.indexOf('    function apply() {');
  const applyEnd = js.indexOf('\n    let frame = 0;', applyStart);
  assert.ok(applyStart > 0 && applyEnd > applyStart);
  const applyBody = js.slice(applyStart, applyEnd);
  const hook = '      try { state.canvasConnectors?.controller?.syncPillLayer?.(); } catch {} // 임시 이름 (Lane P7CHROME-E)';
  assert.equal(applyBody.split(hook).length, 2, 'one hook in apply()');
  assert.ok(applyBody.indexOf(hook) > applyBody.indexOf('layer.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;'));
  assert.ok(applyBody.indexOf(hook) > applyBody.indexOf('state.cardChromeLayer?.syncCameraNow'));
  assert.equal(surface[1], `${hook}: EGDESK_CHROME_LAYER_PILL (default off): the Layer 2 pill host takes this frame's camera; also follows the card chrome layer switching on or off (the screen labels watcher calls apply then)`);
  // the label edit field: the host first, else the base place; the lines P7CHROME-D pins stay as they were
  assert.match(surface[2], /^      \(controller\.pillLayerEditHost\?\.\(\) \|\| hostLayer\)\.appendChild\(form\); \/\/ 임시 이름 \(Lane P7CHROME-E\)/);
  assert.match(js, /const hostLayer = controller\.ensureLayer\?\.\(\) \|\| pill;/);
  assert.match(js, /form\.style\.top = `\$\{Math\.round\(\(parseFloat\(pill\.style\.top\) \|\| 0\) \+ 18\)\}px`;/);
  assert.doesNotMatch(js, /\n      hostLayer\.appendChild\(form\);/, 'the base append line was replaced, not duplicated');
  // the surface's screen labels watcher calls apply() when the card chrome layer attribute changes: the hook rides on it
  assert.match(js, /screenLabelsUnwatch = screenLabelsMod\(\)\?\.watchChromeLayerAttr\?\.\(document, \(\) => \{ apply\(\); syncViewportAgendaRail\(\); \}\);/);
});

test('helpers: capability only for true, the attribute writer reports a change once, Layer 2 only with flag + layer + look + shown Layer 2', () => {
  assert.equal(Connectors.isChromeLayerPillCapEnabled({ capabilities: { chromeLayerPill: true } }), true);
  for (const s of [null, {}, { capabilities: {} }, { capabilities: { chromeLayerPill: 'on' } }, { capabilities: { chromeLayerPill: 1 } }]) {
    assert.equal(Connectors.isChromeLayerPillCapEnabled(s), false, JSON.stringify(s));
  }
  const { doc, html } = makeDoc();
  assert.equal(Connectors.syncChromeLayerPillAttr(doc, false), false, 'already off: no change');
  assert.equal(Connectors.syncChromeLayerPillAttr(doc, true), true);
  assert.equal(html.getAttribute('data-egd-chrome-layer-pill'), '1');
  assert.equal(Connectors.syncChromeLayerPillAttr(doc, true), false, 'already on: no second redraw');
  assert.equal(Connectors.syncChromeLayerPillAttr(doc, false), true);
  assert.equal(html.getAttribute('data-egd-chrome-layer-pill'), null);
  assert.equal(Connectors.syncChromeLayerPillAttr(null, true), false);
  const on = makeDoc({ pillLayer: '1' });
  assert.equal(Connectors.resolveChromeLayerPillLayer2(on.doc), on.l2);
  for (const [name, opts] of [
    ['flag off', {}], ['flag 0', { pillLayer: '0' }], ['chrome layer off', { pillLayer: '1', chromeLayer: false }],
    ['look off', { pillLayer: '1', look: false }], ['no Layer 2', { pillLayer: '1', layer2: false }], ['Layer 2 hidden', { pillLayer: '1', layer2Hidden: true }],
  ]) {
    assert.equal(Connectors.resolveChromeLayerPillLayer2(makeDoc(opts).doc), null, name);
  }
  assert.equal(Connectors.resolveChromeLayerPillLayer2(null), null);
});

test('off (negative control): pills, lines, Layer 2, label edit fields, connect mode and dispose equal the module without the lane, node for node', async () => {
  assert.doesNotMatch(baseSrc, /P7CHROME-E|CHROME_LAYER_PILL|chromeLayerPill|pillHostEl|pillLayer2El|syncPillLayer|pillLayerEditHost|copyPillMarksToEdit|unmountPillLayer|egd-card-chrome-pill-host/, 'nothing of the lane is left');
  assert.equal(moduleSrc.split('\n').length - baseSrc.split('\n').length, 138, 'the lane added 138 lines to the module');
  const Base = await loadBase();
  // every inactive state: flag absent / 0, and flag 1 without the layer, the look, Layer 2 or with Layer 2 hidden; with and without P7CHROME-D
  const states = [{}, { pillLayer: '0' }, { pillLayer: '1', chromeLayer: false }, { pillLayer: '1', look: false }, { pillLayer: '1', layer2: false },
    { pillLayer: '1', layer2Hidden: true }, { pillScreen: '1' }, { pillScreen: '1', pillLayer: '1', chromeLayer: false }];
  for (const opts of states) {
    const cur = renderWith(Connectors, opts);
    const old = renderWith(Base, opts);
    const label = JSON.stringify(opts);
    assert.deepEqual(serialize(cur.html), serialize(old.html), `document after the first draw ${label}`);
    for (const id of ['conn-h', 'conn-v', 'conn-s', 'conn-b']) {
      cur.pills().get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
      old.pills().get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
    }
    assert.equal(cur.edits.length, 4);
    assert.deepEqual(serialize(cur.html), serialize(old.html), `document with four label edit fields ${label}`);
    cur.ctrl.setConnectMode(true); old.ctrl.setConnectMode(true);
    cur.ctrl.syncAll(); old.ctrl.syncAll();
    assert.deepEqual(serialize(cur.html), serialize(old.html), `connect mode ${label}`);
    cur.ctrl.setConnectMode(false); old.ctrl.setConnectMode(false);
    assert.equal(cur.ctrl.syncPillLayer(), false, `inactive: nothing mounted ${label}`);
    assert.equal(cur.ctrl.pillLayerEditHost(), null);
    assert.equal(cur.html.querySelectorAll('egd-card-chrome-pill-host').length, 0);
    cur.ctrl.dispose(); old.ctrl.dispose();
    assert.deepEqual(serialize(cur.html), serialize(old.html), `after dispose ${label}`);
  }
  // the lane wrote nothing into the placement rule or the path maths
  const fn = (src, name) => { const from = src.indexOf(`export function ${name}(`); assert.ok(from > 0, name); return src.slice(from, src.indexOf('\n}\n', from)); };
  for (const name of ['layoutConnectorLabelPills', 'computeCanvasConnectorPath', 'resolveConnectorPillPlacement']) assert.equal(fn(moduleSrc, name), fn(baseSrc, name), name);
});

test('on: the pills container moves into a host inside Layer 2 above the chrome items; the lines, the pills and their canvas positions stay as they were', async () => {
  const Base = await loadBase();
  const off = renderWith(Base, { pillLayer: '1' }); // the base never moves anything
  const on = renderWith(Connectors, { pillLayer: '1' });
  const host = on.l2.children.find(c => c.id === 'egd-card-chrome-pill-host');
  assert.ok(host, 'host mounted in Layer 2');
  assert.equal(on.l2.children[on.l2.children.length - 1], host, 'appended after the chrome items (paints above them; the CSS adds z-index 60000)');
  assert.equal(host.className, 'egd-card-chrome-pill-host');
  assert.equal(host.getAttribute('data-testid'), 'card-chrome-pill-host');
  assert.equal(host.style.transform, CAMERA, 'the host takes the canvas layer transform string');
  const labels = host.children[0];
  assert.equal(host.children.length, 1);
  assert.equal(labels.className, 'egd-canvas-connectors-labels');
  // Layer 1 keeps the connectors layer with the SVG only (the lines); its order and attributes are the base's minus the labels container
  const conn1 = on.layer.children[0];
  const base1 = off.layer.children[0];
  assert.equal(conn1.id, 'egd-canvas-connectors-layer');
  assert.deepEqual(conn1.children.map(c => c.className), ['egd-canvas-connectors-svg']);
  assert.deepEqual(serialize(conn1.children[0]), serialize(base1.children[0]), 'the SVG (lines, arrows, rubber band) is the base, node for node');
  assert.deepEqual(serialize(labels), serialize(base1.children[1]), 'the pills container and every pill (attributes, canvas left/top, buttons, names) are the base, node for node');
  for (const p of labels.children) {
    for (const b of p.children) {
      const name = b.getAttribute('aria-label') || b.textContent;
      assert.ok(name, 'each pill button keeps an accessible name');
    }
  }
  on.ctrl.dispose(); off.ctrl.dispose();
});

test('짚은 관계만 양 끝의 최신 이름을 읽고, 공개할 수 없는 쪽이 생기면 이름을 지운다', () => {
  for (const pillLayer of ['0', '1']) {
    const names = new Map([['a', '요청'], ['b', '초안']]);
    let reads = 0;
    const r = renderWith(Connectors, { pillLayer, getTargetName({ id }) { reads++; return names.get(id) || ''; } });
    const button = r.pills().get('conn-h').querySelector('.egd-desk-connector-label-btn');
    const initial = button.getAttribute('title');
    assert.equal(reads, 0);
    button.dispatch('mouseenter');
    assert.match(button.getAttribute('title'), /근거 자료.*인과.*요청 → 초안/u);
    r.doc.activeElement = button;
    button.dispatch('focus');
    button.dispatch('mouseleave');
    names.set('b', '최종안');
    reads = 0;
    r.ctrl.syncAll();
    assert.equal(reads, 2);
    assert.match(button.getAttribute('aria-label'), /요청 → 최종안/u);
    assert.equal(r.ctrl.store.updateConnector('conn-h', { kind: 'reference', direction: 'bidirectional' }).ok, true);
    r.ctrl.syncAll();
    assert.match(button.getAttribute('aria-label'), /참조.*요청 ↔ 최종안/u);
    names.delete('a');
    r.ctrl.syncAll();
    for (const attr of ['title', 'aria-label']) assert.doesNotMatch(button.getAttribute(attr), /요청|초안|최종안/u);
    r.doc.activeElement = null;
    button.dispatch('blur');
    assert.equal(button.getAttribute('title'), initial);
    assert.equal(button.getAttribute('aria-label'), null);
    r.ctrl.dispose();
  }
});

test('on: the host follows the camera, connect mode, the label edit field and its marks; switching off puts everything back in the base order', () => {
  const r = renderWith(Connectors, { pillLayer: '1', pillScreen: '1' });
  const host = () => r.l2.children.find(c => c.id === 'egd-card-chrome-pill-host') || null;
  // camera: apply() calls syncPillLayer after writing the canvas transform
  r.layer.style.transform = 'translate(12px, -30px) scale(2)';
  assert.equal(r.ctrl.syncPillLayer(), true);
  assert.equal(host().style.transform, 'translate(12px, -30px) scale(2)');
  // connect mode mark (the CSS shows the remove buttons with it, as the canvas layer's mark does in Layer 1)
  r.ctrl.setConnectMode(true);
  assert.equal(host().getAttribute('data-desk-connect-mode'), 'true');
  assert.equal(r.layer.getAttribute('data-desk-connect-mode'), 'true', 'the canvas layer keeps its own mark');
  r.ctrl.setConnectMode(false);
  assert.equal(host().getAttribute('data-desk-connect-mode'), null);
  // label edit field: made in the host, copies the pill's marks (tight lift, and P7CHROME-D's below placement)
  assert.equal(r.ctrl.pillLayerEditHost(), host());
  for (const id of ['conn-h', 'conn-s', 'conn-b']) r.pills().get(id).querySelector('.egd-desk-connector-label-btn').dispatch('click');
  const byId = new Map(r.edits.map(e => [e.getAttribute('data-connector-id'), e]));
  for (const e of r.edits) assert.equal(e.parentNode, host(), 'field in the host');
  assert.equal(byId.get('conn-h').getAttribute('data-connector-tight'), null);
  assert.equal(byId.get('conn-s').getAttribute('data-connector-tight'), 'true');
  assert.equal(byId.get('conn-b').getAttribute('data-connector-placement'), 'below');
  assert.equal(byId.get('conn-b').getAttribute('data-connector-state'), null, 'the state mark is not copied');
  assert.equal(byId.get('conn-s').style.top, `${Math.round(parseFloat(r.pills().get('conn-s').style.top) + 18)}px`, 'canvas top = pill top + 18, the base rule');
  // Layer 2 scroll (focus at the screen edge) snaps back to 0
  r.l2.scrollTop = 37; r.l2.scrollLeft = 12;
  r.l2.dispatch('scroll');
  assert.deepEqual([r.l2.scrollTop, r.l2.scrollLeft], [0, 0]);
  // switching off in each way puts the container (and an open field) back: connectors layer = [svg, labels, field], host gone
  for (const flip of [
    () => r.html.removeAttribute('data-egd-chrome-layer-pill'),
    () => r.html.removeAttribute('data-egd-card-chrome-layer'),
    () => { r.html.className = ''; },
    () => { r.l2.hidden = true; },
  ]) {
    r.html.setAttribute('data-egd-chrome-layer-pill', '1'); r.html.setAttribute('data-egd-card-chrome-layer', '1'); r.html.className = 'egd-design-virtual'; r.l2.hidden = false;
    r.ctrl.syncAll();
    assert.ok(host(), 'mounted again');
    flip();
    assert.equal(r.ctrl.syncPillLayer(), false);
    assert.equal(host(), null, 'host removed');
    const conn1 = r.layer.children[0];
    assert.deepEqual(conn1.children.map(c => c.className).slice(0, 2), ['egd-canvas-connectors-svg', 'egd-canvas-connectors-labels']);
    assert.ok(conn1.children.slice(2).every(c => c.className === 'egd-conn-inline-edit'), 'open fields follow the container back');
    assert.equal(r.ctrl.pillLayerEditHost(), null);
    r.l2.scrollTop = 5; r.l2.dispatch('scroll');
    assert.equal(r.l2.scrollTop, 5, 'the scroll listener left with the host');
  }
  // dispose takes the host down too
  r.html.setAttribute('data-egd-chrome-layer-pill', '1'); r.html.setAttribute('data-egd-card-chrome-layer', '1'); r.html.className = 'egd-design-virtual'; r.l2.hidden = false;
  r.ctrl.syncAll();
  assert.ok(host());
  r.ctrl.dispose();
  assert.equal(host(), null);
  assert.equal(r.layer.children.length, 0);
});

test('on: a redraw after the connectors layer was rebuilt leaves one pills container in the host', () => {
  const r = renderWith(Connectors, { pillLayer: '1' });
  const host = r.l2.children.find(c => c.id === 'egd-card-chrome-pill-host');
  r.layer.replaceChildren(); // e.g. the canvas layer emptied: ensureLayer builds a new connectors layer and a new pills container
  r.ctrl.syncAll();
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].children.length, 4, 'the four pills, once');
  r.ctrl.dispose();
});

test('CSS: block position and spacing, every selector gated on the layer and this flag, tokens only; hide list and connect mode mirror the base', () => {
  const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
  assert.ok(css.split('\n').findIndex(l => l === BEGIN) > 17856, 'the block starts after line 17856');
  assert.ok(css.indexOf(LOOK_END) > css.indexOf(END));
  const tail = css.slice(css.indexOf(END) + END.length, css.indexOf(LOOK_END));
  assert.ok(tail.startsWith('\n\n') && tail.endsWith('\n\n'), 'one blank line, then the look end or a later V9 block');
  assert.equal(tail.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only later V9 blocks sit between this block and the look end');
  assert.match(css.slice(0, css.indexOf(BEGIN)), /-END \*\/\n\n$/, 'one blank line after the block before it');
  assert.match(block, /임시 이름/);
  assert.doesNotMatch(block, /\u2014/);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|!important|outline:\s*none/);
  const rules = readCssRules(bare);
  assert.equal(rules.length, 3);
  for (const { selectors } of rules) for (const sel of selectors) assert.ok(sel.startsWith(ON), sel);
  const decl = sel => Object.fromEntries(rules.find(r => r.selectors.includes(sel)).declarations);
  assert.deepEqual(decl(`${ON} #egd-card-chrome-pill-host`), { position: 'absolute', left: '0', top: '0', width: '0', height: '0', 'transform-origin': '0 0', 'pointer-events': 'none', 'z-index': '60000' });
  // the same origin and box as the canvas layer, whose transform the host copies; the same z-index as the pills container in Layer 1
  assert.match(css, /#egd-canvas-layer \{\n  position: absolute;\n  inset: 0;\n  z-index: 1;\n  transform-origin: 0 0;/);
  assert.match(css, /:root\.egd-design-virtual #egd-card-chrome-layer \{\n  position: absolute;\n  inset: 0;\n  z-index: 2;/);
  assert.match(css, /:root\.egd-design-virtual \.egd-canvas-connectors-labels \{\n  position: absolute;\n  left: 0;\n  top: 0;\n  width: 0;\n  height: 0;\n  pointer-events: none;\n  z-index: 60000;\n\}/);
  // the views that hide the connectors layer hide the host: same class list as the base rule
  const baseHide = css.match(/:root\.egd-design-virtual:is\(([^)]*)\) #egd-canvas-connectors-layer,/);
  assert.ok(baseHide, 'base hide rule');
  const hideSel = rules.find(r => r.selectors.some(s => s.endsWith(' #egd-card-chrome-pill-host') && s.includes(':is('))).selectors[0];
  assert.equal(hideSel, `${ON}:is(${baseHide[1]}) #egd-card-chrome-pill-host`);
  assert.deepEqual(decl(hideSel), { display: 'none' });
  // connect mode: the base shows the remove buttons under the canvas layer's mark; the host carries the same mark
  assert.match(css, /:root\.egd-design-virtual #egd-canvas-layer\[data-desk-connect-mode="true"\] \.egd-conn-remove-btn,\n:root\.egd-design-virtual \.egd-desk-connector-pill:is\(:hover, :focus-within\) \.egd-conn-remove-btn \{\n  display: inline-flex;\n\}/);
  assert.deepEqual(decl(`${ON} #egd-card-chrome-pill-host[data-desk-connect-mode="true"] .egd-conn-remove-btn`), { display: 'inline-flex' });
  // the pill rules the host keeps working are descendant rules not tied to Layer 1 (no #egd-canvas-layer / connectors layer ancestor)
  for (const r of readCssRules(css.replace(/\/\*[\s\S]*?\*\//g, ''))) {
    for (const sel of r.selectors) {
      if (!/\.egd-desk-connector-pill|\.egd-conn-inline-edit|\.egd-desk-connector-(dot|label-btn)/.test(sel)) continue;
      if (/#egd-canvas-layer\[data-desk-connect-mode="true"\] \.egd-conn-remove-btn$/.test(sel)) continue; // mirrored above
      assert.doesNotMatch(sel, /#egd-canvas-layer|#egd-canvas-connectors-layer|\.egd-canvas-connectors-labels/, sel);
    }
  }
  // the strip list of the V9 polish test knows the block
  assert.match(read('scripts/egdesk-design-v9-detail-polish.test.mjs'), /EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'CHROMEPILLLAYER'[^\]]*\]/, 'registered in EXTRA_STRIP_BLOCK_NAMES (Main 15:1x: placed before CARDEDGE, which egdesk-card-edge-screen.test.mjs:91 keeps last; the array only lists blocks to strip, order has no effect)');
});
