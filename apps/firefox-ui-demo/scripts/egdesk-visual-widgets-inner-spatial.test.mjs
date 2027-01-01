import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ARTBOARD_LOOK_CLASS,
  INNER_SPATIAL_TOKENS,
  auditWidgetInnerSpecGeometry,
  buildStarterVisualWidget,
  computeWidgetRecommendedSize,
  estimateVisualTextWidthPx,
  placeEdgeLabelsWithoutOverlap,
  renderVisualWidget,
  validateVisualWidgetSpec,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeInspectableDom({ lookOn = true } = {}) {
  const classes = new Set(lookOn ? [ARTBOARD_LOOK_CLASS] : []);
  const makeStyle = () => {
    const map = new Map();
    return new Proxy(
      {
        _map: map,
        setProperty(k, v) {
          map.set(k, String(v));
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this[camel] = String(v);
        },
        removeProperty(k) {
          const prev = map.get(k) ?? '';
          map.delete(k);
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete this[camel];
          return prev;
        },
        getPropertyValue(k) {
          return map.get(k) ?? '';
        },
        keys() {
          return [...map.keys()];
        },
      },
      {
        set(target, prop, value) {
          target[prop] = value;
          if (typeof prop === 'string' && !prop.startsWith('_') && typeof value !== 'function') {
            const kebab = prop.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            map.set(kebab, String(value));
          }
          return true;
        },
      },
    );
  };

  const mk = (tag, ns = null) => {
    const attrs = new Map();
    const style = makeStyle();
    const node = {
      tagName: tag,
      namespaceURI: ns,
      className: '',
      textContent: '',
      attrs,
      style,
      children: [],
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') node.className = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener() {},
    };
    return node;
  };

  return {
    documentElement: {
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
    },
    createElement: (tag) => mk(tag),
    createElementNS: (ns, tag) => mk(tag, ns),
  };
}

function walkNodes(root, out = []) {
  out.push(root);
  for (const child of root.children || []) walkNodes(child, out);
  return out;
}

function rectOverlapPx2(a, b, margin = 0) {
  const ox = Math.min(a.x + a.width + margin, b.x + b.width) - Math.max(a.x - margin, b.x);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.height + margin, b.y + b.height) - Math.max(a.y - margin, b.y);
  if (oy <= 0) return 0;
  return ox * oy;
}

function collectTextRecursive(node) {
  let out = node.textContent || '';
  for (const c of node.children || []) {
    const sub = collectTextRecursive(c);
    if (sub) out += (out ? ' ' : '') + sub;
  }
  return out;
}

// Live failing Korean ontology graph: map.egdesk_dev_space_architecture (7 Korean nodes + long Korean edge labels)
function buildLiveOntologyArchitectureSpec(variant = 'flow') {
  return {
    id: 'map.egdesk_dev_space_architecture',
    widgetType: 'diagram',
    variant,
    title: '시딩된 실개발 온톨로지 구조',
    subtitle: 'EG-Desk-Dev-Space 계층·통신·실개발 맥락 아키텍처',
    nodes: [
      { id: 'design_system', label: 'EG-Desk 디자인 시스템', sublabel: '토큰 · 접근성 규격', tone: 'primary' },
      { id: 'firefox_overlay', label: 'Firefox 오버레이 캔버스', sublabel: 'eg-desk-surface.uc.js', tone: 'primary' },
      { id: 'desk_http', label: 'Desk HTTP 로컬 서버', sublabel: '127.0.0.1 브리지', tone: 'neutral' },
      { id: 'mcp_stdio', label: 'MCP Stdio 도구 서버', sublabel: '에이전트 툴 라우터', tone: 'neutral' },
      { id: 'membrain', label: 'Membrain 온톨로지 저장소', sublabel: '실개발 지식 그래프', tone: 'good' },
      { id: 'agent_runtime', label: 'AI 코딩 에이전트', sublabel: '검증 · 자율 구현', tone: 'good' },
      { id: 'dev_workspace', label: '실개발 워크스페이스', sublabel: '코드 · 회귀 테스트', tone: 'warn' },
    ],
    edges: [
      { from: 'design_system', to: 'firefox_overlay', label: 'UX·캔버스 원칙' },
      { from: 'firefox_overlay', to: 'desk_http', label: '실시간 SSE' },
      { from: 'desk_http', to: 'mcp_stdio', label: 'JSON-RPC' },
      { from: 'membrain', to: 'agent_runtime', label: '실개발 맥락 주입' },
      { from: 'mcp_stdio', to: 'agent_runtime', label: '도구 호출 응답' },
      { from: 'agent_runtime', to: 'dev_workspace', label: '패치 · 회귀 검증' },
      { from: 'dev_workspace', to: 'membrain', label: '구조 변경 동기화' },
      { from: 'firefox_overlay', to: 'membrain', label: '온톨로지 맥락 조회' },
    ],
  };
}

// Live failing 4-column Korean status table: 03443a69 실반영 관제판
function buildLiveStatusDashboardTableSpec(variant = 'matrix') {
  return {
    id: 'wgt-03443a69-status-board',
    widgetType: 'compare',
    variant,
    title: '03443a69 실반영 관제판',
    subtitle: '실반영 커밋 03443a69 핵심 레인 검증 및 라이브 적용 현황',
    columns: ['반영 상태', '핵심 변경 범위', '자동 검증 결과'],
    rows: [
      {
        label: '아트보드 룩 꺼짐 구조 폴백',
        recommended: true,
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: '3열 격자 인라인 폴백 및 런타임 토글', tone: 'neutral' },
          { text: 'PASS (Gecko 포함 18/18)', tone: 'good' },
        ],
      },
      {
        label: '토큰 감사 및 Look-Off 안전성',
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: '--egdv-* 기본 폴백 전수 보강', tone: 'neutral' },
          { text: 'PASS (6/6 스위트 통과)', tone: 'good' },
        ],
      },
      {
        label: 'IME 조합 중 단축키 보호',
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: 'isComposing · keyCode 229 가드', tone: 'neutral' },
          { text: 'PASS (17/17 회귀 통과)', tone: 'good' },
        ],
      },
      {
        label: '내부 위젯 공간·충돌 방지',
        cells: [
          { text: '검증 진행 중', tone: 'warn' },
          { text: 'CJK 메트릭 · 엣지 라벨 충돌 회피', tone: 'primary' },
          { text: '0px² 겹침 정적·실렌더 감사', tone: 'primary' },
        ],
      },
    ],
  };
}

test('1. INNER_SPATIAL_TOKENS contract & CJK-aware estimateVisualTextWidthPx metrics', () => {
  assert.equal(Object.isFrozen(INNER_SPATIAL_TOKENS), true);
  assert.deepEqual(INNER_SPATIAL_TOKENS, {
    minFontPx: 11,
    nodePadX: 16,
    nodePadY: 12,
    nodeMinWidth: 120,
    nodeGapX: 64,
    nodeGapY: 92,
    edgeLabelPadX: 8,
    edgeLabelPadY: 4,
    edgeLabelClearancePx: 8,
    tableColMinPx: 96,
    tableCellPadX: 12,
    artboardPanelGapPx: 16,
  });

  // Hangul / CJK (~1.05 * fs) vs ASCII (~0.58 * fs)
  const koW = estimateVisualTextWidthPx('한글다섯자', 12);
  const enW = estimateVisualTextWidthPx('abcde', 12);
  assert.equal(koW, Math.ceil(5 * 1.05 * 12), '5 Hangul syllables at 12px = 63px');
  assert.ok(enW >= 30 && enW <= 38, `5 lowercase ASCII chars at 12px should be ~35px, got ${enW}`);
  assert.ok(koW > enW * 1.6, `Korean text (${koW}px) must measure significantly wider than same-length ASCII (${enW}px)`);

  // Full-width & CJK Hanja & wide symbols / emoji
  assert.ok(estimateVisualTextWidthPx('全角文字', 12) >= 50);
  assert.ok(estimateVisualTextWidthPx('→←↔', 12) >= 34);
  assert.ok(estimateVisualTextWidthPx('🚀', 12) >= 13 && estimateVisualTextWidthPx('🚀', 12) <= 18);

  // Multi-line returns max line width (not sum!)
  const singleLong = estimateVisualTextWidthPx('실개발 맥락 주입', 12);
  const multi = estimateVisualTextWidthPx('짧음\n실개발 맥락 주입\nSSE', 12);
  assert.equal(multi, singleLong, 'multi-line width equals widest individual line');

  // Edge/malformed inputs
  assert.equal(estimateVisualTextWidthPx('', 12), 0);
  assert.equal(estimateVisualTextWidthPx(null, 12), 0);
  assert.equal(estimateVisualTextWidthPx(undefined, 12), 0);
  assert.equal(estimateVisualTextWidthPx('한글', 0), estimateVisualTextWidthPx('한글', 12));
  assert.equal(estimateVisualTextWidthPx('한글', NaN), estimateVisualTextWidthPx('한글', 12));
});

test('2. Live failing Korean ontology graph (map.egdesk_dev_space_architecture): exact 0px² overlap, zero label truncation, token-only SVG + negative mutation control', () => {
  const spec = buildLiveOntologyArchitectureSpec('flow');
  const audit = auditWidgetInnerSpecGeometry(spec);

  assert.equal(audit.ok, true, `expected 0 defects, got: ${JSON.stringify(audit.defects)}`);
  assert.deepEqual(audit.defects, []);
  assert.equal(audit.nodeRects.length, 7);
  assert.equal(audit.edgeLabelRects.length, 8);

  // Adaptive spacing satisfies generous minimums
  assert.ok(audit.recommendedSize.diagramBounds.gapX >= INNER_SPATIAL_TOKENS.nodeGapX);
  assert.ok(audit.recommendedSize.diagramBounds.gapY >= INNER_SPATIAL_TOKENS.nodeGapY);
  assert.ok(audit.recommendedSize.width > 470, '7-node Korean architecture recommends wider card than narrow 470px default');

  // Independent exhaustive pairwise 0px² overlap proof
  for (let i = 0; i < audit.nodeRects.length; i += 1) {
    for (let j = i + 1; j < audit.nodeRects.length; j += 1) {
      assert.equal(
        rectOverlapPx2(audit.nodeRects[i], audit.nodeRects[j], 0),
        0,
        `nodes ${audit.nodeRects[i].id} and ${audit.nodeRects[j].id} must have 0px² overlap`,
      );
    }
  }
  for (let i = 0; i < audit.edgeLabelRects.length; i += 1) {
    const lbl = audit.edgeLabelRects[i];
    for (const nr of audit.nodeRects) {
      assert.equal(rectOverlapPx2(lbl, nr, 0), 0, `edge label ${lbl.id} overlaps node ${nr.id}`);
      assert.equal(
        rectOverlapPx2(lbl, nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx),
        0,
        `edge label ${lbl.id} violates ${INNER_SPATIAL_TOKENS.edgeLabelClearancePx}px clearance around node ${nr.id}`,
      );
    }
    for (let j = i + 1; j < audit.edgeLabelRects.length; j += 1) {
      assert.equal(
        rectOverlapPx2(lbl, audit.edgeLabelRects[j], 0),
        0,
        `edge labels ${lbl.id} and ${audit.edgeLabelRects[j].id} overlap`,
      );
    }
  }

  // Render DOM/SVG and verify VA tags, pill styling, z-order, non-truncation, and token-only colors
  const doc = makeInspectableDom();
  const rendered = renderVisualWidget(doc, spec);
  assert.equal(rendered.ok, true);
  assert.equal(Number(rendered.element.getAttribute('data-egd-recommended-width')), audit.recommendedSize.width);
  assert.equal(Number(rendered.element.getAttribute('data-egd-recommended-height')), audit.recommendedSize.height);

  const all = walkNodes(rendered.element);
  const svg = all.find(n => n.tagName === 'svg');
  assert.ok(svg);
  assert.deepEqual(
    svg.children.map(c => c.getAttribute('class')),
    ['egd-widget-flow-edges', 'egd-widget-flow-nodes', 'egd-widget-flow-edge-labels'],
    'edges painted first, nodes second, edge labels painted on top so paths never cut through pills',
  );

  const vaNodes = all.filter(n => n.getAttribute('data-egd-va-role') === 'diagram-node');
  const vaLabels = all.filter(n => n.getAttribute('data-egd-va-role') === 'diagram-edge-label');
  assert.equal(vaNodes.length, 7);
  assert.equal(vaLabels.length, 8);
  assert.deepEqual(vaNodes.map(n => n.getAttribute('data-egd-va-id')), spec.nodes.map(n => n.id));

  // Verify ALL long Korean edge labels rendered in full without 12-char truncation
  const renderedEdgeTexts = vaLabels.map(g => g.children.find(c => c.tagName === 'text')?.textContent);
  for (const expectedLabel of ['UX·캔버스 원칙', '실시간 SSE', 'JSON-RPC', '실개발 맥락 주입', '온톨로지 맥락 조회']) {
    assert.ok(renderedEdgeTexts.includes(expectedLabel), `expected full untruncated edge label "${expectedLabel}"`);
  }

  // Verify every edge label pill uses rx=6 and semantic surface/outline tokens
  for (const g of vaLabels) {
    assert.ok(g.getAttribute('data-egd-va-id'));
    const pill = g.children.find(c => c.tagName === 'rect');
    const txt = g.children.find(c => c.tagName === 'text');
    assert.ok(pill && txt);
    assert.equal(pill.getAttribute('rx'), '6');
    assert.equal(pill.style.fill, 'var(--egd-surface-elevated)');
    assert.equal(pill.style.stroke, 'var(--egd-on-surface-variant)');
    assert.ok(parseFloat(txt.style.fontSize) >= INNER_SPATIAL_TOKENS.minFontPx);
  }

  // Verify node labels are NEVER truncated with '…' for our 7 real Korean nodes
  for (const g of vaNodes) {
    const fullText = collectTextRecursive(g);
    assert.equal(fullText.includes('…'), false, `node ${g.getAttribute('data-egd-va-id')} truncated: "${fullText}"`);
  }

  // Token-only hygiene check across every rendered node/attr/style
  for (const n of all) {
    for (const [k, v] of n.attrs.entries()) {
      assert.doesNotMatch(v, /#[0-9a-fA-F]{3,8}\b/, `raw hex in attr ${k}=${v}`);
      assert.doesNotMatch(v, /\brgba?\s*\(/i, `raw rgb/rgba in attr ${k}=${v}`);
    }
    for (const [k, v] of n.style._map.entries()) {
      assert.doesNotMatch(v, /#[0-9a-fA-F]{3,8}\b/, `raw hex in style ${k}=${v}`);
      assert.doesNotMatch(v, /\brgba?\s*\(/i, `raw rgb/rgba in style ${k}=${v}`);
      if (v.includes('--egdv-')) {
        assert.match(v, /var\(--egdv-[a-z0-9-]+,\s*var\(--egd-/, `unsafe bare --egdv-* without fallback: ${k}=${v}`);
      }
    }
  }

  // NEGATIVE MUTATION CONTROL:
  // Reconstruct the old fixed 4x2 grid (114x56 boxes, gapX=62, gapY=44) + naive midpoint label placement
  // and prove it WOULD have collided with node boxes and/or sibling edge labels!
  const legacyNodes = spec.nodes.map((node, idx) => {
    const row = Math.floor(idx / 4);
    const col = idx % 4;
    const x = 16 + col * (114 + 62);
    const y = 16 + row * (56 + 44);
    return { id: node.id, x, y, width: 114, height: 56 };
  });
  const legacyById = new Map(legacyNodes.map(n => [n.id, n]));
  const naiveLabels = spec.edges.map((e, idx) => {
    const a = legacyById.get(e.from);
    const b = legacyById.get(e.to);
    const sameRow = a.y === b.y;
    const x1 = sameRow ? (a.x <= b.x ? a.x + a.width : a.x) : a.x + a.width / 2;
    const y1 = sameRow ? a.y + a.height / 2 : (a.y <= b.y ? a.y + a.height : a.y);
    const x2 = sameRow ? (a.x <= b.x ? b.x : b.x + b.width) : b.x + b.width / 2;
    const y2 = sameRow ? b.y + b.height / 2 : (a.y <= b.y ? b.y : b.y + b.height);
    const pillW = Math.ceil(estimateVisualTextWidthPx(e.label, 11) + 16);
    const pillH = 24;
    return {
      id: `naive-${idx}`,
      x: Math.round((x1 + x2) / 2 - pillW / 2),
      y: Math.round((y1 + y2) / 2 - pillH / 2),
      width: pillW,
      height: pillH,
    };
  });
  let naiveCollisions = 0;
  for (let i = 0; i < naiveLabels.length; i += 1) {
    for (const nr of legacyNodes) {
      if (rectOverlapPx2(naiveLabels[i], nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx) > 0) naiveCollisions += 1;
    }
    for (let j = i + 1; j < naiveLabels.length; j += 1) {
      if (rectOverlapPx2(naiveLabels[i], naiveLabels[j], 0) > 0) naiveCollisions += 1;
    }
  }
  assert.ok(naiveCollisions > 0, `negative control failed: expected naive midpoint placement to collide on legacy ontology grid, got ${naiveCollisions}`);

  // Even given those cramped legacy node rects directly, placeEdgeLabelsWithoutOverlap resolves ALL collisions to 0px²!
  const solvedOnLegacy = placeEdgeLabelsWithoutOverlap(spec.edges, legacyNodes);
  assert.equal(solvedOnLegacy.length, spec.edges.length);
  for (let i = 0; i < solvedOnLegacy.length; i += 1) {
    for (const nr of legacyNodes) {
      assert.equal(rectOverlapPx2(solvedOnLegacy[i], nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx), 0);
    }
    for (let j = i + 1; j < solvedOnLegacy.length; j += 1) {
      assert.equal(rectOverlapPx2(solvedOnLegacy[i], solvedOnLegacy[j], 0), 0);
    }
  }
});

test('A small comparison fits the 290px body of a 320px card only when its cells wrap at word boundaries', () => {
  const spec = { id: 'two-checks', widgetType: 'compare', variant: 'matrix', title: '조회 내역',
    columns: ['확인 대상', '상태'], rows: [
      { label: '카드', cells: ['책상에서 열린 카드', '확인 완료'] },
      { label: '원본 참조', cells: ['카드의 원본', '연결 확인'] },
    ] };
  const widths = widget => computeWidgetRecommendedSize(widget).columnWidths;
  assert.deepEqual(widths(spec), [96, 96, 96]);
  assert.equal(auditWidgetInnerSpecGeometry(spec).ok, true);
  for (const change of [
    { columns: ['지금 확인해야 하는 대상', '상태'] },
    { rows: [{ ...spec.rows[0], recommended: true }, spec.rows[1]] },
    { rows: [{ label: '카드', cells: ['UNBREAKABLE-1234', '확인 완료'] }, spec.rows[1]] },
    { rows: [{ label: '카드', cells: ['항목하나 항목둘째 항목셋째', '확인 완료'] }, spec.rows[1]] },
  ]) {
    assert.ok(widths({ ...spec, ...change }).reduce((a, b) => a + b, 0) > 290);
  }
});

test('3. Live 4-column Korean status table (03443a69 실반영 관제판): column widths, recommended size, and shrink protection', () => {
  const spec = buildLiveStatusDashboardTableSpec('matrix');
  const rec = computeWidgetRecommendedSize(spec);
  const audit = auditWidgetInnerSpecGeometry(spec);

  assert.equal(audit.ok, true, JSON.stringify(audit.defects));
  assert.deepEqual(audit.defects, []);
  assert.ok(Array.isArray(rec.columnWidths), 'matrix recommendedSize exposes columnWidths');
  assert.equal(rec.columnWidths.length, 4, '항목 + 3 data columns = 4 columns');
  for (const [idx, colW] of rec.columnWidths.entries()) {
    assert.ok(
      colW >= INNER_SPATIAL_TOKENS.tableColMinPx,
      `column ${idx} width (${colW}px) must be >= tableColMinPx (${INNER_SPATIAL_TOKENS.tableColMinPx}px)`,
    );
  }
  const sumCols = rec.columnWidths.reduce((s, w) => s + w, 0);
  assert.ok(sumCols >= 520, `4-column Korean table total min-width (${sumCols}px) must keep columns uncrushed`);
  assert.ok(rec.width >= sumCols + 32, `recommended card width (${rec.width}px) must hold full 4-column table (${sumCols}px)`);

  // Also test 'table' variant alias normalizes cleanly to 'matrix'
  const tableAlias = validateVisualWidgetSpec(buildLiveStatusDashboardTableSpec('table'));
  assert.equal(tableAlias.ok, true);
  assert.equal(tableAlias.widget.variant, 'matrix');

  // Render DOM and inspect wrapper overflow-x + table min-width + colgroup
  const doc = makeInspectableDom();
  const rendered = renderVisualWidget(doc, spec);
  assert.equal(rendered.ok, true);
  assert.equal(Number(rendered.element.getAttribute('data-egd-recommended-width')), rec.width);
  assert.equal(Number(rendered.element.getAttribute('data-egd-recommended-height')), rec.height);

  const all = walkNodes(rendered.element);
  const wrap = all.find(n => n.className === 'egd-widget-matrix-wrap');
  const table = all.find(n => n.tagName === 'table');
  const cols = all.filter(n => n.tagName === 'col');
  const theadThs = all.filter(n => n.tagName === 'th' && n.getAttribute('scope') === 'col');
  const rowLabelThs = all.filter(n => n.tagName === 'th' && n.getAttribute('scope') === 'row');

  assert.ok(wrap && table);
  assert.equal(wrap.style.getPropertyValue('overflow-x'), 'auto');
  assert.equal(table.style.getPropertyValue('min-width'), `${sumCols}px`);
  assert.equal(table.style.getPropertyValue('table-layout'), 'auto');
  assert.equal(cols.length, 4);
  assert.equal(theadThs.length, 4);
  assert.equal(rowLabelThs.length, 4);
  cols.forEach((colEl, idx) => {
    assert.equal(colEl.getAttribute('data-egd-va-role'), 'table-col');
    assert.equal(colEl.style.getPropertyValue('min-width'), `${rec.columnWidths[idx]}px`);
  });
  for (const rowTh of rowLabelThs) {
    assert.equal(rowTh.style.getPropertyValue('min-width'), `${rec.columnWidths[0]}px`);
  }

  // Negative shrink control: even if card is shrunk to 320px, table min-width exceeds 320px inside overflow-x:auto
  const parsedMinWidth = parseInt(table.style.getPropertyValue('min-width'), 10);
  assert.ok(parsedMinWidth > 320, `table min-width (${parsedMinWidth}px) prevents crushing inside a 320px card`);
});

test('4. Parallel, bidirectional, cyclic, skip-column graphs & outer side-gutter fallback stress test', () => {
  const cyclicSpec = {
    widgetType: 'diagram',
    variant: 'graph',
    title: '병렬·순환·건너뛰기 엣지 그래프',
    nodes: [
      { id: 'n1', label: '요청 수신 게이트웨이', sublabel: 'HTTP/SSE', tone: 'primary' },
      { id: 'n2', label: '권한 · 정책 검증기', sublabel: 'Guardrail', tone: 'neutral' },
      { id: 'n3', label: '실행 엔진 워커', sublabel: 'Sandbox', tone: 'good' },
      { id: 'n4', label: '감사 로그 저장소', sublabel: 'Immutable', tone: 'warn' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: '1차 요청 전달' },
      { from: 'n2', to: 'n1', label: '거부 사유 회신' },
      { from: 'n2', to: 'n3', label: '승인 토큰 발급' },
      { from: 'n2', to: 'n3', label: '실행 컨텍스트 동기화' },
      { from: 'n1', to: 'n3', label: '캐시 직통 경로' },
      { from: 'n3', to: 'n4', label: '실행 결과 영속화' },
      { from: 'n4', to: 'n1', label: '이상 탐지 경보 순환' },
    ],
  };

  const audit = auditWidgetInnerSpecGeometry(cyclicSpec);
  assert.equal(audit.ok, true, JSON.stringify(audit.defects));
  assert.equal(audit.nodeRects.length, 4);
  assert.equal(audit.edgeLabelRects.length, 7);

  for (let i = 0; i < audit.edgeLabelRects.length; i += 1) {
    const a = audit.edgeLabelRects[i];
    for (const nr of audit.nodeRects) {
      assert.equal(rectOverlapPx2(a, nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx), 0);
    }
    for (let j = i + 1; j < audit.edgeLabelRects.length; j += 1) {
      assert.equal(rectOverlapPx2(a, audit.edgeLabelRects[j], 0), 0);
    }
  }

  // Extreme congestion stress test directly on placeEdgeLabelsWithoutOverlap:
  // 14 stacked edges sharing the exact same midpoint inside a tight 4-node box cluster -> forces offsets + outer gutter!
  const tightNodes = [
    { id: 'tl', x: 100, y: 100, width: 130, height: 60 },
    { id: 'tr', x: 250, y: 100, width: 130, height: 60 },
    { id: 'bl', x: 100, y: 180, width: 130, height: 60 },
    { id: 'br', x: 250, y: 180, width: 130, height: 60 },
  ];
  const congestedEdges = Array.from({ length: 14 }, (_, i) => ({
    id: `cong-${i}`,
    x1: 230,
    y1: 130,
    x2: 250,
    y2: 210,
    label: `병목 연결 라벨 #${i + 1}`,
  }));
  const placed = placeEdgeLabelsWithoutOverlap(congestedEdges, tightNodes);
  assert.equal(placed.length, 14);
  assert.ok(placed.some(p => p.strategy === 'gutter'), 'extreme congestion must exercise outer side-gutter fallback');
  for (let i = 0; i < placed.length; i += 1) {
    assert.equal(placed[i].overlapPx2, 0);
    assert.ok(Number.isFinite(placed[i].x) && Number.isFinite(placed[i].y));
    for (const nr of tightNodes) {
      assert.equal(
        rectOverlapPx2(placed[i], nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx),
        0,
        `congested label ${i} must have 0px² overlap with node ${nr.id} (+clearance)`,
      );
    }
    for (let j = i + 1; j < placed.length; j += 1) {
      assert.equal(
        rectOverlapPx2(placed[i], placed[j], 0),
        0,
        `congested labels ${i} and ${j} must have 0px² overlap`,
      );
    }
  }
});

test('5. Long Korean strings, surrogate pairs, duplicate node IDs, diagram variants, artboard hygiene, and malformed specs', () => {
  // Long 40-char Korean label with no spaces + surrogate emoji + duplicate IDs
  const longSpec = {
    widgetType: 'diagram',
    variant: 'layered',
    title: '긴 한국어 줄바꿈 및 중복 ID 복원 테스트',
    nodes: [
      { id: 'dup', label: '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허테스트', sublabel: '보조설명가나다라마바사아자차카타파하🚀', tone: 'primary' },
      { id: 'dup', label: '중복아이디자동분리노드확인용라벨', sublabel: '자동 접미사 부여', tone: 'good' },
      { id: 'end', label: '최종 완료 단계', sublabel: '정상 마감', tone: 'neutral' },
    ],
    edges: [
      { from: 'dup', to: 'end', label: '아주 긴 한국어 엣지 라벨 테스트' },
    ],
  };
  const validated = validateVisualWidgetSpec(longSpec);
  assert.equal(validated.ok, true);
  assert.equal(validated.widget.variant, 'layered');
  assert.equal(new Set(validated.widget.nodes.map(n => n.id)).size, 3, 'duplicate node IDs deduplicated');

  const auditLong = auditWidgetInnerSpecGeometry(longSpec);
  assert.equal(auditLong.ok, true, JSON.stringify(auditLong.defects));
  assert.ok(auditLong.nodeRects[0].labelLines.length >= 2, 'long Korean node label wraps cleanly across multiple lines');
  assert.ok(auditLong.nodeRects[0].height > 64, 'multi-line node box grows vertically to avoid clipping');

  // Sequence, timeline, layers, quadrant, chart, approval all compute valid recommended sizes & pass audit
  const variants = [
    buildLiveOntologyArchitectureSpec('sequence'),
    {
      widgetType: 'diagram',
      variant: 'timeline',
      title: '릴리스 타임라인',
      items: [
        { id: 't1', time: '09:00', title: '스펙 검증 완료', detail: '정적 감사 0 결함', status: 'done' },
        { id: 't2', time: '10:30', title: '실반영 배포', detail: '게코 실측 검증', status: 'active' },
      ],
    },
    {
      widgetType: 'diagram',
      variant: 'layers',
      title: '시스템 계층도',
      layers: [
        { id: 'l1', title: '표현 계층', tone: 'primary', items: ['Firefox 오버레이', '위젯 렌더러', '공간 레이아웃'] },
        { id: 'l2', title: '도구 계층', tone: 'good', items: ['Desk HTTP', 'MCP Stdio', 'Membrain'] },
      ],
    },
    {
      widgetType: 'compare',
      variant: 'quadrant',
      title: '작업 우선순위',
      points: [
        { id: 'p1', label: '엣지 충돌 회피', x: 80, y: 82, tone: 'good' },
        { id: 'p2', label: '테이블 열 보호', x: 80, y: 80, tone: 'primary' },
      ],
    },
    buildStarterVisualWidget('chart'),
    buildStarterVisualWidget('approval'),
  ];

  const doc = makeInspectableDom();
  for (const vSpec of variants) {
    const rec = computeWidgetRecommendedSize(vSpec);
    assert.ok(Number.isFinite(rec.width) && rec.width >= 340);
    assert.ok(Number.isFinite(rec.height) && rec.height >= 190);
    assert.ok(Number.isFinite(rec.minWidth) && rec.minWidth <= rec.width);
    assert.ok(Number.isFinite(rec.minHeight) && rec.minHeight <= rec.height);

    const a = auditWidgetInnerSpecGeometry(vSpec);
    assert.equal(a.ok, true, `variant ${vSpec.widgetType}/${vSpec.variant} audit failed: ${JSON.stringify(a.defects)}`);

    const r = renderVisualWidget(doc, vSpec);
    assert.equal(r.ok, true);
    assert.equal(Number(r.element.getAttribute('data-egd-recommended-width')), rec.width);
    assert.equal(Number(r.element.getAttribute('data-egd-recommended-height')), rec.height);
  }

  // Artboard SVG token hygiene & look-on zero inline style preservation on root
  const artboardSpec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '아트보드 공간·토큰 점검',
    panels: [
      {
        step: '1',
        title: '패널 하나',
        svg: {
          viewBox: '0 0 240 160',
          children: [
            { tag: 'rect', attrs: { x: '10', y: '10', width: '220', height: '140', fill: 'var(--egd-surface-elevated)', stroke: '#ff00aa' } },
          ],
        },
        rules: [{ key: '간격', value: '16px 유지' }],
      },
      {
        step: '2',
        title: '패널 둘',
        svg: {
          viewBox: '0 0 240 160',
          children: [
            { tag: 'rect', attrs: { x: '10', y: '10', width: '220', height: '140', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
          ],
        },
      },
    ],
    footer: '토큰 전용 아트보드 확인',
  };
  const artRec = computeWidgetRecommendedSize(artboardSpec);
  assert.ok(artRec.width >= 540 && artRec.diagramBounds.panelCount === 2);
  const artDoc = makeInspectableDom({ lookOn: true });
  const artRendered = renderVisualWidget(artDoc, artboardSpec);
  assert.equal(artRendered.ok, true);
  assert.ok(artRendered.warnings?.some(w => w.code === 'raw-hex-color'), 'raw #hex in artboard SVG is refused with warning');
  assert.deepEqual(artRendered.element.style.keys(), [], 'artboard root has zero inline styles when look is on');
  assert.equal(Number(artRendered.element.getAttribute('data-egd-recommended-width')), artRec.width);

  // Empty & malformed specs fail cleanly without throwing
  for (const bad of [null, undefined, {}, { widgetType: 'unknown' }, { widgetType: 'diagram', nodes: [] }, { widgetType: 'compare', variant: 'matrix', columns: [], rows: [] }]) {
    const badAudit = auditWidgetInnerSpecGeometry(bad);
    assert.equal(badAudit.ok, false);
    assert.equal(badAudit.defects[0].code, 'invalid-spec');
    const badRec = computeWidgetRecommendedSize(bad);
    assert.ok(Number.isFinite(badRec.width) && badRec.width > 0);
    assert.ok(Number.isFinite(badRec.height) && badRec.height > 0);
  }
  assert.deepEqual(placeEdgeLabelsWithoutOverlap(null, null), []);
  assert.deepEqual(placeEdgeLabelsWithoutOverlap([], []), []);
});

test('6. Headless Gecko real computed-box verification: live ontology SVG 0px² overlap + 03443a69 status table shrink-resilience', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'inner-spatial-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const cssSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const modSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');
  const ontologySpec = buildLiveOntologyArchitectureSpec('flow');
  const tableSpec = buildLiveStatusDashboardTableSpec('matrix');

  await gecko.setViewport(1440, 960);
  const result = await gecko.call(async (cssText, moduleText, ontoSpec, tblSpec) => {
    const style = document.createElement('style');
    style.textContent = cssText;
    document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.body.style.margin = '0';

    const blob = new Blob([moduleText], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const mod = await import(url);
    URL.revokeObjectURL(url);

    const rectOv = (a, b) => {
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      if (ox <= 0.5) return 0;
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (oy <= 0.5) return 0;
      return Math.round(ox * oy * 100) / 100;
    };

    // 1) Mount live 7-node Korean ontology graph at its recommended size
    const ontoRec = mod.computeWidgetRecommendedSize(ontoSpec);
    const ontoCard = document.createElement('div');
    ontoCard.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-diagram';
    ontoCard.style.cssText = `position: fixed; left: 20px; top: 20px; width: ${ontoRec.width}px; height: ${ontoRec.height}px;`;
    const ontoBody = document.createElement('div');
    ontoBody.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    ontoCard.append(ontoBody);
    document.body.append(ontoCard);

    const ontoRendered = mod.renderVisualWidget(document, ontoSpec);
    ontoBody.append(ontoRendered.element);

    // 2) Mount 4-column Korean status table at recommended size AND inside a manually shrunk 320px card
    const tblRec = mod.computeWidgetRecommendedSize(tblSpec);
    const mountTable = (left, top, width, height) => {
      const card = document.createElement('div');
      card.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-compare';
      card.style.cssText = `position: fixed; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`;
      const body = document.createElement('div');
      body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
      card.append(body);
      document.body.append(card);
      const rendered = mod.renderVisualWidget(document, tblSpec);
      body.append(rendered.element);
      return card;
    };
    const wideTblCard = mountTable(20, ontoRec.height + 40, tblRec.width, tblRec.height);
    const shrunkTblCard = mountTable(tblRec.width + 60, ontoRec.height + 40, 320, tblRec.height);

    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const nodeEls = [...ontoCard.querySelectorAll('[data-egd-va-role="diagram-node"]')];
    const pillEls = [...ontoCard.querySelectorAll('[data-egd-va-role="diagram-edge-label"]')];
    const nodeBoxRects = nodeEls.map(g => {
      const box = g.querySelector('.egd-widget-flow-box');
      const r = box.getBoundingClientRect();
      const texts = [...g.querySelectorAll('text')].map(t => t.getBoundingClientRect());
      const textOverflow = texts.some(tr => tr.left < r.left - 1 || tr.right > r.right + 1 || tr.top < r.top - 1 || tr.bottom > r.bottom + 1);
      return { id: g.getAttribute('data-egd-va-id'), left: r.left, top: r.top, right: r.right, bottom: r.bottom, textOverflow };
    });
    const pillBoxRects = pillEls.map(g => {
      const pill = g.querySelector('.egd-widget-flow-edge-pill');
      const txt = g.querySelector('.egd-widget-flow-edge-label');
      const r = pill.getBoundingClientRect();
      const tr = txt.getBoundingClientRect();
      const textOverflow = tr.left < r.left - 1 || tr.right > r.right + 1 || tr.top < r.top - 1 || tr.bottom > r.bottom + 1;
      return { id: g.getAttribute('data-egd-va-id'), left: r.left, top: r.top, right: r.right, bottom: r.bottom, textOverflow };
    });

    let nodeNodeOverlap = 0;
    let labelNodeOverlap = 0;
    let labelLabelOverlap = 0;
    for (let i = 0; i < nodeBoxRects.length; i += 1) {
      for (let j = i + 1; j < nodeBoxRects.length; j += 1) {
        nodeNodeOverlap += rectOv(nodeBoxRects[i], nodeBoxRects[j]);
      }
    }
    for (let i = 0; i < pillBoxRects.length; i += 1) {
      for (const nr of nodeBoxRects) labelNodeOverlap += rectOv(pillBoxRects[i], nr);
      for (let j = i + 1; j < pillBoxRects.length; j += 1) {
        labelLabelOverlap += rectOv(pillBoxRects[i], pillBoxRects[j]);
      }
    }

    const measureTbl = (card) => {
      const wrap = card.querySelector('.egd-widget-matrix-wrap');
      const ths = [...card.querySelectorAll('thead th')];
      return {
        clientWidth: wrap.clientWidth,
        scrollWidth: wrap.scrollWidth,
        overflowX: getComputedStyle(wrap).overflowX,
        colWidths: ths.map(th => Math.round(th.getBoundingClientRect().width)),
      };
    };

    const wideTable = measureTbl(wideTblCard);
    const shrunkTable = measureTbl(shrunkTblCard);

    // Negative control inside Gecko: strip inline min-width/table-layout/col widths on the 320px table
    // to prove the old fixed-layout table WOULD crush columns well below 96px!
    const negTable = shrunkTblCard.querySelector('table');
    negTable.style.removeProperty('min-width');
    negTable.style.removeProperty('table-layout');
    for (const n of shrunkTblCard.querySelectorAll('col, th, td')) {
      n.style.removeProperty('min-width');
      n.style.removeProperty('width');
      n.style.removeProperty('white-space');
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const negativeCrushedTable = measureTbl(shrunkTblCard);

    return {
      nodeCount: nodeBoxRects.length,
      pillCount: pillBoxRects.length,
      anyNodeTextOverflow: nodeBoxRects.some(n => n.textOverflow),
      anyPillTextOverflow: pillBoxRects.some(p => p.textOverflow),
      nodeNodeOverlap,
      labelNodeOverlap,
      labelLabelOverlap,
      wideTable,
      shrunkTable,
      negativeCrushedTable,
    };
  }, cssSource, modSource, ontologySpec, tableSpec);

  assert.equal(result.nodeCount, 7);
  assert.equal(result.pillCount, 8);
  assert.equal(result.anyNodeTextOverflow, false, 'every node text fits inside its box in real Gecko');
  assert.equal(result.anyPillTextOverflow, false, 'every Korean edge label text fits inside its pill rect in real Gecko');
  assert.equal(result.nodeNodeOverlap, 0, `expected 0px² node-node overlap in Gecko, got ${result.nodeNodeOverlap}`);
  assert.equal(result.labelNodeOverlap, 0, `expected 0px² edgeLabel-node overlap in Gecko, got ${result.labelNodeOverlap}`);
  assert.equal(result.labelLabelOverlap, 0, `expected 0px² edgeLabel-edgeLabel overlap in Gecko, got ${result.labelLabelOverlap}`);

  assert.equal(result.wideTable.overflowX, 'auto');
  assert.ok(result.wideTable.scrollWidth <= result.wideTable.clientWidth + 2, `recommended width card fits 4-col table cleanly (${result.wideTable.scrollWidth} <= ${result.wideTable.clientWidth})`);
  for (const w of result.wideTable.colWidths) {
    assert.ok(w >= INNER_SPATIAL_TOKENS.tableColMinPx - 2, `wide table col width ${w}px >= 96px`);
  }

  assert.equal(result.shrunkTable.overflowX, 'auto');
  assert.ok(result.shrunkTable.scrollWidth > result.shrunkTable.clientWidth, `shrunk 320px card scrolls horizontally instead of crushing (${result.shrunkTable.scrollWidth} > ${result.shrunkTable.clientWidth})`);
  for (const w of result.shrunkTable.colWidths) {
    assert.ok(w >= INNER_SPATIAL_TOKENS.tableColMinPx - 2, `shrunk table col width ${w}px must NOT collapse below 96px`);
  }
  assert.ok(
    result.negativeCrushedTable.colWidths.some(w => w < INNER_SPATIAL_TOKENS.tableColMinPx - 12),
    `negative control: without inline min-width protection, 320px table crushes columns (${JSON.stringify(result.negativeCrushedTable.colWidths)})`,
  );
});
