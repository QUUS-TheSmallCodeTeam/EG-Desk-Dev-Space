import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { run } from './egdesk-perf-camera-harness.support.mjs';

const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const head = 'const syncFarNames = zoom => {';

// A frame that comes 60 ms late ends the zoom at once, on another way than the last frame of a smooth one.
for (const hz of [120, 12]) test(`the names seen from far away are placed at the zoom the desk comes to rest at, at ${hz} frames a second`, () => {
  assert.ok(js.includes(head));
  const placed = globalThis.__farNamesPlacedAt = [];
  try {
    const { final } = run(js.replace(head, `${head} globalThis.__farNamesPlacedAt.push(zoom); return;`), true, { hz, zoomComposite: true });
    assert.equal(placed.at(-1), final[2]);
  } finally { delete globalThis.__farNamesPlacedAt; }
});
