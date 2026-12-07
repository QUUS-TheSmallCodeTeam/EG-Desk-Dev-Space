import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as Extras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractRender(src) {
  const semantic = src.indexOf('  function installSemanticZoom(');
  assert.ok(semantic > 0, 'installSemanticZoom exists');
  const start = src.indexOf('    const render = () => {', semantic);
  const end = src.indexOf('\n    syncEntries();', start);
  assert.ok(start > semantic && end > start, 'semantic render exists');
  return src.slice(start, end);
}

function makeFakeNode(tag = 'div') {
  const attrs = new Map();
  const node = {
    tag,
    id: '',
    hidden: false,
    textContent: '',
    style: { left: '0px', top: '0px', width: '400px', height: '300px', zIndex: '1' },
    dataset: {},
    classList: { contains: () => false },
    isConnected: true,
    offsetWidth: 400,
    offsetHeight: 300,
    getAttribute: k => attrs.get(k) ?? null,
    setAttribute: (k, v) => { attrs.set(k, String(v)); },
    removeAttribute: k => { attrs.delete(k); },
    querySelector: () => null,
    appendChild: child => child,
    remove() {},
  };
  return node;
}

function renderSemanticAriaForCards(cardsSpec) {
  const renderCode = extractRender(surfaceSource);
  const typeLabelsMatch = surfaceSource.match(/const typeLabels = (\{[^}]+\});/);
  assert.ok(typeLabelsMatch, 'typeLabels exists in installSemanticZoom');
  const typeLabels = new Function(`return ${typeLabelsMatch[1]};`)();

  const entries = new Map();
  const clusterButtons = new Map();
  const proxies = new Map();
  for (const spec of cardsSpec) {
    const card = makeFakeNode('section');
    card.id = spec.id;
    if (spec.uri) card._browserState = { uri: spec.uri, loading: false };
    const proxy = makeFakeNode('button');
    const label = makeFakeNode('span');
    const source = makeFakeNode('span');
    const entry = {
      card,
      proxy,
      label,
      source,
      kind: spec.kind,
      bodyFontPx: 12,
      level: 'detail',
      title: spec.title,
    };
    entries.set(card, entry);
    proxies.set(spec.id, proxy);
  }

  const ctx = {
    state: { zoom: 0.22, pan: { x: 0, y: 0 }, codex: {}, canvasUserCameraRevision: 0, canvasSelectionRevision: 0 },
    window: { innerWidth: 1280, innerHeight: 720 },
    document: { activeElement: null, getElementById: () => null },
    viewport: makeFakeNode('div'),
    layer: makeFakeNode('div'),
    entries,
    clusterButtons,
    coarsePointer: { matches: false },
    detailWidth: 240,
    detailHeight: 180,
    typeLabels,
    SurfaceState,
    syncEntries: () => {},
    authorVisible: () => true,
    briefingMarkersForRender: () => new Map(),
    isCardFullscreen: () => false,
    safeViewportRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    fitCodexChatCardToReadableViewport: () => false,
    screenRect: () => ({ x: 100, y: 100, width: 120, height: 90 }),
    browserPresentationMayNeedMetrics: () => false,
    setBriefingIdentity: () => {},
    restoreBriefingReadingFocus: () => {},
    titleFor: entry => entry.title,
    browserDisplayHost: uri => {
      try { return new URL(uri).hostname; } catch { return ''; }
    },
    briefingFrame: () => ({ labelHeight: 24, labelGap: 4 }),
    place: () => {},
    el: tag => makeFakeNode(tag),
    focusCluster: () => {},
    parsePxNumber: (v, f = 0) => Number.parseFloat(v) || f,
    syncProjectionAccessibility: () => {},
    syncReadingViewport: () => {},
    watchReadingGeometry: () => {},
  };

  const render = new Function(...Object.keys(ctx), `${renderCode}\nreturn render;`)(...Object.values(ctx));
  render();
  return Object.fromEntries([...proxies.entries()].map(([id, proxy]) => [id, proxy.getAttribute('aria-label')]));
}

test('edgeDotModel avoids duplicate "카드 카드" and keeps accurate particles across titles', () => {
  const singlePoints = [
    { id: 'v-card', side: 'bottom', x: 80, y: 700, distance: 5 },
    { id: 'v-new-card', side: 'bottom', x: 140, y: 700, distance: 10 },
    { id: 'v-win', side: 'bottom', x: 200, y: 700, distance: 20 },
    { id: 'v-browser', side: 'right', x: 1260, y: 120, distance: 10 },
    { id: 'v-onto', side: 'right', x: 1260, y: 200, distance: 20 },
    { id: 'v-file', side: 'left', x: 12, y: 120, distance: 10 },
    { id: 'v-term', side: 'left', x: 12, y: 200, distance: 20 },
    { id: 'v-note', side: 'top', x: 120, y: 12, distance: 10 },
    { id: 'v-server', side: 'top', x: 220, y: 12, distance: 20 },
  ];
  const titles = new Map([
    ['v-card', '카드'],
    ['v-new-card', '새 카드'],
    ['v-win', '창'],
    ['v-browser', '브라우저'],
    ['v-onto', '기억 지도'],
    ['v-file', '파일'],
    ['v-term', '터미널'],
    ['v-note', '메모'],
    ['v-server', '서버'],
  ]);
  const dots = Extras.edgeDotModel(singlePoints, { titles });
  const byId = Object.fromEntries(dots.map(dot => [dot.id, dot.label]));

  assert.equal(byId['v-card'], '아래쪽 화면 밖 · 카드로 이동');
  assert.equal(byId['v-new-card'], '아래쪽 화면 밖 · 새 카드로 이동');
  assert.equal(byId['v-win'], '아래쪽 화면 밖 · 창 카드로 이동');
  assert.equal(byId['v-browser'], '오른쪽 화면 밖 · 브라우저 카드로 이동');
  assert.equal(byId['v-onto'], '오른쪽 화면 밖 · 기억 지도 카드로 이동');
  assert.equal(byId['v-file'], '왼쪽 화면 밖 · 파일 카드로 이동');
  assert.equal(byId['v-term'], '왼쪽 화면 밖 · 터미널 카드로 이동');
  assert.equal(byId['v-note'], '위쪽 화면 밖 · 메모 카드로 이동');
  assert.equal(byId['v-server'], '위쪽 화면 밖 · 서버 카드로 이동');

  for (const dot of dots) {
    assert.doesNotMatch(dot.label, /카드\s+카드/, `must not duplicate 카드: ${dot.label}`);
  }

  // Folded +N dot whose nearest View title is "카드"
  const foldedPoints = [50, 40, 30, 20, 10].map((distance, idx) => ({
    id: `b${idx}`, side: 'bottom', x: 100 + idx * 40, y: 700, distance,
  }));
  const folded = Extras.edgeDotModel(foldedPoints, { titles: new Map([['b2', '카드']]) });
  const more = folded.find(dot => dot.type === 'more');
  assert.equal(more.label, '아래쪽 화면 밖 카드 3개 더 · 가장 가까운 카드로 이동');
});

test('semantic zoom proxy aria-label selects 로/으로 accurately and avoids duplicate prefix/target', () => {
  const labels = renderSemanticAriaForCards([
    { id: 'c-browser-host', kind: 'browser', title: 'slow', uri: 'http://127.0.0.1:39229/' },
    { id: 'c-browser-dup', kind: 'browser', title: '브라우저', uri: '' },
    { id: 'c-chat', kind: 'chat', title: 'Codex 132' },
    { id: 'c-chat-dup', kind: 'chat', title: '대화' },
    { id: 'c-onto-dup', kind: 'ontology', title: '기억 지도' },
    { id: 'c-onto-named', kind: 'ontology', title: '회사 서버' },
    { id: 'c-file', kind: 'file', title: 'README.md' },
    { id: 'c-file-dup', kind: 'file', title: '파일' },
    { id: 'c-term', kind: 'terminal', title: 'zsh' },
    { id: 'c-term-dup', kind: 'terminal', title: '터미널' },
    { id: 'c-settings', kind: 'settings', title: '일반' },
    { id: 'c-settings-dup', kind: 'settings', title: '설정' },
    { id: 'c-memo', kind: 'memo', title: '노트' },
    { id: 'c-evidence', kind: 'input-evidence', title: '계약서' },
    { id: 'c-result', kind: 'result', title: '요약' },
  ]);

  assert.equal(labels['c-browser-host'], 'slow · 127.0.0.1 · 브라우저로 이동');
  assert.equal(labels['c-browser-dup'], '브라우저로 이동');
  assert.equal(labels['c-chat'], 'Codex 132 · 대화로 이동');
  assert.equal(labels['c-chat-dup'], '대화로 이동');
  assert.equal(labels['c-onto-dup'], '기억 지도로 이동');
  assert.equal(labels['c-onto-named'], '회사 서버 · 기억 지도로 이동');
  assert.equal(labels['c-file'], 'README.md · 파일로 이동');
  assert.equal(labels['c-file-dup'], '파일로 이동');
  assert.equal(labels['c-term'], 'zsh · 터미널로 이동');
  assert.equal(labels['c-term-dup'], '터미널로 이동');
  assert.equal(labels['c-settings'], '일반 · 설정으로 이동');
  assert.equal(labels['c-settings-dup'], '설정으로 이동');
  assert.equal(labels['c-memo'], '노트 · 화면으로 이동');
  assert.equal(labels['c-evidence'], '계약서 · 자료로 이동');
  assert.equal(labels['c-result'], '요약 · 결과로 이동');
});

test('surfaceSemanticAccessibleLabel handles batchim/no-batchim/rieul names and deduplication directly', () => {
  assert.equal(typeof SurfaceState.surfaceSemanticAccessibleLabel, 'function');
  const cases = [
    // [identity, typeLabel, expected]
    ['창', '창', '창으로 이동'],
    ['작업', '창', '작업 · 창으로 이동'],
    ['브라우저', '브라우저', '브라우저로 이동'],
    ['slow · 127.0.0.1', '브라우저', 'slow · 127.0.0.1 · 브라우저로 이동'],
    ['온톨로지', '온톨로지', '온톨로지로 이동'],
    ['회사 · 온톨로지', '온톨로지', '회사 · 온톨로지로 이동'],
    ['파일', '파일', '파일로 이동'],
    ['문서.md', '파일', '문서.md · 파일로 이동'],
    ['터미널', '터미널', '터미널로 이동'],
    ['zsh', '터미널', 'zsh · 터미널로 이동'],
    ['노트', '노트', '노트로 이동'],
    ['회의록', '노트', '회의록 · 노트로 이동'],
    ['서버', '서버', '서버로 이동'],
    ['운영', '서버', '운영 · 서버로 이동'],
    ['설정', '설정', '설정으로 이동'],
    ['화면', '화면', '화면으로 이동'],
    ['작업함', '작업함', '작업함으로 이동'],
    ['책상', '책상', '책상으로 이동'],
    ['', '브라우저', '브라우저로 이동'],
  ];
  for (const [identity, typeLabel, expected] of cases) {
    assert.equal(
      SurfaceState.surfaceSemanticAccessibleLabel({ identity, typeLabel }),
      expected,
      `identity=${JSON.stringify(identity)} typeLabel=${JSON.stringify(typeLabel)}`,
    );
  }
  assert.equal(
    SurfaceState.surfaceSemanticAccessibleLabel({
      identity: '근거 1 · 문서',
      typeLabel: '브라우저',
      marker: { identity: '문서' },
      briefingReading: false,
    }),
    '근거 1 · 문서 · Enter로 카드 읽기',
  );
  assert.equal(
    SurfaceState.surfaceSemanticAccessibleLabel({
      identity: '근거 1 · 문서',
      typeLabel: '브라우저',
      marker: { identity: '문서' },
      briefingReading: true,
      partial: ' · 읽기 배율 유지 · 일부 영역은 이동해 확인',
    }),
    '근거 1 · 문서 · 읽기 중 · Escape로 카드 탐색 · 읽기 배율 유지 · 일부 영역은 이동해 확인',
  );
});
