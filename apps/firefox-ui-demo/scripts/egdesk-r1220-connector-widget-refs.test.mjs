import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateVisualWidgetSpec,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

import {
  planBoardProjection,
  snapshotBoardProjection,
  remapMemberReferences,
} from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

test('R1220 widget §A11: compare matrix aligns cells to original non-empty header indices without shifting or dropping values', () => {
  const res = validateVisualWidgetSpec({
    widgetType: 'compare',
    variant: 'matrix',
    title: '빈 헤더 정렬 검증',
    columns: ['가', '', '다'],
    rows: [
      { label: '항목1', cells: ['A', 'B', 'C'] },
      { label: '항목2', cells: ['X', '', 'Z'] },
    ],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.widget.columns, ['가', '다']);
  assert.deepEqual(res.widget.rows[0].cells.map(c => c.text), ['A', 'C'], 'column 다 must keep its original cell C, not shifted B');
  assert.deepEqual(res.widget.rows[1].cells.map(c => c.text), ['X', 'Z'], 'middle empty cell must not shift Z away');

  // Re-validating an already normalized widget must be idempotent
  const res2 = validateVisualWidgetSpec(res.widget);
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.widget.columns, ['가', '다']);
  assert.deepEqual(res2.widget.rows[0].cells.map(c => c.text), ['A', 'C']);

  // Leading empty column shifts nothing onto wrong header
  const leading = validateVisualWidgetSpec({
    widgetType: 'compare',
    variant: 'matrix',
    columns: ['   ', '첫째', '둘째'],
    rows: [{ label: '행', cells: ['무시', '값1', '값2'] }],
  });
  assert.equal(leading.ok, true);
  assert.deepEqual(leading.widget.columns, ['첫째', '둘째']);
  assert.deepEqual(leading.widget.rows[0].cells.map(c => c.text), ['값1', '값2']);
});

test('R1220 widget §A11: compare matrix preserves numeric cells and numeric row labels instead of dropping them', () => {
  const res = validateVisualWidgetSpec({
    widgetType: 'compare',
    variant: 'matrix',
    columns: ['점수', '순위'],
    rows: [
      { label: 0, cells: [0, { text: 7, tone: 'success' }] },
      { label: '유지', cells: [100, { text: 0, tone: 'neutral' }] },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.widget.rows.length, 2, 'numeric row label 0 must not drop the row');
  assert.equal(res.widget.rows[0].label, '0');
  assert.deepEqual(res.widget.rows[0].cells.map(c => c.text), ['0', '7']);
  assert.deepEqual(res.widget.rows[1].cells.map(c => c.text), ['100', '0']);
});

test('R1220 widget §A11: widget cardId and sourceCardId preserve 65..96-char IDs without 64-char ellipsis truncation', () => {
  const longId = `card-${'a'.repeat(70)}-end`;
  assert.ok(longId.length > 64 && longId.length <= 96);

  const matrix = validateVisualWidgetSpec({
    widgetType: 'compare',
    variant: 'matrix',
    columns: ['열1'],
    rows: [{ label: '행1', cardId: longId, cells: ['값'] }],
  });
  assert.equal(matrix.ok, true);
  assert.equal(matrix.widget.rows[0].cardId, longId);

  const metrics = validateVisualWidgetSpec({
    widgetType: 'chart',
    variant: 'metrics',
    items: [{ label: '지표', value: '12', cardId: longId }],
  });
  assert.equal(metrics.ok, true);
  assert.equal(metrics.widget.items[0].cardId, longId);

  const approval = validateVisualWidgetSpec({
    widgetType: 'approval',
    headline: '승인 요청',
    sourceCardId: longId,
  });
  assert.equal(approval.ok, true);
  assert.equal(approval.widget.sourceCardId, longId);
});

test('R1220 widget §A11: board projection isolates absent widget cardId and round-trips member cardIds through snapshot', () => {
  const snapshot = {
    agenda: { id: 'board-copy', title: '사본 보드', memberCardIds: ['card-x', 'widget-w'] },
    cards: [
      { id: 'card-x', type: 'memo', runtimeState: { text: '원본 대상' } },
      {
        id: 'widget-w',
        type: 'widget',
        runtimeState: {
          id: 'w-1',
          widgetType: 'compare',
          variant: 'matrix',
          title: '비교표',
          columns: ['상태'],
          rows: [
            { label: '같은 보드 대상', cardId: 'card-x', cells: [{ text: '정상', tone: 'neutral' }] },
            { label: '다른 보드 외부 대상', cardId: 'external-card-z', cells: [{ text: '외부', tone: 'neutral' }] },
          ],
        },
      },
    ],
    shapes: [],
  };

  const proj = planBoardProjection(snapshot, 'proj-1');
  assert.equal(proj.idMap['card-x'], 'proj-1-member-0');
  assert.ok(proj.idMap['external-card-z'], 'absent widget cardId must be isolated in projection idMap');
  assert.notEqual(proj.idMap['external-card-z'], 'external-card-z');
  assert.match(proj.idMap['external-card-z'], /^proj-1-missing-anchor-/);

  // Mounting remaps widget runtimeState via projection.idMap
  const widgetMember = proj.members.find(m => m.sourceId === 'widget-w');
  const mountedRuntime = remapMemberReferences(widgetMember.record.runtimeState, proj.idMap);
  assert.equal(mountedRuntime.rows[0].cardId, 'proj-1-member-0', 'in-board row cardId remaps to projected member viewId');
  assert.equal(mountedRuntime.rows[1].cardId, proj.idMap['external-card-z'], 'out-of-board row cardId is isolated from live external card');

  // Saving projection back to snapshot must inverse-remap live widget cardIds back to source IDs
  const liveRecords = {
    'proj-1-member-0': { id: 'proj-1-member-0', type: 'memo', runtimeState: { text: '원본 대상' } },
    'proj-1-member-1': { id: 'proj-1-member-1', type: 'widget', runtimeState: mountedRuntime },
  };
  const saved = snapshotBoardProjection(proj, liveRecords, 123456);
  const savedWidget = saved.cards.find(c => c.id === 'widget-w');
  assert.equal(savedWidget.runtimeState.rows[0].cardId, 'card-x', 'saved snapshot restores original source cardId');
  assert.equal(savedWidget.runtimeState.rows[1].cardId, 'external-card-z', 'saved snapshot restores original external cardId');

  // Surface mountBoardMember must remap widget runtimeState alongside memo runtimeState
  const mountIdx = SURFACE_JS.indexOf('function mountBoardMember(projection, member, options = {})');
  assert.ok(mountIdx > 0);
  const mountSlice = SURFACE_JS.slice(mountIdx, mountIdx + 1200);
  assert.match(mountSlice, /record\.type === 'widget'/, 'mountBoardMember must remap widget member references');
});
