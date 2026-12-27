// Pressing the bare desk lets go of a line's name, as it lets go of a card.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

const press = ({ holder, button = 0, onDesk = true }) => {
  const listeners = [], on = (type, fn, capture) => { if (type === 'mousedown' && !capture) listeners.push(fn); };
  let blurred = 0;
  const held = { closest: selector => (selector.split(', ').includes(holder) ? {} : null), blur() { blurred += 1; } };
  const layer = { contains: () => true, appendChild() {} };
  const viewport = { addEventListener: on };
  const ctx = { state: { activeTool: 'select', panTarget: { x: 0, y: 0 } }, viewport, layer, window: { addEventListener() {} }, document: { activeElement: held, documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector: () => null },
    marquee: { style: {} }, setActiveEntity() {}, finishCanvasLabelEdits() {}, syncPanModeCursor() {}, activeToolIsShape: () => false, shapeTypeForTool: () => null };
  const start = source.indexOf('    const beginCanvasPan = (ev) => {');
  vm.runInNewContext(source.slice(start, source.indexOf('    // Global wheel capture:', start)), ctx);
  for (const fn of listeners) fn({ target: onDesk ? viewport : { closest: () => null }, button, buttons: 1, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} });
  return blurred;
};

test('빈 책상을 누르면 방금 적은 선 이름의 초점선이 남지 않는다', () => {
  assert.equal(press({ holder: '.egd-desk-connector-pill' }), 1);
  assert.equal(press({ holder: '.egd-desk-connector-pill', onDesk: false }), 0, 'a press on a card is not a press on the desk');
  assert.equal(press({ holder: '.egd-hud' }), 0, 'nothing else loses its place');
});
