// W8 (EGDESK_PLACE_OBJECT_ONTOLOGY, default off): unit tests, Desk Principle 5
// membership/permission immutability tests, 1:N object-place reference tests,
// lightweight Place Switcher tests (<= 4 chunks, keyboard nav, 0px narrow overflow),
// DOM runtime integration, CSS/JS/hook-scope guards, and git-show off-path
// byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '705da1a17ebc75c311ab3e41796e56edc8816336';
const CANDIDATE_COMMIT = '82f9212aab581ea9ff581085663e1f880eacf9ba';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = readApp('helper/codex-bridge-server.mjs');

function gitShow(ref, appRel) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

function extractPlaceOntologyJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-PLACEONTOLOGY-JS-END');
  assert.ok(begin > 0 && end > begin, 'PLACEONTOLOGY JS block must exist');
  return src.slice(begin, end);
}

// ---- Minimal fake DOM harness for production W8 JS block ----

function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const style = {};
  const listeners = new Map();
  const writes = [];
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
    classList: {
      contains: c => classSet.has(c),
      add: c => { writes.push(`class+${c}`); classSet.add(c); },
      remove: c => { writes.push(`class-${c}`); classSet.delete(c); },
      toggle: (c, force) => { const on = force === undefined ? !classSet.has(c) : !!force; if (on) classSet.add(c); else classSet.delete(c); return on; },
    },
    setAttribute: (k, v) => { writes.push(`attr+${k}=${v}`); attrs.set(k, String(v)); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { writes.push(`attr-${k}`); attrs.delete(k); },
    addEventListener: (t, fn) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    removeEventListener: (t, fn) => { const list = listeners.get(t); if (list) listeners.set(t, list.filter(x => x !== fn)); },
    dispatchEvent: ev => { for (const fn of listeners.get(ev.type) || []) fn(ev); },
    appendChild: child => {
      if (child == null || child === false) return null;
      if (typeof child === 'string' || typeof child === 'number') {
        node.textContent += String(child);
        return null;
      }
      child.parentNode = node;
      child.isConnected = node.isConnected;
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
    else if (k === 'style' && typeof v === 'object') Object.assign(style, v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'title') node.title = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node[k] = v;
    else attrs.set(k, String(v));
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function createRuntime({ virtualOn = true, activeEntityId = null, source = jsSrc } = {}) {
  const root = makeNode('html', { id: 'root' });
  root.isConnected = true;
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  root.appendChild(layer);

  const regionA = makeNode('section', { id: 'proj-a', class: 'egd-board-region', data: { boardId: 'board-a', projectionId: 'proj-a' } },
    makeNode('div', { class: 'egd-board-region-head' },
      makeNode('button', { class: 'egd-board-region-title' }, '개인 작업실 A'),
      makeNode('button', { class: 'egd-board-region-menu-button' }),
    ));
  const regionB = makeNode('section', { id: 'proj-b', class: 'egd-board-region', data: { boardId: 'board-b', projectionId: 'proj-b' } },
    makeNode('div', { class: 'egd-board-region-head' },
      makeNode('button', { class: 'egd-board-region-title' }, '팀 회의실 B'),
      makeNode('button', { class: 'egd-board-region-menu-button' }),
    ));
  layer.appendChild(regionA);
  layer.appendChild(regionB);

  const cardMember = makeNode('div', { id: 'card-member', class: 'egd-canvas-card egd-desk-window egd-file-card', data: { projectionId: 'proj-a', boardId: 'board-a', deskWindowKind: 'file' } },
    makeNode('div', { class: 'egd-card-header' }));
  cardMember._deskWindowShell = { slots: { header: cardMember.children[0] } };
  cardMember._fileView = { openFilePath: () => '/docs/report-q4.pdf' };

  const cardUnaffiliatedOverA = makeNode('div', { id: 'card-free-over-a', class: 'egd-canvas-card egd-desk-window egd-browser-card', data: { deskWindowKind: 'browser' } },
    makeNode('div', { class: 'egd-card-header' }));
  cardUnaffiliatedOverA._deskWindowShell = { slots: { header: cardUnaffiliatedOverA.children[0] } };
  cardUnaffiliatedOverA._browserState = { uri: 'https://example.org/spec' };

  const cardInB = makeNode('div', { id: 'card-in-b', class: 'egd-canvas-card egd-desk-window egd-file-card', data: { projectionId: 'proj-b', boardId: 'board-b', deskWindowKind: 'file' } },
    makeNode('div', { class: 'egd-card-header' }));
  cardInB._deskWindowShell = { slots: { header: cardInB.children[0] } };
  cardInB._fileView = { openFilePath: () => '/docs/report-q4.pdf' };

  layer.appendChild(cardMember);
  layer.appendChild(cardUnaffiliatedOverA);
  layer.appendChild(cardInB);

  const geometries = new Map([
    ['proj-a', { x: 0, y: 0, width: 600, height: 420 }],
    ['proj-b', { x: 820, y: 0, width: 600, height: 420 }],
    ['card-member', { x: 40, y: 60, width: 240, height: 180 }],
    ['card-free-over-a', { x: 300, y: 80, width: 240, height: 180 }],
    ['card-in-b', { x: 860, y: 80, width: 240, height: 180 }],
  ]);

  const byId = new Map([
    ['egd-canvas-layer', layer],
    ['proj-a', regionA],
    ['proj-b', regionB],
    ['card-member', cardMember],
    ['card-free-over-a', cardUnaffiliatedOverA],
    ['card-in-b', cardInB],
  ]);

  const placeTopicCache = new Map([
    ['board-a', { topics: [{ id: 'ontology-snapshot:srv@present', title: '회사 서버', timeSlice: 'present' }] }],
    ['board-b', { topics: [{ id: 'ontology:q4-plan', title: '분기 계획', timeSlice: 'planned' }] }],
  ]);

  const docListeners = new Map();
  const winListeners = new Map();
  let lookOn = virtualOn;
  let drawStarted = 0;
  let drawBegun = 0;
  let switchedTo = [];
  let switcherClosed = 0;
  let legacyRendered = 0;
  let boardDrawSession = null;

  const state = {
    activeEntityId,
    codex: { boardDrawUi: true },
    agenda: { switcherQuery: '', switcherFilter: 'all' },
    boards: {
      projections: {
        'proj-a': { id: 'proj-a', boardId: 'board-a', title: '개인 작업실 A', members: [{ viewId: 'card-member' }], source: { agenda: {} } },
        'proj-b': { id: 'proj-b', boardId: 'board-b', title: '팀 회의실 B', jointAccess: true, members: [{ viewId: 'card-in-b' }], source: { agenda: {} } },
      },
    },
  };

  const entries = [
    { id: 'board-a', title: '개인 작업실 A', current: true, count: 1 },
    { id: 'board-b', title: '팀 회의실 B', joint: true, count: 1 },
    { id: 'board-lib', title: '참고 문서 서재', archived: true, count: 4 },
  ];

  const document = {
    documentElement: root,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener: (t) => docListeners.set(t, (docListeners.get(t) || 0) + 1),
    removeEventListener: (t) => docListeners.set(t, Math.max(0, (docListeners.get(t) || 0) - 1)),
  };
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t) => winListeners.set(t, (winListeners.get(t) || 0) + 1),
    removeEventListener: (t) => winListeners.set(t, Math.max(0, (winListeners.get(t) || 0) - 1)),
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: fn => { fn(); return 1; },
    clearTimeout: () => {},
  };
  const designVirtualWatch = { isOn: () => lookOn };
  const persistentEntityGeometry = node => geometries.get(node?.id) || null;
  const el = (tag, props, ...children) => makeNode(tag, props, ...children);
  const deskIcon = name => makeNode('span', { class: `egd-icon-${name}` });
  const startBoardDraw = () => { drawStarted += 1; boardDrawSession = { stage: 'armed' }; return true; };
  const boardDrawBegins = () => { drawBegun += 1; return true; };
  const switchAgenda = id => { switchedTo.push(id); };
  const closeAgendaSwitcher = () => { switcherClosed += 1; };
  const renderAgendaSwitcherPanel = () => { legacyRendered += 1; };
  const agendaListEntries = () => entries.filter(e => !state.agenda.switcherQuery || e.title.includes(state.agenda.switcherQuery));
  const agendaFilterCounts = () => ({ all: entries.length, recent: 1, closed: 0, archived: 1 });
  const BoardLifecycle = {
    trashedBoardEntries: () => [],
    boardArchiveAction: e => ({ archive: !e.archived, label: e.archived ? '보관 해제' : '보관' }),
  };

  const block = extractPlaceOntologyJsBlock(source);
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'MemoState', 'MemoLink',
    'designVirtualWatch', 'persistentEntityGeometry', 'el', 'deskIcon',
    'placeTopicCache', 'startBoardDraw', 'boardDrawBegins', 'switchAgenda',
    'closeAgendaSwitcher', 'renderAgendaSwitcherPanel', 'agendaListEntries',
    'agendaFilterCounts', 'BoardLifecycle', 'coerceAgendaStore', 'getBoardDrawSession',
    `${block.replace(/\bboardDrawSession\b/g, 'getBoardDrawSession()')}
    return {
      placeObjectOntologyEnabled,
      placeObjectOntologyOn,
      placeOntologySyncBoardRegion,
      placeOntologySyncAllBoardRegions,
      placeOntologySyncCardView,
      placeOntologySyncAllCards,
      placeOntologySyncRefLines,
      placeOntologyRenderSwitcher,
      placeOntologyTryBoardDraw,
      syncPlaceObjectOntologyActive,
      bridgePlaceObjectOntologyField,
    };`,
  )(
    state, document, window, SurfaceState, MemoState, MemoLink,
    designVirtualWatch, persistentEntityGeometry, el, deskIcon,
    placeTopicCache, startBoardDraw, boardDrawBegins, switchAgenda,
    closeAgendaSwitcher, renderAgendaSwitcherPanel, agendaListEntries,
    agendaFilterCounts, BoardLifecycle, () => ({}), () => boardDrawSession,
  );

  return {
    api, state, root, layer, regionA, regionB, cardMember, cardUnaffiliatedOverA, cardInB, byId,
    docListeners, winListeners,
    setLookOn: v => { lookOn = v; },
    getDrawStarted: () => drawStarted,
    getDrawBegun: () => drawBegun,
    getSwitchedTo: () => switchedTo,
    getSwitcherClosed: () => switcherClosed,
    getLegacyRendered: () => legacyRendered,
  };
}

// ============================================================================
// A. Unit tests: place visual ontology, Desk Principle 5, 1:N refs, switcher
// ============================================================================

test('W8 flag helpers require exact capability placeObjectOntology === true', () => {
  for (const fn of [SurfaceState.placeObjectOntologyEnabled, MemoLink.placeObjectOntologyEnabled]) {
    assert.equal(fn(null), false);
    assert.equal(fn({}), false);
    assert.equal(fn({ capabilities: {} }), false);
    for (const val of [false, 'on', 'true', 1, null, undefined]) {
      assert.equal(fn({ capabilities: { placeObjectOntology: val } }), false, `val=${String(val)}`);
    }
    assert.equal(fn({ capabilities: { placeObjectOntology: true } }), true);
  }
});

test('W8 classifyBoardPlace maps personal, shared, and library places with 5 implicit attributes and quiet place_topics', () => {
  const personal = SurfaceState.classifyBoardPlace(
    { id: 'proj-1', title: '내 책상', members: [{ kind: 'browser' }, { kind: 'chat' }] },
    { topics: [{ id: 'ontology-snapshot:srv@present', title: '회사 서버 · 현재', timeSlice: 'present' }, { id: 'ontology:srv', title: '회사 서버', timeSlice: 'present' }, { id: 'ontology:db', title: '백업 DB', timeSlice: 'planned' }] },
  );
  assert.equal(personal.kind, 'personal');
  assert.equal(personal.kindLabel, SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.placeKinds.personal);
  assert.equal(personal.attributes.access, 'private');
  assert.equal(personal.attributes.sharing, 'none');
  // Deduplicates identical title+slice without repeating time suffix
  assert.equal(personal.topics.length, 2);
  assert.equal(personal.topicSummary, '회사 서버 · 현재 · 백업 DB · 계획');

  const shared = SurfaceState.classifyBoardPlace(
    { id: 'proj-2', title: '팀 기획', jointAccess: true, members: [{ kind: 'chat' }] },
  );
  assert.equal(shared.kind, 'shared');
  assert.equal(shared.kindLabel, SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.placeKinds.shared);
  assert.equal(shared.attributes.visibility, 'shared');
  assert.equal(shared.attributes.sharing, 'collaborative');

  const library = SurfaceState.classifyBoardPlace(
    { id: 'proj-3', title: '규정 아카이브', archived: true, members: [{ kind: 'file' }] },
  );
  assert.equal(library.kind, 'library');
  assert.equal(library.kindLabel, SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.placeKinds.library);
  assert.equal(library.attributes.persistence, 'archive');
  assert.equal(library.attributes.sharing, 'read-only');

  const refOnlyLib = SurfaceState.classifyBoardPlace(
    { id: 'proj-4', title: '참고 모음', members: [{ kind: 'ontology' }, { kind: 'input-evidence' }] },
  );
  assert.equal(refOnlyLib.kind, 'library');
});

test('W8 Desk Principle 5: moving or overlapping a card over a Board NEVER changes membership or permissions and visibly separates unaffiliated cards', () => {
  const projections = {
    'proj-a': { id: 'proj-a', boardId: 'board-a', title: '개인 작업실', jointAccess: false, members: [{ viewId: 'card-a' }] },
    'proj-shared': { id: 'proj-shared', boardId: 'board-shared', title: '공유 Board', jointAccess: true, members: [] },
  };
  const regions = [
    { id: 'proj-a', boardId: 'board-a', title: '개인 작업실', jointAccess: false, rect: { x: 0, y: 0, width: 600, height: 420 } },
    { id: 'proj-shared', boardId: 'board-shared', title: '공유 Board', jointAccess: true, rect: { x: 700, y: 0, width: 600, height: 420 } },
  ];
  const beforeSnapshot = JSON.stringify(projections);

  // 1. Unaffiliated card dragged directly inside shared Board region -> stays unaffiliated, NO permission inheritance
  const freeOverShared = SurfaceState.evaluateCardPlacePlacement(
    { id: 'card-free', rect: { x: 760, y: 80, width: 240, height: 180 }, projectionId: null, boardId: null },
    regions,
    projections,
  );
  assert.equal(freeOverShared.state, 'unaffiliated-over-board');
  assert.equal(freeOverShared.ownerProjectionId, null);
  assert.equal(freeOverShared.ownerBoardId, null);
  assert.deepEqual(freeOverShared.overlappingRegionIds, ['proj-shared']);
  assert.equal(freeOverShared.badgeText, SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedLabel);
  assert.equal(freeOverShared.membershipMutated, false);
  assert.equal(freeOverShared.permissionInherited, false);

  // 2. Member of personal Board dragged over shared Board -> keeps personal Board ownership, visually marked foreign
  const memberOverForeign = SurfaceState.evaluateCardPlacePlacement(
    { id: 'card-a', rect: { x: 740, y: 60, width: 240, height: 180 }, projectionId: 'proj-a', boardId: 'board-a' },
    regions,
    projections,
  );
  assert.equal(memberOverForeign.state, 'member-over-foreign-board');
  assert.equal(memberOverForeign.ownerProjectionId, 'proj-a');
  assert.equal(memberOverForeign.ownerBoardId, 'board-a');
  assert.match(memberOverForeign.badgeText, /개인 작업실/);
  assert.equal(memberOverForeign.membershipMutated, false);
  assert.equal(memberOverForeign.permissionInherited, false);

  // 3. Actual member resting inside its own Board
  const ownMember = SurfaceState.evaluateCardPlacePlacement(
    { id: 'card-a', rect: { x: 40, y: 60, width: 240, height: 180 }, projectionId: 'proj-a', boardId: 'board-a' },
    regions,
    projections,
  );
  assert.equal(ownMember.state, 'member');
  assert.equal(ownMember.ownerProjectionId, 'proj-a');
  assert.equal(ownMember.badgeText, '');

  // 4. Free card on bare desk
  const bareFree = SurfaceState.evaluateCardPlacePlacement(
    { id: 'card-bare', rect: { x: 2000, y: 2000, width: 240, height: 180 }, projectionId: null },
    regions,
    projections,
  );
  assert.equal(bareFree.state, 'free');
  assert.equal(bareFree.badgeText, '');

  // Projections were never mutated
  assert.equal(JSON.stringify(projections), beforeSnapshot);
});

test('W8 1:N object-place references reveal cross-place context and intent lines with zero copies and zero proximity links', () => {
  const projections = {
    'proj-a': { id: 'proj-a', boardId: 'board-a', title: '개인 작업실', bindings: [] },
    'proj-b': { id: 'proj-b', boardId: 'board-b', title: '회의실', jointAccess: true, bindings: [] },
    'proj-c': { id: 'proj-c', boardId: 'board-c', title: '참고 서재', archived: true, bindings: [{ path: '/docs/report-q4.pdf' }] },
    'proj-near': { id: 'proj-near', boardId: 'board-near', title: '근처 무관 장소', bindings: [] },
  };
  const regions = [
    { id: 'proj-a', boardId: 'board-a', title: '개인 작업실', rect: { x: 0, y: 0, width: 500, height: 400 }, bindings: [] },
    { id: 'proj-b', boardId: 'board-b', title: '회의실', rect: { x: 760, y: 0, width: 500, height: 400 }, bindings: [] },
    { id: 'proj-c', boardId: 'board-c', title: '참고 서재', rect: { x: 0, y: 640, width: 500, height: 400 }, bindings: [{ path: '/docs/report-q4.pdf' }] },
    // Sits only 20px away from card-report, with NO explicit reference -> must NEVER link
    { id: 'proj-near', boardId: 'board-near', title: '근처 무관 장소', rect: { x: 520, y: 0, width: 200, height: 400 }, bindings: [] },
  ];
  const cards = [
    { id: 'card-report', projectionId: 'proj-a', boardId: 'board-a', filePath: '/docs/report-q4.pdf', rect: { x: 40, y: 60, width: 240, height: 180 } },
    { id: 'card-memo-in-b', projectionId: 'proj-b', boardId: 'board-b', memoAnchorCardId: 'card-report', rect: { x: 800, y: 60, width: 220, height: 140 } },
  ];

  const refs = SurfaceState.resolveCardPlaceReferences(cards[0], { projections, cards });
  assert.equal(refs.copyCount, 0);
  assert.equal(refs.isMultiPlace, true);
  assert.deepEqual(refs.references.map(r => r.projectionId).sort(), ['proj-b', 'proj-c']);
  assert.match(refs.contextSummary, /2곳/);
  assert.doesNotMatch(refs.accessibleHint, /근처 무관 장소/);

  // Intent-based 1:N reference lines via EGDeskSurfaceMemoLink.mjs
  const lines = MemoLink.directPlaceReferenceLines('card-report', cards, regions, { segment: MemoState.memoTetherSegment });
  assert.deepEqual(lines.map(l => l.toRegionId).sort(), ['proj-b', 'proj-c']);
  assert.ok(lines.every(l => l.relation === 'place-ref' && l.segment && l.segment.length > 0));
  assert.deepEqual([...MemoLink.cardReferencedPlaceIds('card-report', cards, regions)].sort(), ['proj-b', 'proj-c']);
});

test('W8 lightweight Place Switcher limits visible decision chunks to <= 4, connects canvas draw, guarantees 0px overflow, and supports keyboard nav', () => {
  const entries = [
    { id: 'board-a', title: '개인 작업실', current: true, count: 3 },
    { id: 'board-b', title: '팀 회의실', joint: true, count: 5 },
    { id: 'board-c', title: '참고 서재', archived: true, count: 2 },
  ];
  const model = SurfaceState.buildLightweightPlaceSwitcherModel({
    entries,
    moreOpen: false,
    boardDrawAvailable: true,
    canSave: true,
    canShare: true,
    trashedCount: 1,
    viewportWidth: 1280,
    viewportHeight: 720,
  });
  assert.ok(model.visibleChunkCount <= SurfaceState.PLACE_SWITCHER_MAX_CHUNKS, `chunks=${model.visibleChunkCount}`);
  assert.equal(model.visibleChunkCount, 4);
  assert.equal(model.primaryAction.id, 'draw');
  assert.equal(model.primaryAction.mode, 'canvas-draw');
  assert.equal(model.rows[0].inlineActionCount, 1, 'replaces 4 row icons with 1 quiet menu button');
  assert.equal(model.rows[0].placeKind, 'personal');
  assert.equal(model.rows[1].placeKind, 'shared');
  assert.equal(model.rows[2].placeKind, 'library');
  assert.equal(model.layout.overflowX, 0);

  // Narrow viewports also keep 0px horizontal overflow
  for (const [vw, vh] of [[1280, 720], [1060, 600], [800, 600], [480, 600], [320, 500]]) {
    const box = SurfaceState.computePlaceSwitcherBox({ viewportWidth: vw, viewportHeight: vh, anchorLeft: vw - 40 });
    assert.equal(box.overflowX, 0, `${vw}x${vh} overflowX=${box.overflowX}`);
    assert.ok(box.left >= 8 && box.left + box.width <= vw, `${vw}x${vh} bounds`);
  }

  // Keyboard navigation
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('ArrowDown', { index: -1, count: 3 }), { action: 'focus-row', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('ArrowDown', { index: 2, count: 3 }), { action: 'focus-row', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('ArrowUp', { index: 0, count: 3 }), { action: 'focus-row', index: 2 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Home', { index: 2, count: 3 }), { action: 'focus-row', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('End', { index: 0, count: 3 }), { action: 'focus-row', index: 2 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Enter', { index: 1, count: 3 }), { action: 'open', index: 1 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { moreOpen: true, query: 'abc' }), { action: 'close-more' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { moreOpen: false, query: 'abc' }), { action: 'clear-query' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { moreOpen: false, query: '' }), { action: 'close' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('F2', { index: 0, count: 3 }), { action: 'rename', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Delete', { index: 0, count: 3 }), { action: 'delete', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('F10', { index: 0, count: 3, shiftKey: true }), { action: 'row-menu', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Enter', { index: 0, count: 3, editing: true }), { action: 'none' });
});

// ============================================================================
// B. DOM runtime integration against the production W8 JS block
// ============================================================================

test('W8 runtime OFF or designVirtualWatch OFF performs zero DOM writes and attaches zero listeners', () => {
  const off = createRuntime({ virtualOn: true, activeEntityId: 'card-member' });
  assert.deepEqual(off.api.bridgePlaceObjectOntologyField({ capabilities: {} }), {});
  assert.deepEqual(off.root.writes, []);
  assert.equal(off.docListeners.get('pointerover') || 0, 0);
  assert.equal(off.winListeners.get('pointerup') || 0, 0);
  const fakePanel = makeNode('div', { id: 'egd-agenda-switcher' });
  assert.equal(off.api.placeOntologyRenderSwitcher(fakePanel), false);
  assert.equal(fakePanel.children.length, 0);

  // Virtual look OFF: even with capability true, nothing activates on DOM
  const noLook = createRuntime({ virtualOn: false, activeEntityId: 'card-member' });
  assert.deepEqual(noLook.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } }), { placeObjectOntologyUi: true });
  assert.equal(noLook.api.placeObjectOntologyOn(), false);
  assert.equal(noLook.root.classList.contains('egd-place-object-ontology'), false);
  assert.equal(noLook.root.getAttribute('data-egd-place-ontology'), null);
  assert.equal(noLook.docListeners.get('pointerover') || 0, 0);
});

test('W8 runtime ON syncs Board places, preserves Desk Principle 5, draws 1:N ref lines, renders lightweight switcher, and cleans up on OFF', () => {
  const rt = createRuntime({ virtualOn: true, activeEntityId: 'card-member' });
  const field = rt.api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });
  assert.deepEqual(field, { placeObjectOntologyUi: true });
  assert.equal(rt.root.classList.contains('egd-place-object-ontology'), true);
  assert.equal(rt.root.getAttribute('data-egd-place-ontology'), 'on');

  // 1. Board place kinds & quiet topics (no nested boxes)
  assert.equal(rt.regionA.dataset.egdPlaceKind, 'personal');
  assert.equal(rt.regionB.dataset.egdPlaceKind, 'shared');
  assert.equal(rt.regionA.querySelector('.egd-board-place-kind')?.textContent, '개인 보드');
  assert.equal(rt.regionB.querySelector('.egd-board-place-kind')?.textContent, '공유 보드');
  assert.match(rt.regionA.querySelector('.egd-board-place-topics')?.textContent || '', /회사 서버/);

  // 2. Desk Principle 5: unaffiliated card sitting over region A stays unaffiliated
  assert.equal(rt.cardUnaffiliatedOverA.dataset.egdPlaceState, 'unaffiliated-over-board');
  assert.equal(rt.cardUnaffiliatedOverA.dataset.projectionId, undefined);
  assert.equal(rt.cardUnaffiliatedOverA.dataset.boardId, undefined);
  assert.equal(rt.cardUnaffiliatedOverA.querySelector('.egd-card-place-status')?.textContent, '미소속');
  assert.deepEqual(rt.state.boards.projections['proj-a'].members, [{ viewId: 'card-member' }]);

  // 3. 1:N reference: card-member shares /docs/report-q4.pdf with card-in-b in proj-b -> context label + ref line, 0 copies
  assert.equal(rt.cardMember.dataset.egdPlaceRefCount, '1');
  assert.match(rt.cardMember.querySelector('.egd-card-place-refs')?.textContent || '', /팀 회의실 B/);
  const refLines = rt.layer.querySelectorAll('.egd-place-ref-line');
  assert.equal(refLines.length, 1);
  assert.equal(refLines[0].dataset.toRegionId, 'proj-b');
  assert.equal(rt.layer.querySelectorAll('.egd-canvas-card').length, 3, 'zero duplicate cards created');

  // 4. Lightweight switcher: <= 4 chunks, canvas draw primary action, armed draw handoff
  const switcher = makeNode('div', { id: 'egd-agenda-switcher' });
  rt.root.appendChild(switcher);
  rt.byId.set('egd-agenda-switcher', switcher);
  assert.equal(rt.api.placeOntologyRenderSwitcher(switcher), true);
  assert.equal(switcher.dataset.egdPlaceSwitcher, 'light');
  assert.equal(Number(switcher.dataset.egdPlaceChunks) <= 4, true);
  assert.equal(switcher.querySelectorAll('.egd-place-switch-more-drawer').length, 0, 'more drawer collapsed by default');
  const drawBtn = switcher.querySelector('.egd-agenda-switch-action-primary');
  drawBtn.onclick({ stopPropagation() {} });
  assert.equal(rt.getDrawStarted(), 1);
  assert.equal(rt.api.placeOntologyTryBoardDraw({}), true);
  assert.equal(rt.getDrawBegun(), 1);

  // Clicking [더보기] expands secondary drawer cleanly
  const moreBtn = switcher.querySelector('.egd-place-switch-more-btn');
  moreBtn.onclick({ stopPropagation() {} });
  assert.equal(switcher.querySelectorAll('.egd-place-switch-more-drawer').length, 1);

  // 5. Turning look OFF tears down root class, attrs, listeners, ref layer, markers, and redraws legacy switcher
  rt.setLookOn(false);
  rt.api.syncPlaceObjectOntologyActive();
  assert.equal(rt.root.classList.contains('egd-place-object-ontology'), false);
  assert.equal(rt.root.getAttribute('data-egd-place-ontology'), null);
  assert.equal(rt.docListeners.get('pointerover'), 0);
  assert.equal(rt.winListeners.get('pointerup'), 0);
  assert.equal(rt.layer.querySelectorAll('.egd-place-ref-line').length, 0);
  assert.equal(rt.regionA.querySelector('.egd-board-place-kind'), null);
  assert.equal(rt.cardUnaffiliatedOverA.querySelector('.egd-card-place-status'), null);
  assert.equal(rt.getLegacyRendered(), 1);
});

// ============================================================================
// C. Static rules, CSS invariants, hook scope, and capability registration
// ============================================================================

test('W8 registers EGDESK_PLACE_OBJECT_ONTOLOGY in BRIDGE_COMPOSITION and exposes conditional capability in bridge', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PLACE_OBJECT_ONTOLOGY'));
  assert.match(bridgeSrc, /\.\.\.\(process\.env\.EGDESK_PLACE_OBJECT_ONTOLOGY === 'on' \? \{ placeObjectOntology: true \} : \{\}\),/);
});

test('W8 respects bridgeDesignVirtualField order, onCodexChange first line, hook scope, and single copy constant', () => {
  // bridgeDesignVirtualField precedes bridgePlaceObjectOntologyField at both state update sites
  const dvIdx = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w8Idx = [...jsSrc.matchAll(/\? bridgePlaceObjectOntologyField\(bridgeState\)/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w8Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w8Idx[i], `site ${i + 1}: bridgeDesignVirtualField runs before bridgePlaceObjectOntologyField`);
  }
  assert.match(jsSrc, /if \(typeof syncPlaceObjectOntologyActive === 'function'\) syncPlaceObjectOntologyActive\(\);/);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  assert.deepEqual(scopeProblems(jsSrc).problems, []);

  // Single copy constant: zero raw Hangul UI strings inside W8 JS block
  const blockNoComments = extractPlaceOntologyJsBlock(jsSrc).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(blockNoComments, /['"`][^'"`\n]*[가-힣][^'"`\n]*['"`]/, 'all new Korean user copy lives in PLACE_OBJECT_ONTOLOGY_COPY');
});

test('W8 pre-look CSS enforces token-only, no virtual refs, no color/opacity literals, reduced-motion pair, high contrast, and W6 compatibility', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_PLACE_OBJECT_ONTOLOGY */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY */');
  assert.ok(begin > 0 && end > begin && end < lookBegin, 'W8 CSS block must sit before EGD-DESIGN-VIRTUAL-BEGIN');

  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /egd-design-virtual|--egdv-|egdv-/i, 'no virtual look token/class before EGD-DESIGN-VIRTUAL-BEGIN');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![\w-])(?:white|black|gray|grey)(?![\w-])/i, 'no color literals');
  assert.doesNotMatch(noComments, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(noComments, /cubic-bezier\(\s*[^,]+,\s*-\d|cubic-bezier\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*1\.[1-9]/, 'no bounce easing');

  // Accessibility: high-contrast + forced-colors + reduced-motion media/attr pair
  assert.match(noComments, /@media\s*\(prefers-contrast:\s*more\)\s*,\s*\(forced-colors:\s*active\)/);
  assert.match(noComments, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(noComments, /:root\.egd-place-object-ontology\[data-egd-place-ontology="on"\]\[data-egd-motion="reduce"\]/);

  // Every parsed rule is scoped to :root.egd-place-object-ontology, uses var(--egd-...) for opacity, and never overrides W6 board label transform
  const rules = readCssRules(block);
  assert.ok(rules.length >= 15);
  for (const rule of rules) {
    for (const [prop, val] of rule.declarations) {
      if (prop === 'opacity') assert.match(val.trim(), /^var\(--egd-/, `opacity declaration must use var(--egd-...): ${val}`);
    }
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-place-object-ontology'), `rule must scope to W8 root class: ${sel}`);
      if (sel.includes('.egd-board-region-head')) {
        assert.equal(rule.declarations.some(([prop]) => prop === 'transform'), false, 'must not override W6 landmark label transform');
      }
    }
  }
});

// ============================================================================
// D. Off-path byte-identity proof via git show (B vs pinned implementation commit)
// ============================================================================

test('W8 off-path byte-identity (git show B 705da1a1 vs pinned implementation commit): all unflagged bytes and off-path runtime match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    return t.skip(`git show unavailable (${err?.code || 'skipped'}): ${BASE_COMMIT} / ${CANDIDATE_COMMIT}`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    return t.skip(`git diff unavailable (${err?.code || 'skipped'})`);
  }

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceMemoLink.mjs',
  ]);

  // 1. codex-bridge-server.mjs
  const stripBridge = s => s.replace(
    /\n        \/\/ W8 \(EGDESK_PLACE_OBJECT_ONTOLOGY,[^\n]*\n        \.\.\.\(process\.env\.EGDESK_PLACE_OBJECT_ONTOLOGY === 'on' \? \{ placeObjectOntology: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridge(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')), gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  // 2. egdesk-real-engine-check.mjs
  const stripCheck = s => s.replace(/\n           'EGDESK_PLACE_OBJECT_ONTOLOGY',[^\n]*/, '');
  assert.equal(stripCheck(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')), gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 3. EGDeskSurfaceState.sys.mjs
  const stripState = s => s.replace(/\n\n\/\/ EGDESK_PLACE_OBJECT_ONTOLOGY-BEGIN[\s\S]*?\n\/\/ EGDESK_PLACE_OBJECT_ONTOLOGY-END/, '');
  assert.equal(stripState(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')), gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs'));

  // 4. EGDeskSurfaceMemoLink.mjs
  const stripMemoLink = s => s.replace(/\n\n\/\/ EGD-FLAG-BEGIN EGDESK_PLACE_OBJECT_ONTOLOGY[\s\S]*?\n\/\/ EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY/, '');
  assert.equal(stripMemoLink(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceMemoLink.mjs')), gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceMemoLink.mjs'));

  // 5. eg-desk-surface.uc.css
  const stripCss = s => s.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_PLACE_OBJECT_ONTOLOGY \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY \*\//, '');
  assert.equal(stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  // 6. eg-desk-surface.uc.js
  const stripJs = s => s
    .replace(/\n  \/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-END/, '')
    .replace(/\n    if \(typeof placeOntologySyncAllBoardRegions === 'function'\) placeOntologySyncAllBoardRegions\(\);[^\n]*/, '')
    .replace(/\n    if \(typeof placeOntologySyncAllCards === 'function'\) placeOntologySyncAllCards\(index\);[^\n]*/, '')
    .replace(/\n    if \(typeof placeOntologySyncCardView === 'function'\) placeOntologySyncCardView\(view\);[^\n]*/, '')
    .replace(/\n    if \(typeof placeOntologyRenderSwitcher === 'function' && placeOntologyRenderSwitcher\(panel\)\) return;[^\n]*/, '')
    .replace(/\n        if \(typeof syncPlaceObjectOntologyActive === 'function'\) syncPlaceObjectOntologyActive\(\);[^\n]*/, '')
    .replace(/\n          \.\.\.\(typeof bridgePlaceObjectOntologyField === 'function' \? bridgePlaceObjectOntologyField\(bridgeState\) : \{\}\),[^\n]*/g, '')
    .replace(/\n      if \(typeof placeOntologyTryBoardDraw === 'function' && placeOntologyTryBoardDraw\(ev\)\) return;[^\n]*/, '');
  assert.equal(stripJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  // 7. Runtime off-path comparison: flag OFF in CANDIDATE produces zero mutations
  const candRt = createRuntime({ virtualOn: true, activeEntityId: 'card-member', source: gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js') });
  assert.deepEqual(candRt.api.bridgePlaceObjectOntologyField({ capabilities: {} }), {});
  assert.deepEqual(candRt.root.writes, []);
  assert.equal(candRt.api.placeOntologyRenderSwitcher(makeNode('div', { id: 'egd-agenda-switcher' })), false);
  assert.equal(candRt.api.placeOntologyTryBoardDraw({}), false);
});
