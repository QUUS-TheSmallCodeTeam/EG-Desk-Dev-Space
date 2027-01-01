// 임시 이름(승인 대기): Lane visqa-wave2-p1-fixes-1216
// Root-cause regression & negative-control test suite for ALL 5 Wave 2 P1 visual bugs:
//   P1-1: Right floating #egd-canvas-design-bar yields when right #egd-hud is open (0 px² overlap at 1440/1024/800)
//         while remaining visible when #egd-hud is closed (.egd-hud-hidden / [hidden]).
//   P1-2: Narrow viewport (<= 1080px, incl. 800x600) clamps #egd-agenda-switcher max-width cleanly beside open #egd-hud
//         (0 px² overlap, >= 240px width, 12px gutter) without altering closed-HUD width or W16 solid background rules.
//   P1-3: Connector pill occluded by ANY visible non-endpoint non-minimized 3rd card regardless of endpoint z-order
//         (since SVG paths render behind all cards at z-index: 4), fixing 04 bring-to-front & 05 minimize bleed-through.
//   P1-4: File Card eliminates 3-deep nested vertical scrollbars (diff hunk + CodeMirror during review) and stacks narrow
//         cards (<= 520px) via container query into single-column layout without touching frozen CSS L1..17856.
//   P1-5: Ontology Map V2 populated Korean graph achieves 0 label-label AABB overlaps and 0 label-dot overlaps while
//         preserving outward satellite radial labels, viewBox containment, determinism, and bounded performance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const connectorsSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

function rectOverlapArea(a, b) {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function estimateRenderedSvgTextPx(text, fs) {
  let px = 0;
  for (const ch of String(text || '')) {
    if (/[\u1100-\u11FF\u3000-\u9FFF\uAC00-\uD7AF]/.test(ch)) px += fs * 1.02;
    else if (/[A-Z0-9%]/.test(ch)) px += fs * 0.78;
    else px += fs * 0.62;
  }
  return px;
}

// Exact rendered SVG label <rect class="egd-ontology-graph-label-bg"> geometry from EGDeskSurfaceOntology.mjs:2124-2156
function renderedOntologyLabelRect(node) {
  const M = MapV2.ONTOLOGY_GRAPH_LAYOUT_METRICS;
  const isLiveRes = Boolean(node.isLiveResource);
  const labelFs = node.kind === 'subject'
    ? M.subjectFontSize
    : (isLiveRes ? M.liveResourceFontSize : M.defaultFontSize);
  const hasSub = Boolean(isLiveRes && node.subLabel);
  const primaryW = estimateRenderedSvgTextPx(node.shortLabel, labelFs);
  const subW = hasSub ? estimateRenderedSvgTextPx(node.subLabel, M.subLabelFontSize) : 0;
  const bgW = Math.ceil(Math.max(primaryW, subW) + 18);
  const lx = Number.isFinite(node.labelDx) ? node.labelDx : 0;
  const ly = MapV2.resolveOntologyGraphLabelY(node);
  const anchor = node.labelAnchor || 'middle';
  const bgX = anchor === 'start'
    ? Math.round(lx - 7)
    : (anchor === 'end' ? Math.round(lx - bgW + 7) : Math.round(lx - bgW / 2));
  const bgTop = Math.round(ly - labelFs - 2);
  const bgBottom = hasSub ? Math.ceil(ly + M.subLabelLineGap + 7) : Math.ceil(ly + 5);
  const bgH = Math.max(16, bgBottom - bgTop);
  return {
    minX: node.x + bgX,
    maxX: node.x + bgX + bgW,
    minY: node.y + bgTop,
    maxY: node.y + bgTop + bgH,
  };
}

function buildWave2KoreanOntologyGraph() {
  const makeSubject = ({ id, label, layer = 'virtual', summary }) => ({
    id,
    label,
    type: 'world_subject',
    layer,
    summary,
    aliases: [],
    abbreviations: {},
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId: null,
    snapshotId: null,
    timeSlice: null,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: `# ${label}\n\n${summary}`,
  });
  const makeFact = ({ id, subjectId, value, timeSlice = 'present', layer = 'virtual' }) => ({
    id,
    label: value,
    value,
    displayFact: value,
    type: 'fact',
    layer,
    summary: value,
    aliases: [],
    abbreviations: {},
    path: null,
    ontologyPath: null,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId,
    about: subjectId,
    snapshotId: null,
    timeSlice,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: value,
  });

  const subjects = [
    makeSubject({ id: 'subj.proj.canvas', label: 'EG-Desk 캔버스 엔진', layer: 'virtual', summary: '멀티카드 캔버스' }),
    makeSubject({ id: 'subj.proj.release', label: 'Q4 배포 통합 계획', layer: 'mixed', summary: '릴리스 일정' }),
    makeSubject({ id: 'subj.person.minsoo', label: '김민수 (아키텍트)', layer: 'physical', summary: '설계 책임자' }),
    makeSubject({ id: 'subj.person.jiyeon', label: '박지연 (UX 리드)', layer: 'physical', summary: 'V9 디자인 검토' }),
    makeSubject({ id: 'subj.doc.v9spec', label: '디자인 시스템 V9 명세서', layer: 'virtual', summary: '카드 크롬 토큰' }),
    makeSubject({ id: 'subj.doc.apispec', label: 'API Contract Spec v2', layer: 'virtual', summary: '브리지 동결 계약' }),
    makeSubject({ id: 'subj.task.ontosearch', label: '온톨로지 검색 성능 개선', layer: 'virtual', summary: '한글 NFC/NFD' }),
    makeSubject({ id: 'subj.task.pty', label: '터미널 PTY 안정화', layer: 'physical', summary: 'ANSI 출력 안정화' }),
    makeSubject({ id: 'subj.dec.layer2', label: 'Layer-2 크롬 분리 결정', layer: 'virtual', summary: '32px 고정 크롬' }),
    makeSubject({ id: 'subj.dec.sqlite', label: 'SQLite 로컬 저장 채택', layer: 'physical', summary: '트랜잭션 무결성' }),
  ];

  const facts = [
    makeFact({ id: 'fact.canvas.1', subjectId: 'subj.proj.canvas', value: 'Layer-2 크롬과 0.25x~2.0x 시맨틱 줌 동기화 완료' }),
    makeFact({ id: 'fact.canvas.2', subjectId: 'subj.proj.canvas', timeSlice: 'future', value: '대형 36카드 보드 60fps 팬/줌 유지 목표' }),
    makeFact({ id: 'fact.canvas.3', subjectId: 'subj.proj.canvas', timeSlice: 'past', value: '단일 DOM 줌 스케일에서 저배율 헤더 가독성 저하 확인' }),
    makeFact({ id: 'fact.release.1', subjectId: 'subj.proj.release', value: '12월 16일 11:00 KST 통합 시각 QA 게이트 진행 중' }),
    makeFact({ id: 'fact.release.2', subjectId: 'subj.proj.release', timeSlice: 'future', value: '전 시나리오 P0/P1 결함 0건 달성 후 릴리스 태그 생성' }),
    makeFact({ id: 'fact.minsoo.1', subjectId: 'subj.person.minsoo', layer: 'physical', value: 'Gecko 마리오네트 격리 하네스 및 동결 계약 감독' }),
    makeFact({ id: 'fact.minsoo.2', subjectId: 'subj.person.minsoo', layer: 'physical', value: '온톨로지 검색 성능 개선 및 Layer-2 결정 리뷰' }),
    makeFact({ id: 'fact.jiyeon.1', subjectId: 'subj.person.jiyeon', layer: 'physical', value: '디자인 시스템 V9 명세서 작성 및 한글 타이포그래피 감사' }),
    makeFact({ id: 'fact.jiyeon.2', subjectId: 'subj.person.jiyeon', timeSlice: 'future', layer: 'physical', value: '좁은 창(800x600) 이중 스크롤바 제로 정책 검수' }),
    makeFact({ id: 'fact.v9.1', subjectId: 'subj.doc.v9spec', value: 'CSS L1..17856 동결 구간 보호 및 토큰 기반 색 대비 4.5:1 준수' }),
    makeFact({ id: 'fact.v9.2', subjectId: 'subj.doc.v9spec', value: '최소화 타일 96x96 정사각 아이콘 및 0.4x 줌 배지 규격 정의' }),
    makeFact({ id: 'fact.api.1', subjectId: 'subj.doc.apispec', value: 'egdesk-desk-http.mjs 0B 변경 동결 및 로컬 루프백 토큰 인증' }),
    makeFact({ id: 'fact.ontosearch.1', subjectId: 'subj.task.ontosearch', value: '한글 NFC/NFD 자모 분해 입력 모두 NFKC 정규화로 동일 검색 결과 보장' }),
    makeFact({ id: 'fact.ontosearch.2', subjectId: 'subj.task.ontosearch', timeSlice: 'future', value: '검색어 일치 노드 자동 카메라 중앙 정렬 및 상세 드로어 표시' }),
    makeFact({ id: 'fact.pty.1', subjectId: 'subj.task.pty', layer: 'physical', value: 'xterm.js ANSI 컬러 시퀀스 및 UTF-8 한글 출력 안정화' }),
    makeFact({ id: 'fact.layer2.1', subjectId: 'subj.dec.layer2', value: '기본 활성화(EGDESK_CARD_CHROME_LAYER=on)로 화면 고정 32px 크롬 유지' }),
    makeFact({ id: 'fact.layer2.conflict', subjectId: 'subj.dec.layer2', value: '임시 검토안: 저배율에서만 Layer-2 크롬을 지연 활성화하는 대안 논의' }),
    makeFact({ id: 'fact.sqlite.1', subjectId: 'subj.dec.sqlite', layer: 'physical', value: 'WAL 모드 SQLite로 온톨로지 변경 로그 가역 되돌리기 지원' }),
  ];

  const relPairs = [
    ['subj.proj.canvas', 'owned_by', 'subj.person.minsoo'],
    ['subj.proj.canvas', 'documented_in', 'subj.doc.v9spec'],
    ['subj.proj.canvas', 'decided_for', 'subj.dec.layer2'],
    ['subj.proj.canvas', 'depends_on', 'subj.task.ontosearch'],
    ['subj.proj.canvas', 'depends_on', 'subj.task.pty'],
    ['subj.proj.release', 'depends_on', 'subj.proj.canvas'],
    ['subj.proj.release', 'reviewed_by', 'subj.person.jiyeon'],
    ['subj.proj.release', 'documented_in', 'subj.doc.apispec'],
    ['subj.person.jiyeon', 'authored', 'subj.doc.v9spec'],
    ['subj.person.minsoo', 'authored', 'subj.doc.apispec'],
    ['subj.task.ontosearch', 'uses', 'subj.dec.sqlite'],
    ['subj.task.ontosearch', 'reviewed_by', 'subj.person.jiyeon'],
    ['subj.dec.layer2', 'documented_in', 'subj.doc.v9spec'],
    ['subj.dec.sqlite', 'documented_in', 'subj.doc.apispec'],
    ['fact.layer2.1', 'contradicts', 'fact.layer2.conflict'],
  ];

  return {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [...subjects, ...facts],
    edges: relPairs.map(([source, relation, target]) => ({
      id: `${source}:${relation}:${target}`,
      source,
      target,
      relation,
      kind: 'frontmatter',
    })),
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
}

class MiniNode {
  constructor(tag = 'div', { id = '', className = '' } = {}) {
    this.localName = String(tag).toLowerCase();
    this.tagName = this.localName.toUpperCase();
    this.id = id;
    this.className = className;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.hidden = false;
    this.textContent = '';
    this.style = {
      _props: new Map(),
      setProperty(k, v) { this._props.set(k, String(v)); this[k] = String(v); },
      getPropertyValue(k) { return this._props.get(k) ?? this[k] ?? ''; },
      removeProperty(k) { this._props.delete(k); delete this[k]; },
    };
  }
  get parentElement() { return this.parentNode; }
  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.localName === 'html';
  }
  get classList() {
    const self = this;
    const list = () => String(self.className || '').split(/\s+/).filter(Boolean);
    return {
      add: (...cs) => { self.className = [...new Set([...list(), ...cs.filter(Boolean)])].join(' '); },
      remove: (...cs) => { self.className = list().filter((c) => !cs.includes(c)).join(' '); },
      toggle: (c, force) => {
        const on = force === undefined ? !list().includes(c) : Boolean(force);
        if (on) self.className = [...new Set([...list(), c])].join(' ');
        else self.className = list().filter((x) => x !== c).join(' ');
        return on;
      },
      contains: (c) => list().includes(c),
    };
  }
  setAttribute(k, v) {
    const s = String(v);
    this.attrs.set(k, s);
    if (k === 'id') this.id = s;
    if (k === 'class') this.className = s;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = s;
    }
  }
  getAttribute(k) {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) {
    if (!c) return c;
    c.remove();
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  insertBefore(c, ref) {
    if (!c) return c;
    c.remove();
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener() {}
  removeEventListener() {}
  matches(selector) {
    return String(selector).split(',').map((s) => s.trim()).some((s) => {
      if (!s) return false;
      const parts = s.split(/(?=[.#\[])/);
      for (const p of parts) {
        if (p.startsWith('.')) { if (!this.classList.contains(p.slice(1))) return false; }
        else if (p.startsWith('#')) { if (this.id !== p.slice(1)) return false; }
        else if (p.startsWith('[')) {
          const m = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          if (m[2] !== undefined ? val !== m[2] : val == null) return false;
        } else if (p && this.localName !== p.toLowerCase()) return false;
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

test('P1-1: Right floating #egd-canvas-design-bar yields when #egd-hud is open (and stays visible when HUD is hidden)', () => {
  const editableCss = surfaceCss.slice(surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='));
  const rules = readCssRules(editableCss);
  const yieldRule = rules.find((r) => r.media.length === 0
    && r.selectors.some((s) => s.includes('#egd-hud:not(.egd-hud-hidden') && s.endsWith('#egd-canvas-design-bar')));
  assert.ok(yieldRule, 'editable CSS declares #egd-canvas-design-bar yield rule when #egd-hud is open');
  const decl = Object.fromEntries(yieldRule.declarations);
  assert.equal(decl.display, 'none', 'design bar cleanly hides while right HUD is open');

  const matchingSel = yieldRule.selectors.find((s) => s.includes('#egd-hud:not(.egd-hud-hidden'));
  assert.match(matchingSel, /^:root\.egd-design-virtual:has\(> #egd-hud:not\([^)]*\.egd-hud-hidden[^)]*\)\) #egd-canvas-design-bar$/,
    'selector guards against closed .egd-hud-hidden so design bar remains visible when HUD is closed');

  // Verify base design bar rule sits earlier so the yield rule wins cascade cleanly
  const baseIdx = rules.findIndex((r) => r.media.length === 0 && r.selectors.includes(':root.egd-design-virtual #egd-canvas-design-bar'));
  const yieldIdx = rules.indexOf(yieldRule);
  assert.ok(baseIdx >= 0 && yieldIdx > baseIdx, 'yield rule follows base #egd-canvas-design-bar rule');
});

test('P1-2: Board Switcher (#egd-agenda-switcher) clamps max-width cleanly beside open #egd-hud on narrow viewports (0 px² overlap at 800/1024/1440)', () => {
  const hyStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-BEGIN */');
  const hyEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-END */');
  assert.ok(hyStart > 0 && hyEnd > hyStart, 'OVERLAYHYGIENE block exists');
  const hyCss = surfaceCss.slice(hyStart, hyEnd);
  const rules = readCssRules(hyCss);

  const clampRule = rules.find((r) => r.media.some((m) => /max-width:\s*1080px/.test(m))
    && r.selectors.some((s) => s.includes('#egd-hud:not(.egd-hud-hidden') && s.endsWith('#egd-agenda-switcher')));
  assert.ok(clampRule, 'OVERLAYHYGIENE declares @media (max-width: 1080px) max-width clamp for #egd-agenda-switcher when #egd-hud is open');

  const decl = Object.fromEntries(clampRule.declarations);
  assert.equal(decl['box-sizing'], 'border-box');
  assert.equal(decl.background, undefined, 'does not repaint W16 board switcher background');
  assert.equal(decl['background-color'], undefined, 'does not repaint W16 board switcher background-color');
  assert.match(decl['max-width'], /max\(240px,\s*calc\(100vw - 112px - 366px - 12px\)\)/,
    `expected exact narrow-viewport HUD clearance math, got: ${decl['max-width']}`);

  // Verify exact pixel geometry across 1440, 1024, 900, and 800 viewports with HUD open
  for (const vw of [1440, 1024, 900, 800]) {
    const hudWidth = vw <= 1080 ? Math.min(356, vw - 20) : Math.min(396, vw - 20);
    const hudLeft = vw - 10 - hudWidth;
    const swLeft = vw >= 1280
      ? Math.max(112, (vw - Math.min(vw - 176, 1100)) / 2)
      : Math.max(112, (vw - Math.min(vw - 176, 900)) / 2);
    const naturalW = Math.min(416, vw - 32);
    const clampedMaxW = vw <= 1080 ? Math.max(240, vw - 112 - 366 - 12) : Infinity;
    const swWidth = Math.min(naturalW, clampedMaxW);
    const swRight = swLeft + swWidth;

    assert.ok(swWidth >= 240, `vw=${vw}: switcher remains legible (>= 240px, got ${swWidth})`);
    assert.ok(swLeft >= 112, `vw=${vw}: switcher clears left rail (left=${swLeft})`);
    assert.ok(swRight <= hudLeft - 12, `vw=${vw}: switcher right (${swRight}) clears HUD left (${hudLeft}) by >= 12px`);
  }
});

test('P1-3: Connector pill occluded by ANY visible non-endpoint 3rd card even when 1 or both endpoints have higher z-index (04 bring-to-front & 05 minimize tiles)', () => {
  // Exact Scenario 04 geometry: file (z:40024) <-> browser (z:40012), 3rd card memo (z:40023) covers midpoint (584, 224.5)
  const fileRect = { x: 96, y: 92, width: 422, height: 312 };
  const browserRect = { x: 650, y: 92, width: 424, height: 314 };
  const chatRect = { x: 230, y: 155, width: 410, height: 420 };
  const memoRect = { x: 385, y: 120, width: 364, height: 254 };

  const html = new MiniNode('html');
  html.classList.add('egd-design-virtual');
  html.setAttribute('data-egd-card-chrome-layer', '1');
  const viewport = new MiniNode('div', { id: 'egd-canvas-viewport' });
  const layer = new MiniNode('div', { id: 'egd-canvas-layer' });
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  viewport.appendChild(layer);
  html.appendChild(viewport);
  const doc = {
    documentElement: html,
    createElement: (tag) => new MiniNode(tag),
    createElementNS: (_ns, tag) => new MiniNode(tag),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
  };

  const makeCard = (id, rect, zIndex) => {
    const el = new MiniNode('div', { id, className: 'egd-canvas-card' });
    el.style.zIndex = String(zIndex);
    layer.appendChild(el);
    return { kind: 'card', id, element: el, rect };
  };

  const tFile = makeCard('card-qa-file', fileRect, 40024);
  const tBrowser = makeCard('card-qa-browser', browserRect, 40012);
  const tChat = makeCard('card-qa-chat', chatRect, 40016);
  const tMemo = makeCard('egd-memo-card-5', memoRect, 40023);
  const targets = [tFile, tBrowser, tChat, tMemo];

  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: {},
    canvasLayer: layer,
    getTargetRect: (_kind, id) => targets.find((t) => t.id === id)?.rect || null,
    listTargets: () => targets.filter((t) => !t.element.hidden && t.element.isConnected),
    getZoom: () => 1,
  });

  ctrl.store.addConnector({
    id: 'conn-bg-1',
    from: { kind: 'card', id: 'card-qa-file', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'left' },
    label: '핵심 설계 근거',
    state: 'active',
  });
  ctrl.store.addConnector({
    id: 'conn-bg-2',
    from: { kind: 'card', id: 'card-qa-chat', side: 'right' },
    to: { kind: 'card', id: 'card-qa-browser', side: 'bottom' },
    label: '대화 참조 연결',
    state: 'active',
  });
  ctrl.syncAll();

  const getPill = (id) => html.querySelectorAll('.egd-desk-connector-pill').find((p) => p.getAttribute('data-connector-id') === id);
  const p1 = getPill('conn-bg-1');
  const p2 = getPill('conn-bg-2');
  assert.ok(p1 && p2);

  // 1) Scenario 04: fromZ=40024 > memoZ=40023 > toZ=40012 -> pill MUST be occluded behind memo!
  assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'conn-bg-1 occluded behind 3rd card memo even when file card is frontmost');
  assert.equal(p1.hidden, true);
  assert.equal(p1.getAttribute('aria-hidden'), 'true');

  // 2) Even if BOTH endpoints exceed memoZ (40030 & 40028 > 40023), memo still covers connector SVG path (z:4) -> occluded!
  tFile.element.style.zIndex = '40030';
  tBrowser.element.style.zIndex = '40028';
  ctrl.syncPillOcclusion();
  assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'occluded even when both endpoints exceed middle card z');

  // 3) Scenario 05: file & browser minimized into 94x94 tiles above memo; conn-bg-1 is now clear (visible!),
  //    while conn-bg-2 (chat <-> dragged browser tile z:40035) passes behind memo -> conn-bg-2 MUST stay occluded!
  tFile.element.classList.add('egd-card-collapsed');
  tFile.rect = { x: 108, y: 90, width: 94, height: 94 };
  tBrowser.element.classList.add('egd-card-collapsed');
  tBrowser.element.style.zIndex = '40035';
  tBrowser.rect = { x: 660, y: 155, width: 94, height: 94 };
  tChat.rect = { x: 112, y: 360, width: 458, height: 340 };
  tMemo.rect = { x: 610, y: 360, width: 360, height: 250 };
  ctrl.syncAll();

  const p1Min = getPill('conn-bg-1');
  const p2Min = getPill('conn-bg-2');
  assert.equal(p1Min.getAttribute('data-connector-occluded'), null, 'unoccluded conn-bg-1 between minimized tiles stays visible');
  assert.equal(p1Min.hidden, false);
  assert.equal(p2Min.getAttribute('data-connector-occluded'), 'true', 'conn-bg-2 crossing behind memo stays occluded even when browser tile z > memo z');
  assert.equal(p2Min.hidden, true);

  // 4) Connect Mode still reveals occluded pills; closing/collapsing memo restores conn-bg-2
  ctrl.setConnectMode(true);
  assert.equal(p2Min.getAttribute('data-connector-occluded'), null);
  ctrl.setConnectMode(false);
  assert.equal(p2Min.getAttribute('data-connector-occluded'), 'true');
  tMemo.element.classList.add('egd-card-collapsed');
  ctrl.syncPillOcclusion();
  assert.equal(p2Min.getAttribute('data-connector-occluded'), null, 'minimizing middle card restores pill');

  // 5) Pure helper check: endpoints never self-occlude even if pill overlaps an endpoint rect
  const selfCovered = Connectors.isConnectorPillOccluded(
    { x: 150, y: 150, halfWidth: 40, halfHeight: 12 },
    { from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' } },
    [
      { kind: 'card', id: 'a', rect: { x: 100, y: 100, width: 200, height: 200 }, zIndex: 40010 },
      { kind: 'card', id: 'b', rect: { x: 400, y: 100, width: 200, height: 200 }, zIndex: 40012 },
    ],
  );
  assert.equal(selfCovered, false, 'endpoint cards never occlude their own connector pill');

  ctrl.dispose();
});

test('P1-4: File Card removes nested vertical scrollbars, adds ZERO @container at-rules, and toggles .egd-file-card-narrow via ResizeObserver with clean disconnect', async () => {
  const lookStart = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const lookEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(lookStart > 0 && lookEnd > lookStart);
  // Only the ontology reader sizes itself by container. Its block is skipped as one BEGIN/END pair; without the pair nothing is skipped.
  const lookNoComments = surfaceCss.slice(lookStart, lookEnd)
    .replace(/\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(lookNoComments, /@container\b/i, 'EGD-DESIGN-VIRTUAL outside the ontology reader must contain ZERO @container at-rules');

  const ctStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-BEGIN */');
  const ctEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-END */');
  assert.ok(ctStart > 0 && ctEnd > ctStart);
  const ctCss = surfaceCss.slice(ctStart, ctEnd);
  const ctRules = readCssRules(ctCss);

  // 1) File review diff hunk removes vertical max-height/overflow trap while keeping horizontal scroll
  const hunkRule = ctRules.find((r) => r.media.length === 0
    && r.selectors.includes(':root.egd-design-virtual :is(.egdesk-file-review, .egdesk-file-change-diff) .egdesk-diff-hunk'));
  assert.ok(hunkRule, 'file review diff hunk rule found');
  const hunkDecl = Object.fromEntries(hunkRule.declarations);
  assert.equal(hunkDecl['max-height'], 'none', 'diff hunk must not impose inner 18rem vertical cap inside scrolling file workspace');
  assert.equal(hunkDecl['overflow-y'], 'visible', 'diff hunk lets outer workspace own vertical scroll');
  assert.equal(hunkDecl['overflow-x'], 'auto', 'diff hunk preserves horizontal scroll for wide lines');

  // 2) CodeMirror yields inner vertical scrollbar when review/check panel is open inside the same scrolling workspace
  const cmEditorRule = ctRules.find((r) => r.selectors.some((s) => s.includes('.egdesk-file-workspace:has(> .egdesk-file-review:not([hidden]), > .egdesk-file-check-result:not([hidden]))') && s.endsWith('.cm-editor')));
  const cmScrollerRule = ctRules.find((r) => r.selectors.some((s) => s.includes('.egdesk-file-workspace:has(> .egdesk-file-review:not([hidden]), > .egdesk-file-check-result:not([hidden]))') && s.endsWith('.cm-scroller')));
  assert.ok(cmEditorRule && cmScrollerRule, 'workspace-with-review CodeMirror single-scroll rules exist');
  assert.equal(Object.fromEntries(cmEditorRule.declarations).height, 'auto');
  assert.equal(Object.fromEntries(cmScrollerRule.declarations)['overflow-y'], 'visible');
  assert.equal(Object.fromEntries(cmScrollerRule.declarations)['overflow-x'], 'auto');

  // 3) Class-scoped narrow-card single-column stack rules (.egd-file-card-mount.egd-file-card-narrow)
  const narrowPrefix = ':root.egd-design-virtual .egd-file-card .egd-file-card-mount.egd-file-card-narrow ';
  const narrowRules = ctRules.filter((r) => r.media.length === 0 && r.selectors.some((s) => s.startsWith(narrowPrefix)));
  const findNarrow = (tail) => narrowRules.find((r) => r.selectors.some((s) => s.endsWith(tail)));
  const viewRule = findNarrow('.egdesk-file-view:not([data-file-state="empty"], [data-file-state="unconnected"])');
  const treeRule = findNarrow('.egdesk-file-tree-panel');
  const searchRule = findNarrow('.egdesk-file-search-results:not(:empty)');
  const wsRule = findNarrow('.egdesk-file-workspace');
  const statusRule = findNarrow('.egdesk-file-status');
  const errorRule = findNarrow('.egdesk-file-error');
  assert.ok(viewRule && treeRule && searchRule && wsRule && statusRule && errorRule, 'all 6 class-scoped narrow stack rules declared');
  assert.equal(Object.fromEntries(viewRule.declarations)['grid-template-columns'], 'minmax(0, 1fr)');
  assert.equal(Object.fromEntries(treeRule.declarations)['grid-row'], '2');
  assert.equal(Object.fromEntries(searchRule.declarations)['grid-row'], '3');
  assert.equal(Object.fromEntries(wsRule.declarations)['grid-row'], '4');
  assert.equal(Object.fromEntries(statusRule.declarations)['grid-row'], '5');
  assert.equal(Object.fromEntries(errorRule.declarations)['grid-row'], '6');

  // 4) Behavioral ResizeObserver + cleanup proof on EGDeskSurfaceFileCard.createFileCardZone
  const observers = [];
  const prevRO = globalThis.ResizeObserver;
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.ChromeUtils;
  const cleanups = [];
  const resizeListeners = [];
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) { this.observed.push(target); }
    disconnect() { this.disconnected = true; }
    emit(width) { this.cb([{ contentRect: { width } }]); }
  }
  try {
    globalThis.ResizeObserver = FakeResizeObserver;
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
    globalThis.ChromeUtils = { importESModule: () => { throw new Error('test-stop'); } };

    const makeEl = (tag, props = {}, ...children) => {
      const n = new MiniNode(tag, { className: props.class || '' });
      if (props.style) Object.assign(n.style, props.style);
      if (props.data) Object.assign(n.dataset, props.data);
      if (props.hidden) n.hidden = true;
      for (const ch of children) {
        if (typeof ch === 'string') n.textContent += ch;
        else if (ch) n.appendChild(ch);
      }
      return n;
    };
    const rootCard = new MiniNode('section', { id: 'egd-file-card-1', className: 'egd-canvas-card egd-file-card' });
    rootCard.style.width = '382px';
    const slots = { identity: new MiniNode('div'), actions: new MiniNode('div'), content: new MiniNode('div') };
    rootCard.appendChild(slots.content);
    const zone = createFileCardZone({
      FileCardState: {
        fileCardRecord: () => ({}),
        createFileCloseGate: ({ dispose }) => ({ requestClose: () => dispose() }),
        extractErrorText: (e) => String(e?.message || e || ''),
      },
      allocCardSeq: () => 1,
      boardNotice() {},
      bridgeUrl: (u) => u,
      chatBindingNonce: () => 'n1',
      chatInputSourceForView: () => null,
      cloneJson: (v) => structuredClone(v),
      el: makeEl,
      focusCanvasCard() {},
      getCodexThreadById: () => null,
      getProjectTarget: () => null,
      markAgendaDirty() {},
      openChatInputPanel() {},
      resolveCanvasCardPlacement: () => ({ x: 94, y: 86, width: 382, height: 548 }),
      revealPlacedCanvasCard() {},
      spawnDeskWindowShell: ({ style }) => {
        if (style) Object.assign(rootCard.style, style);
        return {
          root: rootCard,
          slots,
          onResize: (fn) => resizeListeners.push(fn),
          registerCleanup: (fn) => cleanups.push(fn),
        };
      },
      spawnTerminalCard: () => null,
      state: { codex: {} },
    });

    const card = zone.spawnFileCard({ openMode: 'new', restore: true });
    await card._fileReady;
    const mount = slots.content.querySelector('.egd-file-card-mount');
    assert.ok(mount, 'file card mount created');
    assert.equal(mount.classList.contains('egd-file-card-narrow'), true, 'initial 382px width marks mount narrow');
    assert.equal(observers.length, 1, 'one ResizeObserver attached to mount');
    assert.equal(observers[0].observed[0], mount);

    // Expanding past 520px clears narrow class; shrinking to 332px re-applies narrow class
    observers[0].emit(640);
    assert.equal(mount.classList.contains('egd-file-card-narrow'), false, '640px wide card clears narrow stack');
    observers[0].emit(520);
    assert.equal(mount.classList.contains('egd-file-card-narrow'), true, '520px boundary activates narrow stack');
    observers[0].emit(332);
    assert.equal(mount.classList.contains('egd-file-card-narrow'), true, '332px narrow card stays stacked');

    // Shell cleanup disconnects ResizeObserver cleanly (zero observer leak)
    assert.equal(observers[0].disconnected, false);
    for (const fn of cleanups) fn();
    assert.equal(observers[0].disconnected, true, 'ResizeObserver disconnected cleanly on shell cleanup');
  } finally {
    if (prevRO === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = prevRO;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevChrome === undefined) delete globalThis.ChromeUtils; else globalThis.ChromeUtils = prevChrome;
  }
});

test('P1-5: Ontology Map V2 populated Korean graph achieves 0 label-label and 0 label-dot overlaps across viewports, keeping outward satellite labels and viewBox bounds', () => {
  const graph = buildWave2KoreanOntologyGraph();
  const resourceGraph = {
    nodes: [{
      id: 'res:machine:local',
      type: 'resource',
      resourceKind: 'machine',
      layer: 'physical',
      label: '로컬 컴퓨터',
      subLabel: 'CPU 35% · RAM 79%',
      cpuPercent: 35,
      memoryPercent: 79,
    }],
  };

  for (const dims of [
    { name: '1014x450 (Wave 2 stage)', width: 1014, height: 450 },
    { name: '900x480 (standard)', width: 900, height: 480 },
    { name: '680x354 (compact)', width: 680, height: 354 },
  ]) {
    const t0 = performance.now();
    const gvm = MapV2.buildOntologyVisualGraphModel(graph, {
      focusedSubjectId: 'subj.dec.layer2',
      width: dims.width,
      height: dims.height,
      resourceGraph,
    });
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 100, `${dims.name}: bounded layout time (${elapsedMs.toFixed(1)}ms < 100ms)`);

    // Determinism check
    const gvm2 = MapV2.buildOntologyVisualGraphModel(graph, {
      focusedSubjectId: 'subj.dec.layer2',
      width: dims.width,
      height: dims.height,
      resourceGraph,
    });
    assert.deepEqual(
      gvm.nodes.map((n) => [n.id, Math.round(n.x * 100), Math.round(n.y * 100)]),
      gvm2.nodes.map((n) => [n.id, Math.round(n.x * 100), Math.round(n.y * 100)]),
      `${dims.name}: layout is 100% deterministic`,
    );

    const boxes = gvm.nodes.map((n) => ({ node: n, labelBox: renderedOntologyLabelRect(n) }));

    // 1) Zero label-label AABB overlap across ALL node pairs (including 김민수/박지연, Layer-2/satellites, API/Canvas)
    const labelOverlaps = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const area = rectOverlapArea(boxes[i].labelBox, boxes[j].labelBox);
        if (area > 0) {
          labelOverlaps.push({ a: boxes[i].node.shortLabel, b: boxes[j].node.shortLabel, area: Math.round(area * 10) / 10 });
        }
      }
    }
    assert.deepEqual(labelOverlaps, [], `${dims.name}: zero label-label overlaps (got ${JSON.stringify(labelOverlaps)})`);

    // 2) Zero label-vs-other-node-dot overlap
    const labelDotOverlaps = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = 0; j < boxes.length; j += 1) {
        if (i === j) continue;
        const other = boxes[j].node;
        const dotBox = {
          minX: other.x - other.radius,
          maxX: other.x + other.radius,
          minY: other.y - other.radius,
          maxY: other.y + other.radius,
        };
        const area = rectOverlapArea(boxes[i].labelBox, dotBox);
        if (area > 0) {
          labelDotOverlaps.push({ labelOf: boxes[i].node.shortLabel, dotOf: other.shortLabel, area: Math.round(area * 10) / 10 });
        }
      }
    }
    assert.deepEqual(labelDotOverlaps, [], `${dims.name}: zero label-dot overlaps (got ${JSON.stringify(labelDotOverlaps)})`);

    // 3) Zero circle-circle overlap & all labels inside viewBox
    const vb = gvm.viewBox;
    for (let i = 0; i < boxes.length; i += 1) {
      const { node: a, labelBox } = boxes[i];
      assert.ok(labelBox.minX >= vb.x && labelBox.maxX <= vb.x + vb.width, `${dims.name}: ${a.shortLabel} X fits viewBox`);
      assert.ok(labelBox.minY >= vb.y && labelBox.maxY <= vb.y + vb.height, `${dims.name}: ${a.shortLabel} Y fits viewBox`);
      for (let j = i + 1; j < boxes.length; j += 1) {
        const b = boxes[j].node;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        assert.ok(dist >= a.radius + b.radius + 22, `${dims.name}: ${a.shortLabel} <-> ${b.shortLabel} circle dist ${dist.toFixed(1)}`);
      }
    }

    // 4) Satellites keep outward radial labels away from focused hub
    const hub = gvm.nodes.find((n) => n.id === 'subj.dec.layer2');
    for (const sat of gvm.nodes.filter((n) => n.kind === 'fact' || n.kind === 'part')) {
      const vx = sat.x - hub.x;
      const vy = sat.y - hub.y;
      assert.ok(vx * sat.labelDx + vy * sat.labelDy > 0, `${dims.name}: satellite ${sat.shortLabel} label points outward from hub`);
    }
  }
});

test('Hygiene: connector occlusion block has zero instanceof/timers and CSS adds zero semantic-level selectors or forbidden literals', () => {
  const start = connectorsSrc.indexOf('export const CANVAS_CONNECTOR_OCCLUDED_ATTR');
  const end = connectorsSrc.indexOf('export function createCanvasConnectorStore', start);
  const block = connectorsSrc.slice(start, end);
  assert.doesNotMatch(block, /\binstanceof\b/);
  assert.doesNotMatch(block, /\b(?:setTimeout|setInterval)\s*\(/);
  assert.doesNotMatch(block, /readConnectorTargetZIndex/, 'dead z-index helper removed cleanly');
});
