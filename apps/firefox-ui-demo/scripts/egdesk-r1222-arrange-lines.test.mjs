// Cards moved by '겹침 없이 정리', '이동…' or a step back take their lines along.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const at = surface.indexOf(from); assert.ok(at > 0, from); return surface.slice(at, surface.indexOf(to, at)); };

test('배치를 되돌리면 선이 옛 자리에 남지 않는다', () => {
  const log = [], card = { id: 'a', isConnected: true };
  const ctx = { document: { getElementById: () => card }, isCardFullscreen: () => false, markAgendaDirty() {}, boardNotice() {}, arrangeUI: null, frameRaf: 0, renderGroupFrames() {},
    window: { requestAnimationFrame: () => 1 }, applyPersistentEntityGeometry: () => log.push('card'), state: { canvasConnectors: { scheduleSyncAll: () => log.push('lines') } } };
  vm.runInNewContext(`${cut('    const scheduleGroupFrames = ', '    // Members move')}\n${cut('    const applyHistoryStep = (result, verb) => {', '    const readLiveRect = ')}\nglobalThis.step = applyHistoryStep;`, ctx);
  assert.equal(ctx.step({ status: 'ok', rects: [{ id: 'a', x: 10, y: 20 }] }, '되돌릴'), true);
  assert.deepEqual(log, ['card', 'lines']);
});

test('정리와 이동도 카드를 옮긴 뒤 선을 다시 긋는다', () => {
  assert.match(cut('    const scheduleGroupFrames = ', '    // Members move'), /scheduleSyncAll\?\.\(\)/);
  for (const [from, to] of [['    const arrangeSelection = () => {', '\n    };'], ['      const apply = () => {\n        if (!card.isConnected || isCardFullscreen(card)) { closePlacementDialog(); return; }', '\n      };']]) {
    const body = cut(from, to);
    assert.ok(body.lastIndexOf('scheduleGroupFrames()') > body.lastIndexOf('applyPersistentEntityGeometry('), from.trim());
  }
});
