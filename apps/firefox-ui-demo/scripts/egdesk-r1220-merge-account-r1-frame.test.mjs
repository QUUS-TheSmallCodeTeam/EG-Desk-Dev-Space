import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing function ${name}`);
  let p = 0;
  let body = -1;
  for (let i = surfaceSrc.indexOf('(', start); i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '(') p += 1;
    else if (surfaceSrc[i] === ')') { p -= 1; if (p === 0) { body = surfaceSrc.indexOf('{', i + 1); break; } }
  }
  assert.ok(body >= 0);
  let d = 0;
  for (let i = body; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') d += 1;
    else if (surfaceSrc[i] === '}') { d -= 1; if (d === 0) return surfaceSrc.slice(start, i + 1); }
  }
  assert.fail(`unclosed ${name}`);
}

test('R1: restoreBoardEntityFrames creates Save-As copy frame even when an empty base frame exists, while skipping empty in-place frame duplicate', () => {
  const src = extractFn('restoreBoardEntityFrames');
  const restored = [];
  const state = {
    entityFrames: {
      listFrames: () => [{ frameId: 'eframe:topic-x', cardIds: [] }],
      restoreFrame: (arg) => { restored.push(arg); return { frame: arg }; },
      syncAll: () => {},
    },
    canvasConnectors: { attachPortsToAll: () => {}, syncAll: () => {} },
  };
  const restoreBoardEntityFrames = new Function('state', `${src}\nreturn restoreBoardEntityFrames;`)(state);

  // In-place reopen with empty existing frame -> still skipped (F8 preserved).
  restoreBoardEntityFrames({
    id: 'egd-board-1',
    offset: { x: 0, y: 0 },
    members: [{ sourceId: 'card-a', viewId: 'card-a' }],
    source: {
      entityFrames: [{ frameId: 'eframe:topic-x', subjectId: 'topic-x', cardIds: ['card-a'], label: 'Topic X' }],
    },
  });
  assert.equal(restored.length, 0, 'in-place reopen with empty existing frame must not duplicate');

  // Save-As copy with distinct viewIds -> MUST create independent frame!
  restoreBoardEntityFrames({
    id: 'egd-board-2',
    offset: { x: 400, y: 0 },
    members: [{ sourceId: 'card-a', viewId: 'card-a-egd-board-2' }],
    source: {
      entityFrames: [{ frameId: 'eframe:topic-x', subjectId: 'topic-x', cardIds: ['card-a'], label: 'Topic X' }],
    },
  });
  assert.equal(restored.length, 1, 'Save-As copy must create its own frame even when base empty frame exists');
  assert.equal(restored[0].frameId, 'eframe:topic-x-egd-board-2');
  assert.deepEqual(restored[0].cardIds, ['card-a-egd-board-2']);
});
