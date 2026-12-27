import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('R2: perfBoardScaleSetRailSearchQuery clears activeKey, personMoved, and suggestion before sync render', () => {
  const fnPerfSet = extractFn('perfBoardScaleSetRailSearchQuery');
  const fnRender = extractFn('renderRailSearchPanel');
  const state = {
    railSearch: {
      query: 'first',
      scope: 'all',
      open: true,
      activeIndex: 1,
      activeKey: 'card:keep',
      personMoved: true,
      suggestion: { id: 'old' },
      visibleLimit: 10,
      moreCount: 0,
      renderedQuery: 'first',
      renderedKeys: ['card:other', 'card:keep'],
      renderedAskKey: null,
    },
  };
  const results = [
    { key: 'card:new-top', section: 's', type: 'card', title: 'New Top', subtitle: '' },
    { key: 'card:keep', section: 's', type: 'card', title: 'Keep', subtitle: '' },
  ];
  const fakePanel = { contains: () => false, replaceChildren: () => {}, querySelector: () => null, querySelectorAll: () => [] };
  const fakeDoc = { activeElement: null, getElementById: () => fakePanel, querySelector: () => null };
  const RailSearchView = { normalizeScope: (s) => s || 'all', RAIL_SEARCH_SCOPES: [{ id: 'all', label: '전체', title: '전체' }], emptyState: () => null };
  const SurfaceState = { railSearchSectionLabel: (t) => t };
  const api = new Function(
    'state', 'document', 'RailSearchView', 'SurfaceState', 'el',
    'buildRailSearchResults', 'updateRailSearchActiveRow', 'updateRailSearchPanelPlacement',
    'openRailSearchPanel', 'scheduleRailSearchFiles', 'scheduleHudRouting',
    `let perfBoardScaleRailRenderDeferred = 0;\n${fnRender}\n${fnPerfSet}\nreturn { perfBoardScaleSetRailSearchQuery, renderRailSearchPanel };`,
  )(
    state, fakeDoc, RailSearchView, SurfaceState, () => ({}),
    () => results, () => {}, () => {},
    () => {},
    () => { api.renderRailSearchPanel(fakePanel); },
    () => {},
  );
  api.perfBoardScaleSetRailSearchQuery('second');
  assert.equal(state.railSearch.activeIndex, 0);
  assert.equal(state.railSearch.activeKey, 'card:new-top');
  assert.equal(state.railSearch.personMoved, false);
  assert.equal(state.railSearch.suggestion, null);
});

test('P2b: Enter on empty renderedKeys=[] refreshes panel instead of executing late-arriving row', () => {
  const fnKey = extractFn('handleRailSearchKeydown');
  const state = {
    railSearch: { query: 'ghost', open: true, activeIndex: 0, activeKey: null, renderedQuery: 'ghost', renderedKeys: [], renderedAskKey: null },
  };
  let executed = null;
  let reopened = 0;
  const RailSearchView = { imeHoldsKey: () => false, RAIL_SEARCH_SCOPES: [] };
  const handler = new Function(
    'state', 'RailSearchView', 'railSearchQuery', 'buildRailSearchResults',
    'openRailSearchPanel', 'closeRailSearchPanel', 'setRailSearchScope',
    'railSearchBrowserUrl', 'focusOpenSourceCard', 'browserSourceRef', 'executeRailSearchResult',
    `${fnKey}\nreturn handleRailSearchKeydown;`,
  )(
    state, RailSearchView,
    (v) => String(v || '').replace(/\s+/g, ' ').trim(),
    () => [{ key: 'card:late-appeared', type: 'card', execute: () => {} }],
    () => { reopened += 1; }, () => {}, () => {}, () => '', () => null, () => null,
    (r) => { executed = r.key; },
  );
  handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} }, { value: 'ghost' });
  assert.equal(executed, null, 'must not execute row absent from empty rendered panel');
  assert.equal(reopened, 1, 'must refresh panel when new row appeared after empty render');
});
