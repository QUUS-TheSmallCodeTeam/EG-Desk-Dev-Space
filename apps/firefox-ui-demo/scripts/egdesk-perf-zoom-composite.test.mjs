// Performance fix w-perf-e: per-frame cost of a camera glide, behind the default-on flag
// EGDESK_PERF_ZOOM_COMPOSITE (capability perfZoomComposite).
//
// Compare all five CSS variable writes during camera movement and the exact settled values.
// This test runs the real apply() / animateToTargets() text and the real V9 block of
// eg-desk-surface.uc.js against spy objects (fake rAF + fake 120 Hz clock), and compares with the base
// commit taken out of git (`git show <40-char sha>`; never HEAD or a branch name).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const APP_PREFIX = 'apps/firefox-ui-demo/';
const BASE_COMMIT = 'a09d6ce6d31232cb1fc37b42a199af57378b5b95';
// Pinned by the second commit of this work (the first commit is the implementation).
const CANDIDATE_COMMIT = '3f1cb6471a8ba1f65588280f70690d4e720b9d61';
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const CHECK_REL = 'helper/egdesk-real-engine-check.mjs';
const TAG = 'EGDESK_PERF_ZOOM_COMPOSITE';
const FRAME_MS = 1000 / 120;


const readCurrent = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function gitShowApp(commit, rel) {
  assert.match(commit, /^[0-9a-f]{40}$/);
  return git(['show', `${commit}:${APP_PREFIX}${rel}`]);
}
const currentSurface = readCurrent(SURFACE_REL);
let cachedBaseSurface;
function readBaseSurface() {
  return cachedBaseSurface ??= gitShowApp(BASE_COMMIT, SURFACE_REL);
}

// Only wrap reads of git fixtures. Assertion and renderer errors must still fail.
function gitFixture(t, read) {
  try { return read(); } catch (err) {
    if (err?.code !== 'EGUARD') throw err;
    t.skip('git blocked by test guard (EGUARD)');
    return null;
  }
}

// ---------- the harness: real code text, spy objects ----------
function v9Block(src) {
  return src.match(/ {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END/)?.[0] || '';
}
function cameraText(src) {
  const start = src.indexOf('    function apply() {', src.indexOf('  function installCanvasPanZoom('));
  const end = src.indexOf('    const scheduleAnimate = () => {', start);
  assert.ok(start > 0 && end > start, 'apply() .. animateToTargets text found');
  return src.slice(start, end);
}
function smoothing(src, name) {
  const m = new RegExp(`const ${name} = ([0-9.]+);`).exec(src);
  assert.ok(m, `${name} found`);
  return Number(m[1]);
}

function makeHarness(src, { look = true } = {}) {
  const log = [];
  const clock = { now: 0 };
  const queue = [];
  let nextId = 1;
  let frameNo = 0;
  const cancelled = new Set();
  const counters = { docAccess: 0, rootWrites: 0, rAF: 0 };
  const classes = new Set();
  const viewport = {
    style: { setProperty: (name, value) => log.push({ f: frameNo, kind: 'var', name, value: String(value) }) },
    classList: {
      add: c => { classes.add(c); log.push({ f: frameNo, kind: 'class+', name: c }); },
      remove: c => { classes.delete(c); log.push({ f: frameNo, kind: 'class-', name: c }); },
      contains: c => classes.has(c),
    },
  };
  const layer = {
    dataset: {},
    style: {
      set transform(v) { log.push({ f: frameNo, kind: 'layer-transform', value: String(v) }); },
      setProperty: (name, value) => log.push({ f: frameNo, kind: 'layer-var', name, value: String(value) }),
    },
  };
  const rootClasses = new Set();
  const root = {
    classList: {
      add: c => { counters.rootWrites += 1; rootClasses.add(c); },
      remove: c => { counters.rootWrites += 1; rootClasses.delete(c); },
      contains: c => rootClasses.has(c),
    },
  };
  const visibility = new EventTarget();
  const docState = { documentElement: root, hidden: false, addEventListener: visibility.addEventListener.bind(visibility), removeEventListener: visibility.removeEventListener.bind(visibility) };
  const document = new Proxy(docState, { get(target, prop) { counters.docAccess += 1; return target[prop]; } });
  const win = {
    requestAnimationFrame: fn => { counters.rAF += 1; const id = nextId++; queue.push({ id, fn }); return id; },
    cancelAnimationFrame: id => { cancelled.add(id); },
    addEventListener() {},
    removeEventListener() {},
  };
  const perf = { now: () => clock.now };
  const lookRef = { on: look };
  const designVirtualWatch = { isOn: () => lookRef.on };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1, renderSemanticProjections: () => {}, codex: {} };
  const noop = () => {};
  const text = `${v9Block(src)}\n${cameraText(src)}\nreturn { apply, animateToTargets,\n  bridge: typeof bridgePerfZoomCompositeField === 'function' ? bridgePerfZoomCompositeField : null,\n  sync: typeof syncPerfZoomCompositeActive === 'function' ? syncPerfZoomCompositeActive : null,\n  step: typeof perfZoomCompositeZoomStep === 'function' ? perfZoomCompositeZoomStep : null,\n  value: typeof perfZoomCompositeZoomValue === 'function' ? perfZoomCompositeZoomValue : null };`;
  const factory = new Function('state', 'designVirtualWatch', 'window', 'document', 'performance', 'viewport', 'layer', 'zoomValue',
    'SurfaceState', 'syncReturnButton', 'scheduleEdgeDots', 'syncCardFullscreenLayout', 'refreshDeskMinimap', 'scheduleViewportBoardSync',
    'PAN_SMOOTHING', 'ZOOM_SMOOTHING', text);
  const api = factory(state, designVirtualWatch, win, document, perf, viewport, layer, { textContent: '100%' },
    SurfaceState, noop, noop, noop, noop, noop, smoothing(src, 'PAN_SMOOTHING'), smoothing(src, 'ZOOM_SMOOTHING'));
  const runOneFrame = () => {
    clock.now += FRAME_MS;
    frameNo += 1;
    const batch = queue.splice(0, queue.length);
    for (const item of batch) if (!cancelled.has(item.id)) item.fn();
  };
  return {
    api, state, log, clock, counters, classes, rootClasses, lookRef, win, viewport,
    setHidden(hidden) { docState.hidden = hidden; visibility.dispatchEvent(new Event('visibilitychange')); },
    get frameNo() { return frameNo; },
    pending: () => queue.filter(item => !cancelled.has(item.id)).length,
    runOneFrame,
    // Start a glide as the wheel handler does: a frame is requested and animateToTargets runs on it.
    glide({ pan = { x: 0, y: 0 }, zoom = 1, panTarget, zoomTarget, maxFrames = 400 }) {
      state.pan = { ...pan }; state.zoom = zoom;
      state.panTarget = { ...(panTarget || pan) }; state.zoomTarget = zoomTarget ?? zoom;
      win.requestAnimationFrame(api.animateToTargets);
      let frames = 0;
      while (this.pending() > 0 && frames < maxFrames) { runOneFrame(); frames += 1; }
      // a few idle frames: a one-frame-late release must not be missed
      for (let i = 0; i < 3; i += 1) runOneFrame();
      return frames;
    },
  };
}

const varWrites = log => log.filter(e => e.kind === 'var');
const framesWithVarWrites = log => new Set(varWrites(log).map(e => e.f)).size;
const lastVar = (log, name) => [...varWrites(log)].reverse().find(e => e.name === name)?.value;
const CAMERA_VARS = ['--egd-camera-pan-x', '--egd-camera-pan-y', '--egd-camera-zoom', '--egd-wood-opacity'];

const SCENARIOS = [
  { name: 'zoom out 100% -> 20% (anchored pan)', from: { pan: { x: 0, y: 0 }, zoom: 1 }, to: { panTarget: { x: 480, y: 270 }, zoomTarget: 0.2 } },
  { name: 'zoom in 20% -> 100% (anchored pan)', from: { pan: { x: 480, y: 270 }, zoom: 0.2 }, to: { panTarget: { x: 0, y: 0 }, zoomTarget: 1 } },
  { name: 'zoom out 100% -> 35%', from: { pan: { x: 0, y: 0 }, zoom: 1 }, to: { panTarget: { x: 300, y: 160 }, zoomTarget: 0.35 } },
  { name: 'pan only 0 -> 640 px at 100%', from: { pan: { x: 0, y: 0 }, zoom: 1 }, to: { panTarget: { x: -640, y: -200 }, zoomTarget: 1 } },
];
const runScenario = (src, sc, { cap, look = true }) => {
  const h = makeHarness(src, { look });
  if (cap !== undefined && h.api.bridge) h.api.bridge({ capabilities: cap ? { perfZoomComposite: true } : {} });
  h.log.length = 0;
  h.glide({ ...sc.from, ...sc.to });
  return h;
};

// ---------- 1. off path = base ----------
const LOW_ZOOM_SCENARIOS = [0.01, 0.06123].map(target => ({
  name: 'wood fade to ' + target, from: { pan: { x: 0, y: 0 }, zoom: 0.12 },
  to: { panTarget: { x: -33.25, y: 18.375 }, zoomTarget: target },
}));

test('off: the glide writes exactly what the base commit writes, with no DOM access and no class', t => {
  const baseSurface = gitFixture(t, readBaseSurface);
  if (baseSurface === null) return;
  for (const sc of [...SCENARIOS, ...LOW_ZOOM_SCENARIOS]) {
    const base = runScenario(baseSurface, sc, { cap: undefined });
    for (const variant of [{ cap: undefined }, { cap: false }, { cap: true, look: false }]) {
      const cur = runScenario(currentSurface, sc, variant);
      assert.deepEqual(cur.log, base.log, `${sc.name} (${JSON.stringify(variant)}): the write log is the base write log`);
      assert.equal(cur.counters.docAccess, 0, `${sc.name}: the off path never touches document`);
      assert.equal(cur.counters.rootWrites, 0, `${sc.name}: no root write`);
      assert.equal(cur.log.filter(e => e.kind.startsWith('class')).length, 0, `${sc.name}: no class toggle`);
    }
  }
});

test('off: capability absent or false adds no state key, builds no observer and reads no DOM, also across look toggles', () => {
  const h = makeHarness(currentSurface);
  assert.deepEqual(h.api.bridge({ capabilities: {} }), {});
  assert.deepEqual(h.api.bridge({ capabilities: { perfZoomComposite: false } }), {});
  assert.deepEqual(h.api.bridge({}), {});
  assert.deepEqual(h.api.bridge(undefined), {});
  h.lookRef.on = false; h.api.sync(); h.lookRef.on = true; h.api.sync();
  assert.equal(h.counters.docAccess, 0);
  assert.equal(h.counters.rootWrites, 0);
  assert.equal(h.state.perfZoomComposite, undefined);
});

// ---------- 2. on path ----------
test('on: measure all five CSS variables, keep exact transforms and settled values', t => {
  const table = [];
  for (const sc of SCENARIOS) {
    const base = runScenario(currentSurface, sc, { cap: false });
    const on = runScenario(currentSurface, sc, { cap: true });
    const baseFrames = framesWithVarWrites(base.log);
    const onFrames = framesWithVarWrites(on.log);
    assert.equal(varWrites(base.log).length, baseFrames * 4, 'base writes 4 variables on every glide frame');
    assert.ok(onFrames < baseFrames, `${sc.name}: fewer frames write variables (${onFrames} < ${baseFrames})`);
    assert.ok(varWrites(on.log).length < varWrites(base.log).length, `${sc.name}: fewer variable writes`);
    for (const name of CAMERA_VARS) assert.equal(lastVar(on.log, name), lastVar(base.log, name), `${sc.name}: exact final ${name}`);
    // the transform (the composited part of the camera) is never throttled
    assert.deepEqual(on.log.filter(e => e.kind === 'layer-transform'), base.log.filter(e => e.kind === 'layer-transform'), `${sc.name}: layer transform on every frame, same values`);
    const layerVars = h => h.log.filter(e => e.kind === 'layer-var');
    assert.equal(layerVars(on).at(-1).value, layerVars(base).at(-1).value, 'settled board label scale matches');
    // class: added before the first variable write, removed strictly after the last frame that wrote variables
    const adds = on.log.filter(e => e.kind === 'class+'), removes = on.log.filter(e => e.kind === 'class-');
    assert.equal(adds.length, 1); assert.equal(removes.length, 1);
    assert.equal(adds[0].name, 'egd-camera-moving');
    assert.ok(on.log.indexOf(adds[0]) < on.log.indexOf(varWrites(on.log)[0]), 'class is on before the first variable write');
    const lastVarFrame = Math.max(...varWrites(on.log).map(e => e.f));
    assert.ok(removes[0].f > lastVarFrame, `${sc.name}: class released after the settled frame (${removes[0].f} > ${lastVarFrame})`);
    assert.equal(on.classes.size, 0, 'class gone at the end');
    assert.ok(on.rootClasses.has('egd-perf-zoom-composite'), 'root class set while on');
    // the first and the last frame write
    assert.equal(varWrites(on.log)[0].f, varWrites(base.log)[0].f, 'first glide frame writes');
    assert.equal(lastVarFrame, Math.max(...varWrites(base.log).map(e => e.f)), 'settled frame writes');
    const allWrites = h => h.log.filter(e => e.kind === 'var' || e.kind === 'layer-var');
    const previous = new Map();
    for (const e of allWrites(on).filter(e => e.f < lastVarFrame)) {
      assert.notEqual(previous.get(e.name), e.value, 'a variable is not rewritten within its bucket');
      previous.set(e.name, e.value);
    }
    assert.equal(allWrites(base).length, 5 * baseFrames);
    table.push({ scenario: sc.name, frames: baseFrames, offWrites: allWrites(base).length, onWrites: allWrites(on).length });
  }
  t.diagnostic(`bench: ${JSON.stringify(table)}`);
});

test('on: the zoom variable only ever holds a step of the log scale while gliding, within 2% of the real zoom', () => {
  const sc = SCENARIOS[0];
  const on = runScenario(currentSurface, sc, { cap: true });
  const h = makeHarness(currentSurface);
  const writes = varWrites(on.log).filter(e => e.name === '--egd-camera-zoom');
  const values = writes.map(e => Number(e.value));
  assert.ok(values.length >= 2);
  for (const v of values.slice(0, -1)) {
    const step = Math.round(Math.log(v) / Math.log(1.04));
    assert.ok(Math.abs(v - Math.pow(1.04, step)) < 1e-9, `${v} is on the log scale`);
  }
  assert.equal(values.at(-1), 0.2, 'the settled value is exact');
  assert.equal(h.api.value(1, h.api.step(1)), 1, 'zoom 100% maps to 1');
  assert.equal(h.api.step(1), 0);
  for (const z of [0.01, 0.01213738, 0.03, 0.2, 0.35, 0.5, 0.8, 1.7, 3, 4]) assert.ok(Math.abs(h.api.value(z, h.api.step(z)) / z - 1) < 0.02, `step value of ${z} stays within 2%`);
  assert.equal(h.api.step(0), 0); assert.equal(h.api.step(NaN), 0);
  assert.equal(h.api.value(0, 0), 0);
});

test('at low zoom the wood fade is stepped in motion but settles at the unrounded opacity and position', () => {
  for (const scenario of LOW_ZOOM_SCENARIOS) {
    const target = scenario.to.zoomTarget;
    const base = runScenario(currentSurface, scenario, { cap: false });
    const on = runScenario(currentSurface, scenario, { cap: true });
    const fades = varWrites(on.log).filter(e => e.name === '--egd-wood-opacity');
    assert.ok(fades.length > 2);
    for (const e of fades.slice(0, -1)) assert.equal(Number(Number(e.value).toFixed(2)), Number(e.value));
    assert.equal(Number(fades.at(-1).value), Math.max(0, (target * 100 - 2) / 10));
    for (const name of CAMERA_VARS) assert.equal(lastVar(on.log, name), lastVar(base.log, name));
    assert.equal(on.log.filter(e => e.kind === 'layer-var').at(-1).value, String(1 / target));
  }
});

test('on: an immediate camera move during a glide (loop cancelled, apply() called) writes exact values and releases the class', () => {
  const h = makeHarness(currentSurface);
  h.api.bridge({ capabilities: { perfZoomComposite: true } });
  h.log.length = 0;
  h.state.pan = { x: 0, y: 0 }; h.state.zoom = 1; h.state.panTarget = { x: 300, y: 100 }; h.state.zoomTarget = 0.3;
  h.win.requestAnimationFrame(h.api.animateToTargets);
  h.runOneFrame(); h.runOneFrame();
  assert.ok(h.classes.has('egd-camera-moving'), 'moving class on during the glide');
  // the caller cancels the loop and jumps the camera, then calls apply()
  h.state.pan = { x: 300, y: 100 }; h.state.zoom = 0.3;
  const before = h.log.length;
  h.api.apply();
  const after = h.log.slice(before);
  assert.deepEqual(after.filter(e => e.kind === 'var').map(e => `${e.name}=${e.value}`),
    ['--egd-camera-pan-x=300px', '--egd-camera-pan-y=100px', '--egd-camera-zoom=0.3', '--egd-wood-opacity=1'], 'exact values, 4 writes');
  h.runOneFrame(); h.runOneFrame();
  assert.equal(h.classes.size, 0, 'class released');
});

test('on: turning the capability off or the look off mid-glide restores the plain path at once', () => {
  for (const how of ['capability', 'look', 'hidden']) {
    const h = makeHarness(currentSurface);
    h.api.bridge({ capabilities: { perfZoomComposite: true } });
    h.state.pan = { x: 0, y: 0 }; h.state.zoom = 1; h.state.panTarget = { x: 300, y: 100 }; h.state.zoomTarget = 0.3;
    h.win.requestAnimationFrame(h.api.animateToTargets);
    h.runOneFrame(); h.runOneFrame();
    assert.ok(h.classes.has('egd-camera-moving') && h.rootClasses.has('egd-perf-zoom-composite'));
    assert.notEqual(Number(lastVar(h.log, '--egd-camera-zoom')), h.state.zoom);
    if (how === 'capability') h.api.bridge({ capabilities: {} });
    else if (how === 'hidden') h.setHidden(true);
    else { h.lookRef.on = false; h.api.sync(); }
    const exact = [h.state.pan.x + 'px', h.state.pan.y + 'px', String(h.state.zoom), '1'];
    assert.deepEqual(CAMERA_VARS.map(name => lastVar(h.log, name)), exact, 'no subsequent frame needed');
    assert.equal(h.log.filter(e => e.kind === 'layer-var').at(-1).value, String(SurfaceState.boardRegionLabelScale(h.state.zoom).scale));
    assert.equal(h.classes.size, 0, `${how}: moving class dropped`);
    assert.equal(h.rootClasses.size, how === 'hidden' ? 1 : 0);
    h.log.length = 0;
    for (let i = 0; i < 60 && h.pending() > 0; i += 1) h.runOneFrame();
    const perFrame = new Map();
    for (const e of varWrites(h.log)) perFrame.set(e.f, (perFrame.get(e.f) || 0) + 1);
    assert.ok([...perFrame.values()].every(n => n === 4), `${how}: every frame writes all 4 variables again`);
    assert.equal(lastVar(h.log, '--egd-camera-zoom'), '0.3');
  }
  // and back on again
  const h = makeHarness(currentSurface);
  h.api.bridge({ capabilities: { perfZoomComposite: true } });
  h.api.bridge({ capabilities: {} });
  h.api.bridge({ capabilities: { perfZoomComposite: true } });
  assert.ok(h.rootClasses.has('egd-perf-zoom-composite'));

});

test('on: a new glide that starts before the release frame keeps the class on at every frame boundary (no flicker between two glides)', () => {
  const h = makeHarness(currentSurface);
  h.api.bridge({ capabilities: { perfZoomComposite: true } });
  h.log.length = 0;
  h.state.pan = { x: 0, y: 0 }; h.state.zoom = 1; h.state.panTarget = { x: 0, y: 0 }; h.state.zoomTarget = 0.5;
  h.win.requestAnimationFrame(h.api.animateToTargets);
  const boundary = [];
  const step = () => { h.runOneFrame(); boundary.push(h.classes.has('egd-camera-moving')); };
  let guard = 0;
  step();
  while (h.state.zoom !== h.state.zoomTarget && guard++ < 400) step();
  assert.ok(h.pending() >= 1, 'the release frame is still queued when the glide has settled');
  // the next glide starts right now, in the same frame the release is queued for
  h.state.zoomTarget = 0.25;
  h.win.requestAnimationFrame(h.api.animateToTargets);
  const startOfSecond = boundary.length;
  while (h.state.zoom !== h.state.zoomTarget && guard++ < 800) step();
  assert.ok(boundary.length > startOfSecond + 3, 'the second glide ran');
  assert.ok(boundary.every(Boolean), 'the class is on at the end of every frame from the first glide frame to the settled frame of the second');
  step(); step(); step();
  assert.equal(boundary.at(-1), false, 'released after the second glide');
  assert.equal(lastVar(h.log, '--egd-camera-zoom'), '0.25');
});

// ---------- 3. static guards ----------
test('static guards: BRIDGE_COMPOSITION, capability line, V9 scope, pinned first line, no copy, hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(TAG));
  const bridgeSrc = readCurrent(BRIDGE_REL);
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_PERF_ZOOM_COMPOSITE\) \? \{ perfZoomComposite: true \} : \{\}\),/);
  assert.deepEqual(scopeProblems(currentSurface).problems, []);
  const onCodex = currentSurface.indexOf('const onCodexChange = () => {');
  assert.ok(onCodex > 0);
  assert.equal(currentSurface.slice(onCodex).split('\n')[1].trim(), 'refreshDecisionOnTurnEnd();');
  const block = v9Block(currentSurface);
  assert.ok(block.length > 500);
  assert.match(block, /designVirtualWatch\?\.isOn\?\.\(\)\s*===\s*true/);
  assert.doesNotMatch(block, /egd-design-virtual/);
  assert.doesNotMatch(block.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'), /[가-힣]/, 'no user text in the block');
  assert.doesNotMatch(block, /\u2014|\/Users\//);
  assert.match(currentSurface, /if \(typeof perfZoomCompositeFrame === 'function'\) perfZoomCompositeFrame\(viewport, settled\); \/\/ EGDESK_PERF_ZOOM_COMPOSITE/);
  assert.match(currentSurface, /typeof bridgePerfZoomCompositeField === 'function' \? bridgePerfZoomCompositeField\(bridgeState\) : \{\}\), \/\/ EGDESK_PERF_ZOOM_COMPOSITE/);
  // every tagged hook line outside the block is a typeof-guarded one-liner (or a closing brace around unchanged writes)
  const outside = currentSurface.replace(/\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-BEGIN[\s\S]*?\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END/, '');
  const tagged = outside.split('\n').filter(l => l.includes(TAG));
  assert.equal(tagged.length, 8, `eight hook lines outside the block (found ${tagged.length})`);
  for (const line of tagged) assert.match(line, /typeof (perfZoomComposite\w+|bridgePerfZoomCompositeField|syncPerfZoomCompositeActive) === 'function'|^ {6}\} \/\/ EGDESK_PERF_ZOOM_COMPOSITE$/, line.trim());
});

test('static guards: the CSS block sits before the look, is gated by the root class, has its reduced-motion pair and uses no colour', () => {
  const css = readCurrent(CSS_REL);
  const begin = css.indexOf(`/* EGD-FLAG-BEGIN ${TAG} */`);
  const end = css.indexOf(`/* EGD-FLAG-END ${TAG} */`);
  assert.ok(begin > 0 && end > begin);
  assert.ok(end < css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), 'the block is before the look marker');
  const block = css.slice(begin, end);
  const code = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const splitTop = text => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(' || ch === '[') depth += 1; if (ch === ')' || ch === ']') depth -= 1; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; };
  const selectors = [...code.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(m => splitTop(m[1]));
  assert.ok(selectors.length >= 4);
  for (const sel of selectors) assert.match(sel, /^:root\.egd-perf-zoom-composite/, `gated: ${sel}`);
  assert.ok(selectors.every(sel => sel.includes('.egd-camera-moving')), 'no resting style changes');
  assert.ok(selectors.some(sel => sel.includes('[data-egd-motion="reduce"]')), 'reduced-motion pair');
  assert.deepEqual([...code.matchAll(/transition:\s*([^;]+);/g)].map(m => m[1]), ['transform 0.14s ease', 'transform var(--egd-physics-dur-settle) var(--egd-physics-ease)', 'none', 'none']);
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|color-mix\(/, 'no colour literals');
  assert.doesNotMatch(code, /contain:\s*[^;]*\b(layout|paint|strict|content)\b/, 'contain layout/paint would move fixed menus / clip badges');
  assert.doesNotMatch(code, /contain:/);
  assert.doesNotMatch(block, /\u2014|\/Users\//);
});

// ---------- 4. off-path identity (git show, pinned candidate) ----------
const stripJs = src => src
  .replace(/\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-BEGIN[\s\S]*?\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END/, '')
  .split('\n').filter(line => !line.includes(TAG)).join('\n');
const stripLines = src => src.split('\n').filter(line => !line.includes(TAG)).join('\n');
const stripCss = src => src.replace(new RegExp(`\\n/\\* EGD-FLAG-BEGIN ${TAG} \\*/[\\s\\S]*?/\\* EGD-FLAG-END ${TAG} \\*/\\n`, 'g'), '');

test('off path is byte-identical to the base commit once the flag blocks are taken out (git show, pinned commits)', t => {
  const pairs = [[SURFACE_REL, stripJs], [CSS_REL, stripCss], [BRIDGE_REL, stripLines], [CHECK_REL, stripLines]];
  const fixture = gitFixture(t, () => ({
    diff: git(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]),
    files: pairs.map(([rel, strip]) => ({
      rel, strip,
      base: rel === SURFACE_REL ? readBaseSurface() : gitShowApp(BASE_COMMIT, rel),
      candidate: gitShowApp(CANDIDATE_COMMIT, rel),
    })),
  }));
  if (fixture === null) return;
  const { diff } = fixture;
  assert.deepEqual(diff.trim().split('\n').filter(Boolean).sort(), [
    `${APP_PREFIX}${BRIDGE_REL}`,
    `${APP_PREFIX}${CSS_REL}`,
    `${APP_PREFIX}${CHECK_REL}`,
    `${APP_PREFIX}${SURFACE_REL}`,
    `${APP_PREFIX}scripts/egdesk-perf-zoom-composite.test.mjs`,
    `${APP_PREFIX}scripts/egdesk-round-m-off-path.test.mjs`,
  ].sort(), 'the pinned runtime candidate contains only this flag and its original two tests');
  for (const { rel, strip, base: b, candidate: c } of fixture.files) {
    assert.ok(!b.includes(TAG) && !b.includes('PERFZOOMCOMPOSITE'), `${rel}: the base has none of the new text`);
    assert.ok(c.includes(TAG), `${rel}: the candidate carries the flag`);
    assert.ok(Buffer.from(strip(c)).equals(Buffer.from(b)), `${rel}: outside the flag text the candidate is byte-identical to ${BASE_COMMIT}`);
  }
  const { base: baseSurface, candidate: cand } = fixture.files.find(file => file.rel === SURFACE_REL);
  assert.deepEqual(scopeProblems(cand).problems, []);
  assert.match(cand, /const onCodexChange = \(\) => \{\n {6}refreshDecisionOnTurnEnd\(\);/);
  // run both texts, off, over every scenario: same write log
  for (const sc of SCENARIOS) {
    const before = runScenario(baseSurface, sc, { cap: undefined });
    const after = runScenario(cand, sc, { cap: false });
    assert.deepEqual(after.log, before.log, sc.name);
    assert.equal(after.counters.docAccess, 0);
  }
});

// Measure the actual cascade, including every transition rule in the sheet, not just our block.
import { browser, inspectCanvas } from './egdesk-zoom-cascade.support.mjs';
test('full-sheet cascade across landmark, craft, rail and focus combinations; measured shadow restarts', { skip: browser ? false : 'set EGDESK_FIREFOX_BIN to an isolated headless Firefox executable' }, async t => {
  const sc = SCENARIOS[0];
  const fixture = gitFixture(t, () => ({
    oldCss: gitShowApp('dd56338355a25efa598cc44661c53625b5ae7869', CSS_REL),
    baseCss: gitShowApp(BASE_COMMIT, CSS_REL), baseSurface: readBaseSurface(),
  }));
  if (fixture === null) return;
  const old = await inspectCanvas(fixture.oldCss, [], true);
  assert.ok(old.failures.some(f => (f.mask & 1) && f.target.includes('egd-semantic-proxy') && f.value.includes('box-shadow')), 'the harness catches the reviewed landmark regression');
  const off = await inspectCanvas(fixture.baseCss, runScenario(fixture.baseSurface, sc, {}).log, false);
  const on = await inspectCanvas(readCurrent(CSS_REL), runScenario(currentSurface, sc, { cap: true }).log, true);
  assert.ok(on.landmarkRest && off.landmarkRest, 'the original 160 ms landmark rule is exercised');
  assert.deepEqual(on.failures, []);
  assert.equal(on.modes, 16 * 7);
  assert.ok(on.matched > 1 && on.allRules > on.matched);
  assert.ok(off.transitions > 0); assert.equal(on.transitions, 0);
  assert.notEqual(on.shadow, 'none'); assert.equal(on.shadow, off.shadow);
  t.diagnostic(`rendered: shadow transitions ${off.transitions} -> ${on.transitions}; ${on.allRules} transition rules, ${on.matched} matching selectors, ${on.modes} combinations`);
});

test('every active frame stays within two percent between the camera limits', () => {
  for (const [from, to] of [[0.03, 0.01], [0.01, 0.03], [0.01, 4], [4, 0.01]]) {
    const h = makeHarness(currentSurface);
    h.api.bridge({ capabilities: { perfZoomComposite: true } });
    h.state.zoom = from; h.state.zoomTarget = to;
    h.win.requestAnimationFrame(h.api.animateToTargets);
    let n = 0;
    while (h.pending() && n++ < 400) {
      h.runOneFrame();
      assert.ok(Math.abs(Number(lastVar(h.log, '--egd-camera-zoom')) / h.state.zoom - 1) <= 0.02, `frame ${n} at ${h.state.zoom}`);
    }
    assert.equal(h.state.zoom, to);
    assert.equal(lastVar(h.log, '--egd-camera-zoom'), String(to));
  }
});


test('hiding freezes exact low zoom values; showing resumes the original glide without a capability refresh', () => {
  const h = makeHarness(currentSurface);
  h.api.bridge({ capabilities: { perfZoomComposite: true } });
  h.state.zoom = 0.12; h.state.zoomTarget = 0.0237; h.state.panTarget = { x: 93.3, y: -48.9 };
  h.win.requestAnimationFrame(h.api.animateToTargets);
  h.runOneFrame(); h.runOneFrame();
  h.setHidden(true);
  assert.equal(lastVar(h.log, '--egd-wood-opacity'), String((h.state.zoom * 100 - 2) / 10));
  assert.equal(h.log.filter(e => e.kind === 'layer-var').at(-1).value, String(1 / h.state.zoom));
  assert.equal(h.classes.size, 0);
  h.setHidden(false);
  h.runOneFrame();
  assert.ok(h.classes.has('egd-camera-moving'));
  let frames = 0;
  while (h.pending() && frames++ < 400) h.runOneFrame();
  assert.equal(lastVar(h.log, '--egd-camera-zoom'), '0.0237');
  assert.equal(h.classes.size, 0);
});
