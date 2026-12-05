import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const base = '678dd79c', prior = '60b20b7f', candidate = '5e8e21bf';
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
const gitOnly = check => t => {
  try { check(t); } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
    t.skip('git is blocked by the test guard');
  }
};
test('fixed git show snapshots preserve every off-path byte', gitOnly(() => {
  for (const file of [overlay, 'helper/egdesk-real-engine-check.mjs', 'helper/codex-bridge-server.mjs']) {
    assert.equal(withoutOptIn(show(candidate, file)), show(base, file));
  }
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_CAMERA_BATCH'));
}));

// Run production animate, apply, semantic render, edge render and geometry functions.
// Fake CSS pixels and a dirty-layout bit model an engine flush, not Gecko timing.
// The browser adapter returns fixture text metrics. Other optional flags are off.
function run(src, on, { onsite = false, immediate = false, reverse = null, longPan = false, hook = false, hz = 120 } = {}) {
  const opt = src.includes('function cameraBatchTick(');
  const frames = new Map(), entries = new Map(), clusterButtons = new Map(), byId = new Map();
  const samples = [], placements = [], exact = [], dots = [], hooks = [], edgeSamples = new Set(); let tick = 0, seq = 0, dirty = false, reads = 0, flushes = 0, offsets = 0;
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
    n.children = [];
    n.removeAttribute = k => { if (attrs.delete(k)) write(); };
    n.contains = child => n === child || n.children.some(c => c.contains(child));
    n.querySelectorAll = () => n.children.flatMap(c => [...(c.control ? [c] : []), ...c.querySelectorAll()]);
    n.appendChild = child => { n.children.push(child); child.parentNode = n; write(); return child; };
    n.remove = () => { if (n.parentNode) n.parentNode.children = n.parentNode.children.filter(c => c !== n); write(); };
    n.getAttribute = k => attrs.get(k) ?? null;
    n.replaceChildren = (...children) => { n.children.length = 0; children.forEach(n.appendChild); };
    n.focus = () => { document.activeElement = n; };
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
  if (reverse) { state.zoom = reverse[0]; state.zoomTarget = reverse[1]; state.panTarget = { ...state.pan }; }
  if (longPan) { state.zoomTarget = state.zoom; state.panTarget.x = -10; }
  for (let i = 0; i < (reverse || longPan ? 1 : 26); i++) {
    const x = longPan ? 1350 : (i % 7) * 300, y = Math.floor(i / 7) * 200, w = 340, h = 220;
    const card = node('card' + i, rect(x, y, w, h));
    card.getBoundingClientRect = () => { read(); return rect(x * state.zoom + state.pan.x, y * state.zoom + state.pan.y, w * state.zoom, h * state.zoom); };
    Object.assign(card.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    if (!reverse && i < 4) card._browserPresentation = { layout() {}, font: () => card.getBoundingClientRect().width / 30 };
    const body = card.appendChild(node()), control = body.appendChild(node()), proxy = card.appendChild(node());
    control.control = true;
    entries.set(card, { card, body, control, proxy, label: node(), source: node(), bodyFontPx: 14, kind: !reverse && i < 4 ? 'browser' : 'memo' });
  }
  const layer = node('egd-canvas-layer'); layer.querySelectorAll = selector => {
    if (!selector.includes('egd-canvas-card')) return [];
    edgeSamples.add(tick); return [...entries.keys()];
  };
  const noop = () => {}, viewport = node(), edgeDotsHost = node();
  const ctx = { state, window, document, entries, clusterButtons, layer, viewport, CanvasLayout, ViewportExtras, SurfaceState,
    coarsePointer: null, detailWidth: 240, detailHeight: 180, typeLabels: {}, titleFor: e => e.card.id, authorVisible: () => true,
    syncEntries: () => exact.push(tick), setBriefingIdentity: noop, isCardFullscreen: () => false,
    browserPresentationMayNeedMetrics: () => false, MutationObserver: class { observe() {} disconnect() {} }, syncReadingViewport: noop, watchReadingGeometry: noop,
    refreshDeskMinimap: noop, syncReturnButton: noop, syncCardFullscreenLayout: noop, scheduleViewportBoardSync: noop,
    AgentOn, AGENT_ONSITE_DIR_GLYPHS: {}, agentOnsiteFaceNode: () => node(),
    agentOnsiteController: () => ({ edgeInfo: id => longPan && id === 'card0' ? { state: 'working', name: 'Agent', colorSlot: 1, face: { text: 'A' } } : null }),
    agentOnsitePresenceOn: () => onsite, ambientChromeScheduleSync: noop, zoomValue: node(), edgeDotsHost, el: () => node(),
    recordPre: () => { write(); hooks.push(['pre',tick]); }, recordPost: () => hooks.push(['post',tick]),
    minimapEntityTitle: n => n.id, windowAttentionSets: () => ({}), SurfaceKeys: { windowPriorityRank: () => 2 },
    PAN_SMOOTHING: .24, ZOOM_SMOOTHING: .22, parsePxNumber: (s, f) => Number.isFinite(parseFloat(s)) ? parseFloat(s) : f,
    performance: { now: () => tick * 1000 / hz } };
  const fn = name => section(src, '  function ' + name + '(', '\n  }', 0) + '\n  }';
  const semantic = src.indexOf('  function installSemanticZoom(');
  const pieces = [fn('safeViewportRect'), fn('persistentEntityGeometry'), section(src, '    const screenRect =', '    const authorVisible =', semantic),
    section(src, '    const tabStopSelector =', '    const add = card =>', semantic),
    section(src, '    const render = () => {', '\n    syncEntries();', semantic), 'state.renderSemanticProjections = render;',
    section(src, '    function apply() {\n      ', '    const scheduleAnimate =').replace('      apply();\n', hook ? '      recordPre(); apply(); recordPost();\n' : '      apply();\n'),
    section(src, '    let edgeDotsFrame =', '    state.refreshCanvasEdgeDots =')];
  pieces.push('let agentOnsiteLastRawDots = null;', section(src, '  function agentOnsiteDecorateEdgeDot(', '  function agentOnsiteOnEdgeDotClick('));
  if (opt) pieces.push(section(src, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END'),
    `cameraBatchPrepare = () => cameraBatchPlan(entries, clusterButtons, screenRect, place, false, detailWidth, detailHeight); bridgeCameraBatchField({ capabilities: { perfCameraBatch: ${on} } });`);
  const api = Function(...Object.keys(ctx), pieces.join('\n') + '\nreturn { render, renderEdgeDots, animateToTargets, apply };')(...Object.values(ctx));
  api.render();
  if (longPan) { api.renderEdgeDots(); assert.equal(edgeDotsHost.children[0]?.dataset.side, 'right'); }
  exact.length = 0; window.requestAnimationFrame(api.animateToTargets);
  while (frames.size && tick < 220) {
    tick++; dirty = false; reads = 0; flushes = 0; offsets = 0;
    if (reverse && tick === 16) state.zoomTarget = .32;
    if (longPan && tick <= 120) state.panTarget.x = -tick * 20;
    for (const [id, callback] of [...frames]) if (frames.delete(id)) callback();
    if (immediate && tick === 4) { frames.clear(); state.pan = { ...state.panTarget }; state.zoom = state.zoomTarget; api.apply(); }
    dots.push(edgeDotsHost.children.map(n => [n.dataset.targetId, n.dataset.side, n.style.left, n.style.top, n.dataset.agentOnsite]));
    samples.push([reads, flushes, offsets]); placements.push(layer.style.transform);
  }
  assert.ok(tick < 220);
  return { samples, placements, exact, dots, hooks, edgeSamples: [...edgeSamples], access: [...entries.values()].map(e => [e.level, e.body.hasAttribute('inert'), e.body.getAttribute('aria-hidden'), e.control.getAttribute('tabindex')]), levels: [...entries.values()].map(e => [e.level, e.proxy.hidden, e.proxy.style.width]),
    final: [state.pan.x, state.pan.y, state.zoom] };
}
test('moving frames read before paint; settle and immediate interruption reconcile exactly', t => {
  const off = run(current, false), on = run(current, true);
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

test('reversing at frame 16 matches main LOD, inert, aria-hidden and tabindex', () => {
  for (const [reverse, expected] of [[[.10, .90], ['detail', false, null, null]], [[1, .10], ['outline', true, 'true', '-1']]]) {
    const reference = run(current, false, { reverse });
    assert.deepEqual(reference.access, [expected]);
    const result = run(current, true, { reverse, hook: true });
    assert.deepEqual(result.access, reference.access);
    // A hidden proxy need not keep the intermediate painted width.
    assert.equal(result.levels[0][1], reference.levels[0][1]);
    if (!result.levels[0][1]) assert.equal(result.levels[0][2], reference.levels[0][2]);
    const n = result.exact[0];
    assert.equal(result.samples.slice(0,n-1).reduce((sum, sample) => sum + sample[1], 0), 0);
    assert.deepEqual(result.hooks, Array.from({ length: n }, (_, i) => [['pre', i+1], ['post', i+1]]).flat());
  }
});

test('a marker entering the viewport is visible on the frame its cluster splits', () => {
  const state = { zoom: .03, pan: { x: 20, y: 0 } }, window = { innerWidth: 320, innerHeight: 200 };
  const entries = new Map(), clusterButtons = new Map(), placed = new Map();
  for (const [id, worldX] of [['a', 0], ['b', 1100]]) {
    entries.set(id, { card: { id, isConnected: true, worldX }, level: 'marker', proxy: { hidden: true }, bodyFontPx: 14 });
  }
  const button = { _egdMembers: ['a','b'], hidden: false }; clusterButtons.set('a|b', button);
  const src = section(current, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const [plan, end] = Function('state','window','SurfaceState', src + '\nreturn [cameraBatchPlan, cameraBatchEnd];')(state, window, SurfaceState);
  const rect = card => ({ x: card.worldX * state.zoom + state.pan.x, y: 10, width: 50 * state.zoom, height: 30 * state.zoom });
  const prepare = () => plan(entries, clusterButtons, rect, (node, ...args) => placed.set(node, args), false, 240, 180);
  prepare()(); assert.equal(button.hidden, false); assert.ok(placed.has(button));
  state.zoom = .5; state.pan.x = -480; const paint = prepare();
  assert.equal(entries.get('b').proxy.hidden, true); paint();
  assert.equal(button.hidden, true); assert.equal(entries.get('a').proxy.hidden, true); assert.equal(entries.get('b').proxy.hidden, false);
  assert.ok(placed.get(entries.get('b').proxy)[0] > 0); end(); assert.equal(button.hidden, false);
});

test('W4 dots change sides during 120 moving frames within 100 ms', t => {
  for (const hz of [60, 120]) {
    const opts = { onsite: true, longPan: true, hz };
    const baseline = run(current, false, opts), moving = run(current, true, opts);
    const side = sample => sample[0]?.[1] ?? null;
    const sides = baseline.dots.slice(0,120).map(side), actual = moving.dots.slice(0,120).map(side);
    const delays = [];
    for (let i = 1; i < sides.length; i++) {
      if (sides[i] === sides[i-1]) continue;
      const lag = actual.slice(i).findIndex(s => s === sides[i]);
      assert.ok(lag >= 0 && lag * 1000 / hz <= 100, 'side follows while moving'); delays.push(lag);
    }
    assert.ok(sides.includes('right') && sides.includes('left') && delays.length >= 2);
    const samples = [0, ...moving.edgeSamples.filter(i => i <= 120), 120];
    const maxMs = Math.max(...samples.slice(1).map((v,i) => (v - samples[i]) * 1000 / hz));
    assert.ok(maxMs <= 100); assert.equal(moving.dots[119][0][4], 'working');
    assert.deepEqual(moving.dots.at(-1), baseline.dots.at(-1));
    assert.equal(moving.samples.slice(0,120).reduce((n,s) => n + s[1], 0), 0);
    t.diagnostic(JSON.stringify({ hz, maxMs, maxSideLagMs: Math.max(...delays) * 1000 / hz }));
  }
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

test('pinned main matches live access and W4 dots; previous revision reproduces both defects', gitOnly(t => {
  const baseline = show(base, overlay), previous = show(prior, overlay);
  assert.deepEqual(run(current, false), run(baseline, false));
  for (const reverse of [[.10,.90], [1,.10]]) {
    const expected = run(baseline, false, { reverse }).access;
    assert.deepEqual(run(current, true, { reverse }).access, expected);
    assert.notDeepEqual(run(previous, true, { reverse }).access, expected);
  }
  const opts = { onsite: true, longPan: true };
  assert.deepEqual(run(current, false, opts).dots, run(baseline, false, opts).dots);
  assert.equal(run(previous, true, opts).dots[119][0][1], 'right');
  const old = run(previous, true), n = old.exact[0]-1;
  const counts = old.samples.slice(0,n).reduce(([r,f], [a,b]) => [r+a,f+b], [0,0]);
  t.diagnostic(JSON.stringify({ previousMovingFrames: n, reads: counts[0], flushes: counts[1] }));
}));
