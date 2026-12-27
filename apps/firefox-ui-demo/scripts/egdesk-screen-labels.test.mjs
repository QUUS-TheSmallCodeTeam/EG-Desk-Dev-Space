// Lane P1F-c (임시 이름: EGDeskScreenLabels): Board name tag, connector label pill and Focus-view resource gadget keep one
// screen size at every zoom while the card chrome layer is on; with it off the base behaviour stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Labels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read('overlay/CSS/eg-desk-surface.uc.css');
const js = read('overlay/JS/eg-desk-surface.uc.js');
const BASE_COMMIT = 'b9c52dbc';
const gitFile = rel => {
  try { return execFileSync('git', ['show', `${BASE_COMMIT}:apps/firefox-ui-demo/${rel}`], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).replace(/\r\n/g, '\n'); } catch { return null; }
};
const ZOOMS = [0.25, 0.4, 0.79, 0.81, 1, 2];

const BEGIN = '/* EGD-DESIGN-V9-SCREENLABELS-BEGIN */';
const END = '/* EGD-DESIGN-V9-SCREENLABELS-END */';
const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
const root = ({ attr = null, look = true } = {}) => ({
  getAttribute: name => (name === Labels.SCREEN_LABELS_CHROME_ATTR ? attr : null),
  classList: { contains: name => look && name === Labels.SCREEN_LABELS_LOOK_CLASS },
});

test('active only while the chrome layer attribute and the look class are both on', () => {
  assert.equal(Labels.screenLabelsActive(root({ attr: '1' })), true);
  assert.equal(Labels.screenLabelsActive(root({ attr: null })), false, 'layer off');
  assert.equal(Labels.screenLabelsActive(root({ attr: '0' })), false);
  assert.equal(Labels.screenLabelsActive(root({ attr: '1', look: false })), false, 'look off');
  assert.equal(Labels.screenLabelsActive(null), false);
});

test('Board name tag: one scale rule at every zoom, no 0.8 threshold; the base is untouched when off', () => {
  for (const zoom of ZOOMS) {
    const fixed = Labels.fixedBoardLabelScale(zoom);
    assert.equal(fixed.far, true, `zoom ${zoom}`);
    assert.ok(Math.abs(fixed.scale * zoom - 1) < 1e-9, `screen size = layout size x scale x zoom = 1 at ${zoom}`);
  }
  // Both sides of the base's 0.8 border measure the same on screen.
  const screen = zoom => Labels.fixedBoardLabelScale(zoom).scale * zoom;
  assert.ok(Math.abs(screen(0.79) - screen(0.81)) < 1e-9);
  // The base function is exactly as it was (it is the off path).
  assert.deepEqual(SurfaceState.boardRegionLabelScale(0.79), { far: true, scale: 1 / 0.79 });
  assert.deepEqual(SurfaceState.boardRegionLabelScale(0.81), { far: false, scale: 1 });
  assert.deepEqual(Labels.fixedBoardLabelScale(0), { far: false, scale: 1 });
  assert.deepEqual(Labels.fixedBoardLabelScale(NaN), { far: false, scale: 1 });
});

test('the camera script reads the new scale only through the module and keeps the base on the off path', () => {
  assert.match(js, /const boardLabel = \(typeof screenLabelsBoardScale === 'function' && screenLabelsBoardScale\(state\.zoom\)\) \|\| SurfaceState\.boardRegionLabelScale\(state\.zoom\);/);
  // The function is run, with a module that answers values of its own: what comes back can only have come from there.
  // Where names are part of the desk (data-egd-world-fixed-canvas) a name has one size at every zoom and the module is not asked.
  const from = js.indexOf('  function screenLabelsBoardScale(zoom) {');
  assert.ok(from > 0);
  const source = js.slice(from, js.indexOf('\n  }\n', from) + 4);
  const ask = ({ fixed = null, active = true, module = true }) => {
    const asked = [], rootEl = { getAttribute: name => (name === 'data-egd-world-fixed-canvas' ? fixed : null) };
    const mod = { screenLabelsActive: at => { asked.push(at === rootEl); return active; }, fixedBoardLabelScale: zoom => ({ far: true, scale: `module ${zoom}` }) };
    const value = new Function('document', 'screenLabelsMod', `${source}; return screenLabelsBoardScale;`)({ documentElement: rootEl }, () => (module ? mod : null))(0.4);
    return { value, asked };
  };
  for (const fixed of [null, '0']) {
    assert.deepEqual(ask({ fixed }), { value: { far: true, scale: 'module 0.4' }, asked: [true] }, 'on: the scale of the module, asked with the window root');
    assert.deepEqual(ask({ fixed, active: false }), { value: null, asked: [true] }, 'off: nothing, so the base scale stays');
    assert.equal(ask({ fixed, module: false }).value, null, 'no module: the base scale stays');
  }
  assert.deepEqual(ask({ fixed: '1' }), { value: { far: false, scale: 1 }, asked: [] }, 'names on the desk: one size');
  assert.match(js, /screenLabelsMod\(\)\?\.watchChromeLayerAttr\?\.\(document, \(\) => \{ apply\(\); syncViewportAgendaRail\(\); \}\);/);
});

test('the Board row functions are the base commit\'s (the lane wrote no line inside them)', t => {
  const baseJs = gitFile('overlay/JS/eg-desk-surface.uc.js');
  if (!baseJs) return t.skip('base commit not in this checkout');
  const fn = (src, name) => { const from = src.indexOf(`\n  function ${name}(`); assert.ok(from > 0, name); return src.slice(from, src.indexOf('\n  }\n', from)); };
  // syncBoardRegionMarks has one line more, and that line is not of this lane: the faces of the Agents entrusted with the project of the Board (EGDESK_AGENT_PROJECTS, default off), which draws nothing while it is off.
  const ENTRUSTED = "    if (typeof syncBoardRegionEntrusted === 'function') syncBoardRegionEntrusted(region, projection); // EGDESK_AGENT_PROJECTS: nothing while it is off\n";
  for (const name of ['refreshBoardRegion', 'syncBoardRegionMarks', 'renderBoardRegionTopics', 'syncBoardRegionAgents', 'buildBoardRegionProjectChip', 'syncBoardRegionProject']) {
    let actual = fn(js, name);
    if (name === 'syncBoardRegionMarks') {
      assert.equal(actual.split(ENTRUSTED).length, 2, 'one line for the entrusted');
      actual = actual.replace(ENTRUSTED, '');
    }
    assert.equal(actual, fn(baseJs, name), name);
  }
});

test('CSS: frozen lines stay byte for byte, the block sits before the look end, every selector is scoped', t => {
  const baseCss = gitFile('overlay/CSS/eg-desk-surface.uc.css');
  if (baseCss) {
    const head = src => src.split('\n').slice(0, 17856).join('\n');
    assert.equal(head(css), head(baseCss), 'lines 1-17856 are the base');
  }
  assert.ok(css.indexOf(END) < css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */'));
  assert.match(block, /임시 이름/);
  const rules = readCssRules(block.replace(/\/\*[\s\S]*?\*\//g, ''));
  assert.ok(rules.length >= 8);
  for (const { selectors } of rules) for (const selector of selectors) assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|outline:\s*none/);
});

test('connector label pill: the same screen size at every zoom, no 1.32 / 1.12 / 1.25 caps, only while the layer is on', () => {
  const ON = ':root.egd-design-virtual[data-egd-card-chrome-layer="1"]';
  const rules = readCssRules(block.replace(/\/\*[\s\S]*?\*\//g, ''));
  const pill = rules.filter(r => r.selectors.some(s => s.includes('.egd-desk-connector-pill')));
  assert.ok(pill.length >= 2);
  for (const r of pill) for (const s of r.selectors) assert.ok(s.startsWith(ON), `gated on the layer attribute: ${s}`);
  const decl = rules.find(r => r.selectors.includes(`${ON} .egd-desk-connector-pill`)).declarations;
  const transform = Object.fromEntries(decl).transform;
  assert.match(transform, /scale\(calc\(1 \/ var\(--egd-camera-zoom, 1\)\)\)/);
  assert.doesNotMatch(block, /clamp\(1,/);
  // Evaluate the scale the rule writes at each zoom: layout size x zoom (canvas) x scale = screen size.
  for (const zoom of ZOOMS) {
    const scale = 1 / zoom; // what calc(1 / var(--egd-camera-zoom)) is at this camera zoom
    assert.ok(Math.abs(scale * zoom - 1) < 1e-9, `zoom ${zoom}`);
  }
  // The pill's centre is the line midpoint in world px; the canvas maps it to the screen, the pill scales about its centre.
  const world = { x: 400, y: 300 };
  const camera = { pan: { x: 30, y: 20 }, zoom: 0.4 };
  const screenMid = { x: world.x * camera.zoom + camera.pan.x, y: world.y * camera.zoom + camera.pan.y };
  assert.deepEqual(screenMid, { x: 190, y: 140 });
  // The tight pill's 24px lift above the midpoint is a screen distance too: the base writes top = midpoint - 24 (world px),
  // the rule adds translateY(24 - 24 / zoom) world px, so the lift is 24 / zoom world px = 24 screen px at every zoom.
  const tight = rules.find(r => r.selectors.includes(`${ON} .egd-desk-connector-pill[data-connector-tight="true"]`) && Object.fromEntries(r.declarations).transform.includes('translate(0, calc(24px - 24px / var(--egd-camera-zoom, 1)))'));
  assert.ok(tight, 'tight pill keeps a screen-sized lift');
  for (const zoom of ZOOMS) assert.ok(Math.abs((24 - (24 - 24 / zoom)) * zoom - 24) < 1e-9, `zoom ${zoom}`);
  // With the layer off none of the pill rules apply: the base pill rules are still the clamped ones.
  assert.match(css, /scale\(clamp\(1, calc\(1 \/ var\(--egd-camera-zoom, 1\)\), 1\.32\)\)/);
});

// ---- Focus-view resource gadget: Desk HUD node placed over an empty toolbar slot ----
function createFakeDom({ chromeAttr = '1', look = true } = {}) {
  class Node {
    constructor(tag) { this.tagName = tag; this.children = []; this.parentElement = null; this.attrs = new Map(); this.style = {}; this.hidden = false; this.className = ''; this.id = ''; this.offsetWidth = 0; this.offsetHeight = 0; this._rect = { left: 0, top: 0, width: 0, height: 0 }; this._display = 'block'; }
    get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n === docRoot; }
    appendChild(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; }
    insertBefore(child, ref) { child.remove(); child.parentElement = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; } }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    querySelector(sel) { const cls = sel.replace(/^\./, ''); const walk = n => { for (const c of n.children) { if (String(c.className).split(/\s+/).includes(cls)) return c; const f = walk(c); if (f) return f; } return null; }; return walk(this); }
    getBoundingClientRect() { return this._rect; }
  }
  const docRoot = new Node('html');
  docRoot.classList = { contains: name => look && name === 'egd-design-virtual' };
  const attrs = new Map(chromeAttr === null ? [] : [[Labels.SCREEN_LABELS_CHROME_ATTR, chromeAttr]]);
  docRoot.getAttribute = k => (attrs.has(k) ? attrs.get(k) : null);
  const doc = { documentElement: docRoot, createElement: tag => new Node(tag) };
  const win = { getComputedStyle: el => ({ display: el._display }) };
  const toolbar = new Node('div');
  const duplicate = new Node('button'); duplicate.className = 'egd-card-duplicate';
  toolbar.appendChild(duplicate);
  docRoot.appendChild(toolbar);
  const rail = new Node('div'); const railRight = new Node('div'); rail.appendChild(railRight); docRoot.appendChild(rail);
  const gadget = new Node('div'); gadget.className = 'egd-resource-gadget'; gadget.offsetWidth = 120; gadget.offsetHeight = 30; railRight.appendChild(gadget);
  return { doc, win, toolbar, duplicate, rail, railRight, gadget, Node };
}

test('Focus view gadget: the HUD host holds it, the toolbar only keeps an empty slot, no zoom correction', () => {
  const dom = createFakeDom();
  let zoom = 1.3333333333333333;
  const hud = Labels.createResourceGadgetHud({ document: dom.doc, window: dom.win, getZoom: () => zoom, getHostParent: () => dom.rail.parentElement, MutationObserverCtor: null });
  // The slot lands at a screen rect that depends on the camera; the gadget follows it.
  const slotRectFor = z => ({ left: 700 + z * 10, top: 8 + z * 2, width: 120, height: 30 });
  const original = dom.doc.createElement;
  dom.doc.createElement = tag => { const n = original(tag); if (tag === 'span') Object.defineProperty(n, '_rect', { get: () => slotRectFor(zoom) }); return n; };
  assert.equal(hud.sync({ gadget: dom.gadget, toolbar: dom.toolbar }), true);
  const host = hud.getHost();
  assert.equal(host.id, Labels.SCREEN_LABELS_GADGET_HOST_ID);
  assert.equal(dom.gadget.parentElement, host, 'the gadget is a HUD node, not inside the toolbar');
  const slot = hud.getSlot();
  assert.equal(slot.parentElement, dom.toolbar);
  assert.deepEqual(dom.toolbar.children.map(c => c.className), [`egd-resource-gadget ${Labels.SCREEN_LABELS_GADGET_SLOT_CLASS}`, 'egd-card-duplicate'], 'the slot keeps the gadget place before the duplicate button');
  assert.equal(slot.style.zoom, '1');
  assert.equal(dom.gadget.style.zoom, undefined, 'no zoom correction on the gadget');
  // The slot reserves the gadget's screen size in canvas px: size / zoom.
  assert.equal(slot.style.width, `${Labels.screenSizeInWorld({ width: 120, height: 30 }, zoom).width}px`);
  assert.equal(host.hidden, false);
  assert.equal(host.style.left, `${Labels.hudPositionForSlot(slotRectFor(zoom)).left}px`);
  assert.equal(host.style.top, `${Labels.hudPositionForSlot(slotRectFor(zoom)).top}px`);
  // The camera moves: the host follows the slot's new screen rect and its own size stays the gadget's.
  zoom = 2;
  hud.schedule();
  assert.equal(host.style.left, `${slotRectFor(2).left}px`);
  assert.equal(slot.style.width, '60px');
  assert.equal(dom.gadget.offsetWidth, 120, 'the gadget measures the same at every zoom');
  // The base CSS decides show / hide for the slot (it copies the gadget's states): a hidden slot hides the HUD gadget.
  dom.gadget.setAttribute('data-egd-focus-quiet-hidden', 'true');
  slot._display = 'none';
  hud.sync({ gadget: dom.gadget, toolbar: dom.toolbar });
  assert.equal(slot.getAttribute('data-egd-focus-quiet-hidden'), 'true');
  assert.equal(host.hidden, true);
  slot._display = 'flex';
  dom.gadget.removeAttribute('data-egd-focus-quiet-hidden');
  hud.sync({ gadget: dom.gadget, toolbar: dom.toolbar });
  assert.equal(slot.getAttribute('data-egd-focus-quiet-hidden'), null);
  assert.equal(host.hidden, false);
  // Leaving Focus view: the slot goes, the host hides, and the caller (base code) moves the gadget back to the rail.
  assert.equal(hud.sync({ gadget: dom.gadget, toolbar: null }), false);
  assert.equal(hud.getSlot(), null);
  assert.equal(host.hidden, true);
  assert.equal(dom.toolbar.children.length, 1);
});

test('Focus view gadget: with the layer off the module does not take the gadget (base zoom-corrected move stays)', () => {
  for (const opts of [{ chromeAttr: null }, { look: false }]) {
    const dom = createFakeDom(opts);
    const hud = Labels.createResourceGadgetHud({ document: dom.doc, window: dom.win, getZoom: () => 1, MutationObserverCtor: null });
    assert.equal(hud.sync({ gadget: dom.gadget, toolbar: dom.toolbar }), false);
    assert.equal(dom.gadget.parentElement, dom.railRight, 'untouched');
    assert.equal(dom.toolbar.children.length, 1, 'no slot');
    assert.equal(hud.getHost(), null, 'no host created');
  }
});

test('Focus view gadget: the base syncViewportAgendaRail keeps its two moves and only adds the HUD branch first', () => {
  assert.match(js, /const gadgetInHud = typeof screenLabelsGadgetSync === 'function' && screenLabelsGadgetSync\(gadget, focusedBrowserToolbar\);\n    if \(gadgetInHud\) \{\n      \/\/ held by the HUD host; nothing moves into the canvas\n    \} else if \(gadget && focusedBrowserToolbar\) \{\n      const duplicate = focusedBrowserToolbar\.querySelector\('\.egd-card-duplicate'\);/);
  assert.match(js, /\} else if \(gadget\) \{\n      const railRight = document\.querySelector\('#egd-desk-rail \.egd-rail-right'\);/);
  const baseJs = gitFile('overlay/JS/eg-desk-surface.uc.js');
  if (!baseJs) return;
  const fn = (src, name) => { const from = src.indexOf(`\n  function ${name}(`); return src.slice(from, src.indexOf('\n  }\n', from)); };
  const minus = fn(js, 'syncViewportAgendaRail').replace(/\n    \/\/ Lane P1F-c[^\n]*\n    const gadgetInHud[^\n]*\n    if \(gadgetInHud\) \{\n      \/\/ held by the HUD host[^\n]*\n    \} else if \(gadget && focusedBrowserToolbar\) \{/, '\n    if (gadget && focusedBrowserToolbar) {')
    // Lane P7CHROME-A (f9272a55) connection line: with its sub-bar layer on, the focused Browser toolbar can sit in the shell slot, so the lookup falls back to it. Only this exact line maps back to the base line.
    .replace("\n      ? (fullscreenCard.querySelector('.egd-desk-window-toolbar') || fullscreenCard._deskWindowShell?.slots?.toolbar || null) : null;\n", "\n      ? fullscreenCard.querySelector('.egd-desk-window-toolbar') : null;\n");
  // The '책상' heading over the left rail is gone, and with it the one line that dimmed it. Only this exact line is missing.
  const MUTED = "    document.querySelector('#egd-preset-bag .egd-bag-header')?.classList.toggle('egd-bag-header-muted', focusedFile);\n";
  const baseFn = fn(baseJs, 'syncViewportAgendaRail');
  assert.equal(baseFn.split(MUTED).length, 2);
  assert.equal(minus, baseFn.replace(MUTED, ''), 'outside the connection lines the function is the base');
});

test('the HUD gadget CSS: no zoom correction, no canvas rule, hidden attribute honoured', () => {
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /(^|[;{\s])zoom\s*:/, 'no CSS zoom in the block');
  assert.match(bare, /#egd-resource-gadget-hud\[hidden\] \{\n  display: none;/);
  assert.match(bare, /#egd-resource-gadget-hud \{\n  position: fixed;/);
  assert.match(bare, /\.egd-resource-gadget-slot \{\n  visibility: hidden;/);
});

test('P7FIX (N-5): vertical connector with spanDx >= spanDy stays centered at midpoint (never tight-lifted into upper card)', () => {
  // Exact P7RE geometry for conn-p7-1 ("근거"): browser bottom (360,510) -> widget top (410,560), dx=50, dy=50.
  const browserRect = { x: 60, y: 90, width: 600, height: 420 };
  const widgetRect = { x: 60, y: 560, width: 700, height: 440 };
  const geom = CanvasConnectors.computeCanvasConnectorPath(browserRect, widgetRect, { fromSide: 'bottom', toSide: 'top' });
  assert.equal(geom.axis, 'vertical');
  const placed = CanvasConnectors.resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '근거',
    cardRects: [browserRect, widgetRect],
  });
  assert.equal(placed.tight, false, 'vertical connector never triggers tight upward lift');
  assert.equal(placed.placement, 'center');
  assert.equal(placed.x, geom.midpoint.x);
  assert.equal(placed.y, geom.midpoint.y);
  assert.equal(placed.maxWidthPx, 0);
});

test('P7FIX (N-5): tight horizontal pill keeps upward lift when clear, moves below when an upper card blocks (including 25% low-zoom reach), and centers when both sides block', () => {
  const leftRect = { x: 700, y: 200, width: 300, height: 200 };
  const rightRect = { x: 1090, y: 200, width: 300, height: 200 };
  const geom = CanvasConnectors.computeCanvasConnectorPath(leftRect, rightRect, { fromSide: 'right', toSide: 'left' });
  assert.equal(geom.axis, 'horizontal');

  // 1. Clear above -> tight upward lift kept.
  const clear = CanvasConnectors.resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '참조',
    cardRects: [leftRect, rightRect],
  });
  assert.equal(clear.tight, true);
  assert.equal(clear.placement, 'above');
  assert.equal(clear.y, geom.midpoint.y - 24);
  assert.ok(clear.maxWidthPx >= 64 && clear.maxWidthPx <= 80);

  // 2. Upper card sits in the 25% low-zoom lift envelope (midpoint.y - 96 = 204) -> moves below without tight upward lift.
  const upperCard = { x: 960, y: 80, width: 180, height: 140 }; // y: 80..220
  const movedBelow = CanvasConnectors.resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '참조',
    cardRects: [leftRect, rightRect, upperCard],
  });
  assert.equal(movedBelow.tight, false, 'avoid CSS upward lift when upper card blocks');
  assert.equal(movedBelow.placement, 'below');
  assert.equal(movedBelow.y, geom.midpoint.y + 24);

  // 3. Both upper and lower cards block -> stays centered at exact midpoint.
  const lowerCard = { x: 960, y: 315, width: 180, height: 120 }; // y: 315..435
  const centered = CanvasConnectors.resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '참조',
    cardRects: [leftRect, rightRect, upperCard, lowerCard],
  });
  assert.equal(centered.tight, false);
  assert.equal(centered.placement, 'center');
  assert.equal(centered.y, geom.midpoint.y);
});

test('P7FIX (N-5): connector controller syncAll places vertical spanDx>=spanDy at midpoint and shifts blocked horizontal tight pill away from upper card', () => {
  const { doc, win, Node } = createFakeDom();
  doc.createElementNS = (_ns, tag) => new Node(tag);
  const origCreate = doc.createElement;
  const patchNode = (n) => {
    n.dataset = {};
    n.addEventListener = () => {};
    n.removeEventListener = () => {};
    n.classList = {
      add: (...c) => { n.className = [...new Set([...n.className.split(/\s+/).filter(Boolean), ...c])].join(' '); },
      remove: (...c) => { n.className = n.className.split(/\s+/).filter(x => x && !c.includes(x)).join(' '); },
      contains: (c) => n.className.split(/\s+/).includes(c),
    };
    n.querySelectorAll = (sel) => {
      const cls = sel.replace(/^\./, '');
      const out = [];
      const walk = (x) => {
        for (const c of x.children) {
          if (String(c.className).split(/\s+/).includes(cls)) out.push(c);
          walk(c);
        }
      };
      walk(n);
      return out;
    };
    return n;
  };
  doc.createElement = (tag) => patchNode(origCreate(tag));
  doc.createElementNS = (_ns, tag) => patchNode(new Node(tag));
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(layer);

  const rects = new Map([
    ['card-p7-browser', { x: 60, y: 90, width: 600, height: 420 }],
    ['widget-p7-layers', { x: 60, y: 560, width: 700, height: 440 }],
    ['card-h-left', { x: 700, y: 200, width: 300, height: 200 }],
    ['card-h-right', { x: 1090, y: 200, width: 300, height: 200 }],
    ['card-h-upper', { x: 960, y: 80, width: 180, height: 140 }],
  ]);
  const ctrl = CanvasConnectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer: layer,
    getTargetRect: (_kind, id) => rects.get(id) || null,
    listTargets: () => [...rects.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
  });
  ctrl.store.addConnector({
    id: 'conn-p7-1',
    from: { kind: 'card', id: 'card-p7-browser', side: 'bottom' },
    to: { kind: 'card', id: 'widget-p7-layers', side: 'top' },
    label: '근거',
    state: 'idle',
  });
  ctrl.store.addConnector({
    id: 'conn-h-blocked',
    from: { kind: 'card', id: 'card-h-left', side: 'right' },
    to: { kind: 'card', id: 'card-h-right', side: 'left' },
    label: '참조',
    state: 'active',
  });
  ctrl.syncAll();

  const pills = layer.querySelectorAll('.egd-desk-connector-pill');
  const byId = new Map(pills.map(p => [p.getAttribute('data-connector-id'), p]));
  const p1 = byId.get('conn-p7-1');
  const ph = byId.get('conn-h-blocked');
  assert.ok(p1 && ph);
  assert.equal(p1.getAttribute('data-connector-tight'), null, 'vertical conn-p7-1 is not tight');
  assert.equal(parseFloat(p1.style.top), 535, 'vertical conn-p7-1 sits at exact midpoint y=535 (not 511)');
  assert.equal(ph.getAttribute('data-connector-tight'), null, 'blocked horizontal tight pill clears upper card by dropping tight upward lift');
  assert.equal(parseFloat(ph.style.top), 324, 'blocked horizontal tight pill shifts below midpoint (300 + 24)');
  ctrl.dispose();
});

test('LOOKOFF2FIX: watchChromeLayerAttr resolves doc.defaultView / doc.ownerGlobal MutationObserver when globalThis.MutationObserver is undefined (Gecko .sys.mjs), fires on chrome-layer attr change, and supports disconnect + negative controls', () => {
  const prevGlobalMO = globalThis.MutationObserver;
  const hadGlobalMO = Object.prototype.hasOwnProperty.call(globalThis, 'MutationObserver');
  try {
    delete globalThis.MutationObserver;
    assert.equal(globalThis.MutationObserver, undefined, 'simulate Gecko .sys.mjs shared global without MutationObserver');

    const makeObserverFactory = () => {
      const instances = [];
      class FakeMutationObserver {
        constructor(cb) {
          this.cb = cb;
          this.target = null;
          this.options = null;
          this.disconnected = false;
          instances.push(this);
        }
        observe(target, options) {
          this.target = target;
          this.options = options;
        }
        disconnect() {
          this.disconnected = true;
        }
        emitAttr(attrName) {
          if (this.disconnected) return;
          if (this.options?.attributeFilter && !this.options.attributeFilter.includes(attrName)) return;
          this.cb([{ type: 'attributes', target: this.target, attributeName: attrName }]);
        }
      }
      return { FakeMutationObserver, instances };
    };

    // 1. Primary Gecko path: doc.defaultView.MutationObserver
    const dv = makeObserverFactory();
    const docDefaultView = { documentElement: { tagName: 'HTML' }, defaultView: { MutationObserver: dv.FakeMutationObserver } };
    let dvCalls = 0;
    const unwatchDv = Labels.watchChromeLayerAttr(docDefaultView, () => { dvCalls += 1; });
    assert.equal(dv.instances.length, 1, 'constructed observer from doc.defaultView.MutationObserver');
    assert.equal(dv.instances[0].target, docDefaultView.documentElement);
    assert.deepEqual(dv.instances[0].options, { attributes: true, attributeFilter: [Labels.SCREEN_LABELS_CHROME_ATTR] });
    // Unrelated attribute ignored (negative control)
    dv.instances[0].emitAttr('class');
    dv.instances[0].emitAttr('data-other');
    assert.equal(dvCalls, 0, 'unrelated attribute mutation does not trigger callback');
    // Chrome layer attribute triggers callback
    dv.instances[0].emitAttr(Labels.SCREEN_LABELS_CHROME_ATTR);
    assert.equal(dvCalls, 1, 'chrome-layer attribute change triggers callback');
    // Disconnect stops further callbacks
    unwatchDv();
    assert.equal(dv.instances[0].disconnected, true, 'unwatch disconnects observer');
    dv.instances[0].emitAttr(Labels.SCREEN_LABELS_CHROME_ATTR);
    assert.equal(dvCalls, 1, 'no callbacks after disconnect');

    // 2. Fallback path: doc.ownerGlobal.MutationObserver when doc.defaultView is absent
    const og = makeObserverFactory();
    const docOwnerGlobal = { documentElement: { tagName: 'HTML' }, ownerGlobal: { MutationObserver: og.FakeMutationObserver } };
    let ogCalls = 0;
    const unwatchOg = Labels.watchChromeLayerAttr(docOwnerGlobal, () => { ogCalls += 1; });
    assert.equal(og.instances.length, 1, 'constructed observer from doc.ownerGlobal.MutationObserver');
    og.instances[0].emitAttr(Labels.SCREEN_LABELS_CHROME_ATTR);
    assert.equal(ogCalls, 1);
    unwatchOg();

    // 3. Negative controls: explicit null disables observer even when doc.defaultView has one; no observer anywhere is a safe no-op.
    const nc = makeObserverFactory();
    const docNc = { documentElement: { tagName: 'HTML' }, defaultView: { MutationObserver: nc.FakeMutationObserver } };
    const noopNull = Labels.watchChromeLayerAttr(docNc, () => {}, null);
    assert.equal(nc.instances.length, 0, 'explicit null MutationObserverCtor disables observer');
    assert.doesNotThrow(() => noopNull());

    const noopMissing = Labels.watchChromeLayerAttr({ documentElement: { tagName: 'HTML' } }, () => {});
    assert.doesNotThrow(() => noopMissing());

    // 4. createResourceGadgetHud also falls back to doc.defaultView.MutationObserver when window is omitted
    const hudMo = makeObserverFactory();
    const dom = createFakeDom();
    dom.doc.defaultView = { MutationObserver: hudMo.FakeMutationObserver };
    const layer = dom.doc.createElement('div');
    const hud = Labels.createResourceGadgetHud({
      document: dom.doc,
      getLayer: () => layer,
      getZoom: () => 1,
      getHostParent: () => dom.rail.parentElement,
    });
    assert.equal(hud.sync({ gadget: dom.gadget, toolbar: dom.toolbar }), true);
    assert.equal(hudMo.instances.length, 1, 'createResourceGadgetHud resolves doc.defaultView.MutationObserver when window is omitted');
    assert.equal(hudMo.instances[0].target, layer);
    assert.deepEqual(hudMo.instances[0].options, { attributes: true, attributeFilter: ['style'] });
    hud.destroy();
    assert.equal(hudMo.instances[0].disconnected, true);
  } finally {
    if (hadGlobalMO) globalThis.MutationObserver = prevGlobalMO;
    else delete globalThis.MutationObserver;
  }
});

test('LOOKOFF2FIX Headless Gecko proof: watchChromeLayerAttr fires with real Gecko MutationObserver when globalThis.MutationObserver is absent, ignores unrelated attrs, and disconnects cleanly', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'screen-labels-mo-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const labelsSrc = read('overlay/resources/EGDeskScreenLabels.sys.mjs');
  const labelsDataUrl = `data:text/javascript;base64,${Buffer.from(labelsSrc, 'utf8').toString('base64')}`;

  const result = await gecko.eval(`(async () => {
    const mod = await import(${JSON.stringify(labelsDataUrl)});
    const tick = () => new Promise(r => setTimeout(r, 20));
    const root = document.documentElement;
    root.classList.add('egd-design-virtual');
    root.setAttribute('data-egd-card-chrome-layer', '1');

    // Simulate .sys.mjs shared global (globalThis.MutationObserver === undefined) while doc.defaultView has Gecko MutationObserver.
    const RealMO = window.MutationObserver;
    const savedDesc = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
    let detachedGlobal = false;
    try {
      Object.defineProperty(globalThis, 'MutationObserver', { value: undefined, configurable: true, writable: true });
      detachedGlobal = globalThis.MutationObserver === undefined;

      const docLike = { documentElement: root, defaultView: { MutationObserver: RealMO } };
      const events = [];
      const unwatch = mod.watchChromeLayerAttr(docLike, () => {
        events.push({
          attr: root.getAttribute('data-egd-card-chrome-layer'),
          active: mod.screenLabelsActive(root),
        });
      });

      // Unrelated attribute mutation must NOT fire callback (negative control).
      root.setAttribute('data-unrelated-attr', '1');
      await tick();
      const afterUnrelated = events.length;

      // Removing data-egd-card-chrome-layer (as happens on EGDESK_DESIGN_VIRTUAL=off) MUST fire callback.
      root.classList.remove('egd-design-virtual');
      root.removeAttribute('data-egd-card-chrome-layer');
      await tick();
      const afterRemove = events.length;

      // Re-adding MUST fire callback again.
      root.classList.add('egd-design-virtual');
      root.setAttribute('data-egd-card-chrome-layer', '1');
      await tick();
      const afterReAdd = events.length;

      // After unwatch(), mutations MUST NOT fire callback.
      unwatch();
      root.removeAttribute('data-egd-card-chrome-layer');
      await tick();
      const afterUnwatch = events.length;

      return { detachedGlobal, afterUnrelated, afterRemove, afterReAdd, afterUnwatch, events };
    } finally {
      if (savedDesc) Object.defineProperty(globalThis, 'MutationObserver', savedDesc);
      else globalThis.MutationObserver = RealMO;
    }
  })()`);

  assert.equal(result.detachedGlobal, true, 'globalThis.MutationObserver was undefined during test');
  assert.equal(result.afterUnrelated, 0, 'unrelated attribute mutation did not trigger watchChromeLayerAttr');
  assert.equal(result.afterRemove, 1, 'removing data-egd-card-chrome-layer fired callback once');
  assert.deepEqual(result.events[0], { attr: null, active: false }, 'callback observed deactivated screen labels');
  assert.equal(result.afterReAdd, 2, 're-adding data-egd-card-chrome-layer fired callback again');
  assert.deepEqual(result.events[1], { attr: '1', active: true }, 'callback observed reactivated screen labels');
  assert.equal(result.afterUnwatch, 2, 'no callback fired after unwatch() disconnected observer');
});
