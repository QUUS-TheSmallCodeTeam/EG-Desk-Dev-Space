import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { run, section } from './egdesk-perf-camera-harness.support.mjs';
import * as LooseGrid from '../overlay/resources/EGDeskLooseGrid.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const base = '678dd79c', prior = '60b20b7f', candidate = '5e8e21bf';
const overlay = 'overlay/JS/eg-desk-surface.uc.js';
const current = fs.readFileSync(new URL('../' + overlay, import.meta.url), 'utf8');
const show = (sha, file) => execFileSync('git', ['show', `${sha}:apps/firefox-ui-demo/${file}`], { encoding: 'utf8', maxBuffer: 8 << 20 });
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

test('an immediate fullscreen fit takes precedence over pending LOD and restores access', () => {
  const opts = { fullscreenFit: true };
  const baseAccess = run(current, false, opts).access;
  assert.deepEqual(baseAccess, [['detail', false, null, null]]);
  for (const zoomComposite of [false, true]) assert.deepEqual(run(current, true, { ...opts, zoomComposite }).access, baseAccess);
});

test('an immediate ordinary jump uses the same logical previous level as an unbatched camera', () => {
  for (const [reverse, level] of [[[.1,.9], 'detail'], [[.65,.01], 'outline']]) {
    const opts = { reverse, jumpZoom: .32 };
    const base = run(current, false, opts), moving = run(current, true, opts);
    assert.equal(base.access[0][0], level);
    assert.deepEqual(moving.access, base.access);
  }
});

test('motion tiles consume the layout selected by the existing capability transition', () => {
  const state = { zoom: .5, pan: { x: 0, y: 0 } }, window = { innerWidth: 320, innerHeight: 200 };
  const document = { documentElement: { classList: { add() {}, remove() {}, contains() { return false; } } } };
  const src = section(current, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const bridge = section(current, '  function bridgeLooseGridField(', '\n  }') + '\n  }';
  const [plan, select] = Function('state','window','SurfaceState','document','LooseGrid', src + '\nlet looseGridUi = false;\n' + bridge + '\nreturn [cameraBatchPlan, bridgeLooseGridField];')(state, window, SurfaceState, document, LooseGrid);
  const r = { x: 30, y: 20, width: 150, height: 100 }, entry = { level: 'outline', bodyFontPx: 14, proxy: {}, card: { isConnected: true } };
  for (const on of [false,true,false]) {
    select({ capabilities: { designLooseGrid: on } });
    let placement;
    plan([entry], new Map(), () => r, (...args) => { placement = args.slice(1,5); }, false, 240, 180, {})();
    const box = on ? LooseGrid.looseTileRect(r) : r;
    assert.deepEqual(placement, [box.x,box.y,box.width,box.height]);
  }
});

test('a marker entering the viewport is visible on the frame its cluster splits', () => {
  const state = { zoom: .03, pan: { x: 20, y: 0 } }, window = { innerWidth: 320, innerHeight: 200 };
  const entries = new Map(), clusterButtons = new Map(), placed = new Map();
  for (const [id, worldX] of [['a', 0], ['b', 1100]]) {
    entries.set(id, { card: { id, isConnected: true, worldX }, level: 'marker', proxy: { hidden: true }, bodyFontPx: 14 });
  }
  const document = { activeElement: null, body: {} }, focusCalls = [];
  const viewport = { focus(options) { document.activeElement = viewport; focusCalls.push(options); } };
  let hidden = false;
  const button = { _egdMembers: ['a','b'], get hidden() { return hidden; }, set hidden(v) {
    hidden = v; if (v && document.activeElement === button) document.activeElement = document.body;
  } };
  clusterButtons.set('a|b', button);
  const src = section(current, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const [plan, end] = Function('state','window','SurfaceState','document', src + '\nreturn [cameraBatchPlan, cameraBatchEnd];')(state, window, SurfaceState, document);
  const rect = card => ({ x: card.worldX * state.zoom + state.pan.x, y: 10, width: 50 * state.zoom, height: 30 * state.zoom });
  const prepare = () => plan(entries, clusterButtons, rect, (node, ...args) => placed.set(node, args), false, 240, 180, viewport);
  prepare()(); assert.equal(button.hidden, false); assert.ok(placed.has(button));
  document.activeElement = button;
  state.zoom = .5; state.pan.x = -480; const paint = prepare();
  assert.equal(entries.get('b').proxy.hidden, true); paint();
  assert.equal(button.hidden, true); assert.equal(entries.get('a').proxy.hidden, true); assert.equal(entries.get('b').proxy.hidden, false);
  assert.strictEqual(document.activeElement, viewport, 'focus moves to the viewport before the cluster is hidden');
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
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
