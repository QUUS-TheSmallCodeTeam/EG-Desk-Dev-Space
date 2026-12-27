import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeInVisibleArea } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

function overlapArea(a, b) {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

test('arrangeInVisibleArea does not ignore obstacles whose id collides with internal block ids (b0, b1)', () => {
  const items = [
    { id: 'card-a', rect: { x: 100, y: 100, width: 200, height: 100 } },
    { id: 'card-b', rect: { x: 120, y: 120, width: 200, height: 100 } },
  ];
  const visible = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const obstacleB0 = { id: 'b0', x: 96, y: 96, width: 200, height: 100 };
  const obstacleSafe = { id: 'other-card', x: 96, y: 96, width: 200, height: 100 };

  const resB0 = arrangeInVisibleArea({ items, visible, obstacles: [obstacleB0] });
  const resSafe = arrangeInVisibleArea({ items, visible, obstacles: [obstacleSafe] });

  const ovB0 = resB0.placements.reduce((sum, p) => sum + overlapArea(p, obstacleB0), 0);
  const ovSafe = resSafe.placements.reduce((sum, p) => sum + overlapArea(p, obstacleSafe), 0);
  assert.equal(ovSafe, 0);
  assert.equal(ovB0, 0, 'obstacle named b0 must not be filtered out by internal block ids');
  assert.deepEqual(resB0.placements, resSafe.placements);
});

test('arrangeInVisibleArea excludes selected item ids when callers pass all canvas views in obstacles', () => {
  const items = [
    { id: 'card-a', rect: { x: 96, y: 96, width: 200, height: 100 } },
    { id: 'card-b', rect: { x: 320, y: 96, width: 200, height: 100 } },
  ];
  const visible = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const res = arrangeInVisibleArea({
    items,
    visible,
    obstacles: [
      { id: 'card-a', x: 96, y: 96, width: 200, height: 100 },
      { id: 'card-b', x: 320, y: 96, width: 200, height: 100 },
    ],
  });

  assert.equal(res.changed, false, 'already arranged views must not treat their own rects as obstacles');
  assert.deepEqual(res.placements, [
    { id: 'card-a', x: 96, y: 96, width: 200, height: 100 },
    { id: 'card-b', x: 320, y: 96, width: 200, height: 100 },
  ]);
});
