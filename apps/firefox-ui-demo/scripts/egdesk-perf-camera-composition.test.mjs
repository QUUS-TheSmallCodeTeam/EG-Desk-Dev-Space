import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { run } from './egdesk-perf-camera-harness.support.mjs';

const main = '678dd79c', camera = '156c27a4', zoom = '30ab7150', merged = '62b892eb', corrected = 'c8549570';
const js = 'overlay/JS/eg-desk-surface.uc.js', css = 'overlay/CSS/eg-desk-surface.uc.css';
const current = fs.readFileSync(new URL('../' + js, import.meta.url), 'utf8');
const app = new URL('../', import.meta.url);
const gitShow = (sha, file) => execFileSync('git', ['show', `${sha}:apps/firefox-ui-demo/${file}`], { cwd: app, encoding: 'utf8', maxBuffer: 8 << 20 });
const pinned = check => t => {
  try { check(); } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
    t.skip('git is blocked by the test guard');
  }
};
const stripCamera = s => s.replace(/^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-BEGIN\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-CAMERABATCH-JS-END\n/gm, '')
  .replace(/^.*\/\/ CAMERA_BATCH_BEGIN\n[\s\S]*?^.*\/\/ CAMERA_BATCH_END\n/gm, '')
  .replace(/^.*EGDESK_PERF_CAMERA_BATCH.*\n/gm, '')
  .replace('batchRects?.world.get(card) ?? persistentEntityGeometry(card)', 'persistentEntityGeometry(card)')
  .replace('batchRects ? avoidBatchCards : () =>', '() =>');
const stripZoom = (s, file) => file === css
  ? s.replace(/\n\/\* EGD-FLAG-BEGIN EGDESK_PERF_ZOOM_COMPOSITE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_PERF_ZOOM_COMPOSITE \*\/\n/, '')
  : s.replace(/^  \/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-BEGIN[^\n]*\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END\n/gm, '')
    .replace(/^.*EGDESK_PERF_ZOOM_COMPOSITE.*\n/gm, '');

test('pinned integration off paths match main and both single-feature commits byte for byte', pinned(() => {
  for (const file of [js, css, 'helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
    const text = gitShow(merged, file), cameraOnly = stripZoom(text, file), zoomOnly = stripCamera(text);
    assert.ok(cameraOnly === gitShow(camera, file), `${file}: camera only`);
    assert.ok(zoomOnly === gitShow(zoom, file), `${file}: zoom only`);
    assert.ok(stripCamera(cameraOnly) === gitShow(main, file), `${file}: both disabled`);
    const fixed = gitShow(corrected, file);
    assert.ok(stripCamera(fixed) === zoomOnly, `${file}: corrected camera path removed`);
    assert.ok(stripZoom(stripCamera(fixed), file) === gitShow(main, file), `${file}: corrected both disabled`);
  }
}));

test('pinned independent branches reproduce integrated single-flag frame traces', pinned(() => {
  const before = gitShow(main, js), f = gitShow(camera, js), e = gitShow(zoom, js), combined = gitShow(merged, js);
  for (const options of [{}, { immediate: true }, { reverse: [.1,.9] }, { longPan: true, onsite: true }]) {
    assert.deepEqual(run(combined, false, options), run(before, false, options));
    assert.deepEqual(run(combined, true, options), run(f, true, options));
    assert.deepEqual(run(combined, false, { ...options, zoomComposite: true }), run(e, false, { ...options, zoomComposite: true }));
  }
}));

const flags = (src, f, e, opts) => run(src, f, { zoomComposite: e, ...opts });
test('all four camera flag combinations retain the independent CSS and layout gains', t => {
  const off = flags(current,false,false), f = flags(current,true,false), e = flags(current,false,true), both = flags(current,true,true);
  const n = both.exact[0] - 1;
  assert.ok(n > 1 && n < both.samples.length);
  assert.deepEqual(both.css, e.css); assert.deepEqual(both.classEvents, e.classEvents); assert.deepEqual(both.movingClass, e.movingClass);
  assert.deepEqual(both.placements, off.placements); assert.deepEqual(both.dots, f.dots); assert.deepEqual(both.access, off.access);
  assert.deepEqual(f.css, off.css); assert.deepEqual(both.samples.slice(0,n), f.samples.slice(0,n));
  assert.equal(both.movingClass.filter(Boolean).length, n + 1); assert.equal(both.movingClass.at(-1), false);
  assert.equal(f.movingClass.some(Boolean), false);
  const tally = result => {
    const cssFrames = new Set(result.css.map(([tick]) => tick)).size;
    const reads = result.samples.slice(0,n).reduce((sum, sample) => sum + sample[0], 0);
    const flushes = result.samples.slice(0,n).reduce((sum, sample) => sum + sample[1], 0);
    return { glideFrames: n+1, cssFrames, cssWrites: result.css.length, classFrames: result.movingClass.filter(Boolean).length, movingFrames: n, reads, flushes };
  };
  const stats = Object.fromEntries(Object.entries({off, f, e, both}).map(([key,r]) => [key,tally(r)]));
  assert.equal(stats.off.cssWrites, 5 * (n+1)); assert.ok(stats.e.cssWrites < stats.off.cssWrites / 2);
  assert.equal(stats.both.flushes, 0); assert.ok(stats.off.flushes >= n && stats.both.reads < stats.off.reads / 4);
  t.diagnostic(JSON.stringify(stats));
});

test('joint path settles exactly after reversal or interruption; disabling the look only disables zoom composition', () => {
  for (const opts of [{ reverse: [.1,.9] }, { reverse: [1,.1] }, { immediate: true }, { onsite: true, longPan: true }]) {
    const off = flags(current,false,false,opts), f = flags(current,true,false,opts), both = flags(current,true,true,opts);
    assert.deepEqual(both.final, off.final); assert.deepEqual(both.access, off.access);
    assert.deepEqual(both.dots.at(-1), off.dots.at(-1)); assert.equal(both.movingClass.at(-1), false);
    const values = r => Object.fromEntries(r.css.map(([,node,key,v]) => [node+key,v]));
    assert.deepEqual(values(both), values(off));
    assert.deepEqual(flags(current,true,true,{ ...opts, look:false }), f);
  }
});
