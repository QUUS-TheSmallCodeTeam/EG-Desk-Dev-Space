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
  const openBrace = surfaceSrc.indexOf('{', start);
  let depth = 0;
  for (let i = openBrace; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

function makeFakeEl(tag, props = {}, ...children) {
  const node = {
    tagName: String(tag).toUpperCase(),
    dataset: { ...(props?.data || {}) },
    className: props?.class || '',
    props,
    children: children.flat().filter(Boolean),
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    contains: () => false,
    appendChild(c) { if (c) this.children.push(c); return c; },
    replaceChildren(...cs) { this.children = cs.filter(Boolean); },
    querySelector: () => null,
    querySelectorAll: () => [],
    remove() {},
    setAttribute() {},
  };
  return node;
}

function makeHarness(getResults) {
  const executed = [];
  const panel = makeFakeEl('div', { id: 'egd-rail-search-results' });
  const state = {
    railSearch: {
      query: '키워드',
      scope: 'all',
      open: true,
      activeIndex: 0,
      moreCount: 0,
      personMoved: false,
      suggestion: null,
    },
  };
  const fns = `${extractFn('renderRailSearchPanel')}\n${extractFn('handleRailSearchKeydown')}`;
  let openCalls = 0;
  const api = new Function(
    'state', 'document', 'el', 'RailSearchView', 'SurfaceState',
    'buildRailSearchResults', 'executeRailSearchResult', 'updateRailSearchActiveRow',
    'updateRailSearchPanelPlacement', 'openRailSearchPanel', 'closeRailSearchPanel',
    'railSearchQuery', 'railSearchBrowserUrl', 'browserSourceRef', 'focusOpenSourceCard',
    'setRailSearchScope', 'deskIcon',
    `${fns}\nreturn { renderRailSearchPanel, handleRailSearchKeydown };`,
  )(
    state,
    {
      activeElement: null,
      getElementById: id => (id === 'egd-rail-search-results' ? panel : null),
      querySelector: () => null,
    },
    makeFakeEl,
    RailSearchView,
    { railSearchSectionLabel: t => t },
    (q) => getResults(q),
    (res) => { executed.push(res.key); return true; },
    () => {},
    () => {},
    () => { openCalls += 1; api.renderRailSearchPanel(panel); },
    () => { state.railSearch.open = false; },
    v => String(v || '').trim(),
    q => `https://${q}`,
    uri => ({ uri }),
    () => false,
    () => {},
    () => makeFakeEl('svg'),
  );
  const press = (key, extra = {}) => {
    const ev = { key, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...extra };
    api.handleRailSearchKeydown(ev, { value: state.railSearch.query });
    return ev;
  };
  return { api, state, panel, executed, press, getOpenCalls: () => openCalls };
}

test('plain Enter does NOT run web search index 0 when the displayed card 0 disappeared before Enter', () => {
  let current = [
    { key: 'card:c1', type: 'card', section: '카드', title: '카드 X', subtitle: '', execute: () => true },
    { key: 'web:키워드', type: 'web', section: '웹', title: '웹에서 검색', subtitle: '', execute: () => true },
  ];
  const h = makeHarness(() => current);
  h.api.renderRailSearchPanel(h.panel);

  // Card X title changed so it drops out -> index 0 is now external web search!
  current = [
    { key: 'web:키워드', type: 'web', section: '웹', title: '웹에서 검색', subtitle: '', execute: () => true },
  ];
  h.press('Enter');
  assert.deepEqual(
    h.executed,
    [],
    'Enter must NOT execute web search when user saw card:c1 at index 0',
  );
  assert.ok(h.getOpenCalls() >= 1, 'panel should refresh to show updated results for explicit re-selection');
});

test('delayed file insertion before user-selected room B preserves selection on room B by key', () => {
  let current = [
    { key: 'card:a', type: 'card', section: '카드', title: '카드 A', subtitle: '', execute: () => true },
    { key: 'thread:b', type: 'thread', section: '대화', title: '대화 B', subtitle: '', execute: () => true },
    { key: 'web:키워드', type: 'web', section: '웹', title: '웹', subtitle: '', execute: () => true },
  ];
  const h = makeHarness(() => current);
  h.api.renderRailSearchPanel(h.panel);

  // User presses ArrowDown to pick thread:b (index 1).
  h.press('ArrowDown');
  assert.equal(h.state.railSearch.activeIndex, 1);

  // 120ms later, file F arrives and inserts at index 1 -> thread:b moves to index 2!
  current = [
    { key: 'card:a', type: 'card', section: '카드', title: '카드 A', subtitle: '', execute: () => true },
    { key: 'file:f', type: 'file', section: '파일', title: '파일 F', subtitle: '', execute: () => true },
    { key: 'thread:b', type: 'thread', section: '대화', title: '대화 B', subtitle: '', execute: () => true },
    { key: 'web:키워드', type: 'web', section: '웹', title: '웹', subtitle: '', execute: () => true },
  ];
  h.api.renderRailSearchPanel(h.panel);
  assert.equal(
    h.state.railSearch.activeIndex,
    2,
    're-render after delayed file result must follow user-selected thread:b instead of shifting highlight to file:f',
  );
  h.press('Enter');
  assert.deepEqual(h.executed, ['thread:b']);
});

test('fork changing active room A -> B while search is open blocks Enter and Ctrl+Enter from drafting into B without confirmation', () => {
  let current = [
    { key: 'ask:room-a', type: 'ask', section: '요청', title: '방 A에게 요청: 키워드', subtitle: '', execute: () => true },
  ];
  const h = makeHarness(() => current);
  h.api.renderRailSearchPanel(h.panel);

  // Fork response arrives and switches active room from room-a to room-b.
  current = [
    { key: 'ask:room-b', type: 'ask', section: '요청', title: '방 B에게 요청: 키워드', subtitle: '', execute: () => true },
  ];

  // Plain Enter must NOT draft into room-b while user still saw room-a.
  h.press('Enter');
  assert.deepEqual(h.executed, [], 'plain Enter must not silently draft into room-b when room-a was displayed');

  // Re-establish stale rendered state for Ctrl/Cmd+Enter check:
  current = [
    { key: 'ask:room-a', type: 'ask', section: '요청', title: '방 A에게 요청: 키워드', subtitle: '', execute: () => true },
  ];
  h.api.renderRailSearchPanel(h.panel);
  current = [
    { key: 'ask:room-b', type: 'ask', section: '요청', title: '방 B에게 요청: 키워드', subtitle: '', execute: () => true },
  ];
  h.press('Enter', { ctrlKey: true });
  assert.deepEqual(h.executed, [], 'Ctrl+Enter must not silently draft into room-b when room-a was displayed');
});
