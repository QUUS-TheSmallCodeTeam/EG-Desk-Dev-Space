// Top 4 A1 (EGDESK_DESK_AUTHORING_PLUS): a person changes the shape and the structure of a widget card.
// Pure functions only; the card and its undo step are wired later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';

const {
  VISUAL_WIDGET_VARIANTS,
  listVisualWidgetVariants,
  convertVisualWidgetVariant,
  mutateVisualWidgetStructure,
  validateVisualWidgetSpec,
  auditWidgetInnerSpecGeometry,
  buildStarterVisualWidget,
  renderVisualWidget,
} = VisualWidgets;

const NOW = 1_800_000_000_000;
const OLD = 1_700_000_000_000;
const clone = value => JSON.parse(JSON.stringify(value));
const make = spec => {
  const checked = validateVisualWidgetSpec({ id: 'w-1', title: '견적', subtitle: '10월', ...spec }, { now: OLD });
  assert.equal(checked.ok, true, checked.error);
  return checked.widget;
};
const stable = widget => ({ ...widget, updatedAt: 0 });

// What comes back is a widget the validator would not change, that the card can draw, with the same identity as before.
function assertSound(result, before) {
  assert.equal(result.ok, true, result.error);
  const again = validateVisualWidgetSpec(result.widget, { now: result.widget.updatedAt });
  assert.equal(again.ok, true);
  assert.deepEqual(again.widget, result.widget, 'already normalized');
  assert.deepEqual(auditWidgetInnerSpecGeometry(result.widget).defects, [], 'drawn without an overlap');
  assert.equal(renderVisualWidget(createStrictMockDom().doc, result.widget).ok, true);
  assert.deepEqual([result.widget.id, result.widget.title, result.widget.subtitle], [before.id, before.title, before.subtitle]);
}

const convert = (widget, variant) => {
  const kept = clone(widget);
  const result = convertVisualWidgetVariant(widget, variant, { now: NOW });
  assert.deepEqual(widget, kept, 'the widget handed in stays as it was');
  assertSound(result, widget);
  return result;
};

const edit = (widget, op) => {
  const kept = clone(widget), asked = clone(op);
  const result = mutateVisualWidgetStructure(widget, op, { now: NOW });
  assert.deepEqual([widget, op], [kept, asked], 'neither the widget nor the request is written to');
  assertSound(result, widget);
  return result;
};

const refused = (widget, op, reason) => {
  const result = mutateVisualWidgetStructure(widget, op, { now: NOW });
  assert.equal(result.ok, false, `must be refused: ${reason}`);
  assert.equal(result.reason, reason, result.error);
  assert.equal(typeof result.error === 'string' && result.error.length > 0, true);
  assert.equal('widget' in result, false);
};

const sides = () => make({
  widgetType: 'compare',
  sides: [
    { heading: '하늘테크', badge: '추천', tone: 'good', summary: '빠르다', points: ['1,280만 원', '2주'] },
    { heading: '바다상사', points: ['1,150만 원'] },
  ],
  verdict: '하늘로 간다',
});
const matrix = () => make({
  widgetType: 'compare', variant: 'matrix', columns: ['하늘', '바다'],
  rows: [{ label: '가격', cells: ['1,280', '1,150'], recommended: true, cardId: 'card-1' }, { label: '납기', cells: [{ text: '2주', tone: 'good' }, '3주'] }],
});
const quadrant = () => make({
  widgetType: 'compare', variant: 'quadrant', xLabel: '효과', yLabel: '쉬움', quadrants: ['가', '나', '다', '라'],
  points: [{ label: '자동화', x: 80, y: 70, cardId: 'card-1' }, { label: '이전', x: 20, y: 30, tone: 'warn' }],
});
const bar = () => make({
  widgetType: 'chart', unit: '만 원', max: 2000,
  items: [{ label: '하늘', value: 1280, caption: '설치 별도', tone: 'good', cardId: 'card-1' }, { label: '바다', valueText: '미정' }, { label: '강산' }],
});
const metrics = () => make({
  widgetType: 'chart', variant: 'metrics',
  items: [{ label: '매출', value: '3.2억', delta: '+4%', caption: '지난달보다', tone: 'good' }, { label: '미수', value: '900만', delta: '3곳', cardId: 'card-1' }, { label: '상태', value: '확인 중' }],
});
const flow = () => make({
  widgetType: 'diagram',
  nodes: [{ id: 'a', label: '견적', sublabel: '두 곳', tone: 'good', cardId: 'card-1' }, { id: 'b', label: '발주', tone: 'primary' }, { id: 'c', label: '설치' }, { id: 'd', label: '보류', tone: 'bad' }],
  edges: [{ from: 'a', to: 'b', label: '승인' }, { from: 'b', to: 'c' }, { from: 'b', to: 'd', label: '반려' }],
});
const timeline = () => make({
  widgetType: 'diagram', variant: 'timeline',
  items: [{ time: '10월', title: '견적', detail: '두 곳', status: 'done', cardId: 'card-1' }, { title: '발주', detail: '하늘테크', status: 'active' }, { title: '설치', status: 'blocked' }],
});
const layers = () => make({
  widgetType: 'diagram', variant: 'layers',
  layers: [{ title: '화면', tone: 'primary', items: ['책상', '카드', '채팅', '설정'], cardId: 'card-1' }, { title: '저장', items: ['파일'] }],
});
const artboard = () => make({
  widgetType: 'diagram', variant: 'artboard', footer: '아래 글',
  panels: [
    { title: '받기', eyebrow: '첫째', tone: 'primary', rules: [{ key: '칸', value: '셋' }] },
    { title: '고르기', svg: { viewBox: '0 0 10 10', children: [{ tag: 'rect', attrs: { x: 1, y: 1, width: 4, height: 4 } }] } },
  ],
});
const approval = () => make({ widgetType: 'approval', headline: '하늘테크 발주', approveLabel: '발주' });

test('each kind lists the shapes a person can choose, and an approval has none', () => {
  const ids = Object.fromEntries(Object.keys(VISUAL_WIDGET_VARIANTS).map(type => [type, listVisualWidgetVariants(type).map(variant => variant.id)]));
  assert.deepEqual(ids, { compare: ['side-by-side', 'matrix', 'quadrant'], chart: ['bar', 'metrics'], diagram: ['flow', 'timeline', 'layers'], approval: [] });
  assert.deepEqual(listVisualWidgetVariants('chart').map(variant => variant.label), ['막대', 'KPI']);
  assert.deepEqual(listVisualWidgetVariants('compare').map(variant => variant.label), ['나란히', '매트릭스', '사분면']);
  assert.deepEqual(listVisualWidgetVariants('diagram').map(variant => variant.label), ['흐름도', '타임라인', '계층']);
  for (const type of ['nope', '', null, undefined, 3, 'constructor', '__proto__', 'toString']) assert.deepEqual(listVisualWidgetVariants(type), []);
  for (const list of [VISUAL_WIDGET_VARIANTS, ...Object.values(VISUAL_WIDGET_VARIANTS), ...Object.values(VISUAL_WIDGET_VARIANTS).flat(), listVisualWidgetVariants('nope')]) {
    assert.equal(Object.isFrozen(list), true);
  }
});

test('compare: every way between side by side, matrix and quadrant keeps what it can and names what it cannot', () => {
  const table = convert(sides(), 'matrix');
  assert.deepEqual([table.widget.variant, table.changed, table.widget.updatedAt], ['matrix', true, NOW]);
  assert.deepEqual(table.widget.columns, ['하늘테크', '바다상사']);
  assert.deepEqual(table.widget.rows.map(row => [row.label, ...row.cells.map(cell => cell.text)]), [['요약', '빠르다', '-'], ['항목 1', '1,280만 원', '1,150만 원'], ['항목 2', '2주', '-']]);
  assert.deepEqual(table.lossyFields, ['sides[].badge', 'sides[].tone', 'verdict']);
  assert.deepEqual(convert(sides(), 'table').widget.rows, table.widget.rows, 'the other name of a matrix');

  const pair = convert(matrix(), 'side-by-side');
  assert.deepEqual(pair.widget.sides.map(side => [side.heading, ...side.points]), [['하늘', '가격: 1,280', '납기: 2주'], ['바다', '가격: 1,150', '납기: 3주']]);
  assert.deepEqual([pair.widget.left, pair.widget.right], pair.widget.sides, 'both names of a side say the same');
  assert.deepEqual(pair.lossyFields, ['rows[].cardId', 'rows[].cells[].tone', 'rows[].recommended']);
  const wide = convert(make({ widgetType: 'compare', variant: 'matrix', columns: ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ'], rows: Array.from({ length: 8 }, (_, i) => ({ label: `줄 ${i}`, cells: ['1', '2', '3', ''] })) }), 'side-by-side');
  assert.deepEqual([wide.widget.sides.length, wide.widget.center.heading, wide.widget.sides[0].points.length, wide.lossyFields], [3, 'ㄴ', 6, ['columns[3..5]', 'rows[6..11]']]);
  const narrow = convert(make({ widgetType: 'compare', variant: 'matrix', columns: ['하늘'], rows: [{ label: '가격', cells: [''] }] }), 'side-by-side');
  assert.deepEqual(narrow.widget.sides.map(side => [side.heading, ...side.points]), [['하늘', '가격: -'], ['안 B', '항목 1']]);

  const spots = convert(sides(), 'quadrant');
  assert.deepEqual(spots.widget.points.map(point => [point.label, point.x, point.y]), [['하늘테크', 25, 75], ['바다상사', 75, 25]]);
  assert.deepEqual([spots.widget.xLabel, spots.widget.yLabel, spots.widget.quadrants.length], ['영향도', '실행 용이성', 4]);
  assert.deepEqual(spots.lossyFields, ['sides[].badge', 'sides[].points', 'sides[].summary', 'verdict']);
  const rowSpots = convert(matrix(), 'quadrant');
  assert.deepEqual(rowSpots.widget.points.map(point => [point.label, point.cardId]), [['가격', 'card-1'], ['납기', '']]);
  assert.deepEqual(rowSpots.lossyFields, ['columns', 'rows[].cells', 'rows[].recommended']);

  const listed = convert(quadrant(), 'matrix');
  assert.deepEqual(listed.widget.columns, ['효과', '쉬움', '영역']);
  assert.deepEqual(listed.widget.rows.map(row => [row.label, row.cardId, ...row.cells.map(cell => cell.text)]), [['자동화', 'card-1', '80', '70', '나'], ['이전', '', '20', '30', '다']]);
  assert.deepEqual(listed.lossyFields, ['points[].tone', 'quadrants']);
  const halves = convert(quadrant(), 'side-by-side');
  assert.deepEqual(halves.widget.sides.map(side => [side.heading, ...side.points]), [['효과 높음', '자동화 (80, 70)'], ['효과 낮음', '이전 (20, 30)']]);
  assert.deepEqual(halves.lossyFields, ['points[].cardId', 'points[].tone', 'quadrants', 'yLabel']);
  const crowd = convert(make({ widgetType: 'compare', variant: 'quadrant', points: Array.from({ length: 5 }, (_, i) => ({ label: `점 ${i}`, x: 90, y: i * 20 })) }), 'side-by-side');
  assert.deepEqual(crowd.widget.sides.map(side => side.points.length), [3, 2], 'points of one half are shared out instead of leaving a side empty');
  assert.doesNotMatch(JSON.stringify(crowd.widget.sides.map(side => side.heading)), /높음|낮음/, 'and no side is called low when nothing is');
});

test('compare: a quadrant made from any number of names has no two points on one spot and no label over another', () => {
  for (const name of ['짧', '항목 이름 열자쯤', 'Long latin']) {
    for (let count = 1; count <= 12; count += 1) {
      const rows = Array.from({ length: count }, (_, i) => ({ label: `${i + 1}${name}`, cells: ['1'] }));
      const { widget } = convert(make({ widgetType: 'compare', variant: 'matrix', columns: ['값'], rows }), 'quadrant');
      assert.equal(new Set(widget.points.map(point => `${point.x}/${point.y}`)).size, count);
    }
  }
});

test('chart: a bar chart and KPI tiles turn into each other with their units, and an unknown figure stays unknown', () => {
  for (const alias of ['metrics', 'kpi', 'metric', 'kpi-grid', ' KPI ']) assert.equal(convert(bar(), alias).widget.variant, 'metrics');
  const tiles = convert(bar(), 'kpi');
  assert.deepEqual(tiles.widget.items.map(item => [item.label, item.value, item.delta, item.caption, item.tone, item.cardId]), [
    ['하늘', '1,280만 원', '설치 별도', '', 'good', 'card-1'], ['바다', '미정', '', '', 'primary', ''], ['강산', '-', '', '', 'primary', ''],
  ]);
  assert.deepEqual(tiles.lossyFields, ['items[].value', 'max', 'unit']);

  const back = convert(tiles.widget, 'bar');
  assert.deepEqual(back.widget.items.map(item => [item.label, item.value, item.valueText, item.caption, item.tone, item.cardId]), [
    ['하늘', 12_800_000, '1,280만 원', '설치 별도', 'good', 'card-1'], ['바다', null, '미정', '', 'primary', ''], ['강산', null, '', '', 'primary', ''],
  ]);
  const bars = convert(metrics(), 'bar');
  assert.deepEqual(bars.widget.items.map(item => [item.value, item.valueText, item.caption]), [[320_000_000, '3.2억', '지난달보다'], [9_000_000, '900만', '3곳'], [null, '확인 중', '']]);
  assert.deepEqual(bars.lossyFields, ['items[].delta'], 'only the tile that had both loses one');
  const many = make({ widgetType: 'chart', variant: 'metrics', items: Array.from({ length: 10 }, (_, i) => ({ label: `지표 ${i}`, value: String(i) })) });
  assert.deepEqual(convert(many, 'bar').lossyFields, ['overflowCount']);
});

test('diagram: every way between flow, timeline and layers', () => {
  const line = convert(flow(), 'timeline');
  assert.deepEqual(line.widget.items.map(item => [item.title, item.detail, item.status, item.cardId]), [['견적', '두 곳', 'done', 'card-1'], ['발주', '', 'active', ''], ['설치', '', 'pending', ''], ['보류', '', 'blocked', '']]);
  assert.deepEqual(line.lossyFields, ['edges']);
  const written = make({ widgetType: 'diagram', nodes: [{ id: 'c', label: '설치' }, { id: 'a', label: '견적' }, { id: 'b', label: '발주' }], edges: [{ from: 'b', to: 'c' }, { from: 'a', to: 'b' }] });
  assert.deepEqual(convert(written, 'timeline').widget.items.map(item => item.title), ['견적', '발주', '설치'], 'in the order of the work, not the order it was written in');
  const long = make({ widgetType: 'diagram', nodes: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, label: `단계 ${i}` })) });
  assert.deepEqual([convert(long, 'timeline').widget.items.length, convert(long, 'timeline').lossyFields], [8, ['nodes[8..15]']]);

  const chain = convert(timeline(), 'flow');
  assert.deepEqual(chain.widget.nodes.map(node => [node.id, node.label, node.sublabel, node.tone, node.cardId]), [['n-1', '견적', '10월', 'good', 'card-1'], ['n-2', '발주', '하늘테크', 'primary', ''], ['n-3', '설치', '', 'bad', '']]);
  assert.deepEqual(chain.widget.edges.map(edge => `${edge.from}>${edge.to}`), ['n-1>n-2', 'n-2>n-3']);
  assert.deepEqual(chain.lossyFields, ['items[].detail']);
  const single = make({ widgetType: 'diagram', variant: 'timeline', items: [{ title: '견적' }] });
  assert.deepEqual(convert(single, 'flow').widget.nodes.map(node => node.label), ['견적', '항목 2'], 'a flow stands on two steps');

  const ranks = convert(flow(), 'layers');
  assert.deepEqual(ranks.widget.layers.map(layer => [layer.title, layer.items, layer.tone]), [['견적', ['견적'], 'good'], ['발주', ['발주'], 'primary'], ['설치', ['설치', '보류'], 'neutral']]);
  assert.deepEqual(ranks.lossyFields, ['edges', 'nodes[].sublabel', 'nodes[].tone']);
  const deep = make({ widgetType: 'diagram', nodes: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `단계 ${i}` })), edges: Array.from({ length: 7 }, (_, i) => ({ from: `s${i}`, to: `s${i + 1}` })) });
  assert.deepEqual([convert(deep, 'layers').widget.layers.length, convert(deep, 'layers').lossyFields], [6, ['edges', 'nodes[]']]);

  const stacked = convert(layers(), 'flow');
  assert.deepEqual(stacked.widget.nodes.map(node => [node.label, node.sublabel, node.tone, node.cardId]), [['화면', '책상 · 카드 · 채팅', 'primary', 'card-1'], ['저장', '파일', 'neutral', '']]);
  assert.deepEqual(stacked.lossyFields, ['layers[].items[3..5]']);
  const one = make({ widgetType: 'diagram', variant: 'layers', layers: [{ title: '화면', items: ['책상', '카드'] }] });
  assert.deepEqual(convert(one, 'flow').widget.nodes.map(node => [node.label, node.sublabel]), [['화면', '카드'], ['책상', '']]);

  const steps = convert(timeline(), 'layers');
  assert.deepEqual(steps.widget.layers.map(layer => [layer.title, layer.items, layer.tone]), [['견적', ['10월', '두 곳'], 'good'], ['발주', ['하늘테크'], 'primary'], ['설치', [], 'bad']]);
  assert.deepEqual(steps.lossyFields, []);
  const told = convert(layers(), 'timeline');
  assert.deepEqual(told.widget.items.map(item => [item.title, item.detail, item.status, item.cardId]), [['화면', '책상, 카드, 채팅, 설정', 'active', 'card-1'], ['저장', '파일', 'pending', '']]);
  assert.deepEqual(told.lossyFields, []);
});

test('diagram: a free drawing becomes a flow, a timeline or layers by the names of its panels', () => {
  assert.deepEqual(convert(artboard(), 'flow').widget.nodes.map(node => [node.label, node.sublabel, node.tone]), [['받기', '첫째', 'primary'], ['고르기', '', 'neutral']]);
  assert.deepEqual(convert(artboard(), 'timeline').widget.items.map(item => [item.title, item.detail, item.status]), [['받기', '첫째', 'active'], ['고르기', '', 'pending']]);
  assert.deepEqual(convert(artboard(), 'layers').widget.layers.map(layer => [layer.title, layer.items]), [['받기', ['첫째']], ['고르기', []]]);
  assert.deepEqual(convert(artboard(), 'flow').lossyFields, ['footer', 'panels[].rules', 'panels[].svg']);
  const drawing = make({ widgetType: 'diagram', variant: 'artboard', svg: { viewBox: '0 0 10 10', children: [{ tag: 'rect', attrs: { x: 1, y: 1, width: 4, height: 4 } }] } });
  assert.deepEqual([convert(drawing, 'flow').widget.nodes.map(node => node.label), convert(drawing, 'flow').lossyFields], [['견적', '항목 2'], ['svg']]);
});

test('a shape that is already there changes nothing, and other drawings of a flow are flows', () => {
  for (const [widget, variant] of [[sides(), 'side-by-side'], [matrix(), 'matrix'], [bar(), 'bar'], [metrics(), 'kpi'], [flow(), 'flow'], [layers(), 'layers']]) {
    assert.deepEqual(convert(widget, variant), { ok: true, widget, changed: false, lossyFields: [] });
  }
  for (const variant of ['graph', 'layered', 'sequence']) {
    const drawn = make({ ...flow(), variant });
    const result = convert(drawn, 'flow');
    assert.deepEqual([result.changed, result.lossyFields], [true, []]);
    assert.deepEqual(stable(result.widget), stable({ ...drawn, variant: 'flow' }));
  }
});

test('words that had to be cut on the way are named, not lost in silence', () => {
  const heading = '가'.repeat(48), point = '나'.repeat(96);
  const result = convert(make({ widgetType: 'compare', sides: [{ heading, points: [point] }, { heading: '바다', points: ['짧다'] }] }), 'matrix');
  assert.deepEqual(result.lossyFields, ['sides[].heading', 'sides[].points']);
  const told = make({ widgetType: 'diagram', variant: 'timeline', items: [{ title: '다'.repeat(60), detail: '라'.repeat(100) }, { title: '발주' }] });
  assert.deepEqual(convert(told, 'layers').lossyFields, ['items[].detail', 'items[].title']);
});

test('side by side: a third side comes and goes, and both names of a side stay the same', () => {
  const three = edit(sides(), { kind: 'add-side' });
  assert.deepEqual(three.widget.sides.map(side => side.heading), ['하늘테크', '바다상사', '안 C']);
  assert.deepEqual([three.widget.left, three.widget.center, three.widget.right], three.widget.sides);
  assert.deepEqual([three.changed, three.focusPath, three.widget.updatedAt], [true, ['sides', 2, 'heading'], NOW]);
  const first = edit(sides(), { kind: 'add-side', index: 0, heading: '강산' });
  assert.deepEqual([first.widget.sides.map(side => side.heading), first.focusPath], [['강산', '하늘테크', '바다상사'], ['sides', 0, 'heading']]);
  refused(three.widget, { kind: 'add-side' }, 'max-bound');
  assert.deepEqual(edit(three.widget, { kind: 'remove-side', index: 1 }).widget.sides.map(side => side.heading), ['하늘테크', '안 C']);
  const two = edit(three.widget, { kind: 'remove-side' }).widget;
  assert.deepEqual([two.sides.map(side => side.heading), 'center' in two], [['하늘테크', '바다상사'], false], 'the last side when none is named');
  refused(two, { kind: 'remove-side' }, 'min-bound');
  refused(three.widget, { kind: 'remove-side', index: 3 }, 'invalid-target');

  const added = edit(sides(), { kind: 'add-side-point', sideIndex: 1 });
  assert.deepEqual([added.widget.sides[1].points, added.focusPath], [['1,150만 원', '항목 2'], ['sides', 1, 'points', 1]]);
  assert.deepEqual(edit(sides(), { kind: 'add-side-point', sideIndex: 0, pointIndex: 0, text: '새 글' }).widget.sides[0].points, ['새 글', '1,280만 원', '2주']);
  refused(sides(), { kind: 'add-side-point' }, 'invalid-target');
  let full = sides();
  for (let i = 1; i < 6; i += 1) full = edit(full, { kind: 'add-side-point', sideIndex: 1 }).widget;
  assert.equal(new Set(full.sides[1].points).size, 6);
  refused(full, { kind: 'add-side-point', sideIndex: 1 }, 'max-bound');
  assert.deepEqual(edit(sides(), { kind: 'remove-side-point', sideIndex: 0, pointIndex: 0 }).widget.sides[0].points, ['2주']);
  refused(sides(), { kind: 'remove-side-point', sideIndex: 1 }, 'min-bound');
  const told = edit(edit(sides(), { kind: 'remove-side-point', sideIndex: 0 }).widget, { kind: 'remove-side-point', sideIndex: 0 });
  assert.deepEqual([told.widget.sides[0].points, told.widget.sides[0].summary], [[], '빠르다'], 'a side with a summary can stand without a line');

  assert.equal(edit(sides(), { kind: 'set-side-tone', sideIndex: 1, tone: 'warn' }).widget.right.tone, 'warn');
  refused(sides(), { kind: 'set-side-tone', sideIndex: 1, tone: 'loud' }, 'invalid-op');
});

test('matrix: a column goes through every row, and a row has a cell for every column', () => {
  const wide = edit(matrix(), { kind: 'add-column', index: 1, label: '강산' });
  assert.deepEqual([wide.widget.columns, wide.focusPath], [['하늘', '강산', '바다'], ['columns', 1]]);
  assert.deepEqual(wide.widget.rows.map(row => row.cells.map(cell => cell.text)), [['1,280', '-', '1,150'], ['2주', '-', '3주']]);
  const back = edit(wide.widget, { kind: 'remove-column', index: 1 });
  assert.deepEqual(stable(back.widget), stable(matrix()));
  let columns = matrix();
  while (columns.columns.length < 6) columns = edit(columns, { kind: 'add-column' }).widget;
  assert.equal(new Set(columns.columns).size, 6);
  refused(columns, { kind: 'add-column' }, 'max-bound');
  const one = edit(matrix(), { kind: 'remove-column' }).widget;
  assert.deepEqual([one.columns, one.rows.map(row => row.cells.length)], [['하늘'], [1, 1]]);
  refused(one, { kind: 'remove-column' }, 'min-bound');

  const row = edit(matrix(), { kind: 'add-row', index: 0 });
  assert.deepEqual([row.widget.rows[0], row.focusPath], [{ label: '항목 3', recommended: false, cardId: '', cells: [{ text: '-', tone: 'neutral' }, { text: '-', tone: 'neutral' }] }, ['rows', 0, 'label']]);
  let rows = matrix();
  while (rows.rows.length < 12) rows = edit(rows, { kind: 'add-row' }).widget;
  refused(rows, { kind: 'add-row' }, 'max-bound');
  const last = edit(matrix(), { kind: 'remove-row', index: 0 }).widget;
  assert.deepEqual(last.rows.map(each => each.label), ['납기']);
  refused(last, { kind: 'remove-row' }, 'min-bound');

  assert.deepEqual(edit(matrix(), { kind: 'toggle-row-recommended', rowIndex: 0 }).widget.rows.map(each => each.recommended), [false, false]);
  assert.deepEqual(edit(matrix(), { kind: 'toggle-row-recommended', rowIndex: 1 }).widget.rows.map(each => each.recommended), [true, true]);
  assert.equal(edit(matrix(), { kind: 'set-cell-tone', rowIndex: 0, colIndex: 1, tone: 'bad' }).widget.rows[0].cells[1].tone, 'bad');
  for (const op of [{ rowIndex: 9, colIndex: 0 }, { rowIndex: 0, colIndex: 9 }, { colIndex: 0 }]) refused(matrix(), { kind: 'set-cell-tone', tone: 'bad', ...op }, 'invalid-target');
  refused(matrix(), { kind: 'toggle-row-recommended', rowIndex: -1 }, 'invalid-target');
});

test('quadrant: points come, move and go inside the picture', () => {
  const added = edit(quadrant(), { kind: 'add-point', label: '교육' });
  const point = added.widget.points[2];
  assert.deepEqual([point.label, point.id, added.addedId, added.focusPath], ['교육', added.addedId, added.addedId, ['points', 2, 'label']]);
  assert.equal(quadrant().points.some(other => other.id === added.addedId), false);
  assert.equal(quadrant().points.some(other => other.x === point.x && other.y === point.y), false, 'not on top of another point');
  const placed = edit(quadrant(), { kind: 'add-point', x: 140, y: -3, tone: 'bad' }).widget.points[2];
  assert.deepEqual([placed.x, placed.y, placed.tone], [100, 0, 'bad']);
  let full = quadrant();
  while (full.points.length < 12) full = mutateVisualWidgetStructure(full, { kind: 'add-point' }).widget;
  assert.deepEqual([new Set(full.points.map(each => each.id)).size, new Set(full.points.map(each => `${each.x}/${each.y}`)).size], [12, 12]);
  assert.equal(auditWidgetInnerSpecGeometry(full).ok, true);
  refused(full, { kind: 'add-point' }, 'max-bound');

  const moved = edit(quadrant(), { kind: 'update-point', id: 'q-2', x: '45', y: 101, label: '이사', tone: 'good' }).widget.points[1];
  assert.deepEqual([moved.label, moved.x, moved.y, moved.tone], ['이사', 45, 100, 'good']);
  assert.equal(edit(quadrant(), { kind: 'update-point', index: 0, y: 5 }).widget.points[0].x, 80, 'only what was asked');
  for (const x of ['', 'abc', NaN, Infinity, null, {}, true]) refused(quadrant(), { kind: 'update-point', index: 0, x }, 'invalid-op');
  refused(quadrant(), { kind: 'update-point', id: 'q-9', x: 1 }, 'invalid-target');
  refused(quadrant(), { kind: 'update-point', x: 1 }, 'invalid-target');
  refused(quadrant(), { kind: 'update-point', index: 0, label: '  ' }, 'invalid-op');
  assert.deepEqual(edit(quadrant(), { kind: 'remove-point', id: 'q-1' }).widget.points.map(each => each.label), ['이전']);
  refused(edit(quadrant(), { kind: 'remove-point' }).widget, { kind: 'remove-point' }, 'min-bound');

  const named = edit(quadrant(), { kind: 'update-axes', xLabel: '비용', quadrants: ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ'] }).widget;
  assert.deepEqual([named.xLabel, named.yLabel, named.quadrants], ['비용', '쉬움', ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ']]);
  refused(quadrant(), { kind: 'update-axes', quadrants: ['하나'] }, 'invalid-op');
  refused(quadrant(), { kind: 'update-axes' }, 'invalid-op');
  for (const name of ['', '  ', '\u0000\n', {}, [], true, 3, null]) {
    refused(quadrant(), { kind: 'update-axes', xLabel: name }, 'invalid-op');
    refused(quadrant(), { kind: 'update-axes', xLabel: '비용', yLabel: name }, 'invalid-op');
  }
  for (const name of [{}, true, 3, null, undefined]) refused(quadrant(), { kind: 'update-axes', quadrants: ['ㄱ', 'ㄴ', 'ㄷ', name] }, 'invalid-op');
  for (const quadrants of [new Array(4), null, '가나다라']) refused(quadrant(), { kind: 'update-axes', quadrants }, 'invalid-op');
  assert.deepEqual(edit(quadrant(), { kind: 'update-axes', quadrants: ['ㄱ', '', ' ', 'ㄹ'] }).widget.quadrants, ['ㄱ', '', '', 'ㄹ'], 'a corner may go without a name');
});

test('chart: items come, change and go in bars and in tiles', () => {
  const added = edit(bar(), { kind: 'add-item' });
  assert.deepEqual([added.widget.items[3].value, added.widget.items[3].valueText, added.focusPath], [null, '', ['items', 3, 'label']], 'no figure nobody wrote');
  const written = edit(bar(), { kind: 'add-item', index: 0, label: '새 안', value: '1,300만 원' }).widget.items[0];
  assert.deepEqual([written.label, written.value, written.valueText], ['새 안', 1300, ''], 'read in the unit of the chart');
  assert.deepEqual(edit(bar(), { kind: 'update-item', index: 1, value: 900 }).widget.items[1], { ...bar().items[1], value: 900, valueText: '' }, 'the old words go with the old figure');
  assert.deepEqual([null, '', '미정'].map(value => { const item = edit(bar(), { kind: 'update-item', index: 0, value }).widget.items[0]; return [item.value, item.valueText]; }), [[null, ''], [null, ''], [null, '미정']]);
  for (const value of [NaN, {}, true]) refused(bar(), { kind: 'update-item', index: 0, value }, 'invalid-op');
  refused(bar(), { kind: 'update-item', value: 1 }, 'invalid-target');
  refused(bar(), { kind: 'update-item', index: 0, label: '' }, 'invalid-op');
  assert.equal(edit(bar(), { kind: 'set-unit', unit: '원' }).widget.unit, '원');
  assert.equal(edit(bar(), { kind: 'set-unit', unit: '' }).widget.unit, '');
  refused(bar(), { kind: 'set-unit' }, 'invalid-op');
  refused(metrics(), { kind: 'set-unit', unit: '원' }, 'invalid-op');

  const tile = edit(metrics(), { kind: 'add-item' });
  assert.deepEqual(tile.widget.items[3], { label: '항목 4', value: '-', delta: '', caption: '', tone: 'neutral', cardId: '' });
  const pair = make({ widgetType: 'chart', variant: 'metrics', items: [{ label: '항목 1', value: '-' }, { label: '항목 2', value: '-' }] });
  for (const [value, expected] of [[undefined, '-'], ['', '-'], [null, '-'], [0, '0'], ['0', '0']]) {
    const item = edit(pair, value === undefined ? { kind: 'add-item' } : { kind: 'add-item', value }).widget.items[2];
    assert.deepEqual([item.label, item.value], ['항목 3', expected]);
  }
  assert.deepEqual(edit(metrics(), { kind: 'update-item', index: 0, value: 12, tone: 'warn', delta: '-1%' }).widget.items[0], { ...metrics().items[0], value: '12', tone: 'warn', delta: '-1%' });
  assert.equal(edit(metrics(), { kind: 'update-item', index: 0, value: '' }).widget.items[0].value, '-', 'a tile without a figure stays');
  for (const start of [bar(), metrics()]) {
    let full = start;
    while (full.items.length < 8) full = edit(full, { kind: 'add-item' }).widget;
    assert.equal(new Set(full.items.map(item => item.label)).size, 8);
    refused(full, { kind: 'add-item' }, 'max-bound');
    let few = start;
    while (few.items.length > 1) few = edit(few, { kind: 'remove-item' }).widget;
    assert.equal(few.items[0].label, start.items[0].label, 'the last one goes when none is named');
    refused(few, { kind: 'remove-item' }, 'min-bound');
  }
});

test('flow: a removed step leaves its neighbours joined, and a branch keeps its word', () => {
  const pairs = widget => widget.edges.map(edge => `${edge.from}>${edge.to}${edge.label ? `:${edge.label}` : ''}`);
  const added = edit(flow(), { kind: 'add-node', afterNodeId: 'a', label: '검토', sublabel: '하루', tone: 'warn' });
  assert.deepEqual([added.addedId, added.focusPath, added.widget.nodes[1]], ['n-5', ['nodes', 1, 'label'], { id: 'n-5', label: '검토', sublabel: '하루', tone: 'warn', cardId: '' }]);
  assert.deepEqual(pairs(added.widget), [...pairs(flow()), 'a>n-5']);
  const loose = edit(flow(), { kind: 'add-node' });
  assert.deepEqual([loose.widget.nodes[4].label, pairs(loose.widget)], ['항목 5', pairs(flow())], 'joined only when asked');
  refused(flow(), { kind: 'add-node', afterNodeId: 'zz' }, 'invalid-target');

  assert.deepEqual(pairs(edit(flow(), { kind: 'remove-node', id: 'b' }).widget), ['a>c', 'a>d']);
  const round = make({ widgetType: 'diagram', nodes: [{ id: 'a', label: '가' }, { id: 'b', label: '나' }, { id: 'c', label: '다' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }] });
  assert.deepEqual(pairs(edit(round, { kind: 'remove-node', id: 'b' }).widget), ['a>c'], 'no step to itself and no second line');
  const two = edit(edit(flow(), { kind: 'remove-node', id: 'c' }).widget, { kind: 'remove-node', id: 'd' }).widget;
  refused(two, { kind: 'remove-node', id: 'a' }, 'min-bound');
  refused(flow(), { kind: 'remove-node' }, 'invalid-target');
  refused(flow(), { kind: 'remove-node', id: 'zz' }, 'invalid-target');
  assert.deepEqual(edit(flow(), { kind: 'update-node', id: 'c', label: '시공', sublabel: '', tone: 'good' }).widget.nodes[2], { id: 'c', label: '시공', sublabel: '', tone: 'good', cardId: '' });
  refused(flow(), { kind: 'update-node', id: 'c', label: '\u0007' }, 'invalid-op');

  const branch = edit(flow(), { kind: 'add-edge', from: 'a', to: 'd', label: '거절' });
  assert.deepEqual([pairs(branch.widget).at(-1), branch.focusPath], ['a>d:거절', ['edges', 3, 'label']]);
  assert.deepEqual(pairs(edit(flow(), { kind: 'add-edge', from: 'a', to: 'b', label: '긴급' }).widget).at(-1), 'a>b:긴급', 'a second way between the same two steps');
  refused(flow(), { kind: 'add-edge', from: 'a', to: 'b', label: ' 승인 ' }, 'duplicate');
  refused(flow(), { kind: 'add-edge', from: 'a', to: 'a' }, 'invalid-target');
  refused(flow(), { kind: 'add-edge', from: 'a', to: 'zz' }, 'invalid-target');
  refused(flow(), { kind: 'add-edge', from: 'a' }, 'invalid-target');
  assert.deepEqual(pairs(edit(flow(), { kind: 'update-edge', edgeIndex: 2, label: '취소' }).widget)[2], 'b>d:취소');
  assert.deepEqual(pairs(edit(flow(), { kind: 'update-edge', edgeIndex: 0, label: '' }).widget)[0], 'a>b');
  assert.deepEqual(pairs(edit(flow(), { kind: 'update-edge', edgeIndex: 0, to: 'd' }).widget)[0], 'a>d:승인');
  refused(flow(), { kind: 'update-edge', edgeIndex: 0, to: 'a' }, 'invalid-target');
  refused(flow(), { kind: 'update-edge', edgeIndex: 9, label: '가' }, 'invalid-target');
  refused(branch.widget, { kind: 'update-edge', edgeIndex: 3, from: 'b', label: '반려' }, 'duplicate');
  assert.deepEqual(pairs(edit(flow(), { kind: 'remove-edge', edgeIndex: 1 }).widget), ['a>b:승인', 'b>d:반려']);
  assert.deepEqual(pairs(edit(flow(), { kind: 'remove-edge', from: 'b', to: 'd' }).widget), ['a>b:승인', 'b>c']);
  refused(flow(), { kind: 'remove-edge' }, 'invalid-target');
  for (const variant of ['graph', 'layered', 'sequence']) assert.equal(edit(make({ ...flow(), variant }), { kind: 'add-node' }).widget.variant, variant);
});

test('flow: the seventeenth step and the thirty-third line are refused, not dropped', () => {
  const nodes = Array.from({ length: 16 }, (_, i) => ({ id: `s${i}`, label: `단계 ${i}` }));
  const edges = [];
  for (let a = 0; a < 16 && edges.length < 32; a += 1) for (let b = a + 1; b < 16 && edges.length < 32; b += 4) edges.push({ from: `s${a}`, to: `s${b}` });
  assert.equal(edges.length, 32);
  const full = make({ widgetType: 'diagram', nodes, edges });
  refused(full, { kind: 'add-node' }, 'max-bound');
  refused(full, { kind: 'add-edge', from: 's15', to: 's0' }, 'max-bound');
  const room = make({ widgetType: 'diagram', nodes: nodes.slice(0, 15), edges: [...edges.filter(edge => edge.to !== 's15'), ...edges.map(edge => ({ ...edge, label: '또' })).filter(edge => edge.to !== 's15')].slice(0, 32) });
  refused(room, { kind: 'add-node', afterNodeId: 's0' }, 'max-bound');
  assert.equal(mutateVisualWidgetStructure(room, { kind: 'add-node' }).widget.nodes.length, 16);
  assert.equal(mutateVisualWidgetStructure(full, { kind: 'remove-node', id: 's5' }).widget.edges.length <= 32, true);
});

test('timeline and layers: steps, states, layers and chips', () => {
  const step = edit(timeline(), { kind: 'add-item', time: '12월' });
  assert.deepEqual([step.widget.items[3], step.focusPath], [{ id: step.addedId, time: '12월', title: '항목 4', detail: '', status: 'pending', cardId: '' }, ['items', 3, 'title']], 'a new step is not already done');
  assert.equal(edit(timeline(), { kind: 'update-item', index: 2, status: 'done', detail: '끝' }).widget.items[2].status, 'done');
  refused(timeline(), { kind: 'update-item', index: 2, status: 'finished' }, 'invalid-op');
  refused(timeline(), { kind: 'update-item', index: 2, title: '' }, 'invalid-op');
  let long = timeline();
  while (long.items.length < 8) long = edit(long, { kind: 'add-item' }).widget;
  assert.equal(new Set(long.items.map(item => item.id)).size, 8);
  refused(long, { kind: 'add-item' }, 'max-bound');
  let short = timeline();
  while (short.items.length > 1) short = edit(short, { kind: 'remove-item', index: 0 }).widget;
  refused(short, { kind: 'remove-item' }, 'min-bound');

  const layer = edit(layers(), { kind: 'add-layer', layerIndex: 1, title: '기억', tone: 'good' });
  assert.deepEqual([layer.widget.layers.map(each => each.title), layer.focusPath, layer.widget.layers[1].id], [['화면', '기억', '저장'], ['layers', 1, 'title'], layer.addedId]);
  let tall = layers();
  while (tall.layers.length < 6) tall = edit(tall, { kind: 'add-layer' }).widget;
  refused(tall, { kind: 'add-layer' }, 'max-bound');
  const single = edit(layers(), { kind: 'remove-layer' }).widget;
  assert.deepEqual(single.layers.map(each => each.title), ['화면']);
  refused(single, { kind: 'remove-layer' }, 'min-bound');
  assert.deepEqual(edit(layers(), { kind: 'update-layer', layerIndex: 1, title: '보관', tone: 'warn' }).widget.layers[1], { ...layers().layers[1], title: '보관', tone: 'warn' });
  refused(layers(), { kind: 'update-layer', title: '보관' }, 'invalid-target');
  const chip = edit(layers(), { kind: 'add-layer-chip', layerIndex: 1, text: '사진' });
  assert.deepEqual([chip.widget.layers[1].items, chip.focusPath], [['파일', '사진'], ['layers', 1, 'items', 1]]);
  let chips = layers();
  while (chips.layers[0].items.length < 6) chips = edit(chips, { kind: 'add-layer-chip', layerIndex: 0 }).widget;
  refused(chips, { kind: 'add-layer-chip', layerIndex: 0 }, 'max-bound');
  const bare = edit(layers(), { kind: 'remove-layer-chip', layerIndex: 1 }).widget;
  assert.deepEqual(bare.layers[1].items, []);
  refused(bare, { kind: 'remove-layer-chip', layerIndex: 1 }, 'min-bound');
});

test('the place that is given back after adding is a place the card opens for writing', () => {
  const cases = [
    [sides(), { kind: 'add-side' }], [sides(), { kind: 'add-side-point', sideIndex: 0 }], [matrix(), { kind: 'add-column' }], [matrix(), { kind: 'add-row' }],
    [bar(), { kind: 'add-item' }], [metrics(), { kind: 'add-item' }], [flow(), { kind: 'add-node', afterNodeId: 'd' }], [flow(), { kind: 'add-edge', from: 'a', to: 'c', label: '바로' }],
    [timeline(), { kind: 'add-item' }], [layers(), { kind: 'add-layer' }], [layers(), { kind: 'add-layer-chip', layerIndex: 0 }],
  ];
  for (const [widget, op] of cases) {
    const { widget: next, focusPath } = edit(widget, op);
    const { texts } = renderVisualWidget(createStrictMockDom().doc, next);
    assert.equal(texts.some(text => text.path.join('.') === focusPath.join('.')), true, `${op.kind}: ${focusPath.join('.')}`);
  }
});

test('an edit that says what is already there changes nothing, not even the time', () => {
  for (const [widget, op] of [
    [sides(), { kind: 'set-side-tone', sideIndex: 0, tone: 'good' }], [bar(), { kind: 'set-unit', unit: '만 원' }], [flow(), { kind: 'update-edge', edgeIndex: 0, label: '승인' }],
    [timeline(), { kind: 'update-item', index: 1, status: 'active' }], [quadrant(), { kind: 'update-point', index: 0, x: 80 }],
  ]) {
    const result = edit(widget, op);
    assert.deepEqual([result.changed, result.widget], [false, widget]);
  }
});

test('an approval is what was asked: neither its shape nor its structure is open', () => {
  for (const widget of [approval(), { ...approval(), widgetType: ' Approval ' }, { type: 'approval', headline: '발주' }, { widgetType: 'approval' }]) {
    for (const target of ['matrix', 'flow', 'receipt', 'kpi', '', undefined]) {
      assert.deepEqual(convertVisualWidgetVariant(widget, target), { ok: false, reason: 'approval-locked', error: '승인 카드는 구조를 변경할 수 없습니다.' });
    }
    for (const op of [{ kind: 'add-item' }, { kind: 'add-side' }, { kind: 'nope' }, null, undefined]) {
      assert.deepEqual(mutateVisualWidgetStructure(widget, op), { ok: false, reason: 'approval-locked', error: '승인 카드는 구조를 변경할 수 없습니다.' });
    }
  }
});

test('requests that make no sense are refused in words, never thrown', () => {
  const hostile = { get widgetType() { throw new Error('no'); } };
  const ring = { widgetType: 'compare' }; ring.self = ring;
  for (const widget of [null, undefined, 3, 'compare', [], {}, { widgetType: 'nope' }, { widgetType: 'compare', variant: 'matrix' }, hostile, ring]) {
    const converted = convertVisualWidgetVariant(widget, 'matrix');
    assert.deepEqual([converted.ok, converted.reason, typeof converted.error], [false, 'invalid-widget', 'string']);
    const mutated = mutateVisualWidgetStructure(widget, { kind: 'add-row' });
    assert.deepEqual([mutated.ok, mutated.reason, typeof mutated.error], [false, 'validation-failed', 'string']);
  }
  for (const target of ['bar', 'artboard', 'constructor', '__proto__', '', null, undefined, {}, 4]) assert.equal(convertVisualWidgetVariant(sides(), target).reason, 'unsupported-variant');
  assert.equal(convertVisualWidgetVariant(flow(), 'graph').reason, 'unsupported-variant');
  for (const op of [null, undefined, 'add-row', [], {}, { kind: 'constructor' }, { kind: '__proto__' }, { kind: 'toString' }, { kind: 'add-node' }, { kind: 3 }, { get kind() { throw new Error('no'); } }]) refused(matrix(), op, 'invalid-op');
  refused(matrix(), { kind: 'add-row', get label() { throw new Error('no'); } }, 'invalid-op');
  refused(artboard(), { kind: 'add-node' }, 'invalid-op');
  for (const index of [-1, 1.5, 9, '1', NaN, {}]) refused(matrix(), { kind: 'add-row', index }, 'invalid-target');
  assert.equal(convertVisualWidgetVariant(sides(), 'matrix', null).ok, true);
  assert.equal(mutateVisualWidgetStructure(sides(), { kind: 'add-side' }, null).ok, true);
});

test('words from outside stay words: no markup, no control characters, no half characters', () => {
  const hostile = '<img src=x onerror=alert(1)>\u0000\u202e\u0007';
  const expected = '<img src=x onerror=alert(1)>';
  assert.equal(edit(matrix(), { kind: 'add-row', label: hostile }).widget.rows[2].label, expected);
  assert.equal(edit(flow(), { kind: 'add-edge', from: 'a', to: 'c', label: `${hostile}` }).widget.edges[3].label, expected);
  assert.equal(edit(layers(), { kind: 'add-layer-chip', layerIndex: 0, text: '가\ud83d나\ude00\n다' }).widget.layers[0].items[4], '가나 다');
  const cut = edit(matrix(), { kind: 'add-column', label: `${'가'.repeat(38)}\u{1F600}\u{1F600}` }).widget.columns[2];
  assert.equal(cut.isWellFormed() && cut.length <= 40, true);
  // The strict document throws on innerHTML, outerHTML and insertAdjacentHTML.
  const drawn = renderVisualWidget(createStrictMockDom().doc, edit(matrix(), { kind: 'add-row', label: hostile }).widget);
  assert.equal(drawn.texts.some(text => text.text === expected), true);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  edit(matrix(), JSON.parse('{"kind":"add-row","label":"가","__proto__":{"polluted":1}}'));
  assert.equal({}.polluted, undefined);
});

test('what the card draws by itself is as it was, and the module reaches for nothing of the browser', () => {
  const specs = [
    { widgetType: 'compare', subtitle: '연 비용', left: { heading: '하늘', badge: '추천', summary: '싸다', points: ['가', '나'] }, right: { heading: '바다', points: ['다'] }, verdict: '하늘로' },
    { widgetType: 'compare', variant: 'matrix', columns: ['가격', '납기'], rows: [{ label: '하늘', cells: ['1,280', '2주'] }, { label: '바다', cells: ['1,150', ''] }] },
    { widgetType: 'chart', items: [{ label: '하늘', valueText: '미정', caption: '설치 별도' }, { label: '바다' }] },
    { widgetType: 'chart', variant: 'metrics', items: [{ label: '매출', value: '3.2억', delta: '+4%', caption: '지난달보다' }, { label: '미수', value: '900만' }] },
    { widgetType: 'diagram', nodes: [{ id: 'c', label: '설치' }, { id: 'a', label: '견적', sublabel: '두 곳' }, { id: 'b', label: '발주' }], edges: [{ from: 'b', to: 'c', label: '대기' }, { from: 'a', to: 'b' }] },
    { widgetType: 'diagram', variant: 'timeline', items: [{ time: '10월', title: '견적', detail: '두 곳' }, { title: '발주' }] },
    { widgetType: 'diagram', variant: 'layers', layers: [{ title: '화면', items: ['책상', '카드'] }, { title: '저장', items: ['파일'] }] },
  ];
  const drawn = specs.map(spec => renderVisualWidget(createStrictMockDom().doc, spec));
  assert.deepEqual(drawn.map(result => result.texts.length), [9, 8, 5, 6, 5, 4, 5]);
  for (const { element } of drawn) assert.equal(element.querySelectorAll('select, button, input').length, 0, 'no editing tools inside the picture');

  const code = readFileSync(new URL('../overlay/resources/EGDeskVisualWidgets.sys.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  for (const name of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document', 'window', 'fetch', 'setTimeout', 'structuredClone', 'ChromeUtils', 'Services']) {
    assert.doesNotMatch(code, new RegExp(`(?<![.\\w-])${name}\\b`), name);
  }
});

test('a card a person starts from can take every shape of its kind and come back', () => {
  for (const type of ['compare', 'chart', 'diagram']) {
    const starter = buildStarterVisualWidget(type, { now: OLD });
    for (const from of listVisualWidgetVariants(type)) {
      const there = convertVisualWidgetVariant(starter, from.id, { now: NOW });
      assertSound(there, starter);
      for (const to of listVisualWidgetVariants(type)) assertSound(convertVisualWidgetVariant(there.widget, to.id, { now: NOW }), starter);
    }
  }
});
