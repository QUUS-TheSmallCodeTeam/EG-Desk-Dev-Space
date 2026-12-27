import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrangeWithoutOverlap,
  moveRegionWithMembers,
  parsePlacementInput,
  minimapSearchRows,
  snapCanvasRect,
  snapGuideScreenBoxes,
  placeBesideOpener,
  edgeIndicatorPoint,
  minimapViewBox,
  displayRect,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

test('arrangeWithoutOverlap and moveRegionWithMembers do not throw when coordinates exceed world bounds', () => {
  const arranged = arrangeWithoutOverlap({
    items: [{ id: 'v1', rect: { x: 0, y: 0, width: 100, height: 100 } }],
    start: { x: 1e12, y: 0 },
  });
  assert.equal(arranged.bounds, null);
  assert.deepEqual(arranged.placements, []);

  const moved = moveRegionWithMembers({
    region: { x: 9999900, y: 0, width: 200, height: 200 },
    members: [{ id: 'm1', rect: { x: 9999910, y: 10, width: 50, height: 50 } }],
    dx: 500,
    dy: 0,
    snap: { candidates: [] },
  });
  assert.equal(moved, null);
});

test('parsePlacementInput enforces maxAbs for numeric values consistently with strings', () => {
  assert.deepEqual(parsePlacementInput({ x: '5000000' }, { maxAbs: 1e6 }), { ok: false, field: 'x', rect: null });
  assert.deepEqual(parsePlacementInput({ x: 5000000 }, { maxAbs: 1e6 }), { ok: false, field: 'x', rect: null });
  assert.deepEqual(parsePlacementInput({ x: 1e20 }, { maxAbs: 1e6 }), { ok: false, field: 'x', rect: null });
  assert.deepEqual(parsePlacementInput({ x: -1e6 }, { maxAbs: 1e6 }), { ok: true, field: null, rect: { x: -1e6 } });
});

test('minimapSearchRows returns NFC-aligned title and match slice for macOS NFD Korean titles', () => {
  const nfdTitle = '테스트 카드'.normalize('NFD');
  const nfcQuery = '카드'.normalize('NFC');
  const res = minimapSearchRows({
    query: nfcQuery,
    views: [{ id: 'v1', title: nfdTitle, rect: { x: 0, y: 0, width: 100, height: 100 } }],
  });
  assert.equal(res.rows.length, 1);
  const row = res.rows[0];
  assert.ok(row.match);
  assert.equal(row.title.slice(row.match.start, row.match.start + row.match.length), nfcQuery);
});

test('non-finite zoom/size/inset/offsetScale inputs never leak Infinity, NaN, or negative SVG viewBox sizes', () => {
  const snapped = snapCanvasRect({
    rect: { x: 10, y: 10, width: 100, height: 100 },
    candidates: [{ id: 'far', x: 500000, y: 500000, width: 100, height: 100 }],
    zoom: 1e-320,
  });
  assert.equal(snapped.dx, 0);
  assert.equal(snapped.dy, 0);

  assert.deepEqual(
    snapGuideScreenBoxes([{ kind: 'v', x: 0, y1: 0, y2: 100 }], { pan: { x: 0, y: 0 }, zoom: Infinity }),
    [],
  );

  assert.equal(
    placeBesideOpener({ opener: { x: 0, y: 0, width: 100, height: 100 }, size: { width: Infinity, height: 100 } }),
    null,
  );

  const dot = edgeIndicatorPoint({
    rect: { x: 2000, y: 0, width: 100, height: 100 },
    viewport: { left: 0, top: 0, right: 1000, bottom: 800 },
    pan: { x: 0, y: 0 },
    zoom: 1,
    inset: NaN,
  });
  assert.ok(dot && Number.isFinite(dot.x) && Number.isFinite(dot.y));

  const vb = minimapViewBox({ view: { x: 0, y: 0, width: 100, height: 100 }, width: 200, height: 100, offsetScale: -1000 });
  assert.ok(vb && vb.width > 0 && vb.height > 0);

  const disp = displayRect({ x: 0, y: 0, width: 200, height: 200 }, { collapsed: true, collapsedSize: { width: Infinity, height: 50 } });
  assert.ok(disp && Number.isFinite(disp.width) && disp.width > 0);
});
