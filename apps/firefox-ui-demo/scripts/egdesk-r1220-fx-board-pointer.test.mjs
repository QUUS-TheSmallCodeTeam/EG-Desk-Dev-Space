import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs', import.meta.url),'utf8');
const block = src.slice(src.indexOf('  function startSpatialPointerSession('),src.indexOf('  function buildFrameEl('));
function session(mode) {
  const calls = [], listeners = new Map();
  const doc = { addEventListener: (k,v) => listeners.set(k,v), removeEventListener: k => listeners.delete(k) };
  const start = new Function('doc', 'finiteNum', 'resolveEntryZoomScale', `${block}\nreturn startSpatialPointerSession;`)(doc, n => n, () => 1);
  start({ cleanupFns: new Set() }, { mode, ev: { pointerId: 1, clientX: 0, clientY: 0 }, activeSessionRef: {},
    onMove: e => calls.push(e.clientX), onFinish: e => calls.push(e.cancelled ? 'cancel' : 'end') });
  return { calls, send: (key, pointerId, clientX) => listeners.get(key)?.({ pointerId, clientX }) };
}
for (const moved of [false, true]) {
  test(`captured drag ignores another pointer's compatibility mouse stream; moved=${moved}`, () => {
    const { calls,send } = session('pointer');
    if (moved) send('pointermove',1,8);
    send('pointermove',2,99); send('mousemove',undefined,99); send('pointerup',2); send('mouseup');
    assert.deepEqual(calls, moved ? [8] : []);
    send('pointermove',1,11); send('pointerup',1); send('mouseup');
    assert.deepEqual(calls, moved ? [8,11,'end'] : [11,'end']);
  });
}
test('standalone mouse drag still finishes', () => {
  const { calls,send } = session('mouse');
  send('mousemove',undefined,10); send('mouseup'); assert.deepEqual(calls,[10,'end']);
});
