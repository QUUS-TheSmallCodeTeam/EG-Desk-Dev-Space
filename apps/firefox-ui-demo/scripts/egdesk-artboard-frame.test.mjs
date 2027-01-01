// 아트보드 그림의 틀(viewBox) 시험.
// AI 가 틀을 적는 자리는 하나가 아니다(svg.viewBox, svg.attrs.viewBox, svg.width·height). 어느 자리에 적어도 그림 전체가 보이고,
// 틀을 못 읽었으면 그렇다고 알리며, 그래도 잘린 글자는 화면 점검이 잡는다.
import test from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeArtboardSvg, validateVisualWidgetSpec } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { auditVisualDom } from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import { validateDeskAnnotatePayload } from '../helper/egdesk-desk-tools-http.mjs';
import { DESK_MCP_TOOLS } from '../helper/egdesk-desk-mcp-core.mjs';

const children = [
  { tag: 'rect', attrs: { x: '10', y: '10', width: '580', height: '440', fill: 'var(--egd-surface)' } },
  { tag: 'text', attrs: { x: '420', y: '430', 'font-size': '18' }, text: '다음에 할 일' },
];
const spec = (svg, more = {}) => ({ widgetType: 'diagram', variant: 'artboard', title: '지금 상태', svg, ...more });
const frameOf = svg => sanitizeArtboardSvg({ ...svg, children }).viewBox;

test('그림 틀을 svg 노드처럼 attrs 에 적어도 그대로 쓴다', () => {
  assert.equal(frameOf({ tag: 'svg', attrs: { viewBox: '0 0 600 470' } }), '0 0 600 470');
  assert.equal(frameOf({ viewBox: '0 0 600 470' }), '0 0 600 470');
  assert.equal(frameOf({ viewBox: '0 0 600 470', attrs: { viewBox: '0 0 10 10' } }), '0 0 600 470', '제자리에 적은 값이 먼저다');
  assert.equal(frameOf({ viewBox: '엉뚱한 값', attrs: { viewBox: '0 0 600 470' } }), '0 0 600 470', '제자리 값을 못 쓰면 다음 자리를 본다');
  assert.equal(frameOf({ attrs: { viewBox: '0,0,600,470' } }), '0 0 600 470', '쉼표로 나눈 값도 SVG 문법이다');
  assert.equal(frameOf({ viewBox: [0, 0, 600, 470] }), '0 0 600 470');
});

test('틀이 없으면 너비와 높이로 만들고, 그것도 없으면 기본 틀로 그리되 알린다', () => {
  assert.equal(frameOf({ width: 600, height: 470 }), '0 0 600 470');
  assert.equal(frameOf({ attrs: { width: '600px', height: '470' } }), '0 0 600 470');
  assert.equal(frameOf({ attrs: { width: '100%', height: '100%' } }), '0 0 360 240');

  assert.equal(validateVisualWidgetSpec(spec({ attrs: { viewBox: '0 0 600 470' }, children })).warnings, undefined);
  for (const svg of [{ children }, { viewBox: '0 0 -5 10', children }]) {
    const { ok, warnings } = validateVisualWidgetSpec(spec(svg));
    assert.equal(ok, true);
    assert.deepEqual(warnings.map(w => [w.code, w.where]), [['no-frame', 'svg']]);
    assert.match(warnings[0].message, /viewBox/);
  }
  const panel = validateVisualWidgetSpec(spec(undefined, { panels: [{ title: '하나', svg: { children } }] }));
  assert.deepEqual(panel.warnings.map(w => [w.code, w.where]), [['no-frame', 'panels[0].svg']]);
});

test('서버가 틀을 제자리로 옮겨 보내, 제자리만 읽는 앞선 판 화면에서도 그림 전체가 보인다', () => {
  const sent = args => validateDeskAnnotatePayload({ kind: 'widget', ...args }).payload.spec;
  const top = sent({ spec: spec({ tag: 'svg', attrs: { viewBox: '0 0 600 470' }, children }) });
  assert.equal(top.svg.viewBox, '0 0 600 470');
  assert.equal(top.svg.children.length, 2);
  const panels = sent({ spec: spec(undefined, { panels: [{ title: '하나', svg: { attrs: { viewBox: '0 0 240 160' }, children } }, { title: '둘' }] }) }).panels;
  assert.equal(panels[0].svg.viewBox, '0 0 240 160');
  assert.equal(panels[1].svg, undefined);
  assert.equal(sent({ spec: spec({ viewBox: '0 0 30 20', children }) }).svg.viewBox, '0 0 30 20');
  assert.equal('viewBox' in sent({ spec: spec({ children }) }).svg, false, '틀을 모르면 지어내지 않는다');
  assert.equal(sent({ spec: { widgetType: 'chart', variant: 'bar', items: [], svg: 'x' } }).svg, 'x', '그림이 아닌 위젯은 그대로 보낸다');
});

// 화면에서 잰 모양 그대로: 640x480 자리에 그린 360x240 틀(1.6333배)이고, 글자의 테두리는 틀 밖으로 나가도 다 잰다.
const drawn = (texts, { viewBox = '0 0 360 240', cls = 'egd-artboard-svg egd-artboard-svg-full', css } = {}) => ({
  tagName: 'DIV',
  rect: { left: 0, top: 0, width: 640, height: 480 },
  children: [{
    tagName: 'svg',
    className: cls,
    attributes: { viewBox },
    getAttribute(name) { return this.attributes[name] ?? null; },
    rect: { left: 20, top: 20, width: 588, height: 392 },
    ...(css ? { computedStyle: css } : {}),
    children: texts.map(([textContent, left, top, width = 80, height = 24]) => ({
      tagName: 'text', textContent, rect: { left, top, width, height }, fontSizePx: 16,
    })),
  }],
});
const clipped = root => auditVisualDom(root, { cardId: 'C1' }).defects.filter(d => d.code === 'svg_text_clipped');

test('그림 틀 밖으로 나가 안 보이는 글자를 화면 점검이 잡고, 다 보이게 하는 틀을 알려 준다', () => {
  const found = clipped(drawn([['다음에 할 일', 700, 600], ['반쯤 잘린 말', 570, 100], ['다 보이는 말', 60, 60]]));
  assert.equal(found.length, 2);
  assert.equal(found[0].cardId, 'C1');
  assert.equal(found[0].severity, 'high');
  assert.match(found[0].detail, /right \+172px, bottom \+212px/);
  assert.match(found[1].detail, /right \+42px/);
  // 오른쪽 끝 780 → (780-20)/1.6333 = 465.3, 아래 끝 624 → (624-20)/1.6333 = 369.8, 넓히는 쪽에 여유 8
  assert.equal(found[0].suggestedViewBox, '0 0 474 378');

  const audit = auditVisualDom(drawn([['다음에 할 일', 700, 600]]), { cardId: 'C1' });
  assert.equal(audit.ok, false);
  const fix = audit.repairSuggestions.find(s => s.defectCodes.includes('svg_text_clipped'));
  assert.equal(fix.action, 'update_widget_spec', '카드를 키워도 풀리지 않으므로 그림을 고치라고 한다');
  assert.match(fix.reason, /0 0 474 378/);
});

test('알려 준 틀은 배율이 바뀌어 글자 폭이 조금 달라져도 모자라지 않는다', () => {
  // 긴 글은 배율에 따라 폭이 더 많이 달라진다. 490px 짜리 글(300단위)에는 폭의 6%인 18단위를 남긴다.
  const [long] = clipped(drawn([['긴 글', 200, 60, 490]]));
  assert.equal(long.suggestedViewBox, '0 0 429 240', '넘친 오른쪽만 넓히고, 넘치지 않은 쪽은 그대로 둔다');
  const [left] = clipped(drawn([['왼쪽', 0, 60]]));
  assert.equal(left.suggestedViewBox, '-21 0 381 240');
});

test('틀 안에 든 글자, 살짝 넘친 글자, 넘쳐도 보이는 그림은 잘렸다고 하지 않는다', () => {
  assert.deepEqual(clipped(drawn([['안쪽', 60, 60], ['끝에 닿음', 529.5, 60]])), []);
  assert.deepEqual(clipped(drawn([['밖', 700, 60]], { css: { overflow: 'visible' } })), []);
  assert.deepEqual(clipped(drawn([['밖', 700, 60]], { cls: 'egd-widget-flow-svg' })), []);
});

test('그리는 도구의 설명에 그림의 모양과 쓸 수 있는 색 이름이 있다', () => {
  const { description } = DESK_MCP_TOOLS.find(tool => tool.name === 'desk_annotate').inputSchema.properties.spec;
  assert.match(description, /svg: \{ viewBox: "0 0 너비 높이", children: \[/);
  for (const name of ['surface', 'on-surface', 'outline', 'primary', 'success-ink', 'warning-ink', 'danger-ink']) {
    assert.match(description, new RegExp(`--egd-${name}\\b`));
  }
});

test('줄을 맞추라고 권할 때는 점검을 맡긴 카드만 옮기라고 하고, 사람이 두고 간 옆 카드는 그대로 둔다', () => {
  const rects = { MINE: { left: 0, top: 10, width: 200, height: 100 }, THEIRS: { left: 260, top: 0, width: 200, height: 100 } };
  const moves = movableCardIds => auditVisualDom({ tagName: 'DIV', rect: rects.MINE, children: [] }, {
    cardId: 'MINE', neighborCardRects: [{ id: 'THEIRS', rect: rects.THEIRS }], movableCardIds,
  }).repairSuggestions.filter(s => s.action === 'align_cards').flatMap(s => s.args.placements.map(p => [p.cardId, p.y]));
  assert.deepEqual(moves(['MINE']), [['MINE', 0]], '왼쪽 카드가 기준이라도, 맡긴 카드를 옆 카드에 맞춘다');
  assert.deepEqual(moves(['THEIRS']), [['THEIRS', 10]]);
  assert.deepEqual(moves(['MINE', 'THEIRS']), [['THEIRS', 10]], '둘 다 맡겼으면 왼쪽 카드가 기준이다');
  assert.deepEqual(moves(['OTHER']), [], '맡기지 않은 두 카드의 줄은 건드리지 않는다');
});
