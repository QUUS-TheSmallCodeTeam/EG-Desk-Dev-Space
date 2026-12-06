// W8 + W14 polish fixes (behind existing default-off flags only):
// 1. W8 (EGDESK_PLACE_OBJECT_ONTOLOGY): consistent nested-board (parentBoardId) filtering,
//    region nesting flag, and boardDraw arming guard when EGDESK_BOARD_DRAW is OFF.
// 2. W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME): title-first priority inside 35% offset board
//    label pills (280px cap preserved) + post-style re-measure & adjacent card 0px non-overlap.
// 3. Off-path byte-identity via git show comparing BASE_COMMIT (9e02f292) vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '9e02f292cc1a6ca1c104b27a53ad62472642d637';
const CANDIDATE_COMMIT = '87bd1f1d5085f2e161cb59c85e164f36e1d39e80';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');

function gitShow(ref, appRel) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

function extractMarkedBlock(src, beginMarker, endMarker) {
  const begin = src.indexOf(beginMarker);
  const end = src.indexOf(endMarker, begin);
  assert.ok(begin > 0 && end > begin, `missing block ${beginMarker} .. ${endMarker}`);
  return src.slice(begin, end + endMarker.length);
}

// ---- Minimal fake DOM harness ----

function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const styleProps = new Map();
  const listeners = new Map();
  const writes = [];
  let rect = { left: 0, top: 0, width: 0, height: 0 };
  let rectFn = null;

  const style = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'setProperty') return (k, v) => { writes.push(`style+${k}=${v}`); styleProps.set(k, String(v)); };
      if (prop === 'removeProperty') return k => { writes.push(`style-${k}`); styleProps.delete(k); };
      if (prop === 'getPropertyValue') return k => styleProps.get(k) || '';
      return styleProps.get(String(prop)) || '';
    },
    set(_target, prop, value) {
      writes.push(`style+${String(prop)}=${value}`);
      styleProps.set(String(prop), String(value));
      return true;
    },
  });

  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    hidden: false,
    isConnected: false,
    parentNode: null,
    children: [],
    dataset,
    style,
    value: '',
    textContent: '',
    title: '',
    writes,
    setRect: r => {
      rectFn = null;
      rect = { left: r.left ?? r.x ?? 0, top: r.top ?? r.y ?? 0, width: r.width ?? 0, height: r.height ?? 0 };
      return node;
    },
    setRectFn: fn => { rectFn = fn; return node; },
    getBoundingClientRect: () => {
      const r = rectFn ? rectFn(node) : rect;
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
    },
    classList: {
      contains: c => classSet.has(c),
      add: c => { writes.push(`class+${c}`); classSet.add(c); },
      remove: c => { writes.push(`class-${c}`); classSet.delete(c); },
      toggle: (c, force) => {
        const on = force === undefined ? !classSet.has(c) : !!force;
        if (on) { writes.push(`class+${c}`); classSet.add(c); }
        else { writes.push(`class-${c}`); classSet.delete(c); }
        return on;
      },
    },
    setAttribute: (k, v) => { writes.push(`attr+${k}=${v}`); attrs.set(k, String(v)); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { writes.push(`attr-${k}`); attrs.delete(k); },
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const list = listeners.get(t);
      if (list) listeners.set(t, list.filter(x => x !== fn));
    },
    dispatchEvent: ev => {
      const event = { type: ev.type, target: ev.target || node, ...ev };
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    },
    appendChild: child => {
      if (child == null || child === false) return null;
      if (typeof child === 'string' || typeof child === 'number') {
        node.textContent += String(child);
        return null;
      }
      child.parentNode = node;
      const syncConn = (n, conn) => { n.isConnected = conn; for (const c of n.children || []) syncConn(c, conn); };
      syncConn(child, node.isConnected);
      node.children.push(child);
      return child;
    },
    insertBefore: (child, ref) => {
      if (!child) return null;
      child.parentNode = node;
      const syncConn = (n, conn) => { n.isConnected = conn; for (const c of n.children || []) syncConn(c, conn); };
      syncConn(child, node.isConnected);
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    replaceChildren: (...items) => {
      for (const c of node.children) { c.parentNode = null; c.isConnected = false; }
      node.children = [];
      node.textContent = '';
      for (const item of items) node.appendChild(item);
    },
    remove: () => {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 ? (node.parentNode.children[idx + 1] || null) : null;
    },
    matches: sel => sel.split(',').some(part => {
      const s = part.trim().replace(/^:scope\s*>\s*/, '');
      if (s.startsWith('#')) return node.id === s.slice(1);
      if (s.startsWith('.')) return s.slice(1).split('.').every(c => classSet.has(c));
      return false;
    }),
    closest: sel => {
      let cur = node;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll: sel => {
      const directOnly = sel.trim().startsWith(':scope >');
      const out = [];
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          if (!directOnly) walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector: sel => node.querySelectorAll(sel)[0] || null,
    focus: () => { node._focused = true; },
  };

  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
    else if (k === 'id') node.id = String(v);
    else if (k === 'data' && typeof v === 'object') Object.assign(dataset, v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'title') node.title = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node[k] = v;
    else attrs.set(k, String(v));
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function createW8Harness({ source = jsSrc, virtualOn = true, boardDrawUi = false, store = null, projections = null, withCalm = false, realPrefs = false } = {}) {
  const root = makeNode('html', { id: 'root' });
  root.isConnected = true;
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  root.appendChild(layer);

  const defaultStore = store || {
    meta: {
      'board-parent': { title: '본사', updatedAt: 1000 },
      'board-child': { title: '전산실', updatedAt: 900 },
      'board-grand': { title: '서버실', updatedAt: 850 },
      'board-orphan': { title: '독립팀', updatedAt: 800 },
      'board-trashed-parent': { title: '삭제된 본사', deletedAt: 700 },
      'board-cycle-a': { title: '순환A', updatedAt: 600 },
      'board-cycle-b': { title: '순환B', updatedAt: 500 },
    },
    agendas: {
      'board-parent': { agenda: { id: 'board-parent', title: '본사' }, cards: [] },
      'board-child': { agenda: { id: 'board-child', title: '전산실', parentBoardId: 'board-parent' }, cards: [] },
      'board-grand': { agenda: { id: 'board-grand', title: '서버실', parentBoardId: 'board-child' }, cards: [] },
      'board-orphan': { agenda: { id: 'board-orphan', title: '독립팀', parentBoardId: 'board-trashed-parent' }, cards: [] },
      'board-trashed-parent': { agenda: { id: 'board-trashed-parent', title: '삭제된 본사' }, cards: [] },
      'board-cycle-a': { agenda: { id: 'board-cycle-a', title: '순환A', parentBoardId: 'board-cycle-b' }, cards: [] },
      'board-cycle-b': { agenda: { id: 'board-cycle-b', title: '순환B', parentBoardId: 'board-cycle-a' }, cards: [] },
    },
  };

  const regionChild = makeNode('section', { id: 'proj-child', class: 'egd-board-region', data: { boardId: 'board-child', projectionId: 'proj-child' } },
    makeNode('div', { class: 'egd-board-region-head' },
      makeNode('button', { class: 'egd-board-region-title' }, '전산실'),
      makeNode('button', { class: 'egd-board-region-menu-button' }),
    ));
  layer.appendChild(regionChild);

  const byId = new Map([
    ['egd-canvas-layer', layer],
    ['proj-child', regionChild],
  ]);

  let lookOn = virtualOn;
  let boardDrawSession = { stage: 'armed' };
  let drawBegunCalls = 0;
  let pathLabelCalls = 0;
  let storeReads = 0;
  let fallbackRenders = 0;

  const state = {
    activeEntityId: null,
    codex: { boardDrawUi },
    agenda: { activeAgendaId: 'board-parent', switcherQuery: '', switcherFilter: 'all', dirty: false },
    boards: {
      projections: projections || {
        'proj-child': {
          id: 'proj-child',
          boardId: 'board-child',
          title: '전산실',
          members: [],
          source: { agenda: { id: 'board-child', title: '전산실', parentBoardId: 'board-parent' } },
        },
      },
    },
  };

  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: id => byId.get(id) || root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
  };

  // Extract production agendaListEntries + agendaFilterCounts + PLACEONTOLOGY block
  const agendaListStart = source.indexOf('  function agendaListEntries(options = {}) {');
  const agendaListEnd = source.indexOf('  function railSearchQuery(', agendaListStart);
  assert.ok(agendaListStart > 0 && agendaListEnd > agendaListStart);
  const agendaListSrc = source.slice(agendaListStart, agendaListEnd);

  const placeBlock = extractMarkedBlock(
    source,
    '  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN',
    '  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-END',
  ).replace(/\bboardDrawSession\b/g, 'getBoardDrawSession()');

  let readStore = () => { storeReads++; return defaultStore; };
  if (realPrefs) {
    const declaration = name => {
      const start = source.indexOf('  function ' + name + '(');
      const end = source.indexOf('\n  }', start);
      assert.ok(start > 0 && end > start);
      return source.slice(start, end + 4);
    };
    const prefs = { getStringPref() { storeReads++; return JSON.stringify({ version: 2, ...defaultStore }); } };
    readStore = new Function('servicesRef', 'AGENDA_STORAGE_PREF', 'state',
      declaration('readAgendaStore') + '\n' + declaration('coerceAgendaStore') + '\nreturn coerceAgendaStore;')(() => ({ prefs }), 'boards', state);
  }
  const hasAllowsFn = placeBlock.includes('function placeOntologyAllowsBoardEntry');
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'BoardLifecycle', 'MemoState', 'MemoLink',
    'designVirtualWatch', 'persistentEntityGeometry', 'el', 'deskIcon',
    'coerceAgendaStore', 'currentViewportAgendaLabel', 'agendaCardCountForSnapshot',
    'agendaEntryMatchesFilter', 'agendaEntryMatchesQuery',
    'boardDrawPathLabel', 'boardDrawBegins', 'startBoardDraw', 'createNewAgenda',
    'switchAgenda', 'closeAgendaSwitcher', 'renderAgendaSwitcherPanel',
    'getBoardDrawSession',
    `${agendaListSrc}
    ${placeBlock}
    ${withCalm ? extractMarkedBlock(source, "  // EGD-DESIGN-V9-SWITCHERCALM-JS-BEGIN", "  // EGD-DESIGN-V9-SWITCHERCALM-JS-END") : ""}
    return {
      ${withCalm ? "bridgeBoardSwitcherCalmField," : ""}
      agendaListEntries,
      agendaFilterCounts,
      placeObjectOntologyOn,
      placeOntologySyncBoardRegion,
      placeOntologyRenderSwitcher,
      placeOntologyTryBoardDraw,
      syncPlaceObjectOntologyActive,
      bridgePlaceObjectOntologyField,
      placeOntologyAllowsBoardEntry: ${hasAllowsFn ? 'placeOntologyAllowsBoardEntry' : 'null'},
    };`,
  )(
    state, doc, win, SurfaceState, BoardLifecycle,
    { memoTetherSegment: () => ({ x1: 0, y1: 0, length: 10, angle: 0 }) },
    { directPlaceReferenceLines: () => [] },
    { isOn: () => lookOn },
    () => ({ x: 0, y: 0, width: 500, height: 320 }),
    makeNode,
    name => makeNode('span', { class: `egd-icon-${name}` }),
    readStore,
    () => '본사',
    snap => (Array.isArray(snap?.cards) ? snap.cards.length : 0),
    (entry, filter) => BoardLifecycle.boardListFilterMatch(entry, filter),
    (entry, query) => {
      const q = String(query || '').trim().toLowerCase();
      return !q || String(entry.title || '').toLowerCase().includes(q);
    },
    () => { pathLabelCalls += 1; return { text: '본사 › 전산실', full: '본사 › 전산실' }; },
    () => { drawBegunCalls += 1; return true; },
    () => true,
    () => true,
    () => {},
    () => {},
    () => { fallbackRenders++; },
    () => boardDrawSession,
  );

  return {
    api, state, root, layer, regionChild, byId, store: defaultStore,
    setLookOn: v => { lookOn = v; },
    setBoardDrawSession: s => { boardDrawSession = s; },
    getDrawBegunCalls: () => drawBegunCalls,
    reads: () => storeReads,
    fallbackRenders: () => fallbackRenders,
    getPathLabelCalls: () => pathLabelCalls,
  };
}

function createW14Harness({ source = jsSrc, virtualOn = true } = {}) {
  const root = makeNode('html', { id: 'root' });
  root.isConnected = true;
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  root.appendChild(layer);

  let lookOn = virtualOn;
  const state = {
    codex: {},
    focusViewQuietChrome: null,
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = {
    addEventListener() {},
    removeEventListener() {},
  };

  const focusBlock = extractMarkedBlock(
    source,
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN',
    '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END',
  );

  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'designVirtualWatch',
    `${focusBlock}
    return {
      focusViewQuietChromeOn,
      focusViewQuietChromeResolveBoardLabels,
      focusViewQuietChromeResetAllBoardLabels,
      syncFocusViewQuietChromeActive,
      bridgeFocusViewQuietChromeField,
    };`,
  )(state, doc, win, SurfaceState, { isOn: () => lookOn });

  return {
    api, state, root, layer,
    setLookOn: v => { lookOn = v; },
  };
}

// ============================================================================
// 1. W8 (EGDESK_PLACE_OBJECT_ONTOLOGY): parentBoardId consistency when EGDESK_BOARD_DRAW is OFF
// ============================================================================

test('W8 + EGDESK_BOARD_DRAW OFF: filters live nested boards consistently across agendaListEntries, filter counts, and lightweight switcher, keeps orphans/cycles/active, and blocks boardDraw', () => {
  const h = createW8Harness({ virtualOn: true, boardDrawUi: false });
  h.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });

  // 1. agendaListEntries excludes child & grandchild under live board-parent, keeps top-level, orphan (trashed parent), and cycles
  const entries = h.api.agendaListEntries();
  const ids = entries.map(e => e.id);
  assert.ok(ids.includes('board-parent'), 'top-level parent stays listed');
  assert.ok(!ids.includes('board-child'), 'direct nested child excluded when EGDESK_BOARD_DRAW is OFF');
  assert.ok(!ids.includes('board-grand'), 'nested grandchild excluded when EGDESK_BOARD_DRAW is OFF');
  assert.ok(ids.includes('board-orphan'), 'orphan whose parent is trashed falls back to top-level');
  assert.ok(ids.includes('board-cycle-a') && ids.includes('board-cycle-b'), 'cyclic boards degrade safely to top-level');

  // 2. Lightweight place switcher renders the exact same board set and matching filter count
  const panel = makeNode('div', { id: 'egd-agenda-switcher' });
  h.root.appendChild(panel);
  assert.equal(h.api.placeOntologyRenderSwitcher(panel), true);
  const switcherIds = panel.querySelectorAll('.egd-place-switch-row').map(r => r.dataset.boardId);
  assert.deepEqual(switcherIds, ids, 'lightweight place switcher matches agendaListEntries 1:1');
  assert.equal(h.api.agendaFilterCounts().all, ids.length, 'agendaFilterCounts matches visible board list');

  // 3. Currently active nested board is never hidden
  h.state.agenda.activeAgendaId = 'board-child';
  const entriesActiveChild = h.api.agendaListEntries();
  assert.ok(entriesActiveChild.some(e => e.id === 'board-child' && e.current === true), 'currently active nested board stays reachable');
  h.state.agenda.activeAgendaId = 'board-parent';

  // 4. Region sync does not invoke boardDrawPathLabel and keeps data-egd-place-nested="false" when boardDrawUi=false
  assert.equal(h.getPathLabelCalls(), 0, 'boardDrawPathLabel not called when EGDESK_BOARD_DRAW is OFF');
  assert.equal(h.regionChild.dataset.egdPlaceNested, 'false', 'region nested marker stays false when EGDESK_BOARD_DRAW is OFF');

  // 5. Armed boardDrawSession is NOT triggered by placeOntologyTryBoardDraw when boardDrawUi=false
  assert.equal(h.api.placeOntologyTryBoardDraw({}), false);
  assert.equal(h.getDrawBegunCalls(), 0);
});

test('W8 + EGDESK_BOARD_DRAW ON: preserves nested boards in list/switcher, enables region nested marker and armed boardDraw', () => {
  const h = createW8Harness({ virtualOn: true, boardDrawUi: true });
  h.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });

  const entries = h.api.agendaListEntries();
  const ids = entries.map(e => e.id);
  assert.ok(ids.includes('board-parent'));
  assert.ok(ids.includes('board-child'), 'nested child is listed when EGDESK_BOARD_DRAW is ON');
  assert.ok(ids.includes('board-grand'), 'nested grandchild is listed when EGDESK_BOARD_DRAW is ON');

  const panel = makeNode('div', { id: 'egd-agenda-switcher' });
  h.root.appendChild(panel);
  assert.equal(h.api.placeOntologyRenderSwitcher(panel), true);
  const switcherIds = panel.querySelectorAll('.egd-place-switch-row').map(r => r.dataset.boardId);
  assert.deepEqual(switcherIds, ids);

  assert.ok(h.getPathLabelCalls() >= 1, 'boardDrawPathLabel runs when EGDESK_BOARD_DRAW is ON');
  assert.equal(h.regionChild.dataset.egdPlaceNested, 'true');
  assert.equal(h.api.placeOntologyTryBoardDraw({}), true);
  assert.equal(h.getDrawBegunCalls(), 1);
});

test('W8 OFF (with designVirtual toggled ON/OFF): zero behavior change in agendaListEntries, switcher, and DOM', () => {
  const h = createW8Harness({ virtualOn: false, boardDrawUi: false });
  assert.deepEqual(h.api.bridgePlaceObjectOntologyField({ capabilities: {} }), {});
  const idsLookOff = h.api.agendaListEntries().map(e => e.id);
  assert.ok(idsLookOff.includes('board-child'), 'unflagged agendaListEntries keeps baseline entries');

  h.setLookOn(true);
  h.api.syncPlaceObjectOntologyActive();
  const idsLookOn = h.api.agendaListEntries().map(e => e.id);
  assert.deepEqual(idsLookOn, idsLookOff, 'toggling designVirtual while W8 is OFF causes 0 change');
  assert.deepEqual(h.root.writes, []);
  assert.equal(h.api.placeOntologyRenderSwitcher(makeNode('div')), false);
  assert.equal(h.api.placeOntologyTryBoardDraw({}), false);

  // Even when W8 capability is true, designVirtual OFF keeps off-path 0 change
  const hNoLook = createW8Harness({ virtualOn: false, boardDrawUi: false });
  hNoLook.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });
  assert.equal(hNoLook.api.placeObjectOntologyOn(), false);
  assert.ok(hNoLook.api.agendaListEntries().some(e => e.id === 'board-child'));
  assert.deepEqual(hNoLook.root.writes, []);
});

// ============================================================================
// 2. W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME): title-first 35% pill + 0px non-overlap
// ============================================================================

test('W14 CSS: title-first priority inside offset board label pills preserves 280px cap, tokens, and reduced-motion rules', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME */');
  assert.ok(begin > 0 && end > begin && end < lookBegin);

  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /egd-design-virtual|--egdv-|egdv-/i);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![\w-])(?:white|black|gray|grey)(?![\w-])/i);
  assert.doesNotMatch(noComments, /backdrop-filter/i);
  assert.match(noComments, /:root\.egd-focus-view-quiet-chrome\[data-egd-focus-quiet-chrome="on"\]\[data-egd-motion="reduce"\]/);

  const rules = readCssRules(block);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-focus-view-quiet-chrome'), `scoped selector: ${sel}`);
    }
  }

  const rootDecls = Object.fromEntries(rules.find(r => r.selectors.includes(':root.egd-focus-view-quiet-chrome') && r.media.length === 0)?.declarations || []);
  assert.equal(rootDecls['--egd-focus-quiet-label-min-w'], '140px');
  assert.equal(rootDecls['--egd-focus-quiet-label-max-w'], '280px');
  assert.match(rootDecls['--egd-focus-quiet-label-menu-reserve'] || '', /^\d+px$/);

  const farRule = rules.find(r => r.selectors.includes(':root.egd-focus-view-quiet-chrome[data-egd-focus-quiet-chrome="on"] #egd-canvas-layer[data-egd-board-label="far"] .egd-board-region-head[data-egd-focus-quiet-label-offset="true"]') && r.media.length === 0);
  const farDecls = Object.fromEntries(farRule?.declarations || []);
  assert.equal(farDecls.overflow, 'hidden');
  assert.match(farDecls['max-width'] || '', /var\(--egd-focus-quiet-label-max-w\)/);

  const titleRule = rules.find(r => r.selectors.some(s => s.endsWith('[data-egd-focus-quiet-label-offset="true"] > .egd-board-region-title')));
  assert.ok(titleRule, 'title priority rule must exist');
  const titleDecls = Object.fromEntries(titleRule.declarations);
  assert.equal(titleDecls.flex, '0 0 auto', 'board title must not shrink before secondary metadata');
  assert.equal(titleDecls['min-width'], '0');
  assert.equal(titleDecls.overflow, 'hidden');

  const metaRule = rules.find(r => r.selectors.some(s => s.includes('.egd-board-region-unsaved') && s.includes('.egd-board-place-kind') && s.includes('flex') === false));
  assert.ok(metaRule, 'secondary metadata shrink/ellipsis rule must exist');
  const metaDecls = Object.fromEntries(metaRule.declarations);
  assert.equal(metaDecls.flex, '0 4 auto', 'secondary status/meta shrinks first');
  assert.equal(metaDecls['min-width'], '0');
  assert.equal(metaDecls.overflow, 'hidden');
  assert.equal(metaDecls['text-overflow'], 'ellipsis');
  assert.equal(metaDecls['white-space'], 'nowrap');
});

test('W14 runtime 35% zoom: post-style pill re-measure and unindexed adjacent card avoidance maintain 0px overlap and 0 frame drift', () => {
  const h = createW14Harness({ virtualOn: true });
  h.api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

  const zoom = 0.35;
  const naturalA = { left: 440, top: 850, width: 340, height: 24 };
  // Once offset pill styling applies (border + padding + 280px max-width), width clamps to 280px and height grows to 32px
  const headA = makeNode('div', { class: 'egd-board-region-head' });
  headA.setRectFn(() => {
    const off = headA.dataset.egdFocusQuietLabelOffset === 'true' ? headA._egdFocusQuietLabelOffset : null;
    const styled = headA.dataset.egdFocusQuietLabelOffset === 'true';
    return {
      left: naturalA.left + (Number(off?.tx) || 0) * zoom,
      top: naturalA.top + (Number(off?.ty) || 0) * zoom,
      width: styled ? 280 : naturalA.width,
      height: styled ? 32 : naturalA.height,
    };
  });
  const regionA = makeNode('section', { id: 'board-logistics', class: 'egd-board-region' }, headA)
    .setRect({ left: 440, top: 880, width: 360, height: 180 });
  h.layer.appendChild(regionA);

  const naturalB = { left: 450, top: 852, width: 180, height: 24 };
  const headB = makeNode('div', { class: 'egd-board-region-head' });
  headB.setRectFn(() => {
    const off = headB.dataset.egdFocusQuietLabelOffset === 'true' ? headB._egdFocusQuietLabelOffset : null;
    const styled = headB.dataset.egdFocusQuietLabelOffset === 'true';
    return {
      left: naturalB.left + (Number(off?.tx) || 0) * zoom,
      top: naturalB.top + (Number(off?.ty) || 0) * zoom,
      width: styled ? 184 : naturalB.width,
      height: styled ? 30 : naturalB.height,
    };
  });
  const regionB = makeNode('section', { id: 'board-ops', class: 'egd-board-region' }, headB)
    .setRect({ left: 450, top: 882, width: 260, height: 160 });
  h.layer.appendChild(regionB);

  // Card 1 in semantic entries
  const termCard = makeNode('div', { id: 'card-term', class: 'egd-canvas-card egd-terminal-card' });
  termCard.isConnected = true;
  const termEntry = {
    card: termCard,
    proxy: makeNode('button', { class: 'egd-semantic-proxy', hidden: true }),
    kind: 'terminal',
    level: 'detail',
    inView: true,
    rect: { x: 480, y: 700, width: 280, height: 195 },
  };
  const entries = new Map([[termCard, termEntry]]);

  // Card 2 in layer DOM only (not in semantic entries) sitting right where label might shift
  const freeCard = makeNode('div', { id: 'card-adjacent', class: 'egd-canvas-card egd-memo-card' })
    .setRect({ left: 430, top: 1066, width: 320, height: 140 });
  h.layer.appendChild(freeCard);

  const frames = [];
  for (let frame = 0; frame < 5; frame += 1) {
    assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: h.layer, zoom }), true);
    const rA = headA.getBoundingClientRect();
    const rB = headB.getBoundingClientRect();
    const boxA = { x: rA.left, y: rA.top, width: rA.width, height: rA.height };
    const boxB = { x: rB.left, y: rB.top, width: rB.width, height: rB.height };
    const freeBox = { x: 430, y: 1066, width: 320, height: 140 };

    assert.equal(SurfaceState.landmarkRectOverlapPx(boxA, termEntry.rect).area, 0, `frame ${frame}: label A clears term card`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(boxA, freeBox).area, 0, `frame ${frame}: label A clears unindexed adjacent card`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(boxB, termEntry.rect).area, 0, `frame ${frame}: label B clears term card`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(boxB, freeBox).area, 0, `frame ${frame}: label B clears unindexed adjacent card`);
    assert.equal(SurfaceState.landmarkRectOverlapPx(boxA, boxB).area, 0, `frame ${frame}: labels A and B have 0px overlap`);
    assert.ok(rA.width <= 280, 'label A respects 280px cap');

    frames.push({
      a: { left: Math.round(rA.left * 100) / 100, top: Math.round(rA.top * 100) / 100 },
      b: { left: Math.round(rB.left * 100) / 100, top: Math.round(rB.top * 100) / 100 },
    });
  }
  for (let i = 1; i < frames.length; i += 1) {
    assert.deepEqual(frames[i], frames[0], `frame ${i} matches frame 0 with 0 drift`);
  }
});

test('W14 OFF (with designVirtual toggled ON/OFF): zero DOM writes and resolveBoardLabels returns false', () => {
  const h = createW14Harness({ virtualOn: false });
  assert.deepEqual(h.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), {});
  assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: h.layer, zoom: 0.35 }), false);
  h.setLookOn(true);
  h.api.syncFocusViewQuietChromeActive();
  assert.equal(h.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: h.layer, zoom: 0.35 }), false);
  assert.deepEqual(h.root.writes, []);
});

// ============================================================================
// 3. Static guards: V9 hook scope, onCodexChange first line, copy rules
// ============================================================================

test('Static guards: V9 hook scope clean, onCodexChange first line intact, designVirtualWatch?.isOn?.() used, zero raw Korean strings added in W8/W14 blocks', () => {
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  const w8Block = extractMarkedBlock(jsSrc, '  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN', '  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-END');
  const w14Block = extractMarkedBlock(jsSrc, '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END');
  assert.match(w8Block, /designVirtualWatch\?\.isOn\?\.\(\)/);
  assert.match(w14Block, /designVirtualWatch\?\.isOn\?\.\(\)/);

  for (const [name, blk] of [['W8', w8Block], ['W14', w14Block]]) {
    const noComments = blk.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(noComments, /['"`][^'"`\n]*[가-힣][^'"`\n]*['"`]/, `${name} block has zero raw Korean literals`);
  }
});

// ============================================================================
// 4. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT)
// ============================================================================

function checkPolishPins(t, show = gitShow) {
  try {
    show(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    show(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    return true;
  } catch (err) {
    if (err?.code !== 'EGUARD') throw err;
    t.skip('git blocked by guard');
    return false;
  }
}

test('Off-path byte-identity (git show 9e02f292 vs pinned implementation commit): unflagged bytes and off-path runtime match BASE_COMMIT byte-for-byte', t => {
  if (!checkPolishPins(t)) return;

  const changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split('\n').filter(Boolean);

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ], 'only surface CSS and JS changed (no new flags, no bridge/state edits)');

  const stripCss = s => s.replace(
    /\/\* EGD-FLAG-BEGIN EGDESK_FOCUS_VIEW_QUIET_CHROME \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_FOCUS_VIEW_QUIET_CHROME \*\//,
    '/* STRIPPED-W14 */',
  );
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'all CSS bytes outside EGDESK_FOCUS_VIEW_QUIET_CHROME block match BASE_COMMIT byte-for-byte',
  );

  const stripJs = s => s
    .replace(/\n      && \(typeof placeOntologyAllowsBoardEntry === 'function' \? placeOntologyAllowsBoardEntry\(entry\) : true\) \/\/ EGDESK_PLACE_OBJECT_ONTOLOGY \(default off\)/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-END/, '  // STRIPPED-W8')
    .replace(/  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/, '  // STRIPPED-W14');

  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(
    stripJs(candJs),
    stripJs(baseJs),
    'all JS bytes outside W8 and W14 flag blocks match BASE_COMMIT byte-for-byte',
  );

  // Runtime off-path comparison: BASE_COMMIT vs CANDIDATE_COMMIT with flags OFF and designVirtual toggling ON/OFF
  for (const look of [false, true]) {
    const bW8 = createW8Harness({ source: baseJs, virtualOn: look, boardDrawUi: false });
    const cW8 = createW8Harness({ source: candJs, virtualOn: look, boardDrawUi: false });
    assert.deepEqual(cW8.api.bridgePlaceObjectOntologyField({ capabilities: {} }), bW8.api.bridgePlaceObjectOntologyField({ capabilities: {} }));
    assert.deepEqual(cW8.api.agendaListEntries(), bW8.api.agendaListEntries());
    assert.deepEqual(cW8.api.agendaFilterCounts(), bW8.api.agendaFilterCounts());
    assert.deepEqual(cW8.root.writes, bW8.root.writes);
    assert.equal(cW8.api.placeOntologyTryBoardDraw({}), bW8.api.placeOntologyTryBoardDraw({}));

    const bW14 = createW14Harness({ source: baseJs, virtualOn: look });
    const cW14 = createW14Harness({ source: candJs, virtualOn: look });
    assert.deepEqual(cW14.api.bridgeFocusViewQuietChromeField({ capabilities: {} }), bW14.api.bridgeFocusViewQuietChromeField({ capabilities: {} }));
    assert.equal(
      cW14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: cW14.layer, zoom: 0.35 }),
      bW14.api.focusViewQuietChromeResolveBoardLabels({ entries: new Map(), clusterButtons: new Map(), layer: bW14.layer, zoom: 0.35 }),
    );
    assert.deepEqual(cW14.root.writes, bW14.root.writes);
  }
});

test('W8 list and counts share bounded reads with 120 boards', () => {
  const store = { agendas: {}, meta: {} };
  for (let i = 0; i < 120; i++) store.agendas['b' + i] = { agenda: { parentBoardId: i % 2 ? 'b0' : null } };
  const h = createW8Harness({ store, realPrefs: true });
  h.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });
  const before = h.reads();
  assert.equal(h.api.agendaListEntries().length, 60);
  assert.equal(h.api.agendaFilterCounts().all, 60);
  assert.equal(h.reads() - before, 2, 'one snapshot per independent calculation');
  const panel = makeNode('div');
  const start = h.reads();
  h.api.placeOntologyRenderSwitcher(panel);
  assert.equal(h.reads() - start, 1, 'rows, filter counts and trash share one snapshot');
  store.meta.b2 = { archivedAt: 1 };
  store.meta.b4 = { closedAt: 1, updatedAt: 1 };
  h.state.agenda.switcherQuery = 'no-match';
  assert.deepEqual(h.api.agendaListEntries(), []);
  assert.deepEqual(h.api.agendaFilterCounts(), { all: 59, recent: 1, closed: 1, archived: 1 });
});

test('W8 and W16 coalesce unchanged bridge responses on the open popup', async () => {
  const h = createW8Harness({ withCalm: true });
  const panel = makeNode('div', { id: 'egd-agenda-switcher' });
  h.root.appendChild(panel);
  let renders = 0;
  const replace = panel.replaceChildren;
  panel.replaceChildren = (...nodes) => { renders++; return replace(...nodes); };
  const bridge = { capabilities: { placeObjectOntology: true, boardSwitcherCalm: true } };
  for (let i = 0; i < 3; i++) {
    h.api.bridgePlaceObjectOntologyField(bridge);
    h.api.bridgeBoardSwitcherCalmField(bridge);
  }
  assert.equal(renders, 1);
  assert.equal(h.fallbackRenders(), 0);
  h.setLookOn(false);
  h.api.syncPlaceObjectOntologyActive();
  assert.equal(h.fallbackRenders(), 1);
  h.setLookOn(true);
  h.api.syncPlaceObjectOntologyActive();
  assert.equal(renders, 2);
  bridge.capabilities.boardDraw = true;
  h.api.bridgePlaceObjectOntologyField(bridge);
  h.state.codex.boardDrawUi = true;
  await Promise.resolve();
  assert.equal(renders, 3, 'board draw capability changes the visible popup');
  assert.equal(panel.querySelector('.egd-agenda-switch-action-primary').dataset.action, 'draw');
  h.api.bridgePlaceObjectOntologyField(bridge);
  assert.equal(renders, 3);
});

test('missing required git objects are errors, not skips', () => {
  let skipped = false;
  const probe = () => checkPolishPins({ skip() { skipped = true; } }, () => { throw Object.assign(new Error('invalid object'), { status: 128 }); });
  assert.throws(probe, /invalid object/);
  assert.equal(skipped, false);
  assert.equal(checkPolishPins({ skip() { skipped = true; } }, () => { throw Object.assign(new Error(), { code: 'EGUARD' }); }), false);
  assert.equal(skipped, true);
});

test('W4 W8 W16 outside enabled paths and disabled side effects match pinned 674e1e68', t => {
  const raw = (ref, file) => execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/overlay/${file}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  const once = (text, from, to) => {
    assert.equal(text.split(from).length, 2, 'one exact approved sequence');
    return text.replace(from, to);
  };
  const outside = text => {
    for (const lane of ['ONSITEPRESENCE', 'PLACEONTOLOGY', 'SWITCHERCALM']) {
      const marker = '  // EGD-DESIGN-V9-' + lane + '-JS-';
      text = once(text, extractMarkedBlock(text, marker + 'BEGIN', marker + 'END'), '');
    }
    return text;
  };
  const read = ref => [raw(ref, 'JS/eg-desk-surface.uc.js'), raw(ref, 'resources/EGDeskAgentOn.sys.mjs')];
  let base, fix;
  try { base = read('674e1e68'); fix = read('16f0d7c4'); } catch (err) {
    if (err.code === 'EGUARD') return t.skip('git blocked by guard');
    throw err;
  }
  const store = { agendas: {}, meta: {} };
  for (let i = 0; i < 120; i++) {
    const id = 'b' + i;
    store.agendas[id] = { agenda: { parentBoardId: i % 2 ? 'b0' : null } };
    store.meta[id] = { updatedAt: 1, closedAt: i === 2 ? 1 : null };
  }
  const calculate = (source, expected) => {
    const h = createW8Harness({ source, store, realPrefs: true });
    h.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });
    const before = h.reads();
    const result = [h.api.agendaListEntries(), h.api.agendaFilterCounts()];
    assert.equal(h.reads() - before, expected);
    return result;
  };
  assert.deepEqual(calculate(fix[0], 2), calculate(base[0], 366));
  const rowFilter = "    }).concat(typeof jointDesk !== 'undefined' && jointDesk ? jointDesk.rows() : []).filter((entry";
  const match = '      agendaEntryMatchesFilter(entry, filter) && agendaEntryMatchesQuery(entry, query)';
  let before = outside(base[0]), after = outside(fix[0]);
  before = once(before, "\n      && (typeof placeOntologyAllowsBoardEntry === 'function' ? placeOntologyAllowsBoardEntry(entry) : true) // EGDESK_PLACE_OBJECT_ONTOLOGY (default off)", '');
  after = once(after, "\n    const batch = typeof placeOntologyListBatch === 'function' ? placeOntologyListBatch(store, options.placeBatch) : null;", '');
  after = once(after, rowFilter + ', index, rows) => (\n      (!batch || placeOntologyCollectEntry(batch, entry, rows)) &&\n' + match, rowFilter + ') => (\n' + match);
  const countLines = ['all', 'recent', 'closed', 'archived'].map(k => `${k}: agendaListEntries({ filter: '${k}', query: '' }).length,`);
  after = once(after, ["      ...(typeof placeObjectOntologyOn === 'function' && placeObjectOntologyOn() && state.codex?.boardDrawUi !== true ? placeOntologyListCounts() : {",
    ...countLines.map(l => '        ' + l), '      }),'].join('\n'), countLines.map(l => '      ' + l).join('\n'));
  assert.equal(after, before);
  const outsideLayout = text => once(text, extractMarkedBlock(text, 'export function layoutOnsiteEdgeDots(', '\n}\n'), '');
  assert.equal(outsideLayout(fix[1]), outsideLayout(base[1]));
  for (const look of [true, false]) {
    const exercise = source => {
      const h = createW8Harness({ source, virtualOn: look, withCalm: true, realPrefs: true });
      const panel = makeNode('div', { id: 'egd-agenda-switcher' });
      h.root.appendChild(panel);
      const writes = h.root.writes.length;
      assert.deepEqual(h.api.bridgePlaceObjectOntologyField({ capabilities: {} }), {});
      assert.deepEqual(h.api.bridgeBoardSwitcherCalmField({ capabilities: {} }), {});
      assert.equal(h.api.placeOntologyRenderSwitcher(panel), false);
      assert.equal(h.fallbackRenders(), 0);
      assert.equal(h.root.writes.length, writes);
      const rows = h.api.agendaListEntries(), counts = h.api.agendaFilterCounts();
      assert.equal(h.reads(), 5);
      return { rows, counts };
    };
    assert.deepEqual(exercise(fix[0]), exercise(base[0]));
  }
  for (const source of [base[0], fix[0]]) {
    const lane = extractMarkedBlock(source, '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN', '  // EGD-DESIGN-V9-ONSITEPRESENCE-JS-END');
    const start = lane.indexOf('  function agentOnsiteKeepBottomEdgeBesideDock');
    const end = lane.indexOf('  function agentOnsiteOnEdgeDotClick', start);
    assert.ok(start > 0 && end > start);
    const [layout, refine] = new Function('agentOnsitePresenceOn', 'let agentOnsiteLastRawDots;\n' + lane.slice(start, end) + '\nreturn [agentOnsiteKeepBottomEdgeBesideDock, agentOnsiteRefineEdgeDotLayout]')(() => false);
    const dots = [{ key: 'off', side: 'top' }];
    assert.equal(layout(dots), dots);
    refine(new Proxy({}, { get() { assert.fail('disabled W4 must not inspect nodes'); } }));
  }
});
