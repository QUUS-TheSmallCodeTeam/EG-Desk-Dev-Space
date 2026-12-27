import test from 'node:test';
import assert from 'node:assert/strict';
import {
  moveRegionWithMembers,
  snapGuideScreenBoxes,
  minimapSearchRows,
  minimapFocusCamera,
  minimapViewBox,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

test('moveRegionWithMembers rejects moves that push any member outside MAX_WORLD_COORD', () => {
  const moved = moveRegionWithMembers({
    region: { x: 0, y: 0, width: 200, height: 200 },
    members: [{ id: 'm1', rect: { x: 9999900, y: 0, width: 50, height: 50 } }],
    dx: 500,
    dy: 0,
  });
  assert.equal(moved, null);
});

test('minimapFocusCamera, minimapViewBox, and snapGuideScreenBoxes reject non-finite zoom/dimensions and overflowing screen boxes', () => {
  assert.equal(
    minimapFocusCamera({
      rect: { x: 100, y: 100, width: 200, height: 100 },
      safe: { left: 0, top: 0, right: 1000, bottom: 800 },
      pan: { x: 0, y: 0 },
      zoom: Infinity,
    }),
    null,
  );

  assert.equal(
    minimapViewBox({ view: { x: 0, y: 0, width: 100, height: 100 }, width: Infinity, height: 100 }),
    null,
  );
  assert.equal(
    minimapViewBox({ view: { x: 0, y: 0, width: 100, height: 100 }, width: 100, height: Infinity }),
    null,
  );

  const guides = snapGuideScreenBoxes(
    [{ kind: 'v', x: 1e308, y1: 0, y2: 1e308 }],
    { pan: { x: 1e308, y: 0 }, zoom: 10 },
  );
  assert.deepEqual(guides, []);
});

test('minimapSearchRows truncates 200-char titles without splitting surrogate pairs and maps length-changing lowercase matches accurately', () => {
  const longEmoji = `${'a'.repeat(199)}🚀`;
  const r1 = minimapSearchRows({
    views: [{ id: 'v1', title: longEmoji, rect: { x: 0, y: 0, width: 100, height: 100 } }],
  });
  const title1 = r1.rows[0].title;
  assert.ok(title1.length <= 200);
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(loneSurrogate.test(title1), false, '200-char title truncation must not split surrogate pair');

  const r2 = minimapSearchRows({
    query: 'abc',
    views: [{ id: 'v2', title: 'İİabc', rect: { x: 0, y: 0, width: 100, height: 100 } }],
  });
  assert.equal(r2.rows.length, 1);
  const row2 = r2.rows[0];
  assert.equal(row2.title.slice(row2.match.start, row2.match.start + row2.match.length), 'abc');
});
