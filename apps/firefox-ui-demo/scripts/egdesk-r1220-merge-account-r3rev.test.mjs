import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing ${name}`);
  let p = 0;
  let body = -1;
  for (let i = surfaceSrc.indexOf('(', start); i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '(') p += 1;
    else if (surfaceSrc[i] === ')') { p -= 1; if (p === 0) { body = surfaceSrc.indexOf('{', i + 1); break; } }
  }
  assert.ok(body >= 0);
  let d = 0;
  for (let i = body; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') d += 1;
    else if (surfaceSrc[i] === '}') { d -= 1; if (d === 0) return surfaceSrc.slice(start, i + 1); }
  }
  assert.fail(`unclosed ${name}`);
}

test('B1: unifiedDebugFindOpenOntologyCard uses querySelector fast path and only calls querySelectorAll when first card is disposed', () => {
  const fnSrc = extractFn('unifiedDebugFindOpenOntologyCard');
  let qs = 0;
  let qsa = 0;
  const runWith = (cards) => {
    qs = 0;
    qsa = 0;
    const doc = {
      querySelector: () => { qs += 1; return cards[0] ?? null; },
      querySelectorAll: () => { qsa += 1; return cards; },
    };
    return new Function('document', `${fnSrc}\nreturn unifiedDebugFindOpenOntologyCard();`)(doc);
  };

  assert.equal(runWith([]), null);
  assert.equal(qs, 1);
  assert.equal(qsa, 0, 'must not call querySelectorAll when no ontology card exists');

  const live = { id: 'live', _ontologyDisposed: false };
  assert.equal(runWith([live]), live);
  assert.equal(qs, 1);
  assert.equal(qsa, 0, 'must not call querySelectorAll when first ontology card is live');

  const disposed = { id: 'disposed', _ontologyDisposed: true };
  assert.equal(runWith([disposed, live]), live);
  assert.equal(qs, 1);
  assert.equal(qsa, 1, 'must fall back to querySelectorAll only when first card is disposed');
});

test('C1-P1: board B in-place reopen is not blocked by board A empty base frame', () => {
  const fn = extractFn('restoreBoardEntityFrames');
  const restored = [];
  const state = {
    entityFrames: {
      listFrames: () => [{ frameId: 'eframe:topic-x', cardIds: [] }],
      restoreFrame: (a) => { restored.push(a); return { frame: a }; },
      syncAll: () => {},
    },
    canvasConnectors: { attachPortsToAll: () => {}, syncAll: () => {} },
  };
  new Function('state', `${fn}\nreturn restoreBoardEntityFrames;`)(state)({
    id: 'egd-board-2',
    offset: { x: 0, y: 0 },
    members: [{ sourceId: 'b-card-1', viewId: 'b-card-1' }],
    source: { entityFrames: [{ frameId: 'eframe:topic-x-egd-board-2', subjectId: 'topic-x', cardIds: ['b-card-1'], label: 'B' }] },
  });
  assert.equal(restored.length, 1);
});

test('C2-P1: Ctrl+Enter on empty rendered panel refreshes instead of executing late ask row', () => {
  const fn = extractFn('handleRailSearchKeydown');
  let executed = null;
  let reopened = 0;
  const state = {
    railSearch: { query: 'ghost', open: true, activeIndex: 0, activeKey: null, renderedQuery: 'ghost', renderedKeys: [], renderedAskKey: null },
  };
  const handler = new Function(
    'state', 'RailSearchView', 'railSearchQuery', 'buildRailSearchResults',
    'openRailSearchPanel', 'closeRailSearchPanel', 'setRailSearchScope',
    'railSearchBrowserUrl', 'focusOpenSourceCard', 'browserSourceRef', 'executeRailSearchResult',
    `${fn}\nreturn handleRailSearchKeydown;`,
  )(
    state, { imeHoldsKey: () => false, RAIL_SEARCH_SCOPES: [] },
    (v) => String(v || '').replace(/\s+/g, ' ').trim(),
    () => [{ key: 'ask:ghost', type: 'ask' }],
    () => { reopened += 1; }, () => {}, () => {}, () => '', () => null, () => null,
    (r) => { executed = r.key; },
  );
  handler({ key: 'Enter', ctrlKey: true, preventDefault() {}, stopPropagation() {} }, { value: 'ghost' });
  assert.equal(executed, null);
  assert.equal(reopened, 1);
});

test('C6-P1: legacy boardNoticeAfterLateStart keeps notice.recipients in sync so later profileId start does not revert earlier lead', () => {
  const notice = {
    requestId: 'req-1',
    groups: [['보류', ['리드', '분석가']]],
    recipients: [
      { profileId: 'p1', label: '리드', group: '보류' },
      { profileId: 'p2', label: '분석가', group: '보류' },
    ],
    text: '보류: 리드, 분석가',
  };
  const a1 = BoardThread.boardNoticeAfterLateStart(notice, 'req-1~p1', '리드', null);
  const a2 = BoardThread.boardNoticeAfterLateStart(a1, 'req-1~p2', '분석가', 'p2');
  assert.equal(a1.text, '접수: 리드 · 보류: 분석가');
  assert.equal(a2, null, 'both deferred recipients started so notice should clear instead of reverting lead to 보류');
});
