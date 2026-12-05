import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const base = 'a09d6ce6', candidate = 'a4f9492e';
const overlay = 'overlay/JS/eg-desk-surface.uc.js';
const current = fs.readFileSync(new URL('../' + overlay, import.meta.url), 'utf8');
const show = (sha, file) => execFileSync('git', ['show', `${sha}:apps/firefox-ui-demo/${file}`], { encoding: 'utf8', maxBuffer: 8 << 20 });
function section(s, start, end, from = 0) {
  const a = s.indexOf(start, from), b = s.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return s.slice(a, b);
}
function withoutOptIn(source) {
  return source.replace(/^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-END\n/gm, '')
    .replace(/^.*\/\/ CAMERA_BATCH_BEGIN\n[\s\S]*?^.*\/\/ CAMERA_BATCH_END\n/gm, '')
    .replace(/^.*EGDESK_PERF_CAMERA_BATCH.*\n/gm, '')
    .replace('batchRects?.world.get(card) ?? persistentEntityGeometry(card)', 'persistentEntityGeometry(card)');
}
test('fixed git show snapshots preserve every off-path byte', () => {
  for (const file of [overlay, 'helper/egdesk-real-engine-check.mjs', 'helper/codex-bridge-server.mjs']) {
    assert.equal(withoutOptIn(show(candidate, file)), show(base, file));
  }
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_CAMERA_BATCH'));
});

// Run production animate, apply, semantic render, edge render and geometry functions.
// Fake CSS pixels and a dirty-layout bit model an engine flush, not Gecko timing.
// The browser adapter returns fixture text metrics. Other optional flags are off.
function run(src, on, { onsite = false, immediate = false } = {}) {
  const opt = src.includes('function cameraBatchTick(');
  const frames = new Map(), entries = new Map(), clusterButtons = new Map(), byId = new Map();
  const samples = [], placements = [], exact = []; let tick = 0, seq = 0, dirty = false, reads = 0, flushes = 0, offsets = 0;
  const write = () => { dirty = true; };
  const read = () => { reads++; if (dirty) { flushes++; dirty = false; } };
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const props = () => new Proxy({}, { set(o, k, v) { if (o[k] !== v) write(); o[k] = v; return true; } });
  function node(id, box = rect(0, 0, 8, 8)) {
    const attrs = new Map(), style = props(); style.setProperty = (k, v) => { style[k] = v; };
    const n = { id, style, dataset: props(), classList: { contains: () => false }, isConnected: true, textContent: '',
      getBoundingClientRect() { read(); return box; }, getAttribute: k => attrs.get(k), hasAttribute: k => attrs.has(k),
      setAttribute(k, v) { if (attrs.get(k) !== v) write(); attrs.set(k, v); }, remove: write, addEventListener() {}, appendChild: write };
    for (const k of ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight']) Object.defineProperty(n, k, { get() { offsets++; read(); return 0; } });
    if (id) byId.set(id, n);
    return n;
  }
  const window = { innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const document = { getElementById: id => byId.get(id), activeElement: null };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: -160, y: 24 }, zoom: 1, zoomTarget: .65, surface: {}, agenda: {}, codex: {} };
  for (const [id, box] of [['rail', rect(0, 0, 1280, 24)], ['dock', rect(400, 680, 480, 40)], ['bag', rect(0, 200, 20, 300)], ['hud', rect(1150, 50, 130, 600)]]) {
    node({ rail: 'egd-desk-rail', dock: 'egd-dock', bag: 'egd-preset-bag', hud: 'egd-hud' }[id], box);
  }
  for (let i = 0; i < 26; i++) {
    const x = (i % 7) * 300, y = Math.floor(i / 7) * 200, w = 340, h = 220;
    const card = node('card' + i, rect(x, y, w, h));
    card.getBoundingClientRect = () => { read(); return rect(x * state.zoom + state.pan.x, y * state.zoom + state.pan.y, w * state.zoom, h * state.zoom); };
    Object.assign(card.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    if (i < 4) card._browserPresentation = { layout() {}, font: () => card.getBoundingClientRect().width / 30 };
    entries.set(card, { card, proxy: node(), label: node(), source: node(), bodyFontPx: 14, kind: i < 4 ? 'browser' : 'memo' });
  }
  const layer = node(); layer.querySelectorAll = () => [...entries.keys()];
  const noop = () => {}, viewport = node();
  const ctx = { state, window, document, entries, clusterButtons, layer, viewport, CanvasLayout, ViewportExtras, SurfaceState,
    coarsePointer: null, detailWidth: 240, detailHeight: 180, typeLabels: {}, titleFor: e => e.card.id, authorVisible: () => true,
    syncEntries: () => exact.push(tick), setBriefingIdentity: noop, isCardFullscreen: () => false,
    browserPresentationMayNeedMetrics: () => false, syncProjectionAccessibility: noop, syncReadingViewport: noop, watchReadingGeometry: noop,
    refreshDeskMinimap: noop, syncReturnButton: noop, syncCardFullscreenLayout: noop, scheduleViewportBoardSync: noop,
    agentOnsitePresenceOn: () => onsite, ambientChromeScheduleSync: noop, zoomValue: node(), edgeDotsHost: node(), el: () => node(),
    minimapEntityTitle: n => n.id, windowAttentionSets: () => ({}), SurfaceKeys: { windowPriorityRank: () => 2 },
    PAN_SMOOTHING: .24, ZOOM_SMOOTHING: .22, parsePxNumber: (s, f) => Number.isFinite(parseFloat(s)) ? parseFloat(s) : f,
    performance: { now: () => tick * 1000 / 120 } };
  const fn = name => section(src, '  function ' + name + '(', '\n  }', 0) + '\n  }';
  const semantic = src.indexOf('  function installSemanticZoom(');
  const pieces = [fn('safeViewportRect'), fn('persistentEntityGeometry'), section(src, '    const screenRect =', '    const authorVisible =', semantic),
    section(src, '    const render = () => {', '\n    syncEntries();', semantic), 'state.renderSemanticProjections = render;',
    section(src, '    function apply() {\n      ', '    const scheduleAnimate ='),
    section(src, '    let edgeDotsFrame =', '    state.refreshCanvasEdgeDots =')];
  if (opt) pieces.push(section(src, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END'),
    `cameraBatchPrepare = () => cameraBatchPlan(entries, clusterButtons, screenRect, place, false); bridgeCameraBatchField({ capabilities: { perfCameraBatch: ${on} } });`);
  const api = Function(...Object.keys(ctx), pieces.join('\n') + '\nreturn { render, animateToTargets, apply };')(...Object.values(ctx));
  api.render(); exact.length = 0; window.requestAnimationFrame(api.animateToTargets);
  while (frames.size && tick < 100) {
    tick++; dirty = false; reads = 0; flushes = 0; offsets = 0;
    for (const [id, callback] of [...frames]) if (frames.delete(id)) callback();
    if (immediate && tick === 4) { frames.clear(); state.pan = { ...state.panTarget }; state.zoom = state.zoomTarget; api.apply(); }
    samples.push([reads, flushes, offsets]); placements.push(layer.style.transform);
  }
  assert.ok(tick < 100);
  return { samples, placements, exact, levels: [...entries.values()].map(e => [e.level, e.proxy.hidden, e.proxy.style.width]),
    final: [state.pan.x, state.pan.y, state.zoom] };
}
test('moving frames read before paint; settle and immediate interruption reconcile exactly', t => {
  const off = run(current, false), on = run(current, true);
  assert.deepEqual(off, run(show(base, overlay), false));
  for (const result of [on, run(current, true, { onsite: true })]) {
    assert.deepEqual(result.final, off.final); assert.deepEqual(result.levels, off.levels);
    assert.deepEqual(result.placements, off.placements); assert.equal(result.exact.length, 1);
  }
  const interrupted = run(current, true, { immediate: true });
  assert.deepEqual(interrupted.final, off.final); assert.deepEqual(interrupted.levels, off.levels);
  assert.deepEqual(interrupted.exact, [4]);
  const movingFrames = on.exact[0] - 1;
  const sum = (result, n) => result.samples.slice(0, n).reduce(([r, f, o], [a, b, c]) => [r+a, f+b, o+c], [0, 0, 0]);
  const a = sum(off, movingFrames), b = sum(on, movingFrames);
  t.diagnostic(JSON.stringify({ movingFrames, off: a, on: b, allFrames: on.samples.length, offAll: sum(off), onAll: sum(on) }));
  assert.ok(b[0] < a[0] / 4); assert.ok(a[1] >= movingFrames); assert.equal(b[1], 0);
});

test('motion plan groups reads, clips hidden entries and preserves cluster ownership', () => {
  const state = { zoom: .5, pan: { x: 0, y: 0 } }, window = { innerWidth: 320, innerHeight: 200 };
  const trace = [], rects = new Map(), entries = new Map();
  const add = (id, x, level, hidden) => {
    const card = { id, isConnected: true };
    rects.set(card, { x, y: 0, width: 50, height: 30 });
    const proxy = { get hidden() { return hidden; }, set hidden(v) { trace.push('visibility'); hidden = v; } };
    entries.set(id, { level, card, proxy }); return proxy;
  };
  const arriving = add('visible', 10, 'outline', true), leaving = add('offscreen', 500, 'outline', false);
  const grouped = add('grouped', 20, 'marker', true), detail = add('detail', 30, 'detail', true);
  const button = { _egdMembers: ['grouped'] }, placed = [];
  const plan = Function('state', 'window', section(current, '  function cameraBatchPlan(', '  function cameraBatchTick(') + '\nreturn cameraBatchPlan;')(state, window);
  const paint = plan(entries, new Map([['cluster', button]]), c => { trace.push('read'); return rects.get(c); },
    (...args) => { trace.push('place'); placed.push(args); }, false);
  assert.deepEqual(trace, ['read', 'read', 'read']); paint();
  assert.deepEqual(placed.map(p => p[0]), [arriving, button]);
  assert.deepEqual([arriving.hidden, leaving.hidden, grouped.hidden, detail.hidden], [false, true, true, true]);
});

test('W5 requests during motion collapse into one post-motion sync', () => {
  const frames = []; let paints = 0;
  const src = section(current, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END')
    + section(current, '  function ambientChromeScheduleSync()', '  function ambientChromeEnsureCardClearance(');
  const runWheel = Function('window', 'ambientDeskChromeOn', 'ambientChromeSyncState', src + `
    let ambientChromeSyncFrame = 0;
    cameraBatchMoving = true;
    for (let i = 0; i < 36; i++) ambientChromeScheduleSync();
    return cameraBatchEnd;`);
  const end = runWheel({ requestAnimationFrame: fn => frames.push(fn) }, () => true, () => paints++);
  assert.equal(frames.length, 0); end(); end(); assert.equal(frames.length, 1); frames.shift()(); assert.equal(paints, 1);
});
