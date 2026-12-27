import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing function ${name}`);
  let parenDepth = 0;
  let bodyStart = -1;
  for (let i = surfaceSrc.indexOf('(', start); i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '(') parenDepth += 1;
    else if (surfaceSrc[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { bodyStart = surfaceSrc.indexOf('{', i + 1); break; }
    }
  }
  assert.ok(bodyStart >= 0, `missing body for ${name}`);
  let depth = 0;
  for (let i = bodyStart; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

function makeEl(tag, attrs = {}, ...children) {
  return {
    tag,
    attrs,
    children: children.flat().filter(Boolean),
    dataset: { ...(attrs.data || {}) },
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    setAttribute: () => {},
    removeAttribute: () => {},
    replaceChildren: (...kids) => { kids; },
    appendChild: () => {},
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

test('F2: double-space query stores normalized renderedQuery so disappearing row cannot fall through to web search', () => {
  const rqSrc = extractFn('railSearchQuery');
  const renderSrc = extractFn('renderRailSearchPanel');
  const keySrc = extractFn('handleRailSearchKeydown');

  const panel = makeEl('div');
  let currentResults = [
    { key: 'card:a', type: 'card', section: '화면', title: 'Alpha Beta', subtitle: '' },
    { key: 'web:alpha beta', type: 'web', section: '웹', title: 'alpha beta', subtitle: '' },
  ];
  const executed = [];
  const state = {
    railSearch: {
      open: true,
      query: 'alpha  beta',
      scope: 'all',
      activeIndex: 0,
      activeKey: null,
      personMoved: false,
      suggestion: null,
      visibleLimit: 20,
      moreCount: 0,
      renderedQuery: '',
      renderedKeys: null,
      renderedAskKey: null,
    },
  };
  const ctx = new Function(
    'state', 'RailSearchView', 'document', 'el', 'buildRailSearchResults',
    'updateRailSearchActiveRow', 'updateRailSearchPanelPlacement', 'firstRunCalmSyncEmptyStates',
    'drawerReuseOn', 'openRailSearchPanel', 'closeRailSearchPanel', 'setRailSearchScope',
    'railSearchBrowserUrl', 'focusOpenSourceCard', 'browserSourceRef', 'executeRailSearchEntry', 'SurfaceState',
    `${rqSrc}\n${renderSrc}\n${keySrc}\nreturn { renderRailSearchPanel, handleRailSearchKeydown };`,
  )(
    state,
    RailSearchView,
    { getElementById: () => panel, activeElement: null, querySelector: () => null },
    makeEl,
    () => currentResults,
    () => {},
    () => {},
    () => {},
    () => false,
    () => {},
    () => {},
    () => {},
    (q) => `https://example.test/?q=${q}`,
    () => null,
    (u) => u,
    (entry) => { executed.push(entry.key); },
    { railSearchSectionLabel: (t) => t },
  );

  ctx.renderRailSearchPanel(panel);
  assert.equal(state.railSearch.renderedQuery, 'alpha beta', 'renderedQuery must use normalized railSearchQuery');

  // Card 0 vanishes right before Enter.
  currentResults = [{ key: 'web:alpha beta', type: 'web', section: '웹', title: 'alpha beta', subtitle: '' }];
  const ev = { key: 'Enter', isComposing: false, keyCode: 13, metaKey: false, ctrlKey: false, altKey: false, preventDefault: () => {}, stopPropagation: () => {} };
  ctx.handleRailSearchKeydown(ev, { value: 'alpha  beta' });
  assert.deepEqual(executed, [], 'Enter must NOT execute web search when rendered card row disappeared under double-space query');
});

test('F3: setRailSearchQuery resets personMoved, suggestion, and activeKey BEFORE openRailSearchPanel renders', () => {
  const src = extractFn('setRailSearchQuery');
  const state = {
    railSearch: {
      query: 'first',
      scope: 'all',
      activeIndex: 1,
      activeKey: 'card:keep',
      personMoved: true,
      suggestion: { key: 'card:keep' },
      visibleLimit: 20,
    },
  };
  let seenDuringOpen = null;
  const setRailSearchQuery = new Function(
    'state', 'RailSearchView', 'document', 'openRailSearchPanel',
    'scheduleRailSearchFiles', 'scheduleHudRouting', 'perfBoardScaleOn',
    `${src}\nreturn setRailSearchQuery;`,
  )(
    state,
    RailSearchView,
    { querySelector: () => null },
    () => {
      seenDuringOpen = {
        activeIndex: state.railSearch.activeIndex,
        activeKey: state.railSearch.activeKey,
        personMoved: state.railSearch.personMoved,
        suggestion: state.railSearch.suggestion,
      };
    },
    () => {},
    () => {},
    () => false,
  );

  setRailSearchQuery('second');
  assert.deepEqual(seenDuringOpen, {
    activeIndex: 0,
    activeKey: null,
    personMoved: false,
    suggestion: null,
  });
});

test('F4: setRailSearchScope resets activeKey, personMoved, and suggestion before rendering', () => {
  const src = extractFn('setRailSearchScope');
  const state = {
    railSearch: {
      scope: 'all',
      activeIndex: 1,
      activeKey: 'card:old',
      personMoved: true,
      suggestion: { key: 'card:old' },
      visibleLimit: 20,
    },
  };
  let seenDuringRender = null;
  const setRailSearchScope = new Function(
    'state', 'RailSearchView', 'renderRailSearchPanel',
    `${src}\nreturn setRailSearchScope;`,
  )(
    state,
    RailSearchView,
    () => {
      seenDuringRender = {
        activeIndex: state.railSearch.activeIndex,
        activeKey: state.railSearch.activeKey,
        personMoved: state.railSearch.personMoved,
        suggestion: state.railSearch.suggestion,
      };
    },
  );

  setRailSearchScope('canvas');
  assert.deepEqual(seenDuringRender, {
    activeIndex: 0,
    activeKey: null,
    personMoved: false,
    suggestion: null,
  });
});
