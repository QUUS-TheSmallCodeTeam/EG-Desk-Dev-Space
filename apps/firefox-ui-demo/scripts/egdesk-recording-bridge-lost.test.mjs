// Round 20261215 H0CWINFIX: a lost bridge event stream also ends a window-source recording in the Desk window (bridge-lost),
// so the record button that goes back to stopped (P6S-a) matches what actually records.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function lostBridgeHandler() {
  const start = js.indexOf('connectionSource.onerror = () => {');
  assert.ok(start > 0, 'the event stream error handler exists');
  const end = js.indexOf('scheduleReconnect();', start);
  assert.ok(end > start, 'the handler schedules the reconnect');
  return js.slice(start, end);
}
function stopStatement() {
  const line = lostBridgeHandler().split('\n').find(l => l.includes("screenRecorder.stop('bridge-lost')"));
  assert.ok(line, 'the lost-bridge handler stops the window recorder');
  return line.trim().replace(/\s*\/\/.*$/, '');
}

test('H0CWINFIX F1: the lost-bridge handler ends an active window recording next to the record button and camera reset', () => {
  const body = lostBridgeHandler();
  assert.match(body, /recordingCameraController\?\.onBridgeDisconnected\?\.\(\)/);
  assert.match(body, /screenRecordingHud\?\.onBridgeDisconnected\?\.\(\)/);
  assert.match(stopStatement(), /if \(screenRecorder\?\.active\?\.\(\)\)/);
  // same shape as the existing unload / quit-application-granted handlers of the window recorder
  assert.match(js, /if \(screenRecorder\?\.active\(\)\) screenRecorder\.stop\('window-closing'\)/);
});

test('H0CWINFIX F1: the statement stops only an active recorder and a failed report to the lost bridge stays quiet', async () => {
  const run = new Function('screenRecorder', stopStatement());
  const calls = [];
  run({ active: () => true, stop: reason => { calls.push(reason); return Promise.resolve({ ok: true }); } });
  assert.deepEqual(calls, ['bridge-lost']);
  run({ active: () => false, stop: reason => { calls.push(reason); } });
  assert.deepEqual(calls, ['bridge-lost'], 'an idle recorder is not stopped');
  assert.doesNotThrow(() => run(null));
  const rejections = [];
  const onRejection = error => rejections.push(error);
  process.on('unhandledRejection', onRejection);
  try {
    run({ active: () => true, stop: () => Promise.reject(new Error('fetch failed')) });
    assert.doesNotThrow(() => run({ active: () => true, stop: () => { throw new Error('sync'); } }));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  } finally { process.off('unhandledRejection', onRejection); }
  assert.equal(rejections.length, 0);
});
