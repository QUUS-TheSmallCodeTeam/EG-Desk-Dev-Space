// x-08 (flag EGDESK_PERF_BOARD_SCALE, capability perfBoardScale, default off):
// P1 board-scale optimizations parity (ON === OFF deepStrictEqual), invalidation,
// static invariants, off-path byte identity (git show BASE_COMMIT vs CANDIDATE_COMMIT),
// and 120-board before/after benchmarks for:
//   - P1-2: EGDeskSurfaceState (resolveCardPlaceReferences, evaluateCardPlacePlacement,
//           resolveFocusQuietBoardLabelPlacements, resolveLandmarkBoardLabelPlacements,
//           resolveLandmarkMarkerPlacements, surfaceProximityClusters)
//   - P1-3: DeskStore (kids adjacency list O(B), immutable head_revision metadata cache,
//           no SQLite DDL / user_version changes)
//   - P1-1: Rail Search (scope pre-filtering, invalidation-key history normalization cache
//           with early exit at 6, duplicate synchronous render removal in setRailSearchQuery)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

export const BASE_COMMIT = 'd3b03d8511477b57ea7c59d66ea11ee08c9ec693';
export const CANDIDATE_COMMIT = 'a0bb4f8e28ec12572ac3288e7fa72c3843668731';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

function safeGit(args) {
  try {
    const out = execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, guarded: false, out };
  } catch (error) {
    if (error?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by test guard' };
    return { ok: false, guarded: false, reason: error?.message || String(error) };
  }
}

function gitShow(rev, relFromApp) {
  return safeGit(['show', `${rev}:apps/firefox-ui-demo/${relFromApp}`]);
}

function makePrng(seed = 20261206) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function extractBetween(source, beginMarker, endMarker) {
  const start = source.indexOf(beginMarker);
  assert.ok(start >= 0, `begin marker not found: ${beginMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return source.slice(start, end + endMarker.length);
}

function extractFn(source, name) {
  const sig = `  function ${name}(`;
  const start = source.indexOf(sig);
  assert.ok(start >= 0, `function not found: ${name}`);
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, `function end not found: ${name}`);
  return source.slice(start, end + 4);
}

// =========================================================================
// Synthetic dataset builders (10 / 50 / 120 boards)
// =========================================================================

function buildSurfaceDataset(boardCount, { seed = 20261206 } = {}) {
  const rng = makePrng(seed);
  const cols = Math.ceil(Math.sqrt(boardCount));
  const projections = {};
  const regions = [];
  const cards = [];
  const labels = [];
  const obstacles = [];
  const proximityItems = [];

  for (let b = 0; b < boardCount; b += 1) {
    const projId = `proj-${String(b).padStart(3, '0')}`;
    const boardId = `board-${String(b).padStart(3, '0')}`;
    const title = b % 5 === 0 ? `설계 보드 ${b}` : b % 3 === 0 ? `회의 보드 ${b}` : `작업 보드 ${b}`;
    const bx = (b % cols) * 1400;
    const by = Math.floor(b / cols) * 1100;
    const bw = 1220;
    const bh = 920;

    const bindings = [];
    if (b > 0 && b % 4 === 0) {
      bindings.push(`card-0-0`);
      bindings.push({ viewId: `card-${b - 1}-1`, path: `/workspace/shared-${b % 7}.md` });
      bindings.push({ uri: `https://example.invalid/doc/${b % 9}#top` });
      bindings.push(`https://example.invalid/str/${b % 5}/`);
    }

    projections[projId] = {
      id: projId,
      boardId,
      title,
      shared: b % 7 === 0,
      archived: b % 11 === 0,
      bindings,
      source: {
        agenda: {
          id: boardId,
          title,
          contextBindings: b % 6 === 0 ? [{ filePath: `/workspace/ctx-${b % 5}.txt` }] : [],
          referencedCards: b % 8 === 0 ? [`card-${Math.max(0, b - 2)}-2`] : [],
        },
      },
    };
    regions.push({
      id: projId,
      boardId,
      title,
      rect: { x: bx, y: by, width: bw, height: bh },
    });

    const cardCount = 5 + Math.floor(rng() * 11); // avg ~10 cards/board
    for (let c = 0; c < cardCount; c += 1) {
      const cardId = `card-${b}-${c}`;
      const unaffiliated = c === 0 && b % 5 === 0;
      const foreignSpot = !unaffiliated && c === 1 && b > 0 && b % 4 === 0;
      const cx = foreignSpot ? ((b - 1) % cols) * 1400 + 80 : bx + 30 + (c % 4) * 290;
      const cy = foreignSpot ? Math.floor((b - 1) / cols) * 1100 + 80 : by + 40 + Math.floor(c / 4) * 220;
      const w = 260;
      const h = 190;
      const card = {
        id: cardId,
        projectionId: unaffiliated ? null : projId,
        boardId: unaffiliated ? null : boardId,
        ownerTitle: unaffiliated ? '' : title,
        rect: { x: cx, y: cy, width: w, height: h },
        filePath: c % 3 === 0 ? `/workspace/shared-${(b + c) % 7}.md` : (c % 5 === 0 ? `/workspace/ctx-${b % 5}.txt` : ''),
        browserUri: c % 2 === 0 ? `https://example.invalid/doc/${(b + c) % 9}#sec` : (c % 7 === 0 ? `https://example.invalid/str/${b % 5}` : ''),
        referencedBoardIds: c === 2 && b > 1 ? [`board-${String((b - 1) % boardCount).padStart(3, '0')}`] : [],
        referencedProjectionIds: c === 3 && b > 2 ? [`proj-${String((b - 2) % boardCount).padStart(3, '0')}`] : [],
        memoAnchorCardId: c === 4 && b > 0 ? `card-${b - 1}-0` : null,
        memoLinkIds: c === 5 && b > 1 ? [`card-${b - 2}-1`, `card-${b - 1}-2`] : [],
        resultFilePaths: c === 6 ? [`/workspace/shared-${b % 7}.md`] : [],
        chatArtifactPaths: c === 7 ? [`/workspace/ctx-${b % 5}.txt`] : [],
        evidenceSourceUri: c === 8 ? `https://example.invalid/doc/${b % 9}/` : '',
        chatAttachedViewIds: c === 9 && b > 0 ? [`card-${b - 1}-3`] : [],
      };
      cards.push(card);
      obstacles.push({ x: cx, y: cy, width: w, height: h });
      proximityItems.push({
        id: cardId,
        cx: cx + (c % 3 === 0 ? 15 : 130),
        cy: cy + (c % 3 === 0 ? 15 : 95),
        width: c % 4 === 0 ? 60 : (c % 4 === 1 ? undefined : 120),
        height: c % 4 === 0 ? 40 : (c % 4 === 1 ? undefined : 90),
      });
    }

    // Place board label deliberately overlapping the first card on half of boards
    const labelRect = {
      x: bx + (b % 2 === 0 ? 40 : 12),
      y: by + (b % 2 === 0 ? 45 : -28),
      width: 180,
      height: 28,
    };
    const existingPlacement = b % 6 === 0
      ? { x: bx + 8, y: by - 36, width: 180, height: 28 }
      : (b % 6 === 3 ? { x: bx + 40, y: by + 45, width: 180, height: 28 } : null);
    labels.push({
      id: projId,
      rect: labelRect,
      region: { x: bx, y: by, width: bw, height: bh },
      ...(existingPlacement ? { existingPlacement } : {}),
    });
  }

  return { projections, regions, cards, labels, obstacles, proximityItems };
}

function buildRailSearchStore(boardCount, { seed = 20261206 } = {}) {
  const rng = makePrng(seed);
  const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const agendas = {};
  const meta = {};
  const projections = {};
  for (let i = 0; i < boardCount; i += 1) {
    const id = `board-${String(i).padStart(3, '0')}`;
    const title = i % 5 === 0 ? `프로젝트 설계 ${i}` : i % 3 === 0 ? `회의 기록 ${i}` : `작업 공간 ${i}`;
    const cardCount = 5 + Math.floor(rng() * 11);
    const cards = [];
    for (let c = 0; c < cardCount; c += 1) {
      const isBrowser = c % 2 === 0;
      const sharedUrl = c === 0 && i % 4 === 0 ? 'https://shared.example.invalid/common' : `https://example.invalid/b/${i}/c/${c}`;
      cards.push(isBrowser ? {
        id: `card-${i}-${c}`,
        type: 'browser',
        runtimeState: { uri: c % 4 === 0 ? `${sharedUrl}#frag` : sharedUrl },
        sourceRef: { uri: sharedUrl },
      } : {
        id: `card-${i}-${c}`,
        type: 'memo',
        title: `Memo ${i}-${c}`,
      });
    }
    const savedAt = T0 + i * 60_000;
    const isTrashed = i >= 8 && rng() < 0.05;
    const isArchived = !isTrashed && i >= 8 && rng() < 0.08;
    const isClosed = !isTrashed && i > 0 && rng() < 0.3;
    agendas[id] = {
      version: 1,
      savedAt,
      agenda: { id, title },
      cards,
      shapes: [],
    };
    meta[id] = {
      id,
      title,
      createdAt: savedAt - 10_000,
      updatedAt: savedAt,
      lastOpenedAt: isClosed ? savedAt - 5_000 : savedAt + 1_000,
      closedAt: isClosed ? savedAt + 500 : null,
      ...(isArchived ? { archivedAt: savedAt + 2_000 } : {}),
      ...(isTrashed ? { deletedAt: savedAt + 3_000 } : {}),
    };
    if (!isTrashed && !isClosed && i < Math.min(boardCount, 30)) {
      projections[`proj-${i}`] = { id: `proj-${i}`, boardId: id, title };
    }
  }
  // Add an unsaved board entry in meta only (tests scope: 'boards' filtering saved !== false)
  meta['unsaved-board'] = { id: 'unsaved-board', title: '미저장 프로젝트', createdAt: T0, updatedAt: T0 + 999_999 };
  return {
    store: { version: 2, updatedAt: T0 + boardCount * 60_000, activeAgendaId: 'board-000', agendas, meta },
    projections,
  };
}

function buildDeskStoreTreeItems(boardCount, { seed = 20261206, cardsPerBoard = 10 } = {}) {
  const rng = makePrng(seed);
  const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const boardIds = [];
  const depthOf = new Map();
  const agents = ['agent-alpha', 'agent-beta', 'agent-gamma', 'agent-delta'];
  const scopes = ['board', 'up', 'down', 'tree'];
  const items = [];

  for (let i = 0; i < boardCount; i += 1) {
    const id = `b-${String(i).padStart(3, '0')}`;
    boardIds.push(id);
    let parentBoardId;
    if (i > 0 && rng() < 0.45) {
      const candidateIdx = Math.floor(rng() * i);
      const candidateId = boardIds[candidateIdx];
      const candidateDepth = depthOf.get(candidateId) || 1;
      if (candidateDepth < 7) {
        parentBoardId = candidateId;
      }
    }
    depthOf.set(id, parentBoardId ? (depthOf.get(parentBoardId) || 1) + 1 : 1);

    const boardAgents = [];
    if (i % 2 === 0) {
      boardAgents.push({ profileId: agents[i % agents.length], scope: scopes[(i / 2) % scopes.length | 0] });
    }
    if (i % 5 === 0) {
      const second = agents[(i + 1) % agents.length];
      if (!boardAgents.some(a => a.profileId === second)) {
        boardAgents.push({ profileId: second, scope: scopes[(i + 2) % scopes.length] });
      }
    }

    const cards = Array.from({ length: cardsPerBoard }, (_, c) => ({
      id: `c-${i}-${c}`,
      kind: c % 2 === 0 ? 'browser' : 'memo',
      title: `Card ${i}-${c}`,
      url: `https://example.invalid/board/${i}/card/${c}`,
      memo: `Notes for board ${i} card ${c}`,
    }));

    const body = {
      version: 1,
      savedAt: T0 + i * 1000,
      agenda: {
        id,
        title: `Board ${i}`,
        ...(parentBoardId ? { parentBoardId } : {}),
        ...(boardAgents.length ? { agents: boardAgents } : {}),
      },
      cards,
      shapes: [],
    };
    items.push({ boardId: id, title: `Board ${i}`, body });
  }
  return { boardIds, agents, items };
}

function buildDeskStoreTree(store, boardCount, { seed = 20261206, cardsPerBoard = 10 } = {}) {
  const { boardIds, agents, items } = buildDeskStoreTreeItems(boardCount, { seed, cardsPerBoard });
  store.importPortable({ boards: items });
  return { boardIds, agents };
}

function createRailSearchHarness(surfaceSrc, { storeObj, projections = {}, canvasCards = [], threads = [], fileResults = [] } = {}) {
  let prefValue = JSON.stringify(storeObj);
  let parseCount = 0;
  let normUrlCalls = 0;
  let renderCount = 0;
  const builderCalls = { agenda: 0, card: 0, history: 0, file: 0, thread: 0, web: 0, ask: 0 };
  const realParse = JSON.parse;
  const trackedJson = {
    parse(text, reviver) {
      parseCount += 1;
      return realParse(text, reviver);
    },
    stringify: JSON.stringify,
  };
  const prefs = {
    getStringPref(_key, fallback = '') { return prefValue ?? fallback; },
    prefHasUserValue() { return prefValue != null; },
    setStringPref(_key, val) { prefValue = val; },
    clearUserPref() { prefValue = null; },
    savePrefFile() {},
  };
  const state = {
    agenda: { activeAgendaId: storeObj.activeAgendaId || 'board-000', dirty: false, switcherFilter: 'all', switcherQuery: '' },
    boards: { projections },
    codex: { boardDrawUi: false, threads, activeThreadId: threads[0]?.id || null, hudView: 'conversation', chatCardEntityId: null },
    hudOpen: true,
    hudApp: 'chat',
    activeEntityId: canvasCards[0]?.id || null,
    railSearch: {
      query: '',
      scope: 'all',
      open: false,
      activeIndex: 0,
      visibleLimit: RailSearchView.RAIL_SEARCH_PAGE_ROWS,
      moreCount: 0,
      fileQuery: '',
      fileResults: [...fileResults],
      fileLoading: false,
      fileSearchSeq: 0,
      fileSearchTimer: null,
      personMoved: false,
      suggestion: null,
    },
  };
  const inputNode = { value: '' };
  const railAnchor = { classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); } } };
  let panelNode = null;
  const document = {
    activeElement: null,
    documentElement: { appendChild(n) { panelNode = n; } },
    getElementById: id => (id === 'egd-rail-search-results' ? panelNode : null),
    querySelector: sel => (sel === '.egd-rail-search-input' ? inputNode : sel === '.egd-rail-search' ? railAnchor : null),
    querySelectorAll: sel => (sel === '.egd-canvas-card' ? canvasCards : []),
  };
  const timers = [];
  const window = {
    setTimeout(fn, ms) { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout(id) { const item = timers.find(t => t.id === id); if (item) item.cleared = true; },
    addEventListener() {},
    removeEventListener() {},
  };
  const el = (tag, props = {}) => ({ tag, props, addEventListener() {}, isConnected: true });

  const normalizeBrowserUri = (rawUrl = '') => {
    normUrlCalls += 1;
    const raw = String(rawUrl || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      u.hash = '';
      return u.toString();
    } catch {
      return raw;
    }
  };

  let lastRenderedResults = null;
  const v9P0Block = extractBetween(
    surfaceSrc,
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-BEGIN',
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-END',
  );
  const v9P1Block = extractBetween(
    surfaceSrc,
    '  // EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-BEGIN',
    '  // EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-END',
  );
  const fns = [
    'readAgendaStore',
    'writeAgendaPref',
    'createEmptyAgendaStore',
    'coerceAgendaStore',
    'agendaEntryStatus',
    'agendaEntryMatchesFilter',
    'agendaEntryMatchesQuery',
    'agendaListEntries',
    'railSearchQuery',
    'railSearchMatches',
    'railSearchBrowserUrl',
    'railSearchLooksLikeNavigation',
    'railSearchUrlTitle',
    'scheduleRailSearchFiles',
    'buildRailSearchAgendaResults',
    'buildRailSearchCardResults',
    'railSearchHistoryRow',
    'buildRailSearchHistoryResults',
    'buildRailSearchFileResults',
    'buildRailSearchThreadResults',
    'buildRailSearchWebResult',
    'railSearchAskRecipient',
    'buildRailSearchAskResult',
    'buildRailSearchResults',
    'openRailSearchPanel',
    'setRailSearchQuery',
  ].map(name => extractFn(surfaceSrc, name)).join('\n');

  const compiled = new Function(
    'JSON', 'servicesRef', 'AGENDA_STORAGE_PREF', 'TAG', 'state', 'document', 'window', 'el',
    'SurfaceState', 'BoardLifecycle', 'RailSearchView',
    'currentViewportAgendaLabel', 'agendaCardCountForSnapshot', 'normalizeBrowserUri',
    'cardLabelForViewportRail', 'cardSubtitleForRailSearch', 'codexThreadMatchesQuery',
    'codexThreadLongLabel', 'railSearchThreadState', 'codexThreadPreview',
    'railSearchPathToFileUrl', 'spawnBrowserCard', 'switchAgenda', 'syncViewportAgendaRail',
    'focusCanvasCard', 'isCardFullscreen', 'moveCameraToMinimapNode',
    'openCodexThreadFromRailSearch', 'draftRailSearchAsk', 'scanRailSearchFiles',
    'scheduleHudRouting', 'onRenderPanel', 'builderCalls', 'console',
    `const ChatState = {};
     ${v9P0Block}
     ${v9P1Block}
     ${fns}
     const _origAgenda = buildRailSearchAgendaResults;
     buildRailSearchAgendaResults = (q) => { builderCalls.agenda += 1; return _origAgenda(q); };
     const _origCard = buildRailSearchCardResults;
     buildRailSearchCardResults = (q) => { builderCalls.card += 1; return _origCard(q); };
     const _origHistory = buildRailSearchHistoryResults;
     buildRailSearchHistoryResults = (q) => { builderCalls.history += 1; return _origHistory(q); };
     const _origFile = buildRailSearchFileResults;
     buildRailSearchFileResults = (q) => { builderCalls.file += 1; return _origFile(q); };
     const _origThread = buildRailSearchThreadResults;
     buildRailSearchThreadResults = (q) => { builderCalls.thread += 1; return _origThread(q); };
     const _origWeb = buildRailSearchWebResult;
     buildRailSearchWebResult = (q) => { builderCalls.web += 1; return _origWeb(q); };
     const _origAsk = buildRailSearchAskResult;
     buildRailSearchAskResult = (q) => { builderCalls.ask += 1; return _origAsk(q); };
     function renderRailSearchPanel(panel) {
       return onRenderPanel(panel, buildRailSearchResults());
     }
     return {
       writeAgendaPref,
       buildRailSearchHistoryResults,
       buildRailSearchResults,
       setRailSearchQuery,
       openRailSearchPanel,
       bridgePerfBoardScaleField,
       perfBoardScaleOn,
       perfBoardScaleInvalidateAgendaCache,
     };`,
  )(
    trackedJson, () => ({ prefs }), 'egdesk.agenda.store', 'test', state, document, window, el,
    SurfaceState, BoardLifecycle, RailSearchView,
    () => '현재 보드', snap => (Array.isArray(snap?.cards) ? snap.cards.length : 0), normalizeBrowserUri,
    card => card.title || card.id, card => card.subtitle || 'Canvas 카드',
    (thread, q) => String(thread.title || '').toLowerCase().includes(String(q || '').toLowerCase()),
    () => 'Agent', () => ' · Active', () => 'preview',
    p => `file://${p}`, () => {}, () => {}, () => {},
    () => {}, () => false, () => {},
    () => {}, () => true, () => [...fileResults],
    () => {}, (_panel, rows) => { renderCount += 1; lastRenderedResults = rows; }, builderCalls, { warn() {} },
  );

  const snapRows = rows => rows.map(r => ({
    key: r.key,
    type: r.type,
    section: r.section,
    title: r.title,
    subtitle: r.subtitle,
    active: Boolean(r.active),
    ...(r.saved !== undefined ? { saved: r.saved } : {}),
  }));

  return {
    api: compiled,
    state,
    builderCalls,
    snapRows,
    getParseCount: () => parseCount,
    getNormUrlCalls: () => normUrlCalls,
    getRenderCount: () => renderCount,
    getLastRendered: () => (lastRenderedResults ? snapRows(lastRenderedResults) : null),
    resetCounters: () => {
      parseCount = 0;
      normUrlCalls = 0;
      renderCount = 0;
      for (const k of Object.keys(builderCalls)) builderCalls[k] = 0;
    },
    setPrefDirect: val => { prefValue = val; },
    getPrefRaw: () => prefValue,
  };
}

// =========================================================================
// A. P1-2 Parity: EGDeskSurfaceState (10 / 50 / 120 boards + edge cases)
// =========================================================================

test('P1-2 parity: resolveCardPlaceReferences and evaluateCardPlacePlacement match 100% across 10/50/120 boards and tie-break edge cases', () => {
  // 1. Adversarial edge cases: multi-reason ordering tie-breaks, duplicate IDs, multi-region order
  const advProjections = {
    pA: { id: 'pA', boardId: 'bA', title: 'Alpha Board', bindings: ['c-target', { path: '/x/doc.md' }] },
    pB: { id: 'pB', boardId: 'bB', title: 'Beta Board', shared: true },
    pC: { id: 'pC', boardId: 'bC', title: 'Gamma Board', archived: true },
  };
  const advCards = [
    // cards[0] in pB matches by shared-uri FIRST; cards[1] in pB matches by card-link SECOND -> reason MUST be 'shared-uri'!
    { id: 'c-b0', projectionId: 'pB', browserUri: 'https://example.invalid/same#h1' },
    { id: 'c-b1', projectionId: 'pB', memoAnchorCardId: 'c-target', filePath: '/x/doc.md' },
    // cards[2] in pC matches BOTH card-link AND shared-file -> priority MUST pick 'card-link'!
    { id: 'c-c0', projectionId: 'pC', memoLinkIds: ['c-target'], filePath: '/x/doc.md', browserUri: 'https://example.invalid/same' },
    // duplicate card id in another projection
    { id: 'c-dup', projectionId: 'pC', resultFilePaths: ['/x/doc.md', '/x/doc.md'] },
    { id: 'c-dup', projectionId: 'pB', evidenceSourceUri: 'https://example.invalid/same/' },
    // target card itself
    {
      id: 'c-target',
      projectionId: 'pOwner',
      boardId: 'bOwner',
      ownerTitle: 'Owner',
      filePath: '/x/doc.md',
      browserUri: 'https://example.invalid/same',
      rect: { x: 50, y: 50, width: 200, height: 150 },
    },
  ];
  const advRegions = [
    { id: 'pC', boardId: 'bC', rect: { x: 0, y: 0, width: 300, height: 300 } },
    { id: 'pA', boardId: 'bA', rect: { x: 40, y: 40, width: 300, height: 300 } },
    { id: 'pB', boardId: 'bB', rect: { x: 500, y: 500, width: 300, height: 300 } },
  ];

  const advRefIdx = SurfaceState.buildCardPlaceReferenceIndex({ projections: advProjections, cards: advCards, regions: advRegions });
  for (const card of advCards) {
    const offRef = SurfaceState.resolveCardPlaceReferences(card, { projections: advProjections, cards: advCards, perfBoardScale: false });
    const onRef = SurfaceState.resolveCardPlaceReferences(card, { projections: advProjections, cards: advCards, refIndex: advRefIdx, perfBoardScale: true });
    assert.deepStrictEqual(onRef, offRef, `adversarial resolveCardPlaceReferences mismatch for ${card.id}`);

    const offPlace = SurfaceState.evaluateCardPlacePlacement(card, advRegions, advProjections, { perfBoardScale: false });
    const onPlace = SurfaceState.evaluateCardPlacePlacement(card, advRegions, advRefIdx.projById, { regionIndex: advRefIdx.regionIndex, perfBoardScale: true });
    assert.deepStrictEqual(onPlace, offPlace, `adversarial evaluateCardPlacePlacement mismatch for ${card.id}`);
  }
  // Verify the subtle order tie-break explicitly
  const targetRef = SurfaceState.resolveCardPlaceReferences(advCards[5], { projections: advProjections, cards: advCards, refIndex: advRefIdx, perfBoardScale: true });
  assert.equal(targetRef.references.find(r => r.projectionId === 'pB').reason, 'shared-uri');
  assert.equal(targetRef.references.find(r => r.projectionId === 'pC').reason, 'card-link');

  // 2. 10 / 50 / 120 board synthetic datasets (direct index + withCardPlaceBatch + module toggle)
  for (const boardCount of [10, 50, 120]) {
    const { projections, regions, cards } = buildSurfaceDataset(boardCount, { seed: 100 + boardCount });
    // Full card parity for 10 & 50 boards; deterministic 160-card sample across all 120 boards for 120-board parity
    const sample = boardCount <= 50 ? cards : cards.filter((_, idx) => idx % 7 === 0);
    const refIndex = SurfaceState.buildCardPlaceReferenceIndex({ projections, cards, regions });

    for (const card of sample) {
      const offRef = SurfaceState.resolveCardPlaceReferences(card, { projections, cards, perfBoardScale: false });
      const onRef = SurfaceState.resolveCardPlaceReferences(card, { projections, cards, refIndex, perfBoardScale: true });
      assert.deepStrictEqual(onRef, offRef, `${boardCount}b resolveCardPlaceReferences mismatch for ${card.id}`);

      const offPlace = SurfaceState.evaluateCardPlacePlacement(card, regions, projections, { perfBoardScale: false });
      const onPlace = SurfaceState.evaluateCardPlacePlacement(card, regions, refIndex.projById, { regionIndex: refIndex.regionIndex, perfBoardScale: true });
      assert.deepStrictEqual(onPlace, offPlace, `${boardCount}b evaluateCardPlacePlacement mismatch for ${card.id}`);
    }

    // Verify withCardPlaceBatch + module-level toggle produces identical results without explicit refIndex arg
    try {
      SurfaceState.setPerfBoardScaleEnabled(true);
      SurfaceState.withCardPlaceBatch({ projections, cards, regions }, () => {
        for (const card of sample.slice(0, 20)) {
          const batchRef = SurfaceState.resolveCardPlaceReferences(card, { projections, cards });
          const offRef = SurfaceState.resolveCardPlaceReferences(card, { projections, cards, perfBoardScale: false });
          assert.deepStrictEqual(batchRef, offRef);

          const batchPlace = SurfaceState.evaluateCardPlacePlacement(card, regions, projections);
          const offPlace = SurfaceState.evaluateCardPlacePlacement(card, regions, projections, { perfBoardScale: false });
          assert.deepStrictEqual(batchPlace, offPlace);
        }
      });
    } finally {
      SurfaceState.setPerfBoardScaleEnabled(false);
    }
  }
});

test('P1-2 parity: resolveFocusQuietBoardLabelPlacements, landmark placements, and surfaceProximityClusters match 100% across 10/50/120 boards and boundary cases', () => {
  // 1. Boundary & identical-coordinate tie-breaks for focus-quiet labels & landmark placements
  const tiedObstacles = [
    { x: 100, y: 100, width: 120, height: 80 },
    { x: 100, y: 100, width: 120, height: 80 }, // exact duplicate coordinates
    { x: 220, y: 100, width: 120, height: 80 }, // exact touching boundary
    { x: -5000, y: -5000, width: 10500, height: 200 }, // oversized obstacle (>25 cells)
    { x: 100, y: 180, width: 120, height: 80 },
  ];
  const tiedLabels = [
    { id: 'l1', rect: { x: 110, y: 110, width: 100, height: 24 }, region: { x: 100, y: 100, width: 240, height: 180 } },
    { id: 'l2', rect: { x: 110, y: 110, width: 100, height: 24 }, region: { x: 100, y: 100, width: 240, height: 180 }, existingPlacement: { x: 10, y: 10, width: 100, height: 24 } },
    { id: 'l3', rect: { x: 110, y: 110, width: 100, height: 24 }, region: { x: 100, y: 100, width: 240, height: 180 }, existingPlacement: { x: 105, y: 105, width: 100, height: 24 } },
    { id: 'l4', rect: { x: 0, y: 0, width: 0, height: 24 }, region: { x: 0, y: 0, width: 100, height: 100 } },
  ];
  assert.deepStrictEqual(
    SurfaceState.resolveFocusQuietBoardLabelPlacements(tiedLabels, tiedObstacles, { perfBoardScale: true }),
    SurfaceState.resolveFocusQuietBoardLabelPlacements(tiedLabels, tiedObstacles, { perfBoardScale: false }),
  );
  assert.deepStrictEqual(
    SurfaceState.resolveLandmarkBoardLabelPlacements(tiedLabels, tiedObstacles, { perfBoardScale: true }),
    SurfaceState.resolveLandmarkBoardLabelPlacements(tiedLabels, tiedObstacles, { perfBoardScale: false }),
  );
  const tiedMarkers = tiedLabels.map(l => ({ id: l.id, ...l.rect }));
  assert.deepStrictEqual(
    SurfaceState.resolveLandmarkMarkerPlacements(tiedMarkers, tiedObstacles, { perfBoardScale: true }),
    SurfaceState.resolveLandmarkMarkerPlacements(tiedMarkers, tiedObstacles, { perfBoardScale: false }),
  );

  // 2. Boundary & chain cases for surfaceProximityClusters (touching boxes, exact threshold, oversized, zero-size)
  const edgePoints = [
    { id: 'p0', cx: 0, cy: 0, width: 100, height: 60 },
    { id: 'p1', cx: 100, cy: 0, width: 100, height: 60 }, // exact dx === (w0+w1)/2 -> overlap true
    { id: 'p2', cx: 100, cy: 0, width: 100, height: 60 }, // identical coordinates
    { id: 'p3', cx: 500, cy: 500 },
    { id: 'p4', cx: 542, cy: 500 }, // exact hypot === 42 (not < 42)
    { id: 'p5', cx: 541.999, cy: 500 }, // hypot < 42 -> clusters with p3 & p4!
    { id: 'p6', cx: 1000, cy: 1000, width: 30000, height: 100 }, // oversized
    { id: 'p7', cx: 15999, cy: 1050 }, // touches p6 edge
    { id: 'p8', cx: -2000, cy: -2000 }, // isolated
  ];
  assert.deepStrictEqual(
    SurfaceState.surfaceProximityClusters(edgePoints, 42, { perfBoardScale: true }),
    SurfaceState.surfaceProximityClusters(edgePoints, 42, { perfBoardScale: false }),
  );

  // 3. 10 / 50 / 120 board synthetic datasets
  for (const boardCount of [10, 50, 120]) {
    const { labels, obstacles, proximityItems } = buildSurfaceDataset(boardCount, { seed: 300 + boardCount });

    const offFocus = SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: false });
    const onFocus = SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: true });
    assert.deepStrictEqual(onFocus, offFocus, `${boardCount}b resolveFocusQuietBoardLabelPlacements mismatch`);

    const offLandmark = SurfaceState.resolveLandmarkBoardLabelPlacements(labels, obstacles, { perfBoardScale: false });
    const onLandmark = SurfaceState.resolveLandmarkBoardLabelPlacements(labels, obstacles, { perfBoardScale: true });
    assert.deepStrictEqual(onLandmark, offLandmark, `${boardCount}b resolveLandmarkBoardLabelPlacements mismatch`);

    const markers = labels.map(l => ({ id: l.id, ...l.rect }));
    const offMarkers = SurfaceState.resolveLandmarkMarkerPlacements(markers, obstacles, { perfBoardScale: false });
    const onMarkers = SurfaceState.resolveLandmarkMarkerPlacements(markers, obstacles, { perfBoardScale: true });
    assert.deepStrictEqual(onMarkers, offMarkers, `${boardCount}b resolveLandmarkMarkerPlacements mismatch`);

    for (const dist of [42, 56]) {
      const offClusters = SurfaceState.surfaceProximityClusters(proximityItems, dist, { perfBoardScale: false });
      const onClusters = SurfaceState.surfaceProximityClusters(proximityItems, dist, { perfBoardScale: true });
      assert.deepStrictEqual(onClusters, offClusters, `${boardCount}b surfaceProximityClusters(d=${dist}) mismatch`);
    }
  }
});

test('P1-2 regression (x-08-fix): non-finite/undefined/string/Infinity obstacles & placed rects and empty cardId match OFF 100%', () => {
  const checkPlacementParity = (label, labels, markers, obstacles) => {
    assert.deepStrictEqual(
      SurfaceState.resolveLandmarkBoardLabelPlacements(labels, obstacles, { perfBoardScale: true }),
      SurfaceState.resolveLandmarkBoardLabelPlacements(labels, obstacles, { perfBoardScale: false }),
      `${label}: resolveLandmarkBoardLabelPlacements mismatch`,
    );
    assert.deepStrictEqual(
      SurfaceState.resolveLandmarkMarkerPlacements(markers, obstacles, { perfBoardScale: true }),
      SurfaceState.resolveLandmarkMarkerPlacements(markers, obstacles, { perfBoardScale: false }),
      `${label}: resolveLandmarkMarkerPlacements mismatch`,
    );
    assert.deepStrictEqual(
      SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: true }),
      SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: false }),
      `${label}: resolveFocusQuietBoardLabelPlacements mismatch`,
    );
  };

  const baseLabels = [
    { id: 'lbl-0', rect: { x: 10, y: 10, width: 100, height: 24 }, region: { x: 0, y: 0, width: 220, height: 140 } },
    { id: 'lbl-1', rect: { x: 15, y: 15, width: 90, height: 24 }, region: { x: 0, y: 0, width: 220, height: 140 } },
  ];
  const baseMarkers = [
    { id: 'mk-0', x: 10, y: 10, width: 40, height: 40 },
    { id: 'mk-1', x: 15, y: 15, width: 40, height: 40 },
  ];

  // Case 1: x: NaN obstacle (Number(NaN) || 0 === 0 in OFF path)
  checkPlacementParity('case1-nan-obstacle', baseLabels, baseMarkers, [
    { x: Number.NaN, y: 0, width: 140, height: 80 },
  ]);

  // Case 2: x: undefined / y: undefined obstacle
  checkPlacementParity('case2-undefined-obstacle', baseLabels, baseMarkers, [
    { x: undefined, y: undefined, width: 140, height: 80 },
  ]);

  // Case 3: numeric string coordinates/dimensions obstacle ("10", "120")
  checkPlacementParity('case3-numeric-string-obstacle', baseLabels, baseMarkers, [
    { x: '10', y: '10', width: '120', height: '60' },
  ]);

  // Case 4: width: Infinity / height: Infinity obstacle
  checkPlacementParity('case4-infinity-obstacle', baseLabels, baseMarkers, [
    { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 80 },
    { x: 300, y: 0, width: 50, height: Number.POSITIVE_INFINITY },
  ]);

  // Case 5: non-finite / undefined / numeric string / Infinity marker & label rects (placed blockers)
  const mixedLabels = [
    { id: 'ml-nan', rect: { x: Number.NaN, y: 5, width: 100, height: 24 }, region: { x: 0, y: 0, width: 200, height: 120 } },
    { id: 'ml-undef', rect: { x: undefined, y: undefined, width: 100, height: 24 }, region: { x: 0, y: 0, width: 200, height: 120 } },
    { id: 'ml-str', rect: { x: '10', y: '10', width: '100', height: '24' }, region: { x: '0', y: '0', width: '200', height: '120' } },
    { id: 'ml-inf', rect: { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 24 }, region: { x: 0, y: 0, width: 200, height: 120 } },
    { id: 'ml-after', rect: { x: 20, y: 10, width: 100, height: 24 }, region: { x: 0, y: 0, width: 200, height: 120 } },
  ];
  const mixedMarkers = [
    { id: 'mm-nan', x: Number.NaN, y: 5, width: 40, height: 40 },
    { id: 'mm-undef', x: undefined, y: undefined, width: 40, height: 40 },
    { id: 'mm-str', x: '10', y: '10', width: '40', height: '40' },
    { id: 'mm-inf', x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 40 },
    { id: 'mm-after', x: 20, y: 10, width: 40, height: 40 },
  ];
  checkPlacementParity('case5-mixed-placed-rects', mixedLabels, mixedMarkers, [
    { x: 500, y: 500, width: 60, height: 60 },
  ]);

  // Case 6: empty cardId ("", "   ", undefined, null) matching empty link fields on other cards
  const emptyIdProjs = {
    pA: { id: 'pA', boardId: 'bA', title: 'Alpha' },
    pB: { id: 'pB', boardId: 'bB', title: 'Beta' },
    pC: { id: 'pC', boardId: 'bC', title: 'Gamma' },
  };
  const emptyIdCards = [
    { id: 'other-anchor', projectionId: 'pA', memoAnchorCardId: '' },
    { id: 'other-link', projectionId: 'pB', memoLinkIds: [''] },
    { id: 'other-result', projectionId: 'pC', resultChatCardId: '' },
    { id: 'other-ev-src', projectionId: 'pA', evidenceSourceViewId: '' },
    { id: 'other-ev-chat', projectionId: 'pB', evidenceChatCardId: '' },
    { id: 'other-attached', projectionId: 'pC', chatAttachedViewIds: [''] },
  ];
  const refIndex = SurfaceState.buildCardPlaceReferenceIndex({ projections: emptyIdProjs, cards: emptyIdCards });
  for (const emptyCard of [
    { id: '', projectionId: 'pOwner' },
    { id: '   ', projectionId: 'pOwner' },
    { id: undefined, projectionId: 'pOwner' },
    { id: null, projectionId: 'pOwner' },
  ]) {
    const offRef = SurfaceState.resolveCardPlaceReferences(emptyCard, { projections: emptyIdProjs, cards: emptyIdCards, perfBoardScale: false });
    const onRef = SurfaceState.resolveCardPlaceReferences(emptyCard, { projections: emptyIdProjs, cards: emptyIdCards, refIndex, perfBoardScale: true });
    assert.deepStrictEqual(onRef, offRef, `case6 empty cardId=${String(emptyCard.id)} mismatch`);
    assert.equal(onRef.references.length, 3, 'empty cardId matches all 3 projections identically to OFF');
  }
  try {
    SurfaceState.setPerfBoardScaleEnabled(true);
    SurfaceState.withCardPlaceBatch({ projections: emptyIdProjs, cards: emptyIdCards }, () => {
      const offRef = SurfaceState.resolveCardPlaceReferences({ id: '' }, { projections: emptyIdProjs, cards: emptyIdCards, perfBoardScale: false });
      const batchRef = SurfaceState.resolveCardPlaceReferences({ id: '' }, { projections: emptyIdProjs, cards: emptyIdCards });
      assert.deepStrictEqual(batchRef, offRef, 'case6 empty cardId batch mismatch');
    });
  } finally {
    SurfaceState.setPerfBoardScaleEnabled(false);
  }
});

// =========================================================================
// B. P1-3 Parity: DeskStore (10 / 50 / 120 boards, no DDL / user_version change)
// =========================================================================

test('P1-3 parity: DeskStore tree reads, visibleBoardsForAgent, saveBoard, errors, mutation safety, and unchanged SQLite schema across 10/50/120 boards', (t) => {
  for (const boardCount of [10, 50, 120]) {
    const dir = fs.mkdtempSync(path.join(TMP_ROOT, `perf-p1-desk-${boardCount}.`));
    t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
    let tick = Date.UTC(2026, 11, 1, 9, 0, 0);
    const makeClock = () => {
      let cur = tick;
      return () => { cur += 10; return cur; };
    };
    const offStore = openDeskStore({ dataDir: path.join(dir, 'off'), ownerScope: 'parity-v1', now: makeClock(), utcOffsetMinutes: 0, perfBoardScale: false });
    const onStore = openDeskStore({ dataDir: path.join(dir, 'on'), ownerScope: 'parity-v1', now: makeClock(), utcOffsetMinutes: 0, perfBoardScale: true });
    t.after(() => { offStore.close(); onStore.close(); });

    const { boardIds, agents } = buildDeskStoreTree(offStore, boardCount, { seed: 500 + boardCount });
    buildDeskStoreTree(onStore, boardCount, { seed: 500 + boardCount });

    // Full listBoards parity (cold + warm)
    assert.deepStrictEqual(onStore.listBoards(), offStore.listBoards(), `${boardCount}b listBoards cold mismatch`);
    assert.deepStrictEqual(onStore.listBoards(), offStore.listBoards(), `${boardCount}b listBoards warm mismatch`);

    // Agent visibility & tree reads parity (exact array order!)
    for (const agentId of [...agents, 'nobody']) {
      assert.deepStrictEqual(
        onStore.visibleBoardsForAgent(agentId),
        offStore.visibleBoardsForAgent(agentId),
        `${boardCount}b visibleBoardsForAgent(${agentId}) mismatch`,
      );
      assert.deepStrictEqual(
        onStore.boardsForAgent(agentId),
        offStore.boardsForAgent(agentId),
        `${boardCount}b boardsForAgent(${agentId}) mismatch`,
      );
    }

    const checkIds = boardIds.filter((_, idx) => idx % Math.max(1, Math.floor(boardCount / 15)) === 0);
    for (const id of checkIds) {
      assert.deepStrictEqual(onStore.boardParent(id), offStore.boardParent(id));
      assert.deepStrictEqual(onStore.boardChildren(id), offStore.boardChildren(id));
      assert.deepStrictEqual(onStore.boardPath(id), offStore.boardPath(id));
      assert.deepStrictEqual(onStore.boardAgents(id), offStore.boardAgents(id));
    }

    // Mutation safety: mutating returned agents array must not corrupt cache
    const listed = onStore.listBoards();
    const withAgent = listed.boards.find(b => b.agents.length > 0);
    if (withAgent) {
      withAgent.agents.push({ profileId: 'polluted', scope: 'tree' });
      withAgent.agents[0].scope = 'mutated';
      assert.deepStrictEqual(onStore.listBoards(), offStore.listBoards(), 'agents cache must be mutation-safe');
    }

    // Revision update invalidates cached metadata for that board
    const targetId = boardIds[boardCount - 1];
    const updatedBody = {
      version: 1,
      savedAt: tick + 999999,
      agenda: { id: targetId, title: 'Updated Leaf', parentBoardId: boardIds[0], agents: [{ profileId: 'agent-alpha', scope: 'tree' }] },
      cards: [],
      shapes: [],
    };
    offStore.saveBoard(targetId, { body: updatedBody, expectedRevision: 1 });
    onStore.saveBoard(targetId, { body: updatedBody, expectedRevision: 1 });
    assert.deepStrictEqual(onStore.listBoards(), offStore.listBoards(), 'revision update parity');
    assert.deepStrictEqual(onStore.visibleBoardsForAgent('agent-alpha'), offStore.visibleBoardsForAgent('agent-alpha'));

    // Error parity: cycle, missing parent, depth limit
    const checkErr = (fnOff, fnOn, expectedCode) => {
      let eOff = null;
      let eOn = null;
      try { fnOff(); } catch (e) { eOff = e; }
      try { fnOn(); } catch (e) { eOn = e; }
      assert.equal(eOff?.code, expectedCode);
      assert.equal(eOn?.code, expectedCode);
    };
    checkErr(
      () => offStore.saveBoard(boardIds[0], { body: { version: 1, agenda: { id: boardIds[0], title: 'Self', parentBoardId: boardIds[0] }, cards: [], shapes: [] }, expectedRevision: 1 }),
      () => onStore.saveBoard(boardIds[0], { body: { version: 1, agenda: { id: boardIds[0], title: 'Self', parentBoardId: boardIds[0] }, cards: [], shapes: [] }, expectedRevision: 1 }),
      'BOARD_PARENT_CYCLE',
    );
    checkErr(
      () => offStore.saveBoard(boardIds[0], { body: { version: 1, agenda: { id: boardIds[0], title: 'Miss', parentBoardId: 'nonexistent-parent' }, cards: [], shapes: [] }, expectedRevision: 1 }),
      () => onStore.saveBoard(boardIds[0], { body: { version: 1, agenda: { id: boardIds[0], title: 'Miss', parentBoardId: 'nonexistent-parent' }, cards: [], shapes: [] }, expectedRevision: 1 }),
      'BOARD_PARENT_MISSING',
    );

    // SQLite DDL and user_version MUST be 100% identical between OFF and ON
    const offDbFile = fs.readdirSync(path.join(dir, 'off')).find(f => f.endsWith('.sqlite'));
    const onDbFile = fs.readdirSync(path.join(dir, 'on')).find(f => f.endsWith('.sqlite'));
    const dbOff = new DatabaseSync(path.join(dir, 'off', offDbFile), { readOnly: true });
    const dbOn = new DatabaseSync(path.join(dir, 'on', onDbFile), { readOnly: true });
    try {
      assert.equal(dbOn.prepare('PRAGMA user_version').get().user_version, 4);
      assert.equal(dbOff.prepare('PRAGMA user_version').get().user_version, 4);
      const schemaOf = db => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
      assert.deepStrictEqual(schemaOf(dbOn), schemaOf(dbOff), 'SQLite DDL must be 100% unchanged');
    } finally {
      dbOff.close();
      dbOn.close();
    }
  }

  // Env flag EGDESK_PERF_BOARD_SCALE=on parity + importPortable batch check
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'perf-p1-desk-env.'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const savedEnv = process.env.EGDESK_PERF_BOARD_SCALE;
  try {
    process.env.EGDESK_PERF_BOARD_SCALE = 'on';
    const envStore = openDeskStore({ dataDir: path.join(dir, 'env'), ownerScope: 'env-v1', utcOffsetMinutes: 0 });
    const offStore = openDeskStore({ dataDir: path.join(dir, 'off'), ownerScope: 'env-v1', utcOffsetMinutes: 0, perfBoardScale: false });
    t.after(() => { envStore.close(); offStore.close(); });
    const batch = Array.from({ length: 15 }, (_, i) => ({
      boardId: `imp-${i}`,
      title: `Imported ${i}`,
      body: {
        version: 1,
        agenda: {
          id: `imp-${i}`,
          title: `Imported ${i}`,
          ...(i > 0 && i < 6 ? { parentBoardId: `imp-${i - 1}` } : {}),
          ...(i % 2 === 0 ? { agents: [{ profileId: 'p-env', scope: 'down' }] } : {}),
        },
        cards: [],
        shapes: [],
      },
    }));
    offStore.importPortable({ boards: batch });
    envStore.importPortable({ boards: batch });
    assert.deepStrictEqual(envStore.visibleBoardsForAgent('p-env'), offStore.visibleBoardsForAgent('p-env'));
  } finally {
    if (savedEnv === undefined) delete process.env.EGDESK_PERF_BOARD_SCALE;
    else process.env.EGDESK_PERF_BOARD_SCALE = savedEnv;
  }
});

// =========================================================================
// C. P1-1 Parity: Rail Search (10 / 50 / 120 boards, scope pre-filter, cache, dedup render)
// =========================================================================

test('P1-1 parity: Rail Search scope pre-filter, history normalization cache, invalidation, and setRailSearchQuery dedup render match 100%', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const canvasCards = [
    { id: 'cc-1', title: '프로젝트 대시보드', subtitle: 'Browser 카드', dataset: { projectionId: 'proj-0', sourceKey: 's1' }, _sourceRef: { kind: 'browser', uri: 'https://example.invalid/dash' } },
    { id: 'cc-2', title: '회의 메모', subtitle: 'Memo 카드', dataset: { projectionId: 'proj-3', sourceKey: 's2' }, _sourceRef: { kind: 'memo' } },
  ];
  const threads = [
    { id: 't-codex', type: 'dm', title: 'Codex', pinned: true },
    { id: 't-proj', type: 'group', title: '프로젝트 검토' },
  ];
  const fileResults = [
    { name: 'project-plan.md', path: '/work/project-plan.md', root: 'Workspace', type: 'file' },
  ];

  for (const boardCount of [10, 50, 120]) {
    const { store, projections } = buildRailSearchStore(boardCount, { seed: 700 + boardCount });
    const hOff = createRailSearchHarness(surfaceSrc, { storeObj: store, projections, canvasCards, threads, fileResults });
    const hOn = createRailSearchHarness(surfaceSrc, { storeObj: store, projections, canvasCards, threads, fileResults });
    hOn.api.bridgePerfBoardScaleField({ capabilities: { perfBoardScale: true } });

    const scopes = ['all', 'canvas', 'boards', 'unknown'];
    const queries = ['', '프', '프로', '프로젝트', '회의', 'example.invalid/b/0', 'common', 'card-1-0', 'zz-no-match'];

    for (const scope of scopes) {
      hOff.state.railSearch.scope = scope;
      hOn.state.railSearch.scope = scope;
      for (const q of queries) {
        hOff.state.railSearch.fileQuery = q;
        hOn.state.railSearch.fileQuery = q;
        const offRows = hOff.snapRows(hOff.api.buildRailSearchResults(q));
        const onRows = hOn.snapRows(hOn.api.buildRailSearchResults(q));
        assert.deepStrictEqual(onRows, offRows, `${boardCount}b scope=${scope} q="${q}" results mismatch`);
        assert.equal(hOn.state.railSearch.moreCount, hOff.state.railSearch.moreCount, `${boardCount}b scope=${scope} q="${q}" moreCount mismatch`);
      }
    }

    // Verify scope pre-filtering skips out-of-scope builders completely
    hOn.resetCounters();
    hOn.state.railSearch.scope = 'canvas';
    hOn.api.buildRailSearchResults('프로젝트');
    assert.equal(hOn.builderCalls.card, 1);
    assert.equal(hOn.builderCalls.agenda, 0, 'canvas scope must skip agenda builder');
    assert.equal(hOn.builderCalls.history, 0, 'canvas scope must skip history builder');
    assert.equal(hOn.builderCalls.file, 0, 'canvas scope must skip file builder');
    assert.equal(hOn.builderCalls.thread, 0, 'canvas scope must skip thread builder');
    assert.equal(hOn.builderCalls.web, 0, 'canvas scope must skip web builder');
    assert.equal(hOn.builderCalls.ask, 1);

    hOn.resetCounters();
    hOn.state.railSearch.scope = 'boards';
    hOn.api.buildRailSearchResults('프로젝트');
    assert.equal(hOn.builderCalls.agenda, 1);
    assert.equal(hOn.builderCalls.history, 1);
    assert.equal(hOn.builderCalls.card, 0, 'boards scope must skip card DOM builder');
    assert.equal(hOn.builderCalls.file, 0, 'boards scope must skip file builder');
    assert.equal(hOn.builderCalls.thread, 0, 'boards scope must skip thread builder');
    assert.equal(hOn.builderCalls.web, 0, 'boards scope must skip web builder');

    // Verify warm history cache performs 0 JSON.parse and 0 normalizeBrowserUri calls
    hOn.state.railSearch.scope = 'all';
    hOn.api.buildRailSearchResults('프로젝트'); // warm cache
    hOn.resetCounters();
    hOff.resetCounters();
    hOff.state.railSearch.scope = 'all';
    for (const q of ['프로젝트', '회의', 'example.invalid', 'common']) {
      assert.deepStrictEqual(
        hOn.snapRows(hOn.api.buildRailSearchResults(q)),
        hOff.snapRows(hOff.api.buildRailSearchResults(q)),
      );
    }
    assert.equal(hOn.getParseCount(), 0, 'warm Rail Search performs 0 JSON.parse');
    assert.equal(hOn.getNormUrlCalls(), 4, 'warm Rail Search calls normalizeBrowserUri only once per query for web result (0 for history)');
    hOn.resetCounters();
    for (const q of ['프로젝트', '회의', 'example.invalid', 'common']) {
      assert.deepStrictEqual(
        hOn.snapRows(hOn.api.buildRailSearchHistoryResults(q)),
        hOff.snapRows(hOff.api.buildRailSearchHistoryResults(q)),
      );
    }
    assert.equal(hOn.getNormUrlCalls(), 0, 'warm Rail Search history performs 0 normalizeBrowserUri');
    assert.ok(hOff.getParseCount() >= 8, 'OFF Rail Search parses repeatedly');
    assert.ok(hOff.getNormUrlCalls() > 4, 'OFF Rail Search calls normalizeBrowserUri repeatedly');

    // Verify setRailSearchQuery eliminates duplicate synchronous render (2 -> 1) with identical final state & results
    hOff.resetCounters();
    hOn.resetCounters();
    hOff.api.setRailSearchQuery('프로젝트');
    hOn.api.setRailSearchQuery('프로젝트');
    assert.equal(hOff.getRenderCount(), 2, 'OFF setRailSearchQuery renders twice synchronously');
    assert.equal(hOn.getRenderCount(), 1, 'ON setRailSearchQuery renders once synchronously');
    assert.deepStrictEqual(hOn.getLastRendered(), hOff.getLastRendered(), 'final rendered rows match 100%');
    assert.equal(hOn.state.railSearch.open, hOff.state.railSearch.open);
    assert.equal(hOn.state.railSearch.query, hOff.state.railSearch.query);
    assert.equal(hOn.state.railSearch.fileQuery, hOff.state.railSearch.fileQuery);
    assert.equal(hOn.state.railSearch.fileLoading, hOff.state.railSearch.fileLoading);

    // Also test short query (<2 chars) branch of setRailSearchQuery
    hOff.resetCounters();
    hOn.resetCounters();
    hOff.api.setRailSearchQuery('프');
    hOn.api.setRailSearchQuery('프');
    assert.equal(hOff.getRenderCount(), 2);
    assert.equal(hOn.getRenderCount(), 1);
    assert.deepStrictEqual(hOn.getLastRendered(), hOff.getLastRendered());

    // Cache invalidation: writeAgendaPref + external pref edit + flag toggle OFF
    const mutated = JSON.parse(hOn.getPrefRaw());
    mutated.agendas['board-000'].cards[0].runtimeState.uri = 'https://updated-host.invalid/fresh-page';
    const nextRaw = JSON.stringify(mutated);
    hOff.api.writeAgendaPref(nextRaw, false);
    hOn.api.writeAgendaPref(nextRaw, false);
    assert.deepStrictEqual(
      hOn.snapRows(hOn.api.buildRailSearchHistoryResults('updated-host')),
      hOff.snapRows(hOff.api.buildRailSearchHistoryResults('updated-host')),
    );
    assert.equal(hOn.api.buildRailSearchHistoryResults('updated-host').length, 1);

    const ext = JSON.parse(nextRaw);
    ext.agendas['board-001'].cards[0].runtimeState.uri = 'https://external-host.invalid/new-page';
    const extRaw = JSON.stringify(ext);
    hOff.setPrefDirect(extRaw);
    hOn.setPrefDirect(extRaw);
    assert.deepStrictEqual(
      hOn.snapRows(hOn.api.buildRailSearchHistoryResults('external-host')),
      hOff.snapRows(hOff.api.buildRailSearchHistoryResults('external-host')),
    );
    assert.equal(hOn.api.buildRailSearchHistoryResults('external-host').length, 1);

    // Toggle OFF restores exact OFF behavior
    hOn.api.bridgePerfBoardScaleField({ capabilities: {} });
    assert.equal(hOn.api.perfBoardScaleOn(), false);
    hOn.resetCounters();
    hOn.api.setRailSearchQuery('프로젝트');
    assert.equal(hOn.getRenderCount(), 2);
  }
});

// =========================================================================
// D. Static invariants (no new flags, V9 scope, no direct look class, no new copy)
// =========================================================================

test('static invariants: existing flag only, V9 hook scope clean, pinned first lines, no direct look class', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_BOARD_SCALE'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_PERF_BOARD_SCALE').length, 1);

  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const p1Block = extractBetween(
    surfaceJs,
    '  // EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-BEGIN',
    '  // EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-END',
  );
  assert.doesNotMatch(p1Block, /egd-design-virtual/, 'must not inspect design-virtual CSS class directly');
  assert.match(surfaceJs, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  const { problems } = scopeProblems(surfaceJs);
  assert.deepStrictEqual(problems, []);

  // Ensure EGDeskSurfaceState P1 block contains zero Korean characters (no new copy)
  const stateSrc = readApp('overlay/resources/EGDeskSurfaceState.sys.mjs');
  const stateP1Block = extractBetween(
    stateSrc,
    '// EGDESK_PERF_BOARD_SCALE-P1-BEGIN',
    '// EGDESK_PERF_BOARD_SCALE-P1-END',
  );
  assert.doesNotMatch(stateP1Block, /[가-힣]/, 'EGDeskSurfaceState P1 block must not add new copy');
});

// =========================================================================
// E. Off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================

test('off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', (t) => {
  if (!/^[0-9a-f]{7,40}$/.test(CANDIDATE_COMMIT)) {
    t.skip('CANDIDATE_COMMIT not pinned yet');
    return;
  }
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (diffFiles.guarded) { t.skip(diffFiles.reason); return; }
  assert.ok(diffFiles.ok, diffFiles.reason);

  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepStrictEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. EGDeskSurfaceState.sys.mjs
  const baseState = gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  const candState = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  assert.ok(baseState.ok && candState.ok);
  const stripState = src => src
    .replace(/\n\n\/\/ EGDESK_PERF_BOARD_SCALE-P1-BEGIN[\s\S]*?\/\/ EGDESK_PERF_BOARD_SCALE-P1-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE-P1\b[^\n]*/g, '');
  assert.equal(stripState(candState.out), baseState.out, 'EGDeskSurfaceState.sys.mjs outside P1 flag block is byte-identical to BASE_COMMIT');

  // 2. helper/egdesk-desk-store.mjs
  const baseDesk = gitShow(BASE_COMMIT, 'helper/egdesk-desk-store.mjs');
  const candDesk = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-desk-store.mjs');
  assert.ok(baseDesk.ok && candDesk.ok);
  const stripDesk = src => src
    .replace(/\n  \/\/ EGDESK_PERF_BOARD_SCALE-P1-BEGIN[\s\S]*?\/\/ EGDESK_PERF_BOARD_SCALE-P1-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE-P1\b[^\n]*/g, '');
  assert.equal(stripDesk(candDesk.out), baseDesk.out, 'egdesk-desk-store.mjs outside P1 flag block is byte-identical to BASE_COMMIT');

  // 3. overlay/JS/eg-desk-surface.uc.js (outside P1 V9 section + guarded lines + exact first body line preservation)
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);

  const firstLines = src => {
    const out = new Map();
    const lines = src.split('\n');
    for (let i = 0; i < lines.length - 1; i += 1) {
      const m = /^  (?:async )?function ([A-Za-z0-9_$]+)\(/.exec(lines[i]);
      if (m) out.set(m[1], lines[i + 1]);
    }
    return out;
  };
  const baseFirst = firstLines(baseJs.out);
  const candFirst = firstLines(candJs.out);
  for (const [name, line] of baseFirst) {
    assert.equal(candFirst.get(name), line, `${name} preserves exact first body line`);
  }

  const stripSurface = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-PERFBOARDSCALEP1-JS-END/, '')
    .replace(/\n  function railSearchHistoryRow\([\s\S]*?\n  \}\n\n/, '\n')
    .replace(
      '        results.push(railSearchHistoryRow(agendaId, card.id, uri, railSearchUrlTitle(uri), agendaTitle));',
      [
        '        results.push({',
        '          key: `history:${agendaId}:${card.id}:${uri}`,',
        '          type: \'history\',',
        '          section: SurfaceState.railSearchSectionLabel(\'history\'),',
        '          title: railSearchUrlTitle(uri),',
        '          subtitle: `${agendaTitle} · 저장된 Browser`,',
        '          active: false,',
        '          execute: () => spawnBrowserCard(uri, { openMode: \'focus-existing\', applySiteDefault: true }),',
        '        });',
      ].join('\n'),
    )
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE-P1\b[^\n]*/g, '');
  assert.equal(stripSurface(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside P1 flag section/hooks is byte-identical to BASE_COMMIT');
});

// =========================================================================
// F. 120-board before/after benchmark measurement (P1-2, P1-3, P1-1)
// =========================================================================

test('120-board before/after benchmark for P1-2, P1-3, and P1-1', (t) => {
  const boardCount = 120;
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

  // P1-2 benchmark
  const { projections, regions, cards, labels, obstacles, proximityItems } = buildSurfaceDataset(boardCount, { seed: 9120 });

  // P1-2a: resolveCardPlaceReferences (200-card pass to keep test runtime fast while showing clear O(N^2) vs O(N))
  const refSample = cards.slice(0, 200);
  const tRefOff0 = performance.now();
  const refOffOut = refSample.map(c => SurfaceState.resolveCardPlaceReferences(c, { projections, cards, perfBoardScale: false }));
  const refOffMs = performance.now() - tRefOff0;

  const tRefOn0 = performance.now();
  const refIdx = SurfaceState.buildCardPlaceReferenceIndex({ projections, cards, regions });
  const refOnOut = refSample.map(c => SurfaceState.resolveCardPlaceReferences(c, { projections, cards, refIndex: refIdx, perfBoardScale: true }));
  const refOnMs = performance.now() - tRefOn0;
  assert.deepStrictEqual(refOnOut, refOffOut);
  assert.ok(refOnMs < refOffMs, `resolveCardPlaceReferences faster (${refOnMs.toFixed(2)}ms < ${refOffMs.toFixed(2)}ms)`);

  // P1-2b: evaluateCardPlacePlacement (all ~1,200 cards x 120 regions)
  const tPlaceOff0 = performance.now();
  const placeOffOut = cards.map(c => SurfaceState.evaluateCardPlacePlacement(c, regions, projections, { perfBoardScale: false }));
  const placeOffMs = performance.now() - tPlaceOff0;

  const tPlaceOn0 = performance.now();
  const placeOnOut = cards.map(c => SurfaceState.evaluateCardPlacePlacement(c, regions, refIdx.projById, { regionIndex: refIdx.regionIndex, perfBoardScale: true }));
  const placeOnMs = performance.now() - tPlaceOn0;
  assert.deepStrictEqual(placeOnOut, placeOffOut);
  assert.ok(placeOnMs < placeOffMs, `evaluateCardPlacePlacement faster (${placeOnMs.toFixed(2)}ms < ${placeOffMs.toFixed(2)}ms)`);

  // P1-2c: resolveFocusQuietBoardLabelPlacements (120 labels x ~1,200 obstacles)
  const tLblOff0 = performance.now();
  const lblOffOut = SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: false });
  const lblOffMs = performance.now() - tLblOff0;

  const tLblOn0 = performance.now();
  const lblOnOut = SurfaceState.resolveFocusQuietBoardLabelPlacements(labels, obstacles, { perfBoardScale: true });
  const lblOnMs = performance.now() - tLblOn0;
  assert.deepStrictEqual(lblOnOut, lblOffOut);
  assert.ok(lblOnMs < lblOffMs, `resolveFocusQuietBoardLabelPlacements faster (${lblOnMs.toFixed(2)}ms < ${lblOffMs.toFixed(2)}ms)`);

  // P1-2d: surfaceProximityClusters (~1,200 items)
  const tClusOff0 = performance.now();
  const clusOffOut = SurfaceState.surfaceProximityClusters(proximityItems, 42, { perfBoardScale: false });
  const clusOffMs = performance.now() - tClusOff0;

  const tClusOn0 = performance.now();
  const clusOnOut = SurfaceState.surfaceProximityClusters(proximityItems, 42, { perfBoardScale: true });
  const clusOnMs = performance.now() - tClusOn0;
  assert.deepStrictEqual(clusOnOut, clusOffOut);
  assert.ok(clusOnMs < clusOffMs, `surfaceProximityClusters faster (${clusOnMs.toFixed(2)}ms < ${clusOffMs.toFixed(2)}ms)`);

  // P1-3 benchmark (120-board tree listBoards + visibleBoardsForAgent, no F_FULLFSYNC jitter)
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'perf-p1-bench-desk.'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const makeBenchClock = () => {
    let cur = Date.UTC(2026, 11, 1, 9, 0, 0);
    return () => { cur += 10; return cur; };
  };
  const offStore = openDeskStore({ dataDir: path.join(dir, 'off'), ownerScope: 'bench-v1', now: makeBenchClock(), utcOffsetMinutes: 0, perfBoardScale: false });
  const onStore = openDeskStore({ dataDir: path.join(dir, 'on'), ownerScope: 'bench-v1', now: makeBenchClock(), utcOffsetMinutes: 0, perfBoardScale: true });
  t.after(() => { offStore.close(); onStore.close(); });

  const { agents: benchAgents } = buildDeskStoreTree(offStore, boardCount, { seed: 9120, cardsPerBoard: 10 });
  buildDeskStoreTree(onStore, boardCount, { seed: 9120, cardsPerBoard: 10 });

  // Warm 1 pass on ON cache, then measure repeated tree reads + visibleBoardsForAgent across all 4 agents
  const tListOff0 = performance.now();
  for (let r = 0; r < 10; r += 1) offStore.listBoards();
  const listOffMs = (performance.now() - tListOff0) / 10;

  onStore.listBoards(); // warm immutable head_revision cache
  const tListOn0 = performance.now();
  for (let r = 0; r < 10; r += 1) onStore.listBoards();
  const listOnMs = (performance.now() - tListOn0) / 10;

  const tVisOff0 = performance.now();
  for (let r = 0; r < 10; r += 1) {
    for (const a of benchAgents) offStore.visibleBoardsForAgent(a);
  }
  const visOffMs = (performance.now() - tVisOff0) / 10;

  const tVisOn0 = performance.now();
  for (let r = 0; r < 10; r += 1) {
    for (const a of benchAgents) onStore.visibleBoardsForAgent(a);
  }
  const visOnMs = (performance.now() - tVisOn0) / 10;

  for (const a of benchAgents) {
    assert.deepStrictEqual(onStore.visibleBoardsForAgent(a), offStore.visibleBoardsForAgent(a));
  }
  assert.deepStrictEqual(onStore.listBoards(), offStore.listBoards());
  assert.ok(listOnMs < listOffMs, `DeskStore listBoards faster (${listOnMs.toFixed(2)}ms < ${listOffMs.toFixed(2)}ms)`);
  assert.ok(visOnMs < visOffMs, `DeskStore visibleBoardsForAgent faster (${visOnMs.toFixed(2)}ms < ${visOffMs.toFixed(2)}ms)`);

  // P1-1 benchmark (120-board Rail Search keystrokes)
  const { store, projections: rsProj } = buildRailSearchStore(boardCount, { seed: 9120 });
  const hOff = createRailSearchHarness(surfaceSrc, { storeObj: store, projections: rsProj });
  const hOn = createRailSearchHarness(surfaceSrc, { storeObj: store, projections: rsProj });
  hOn.api.bridgePerfBoardScaleField({ capabilities: { perfBoardScale: true } });
  // Warm initial open
  hOff.api.setRailSearchQuery('초기');
  hOn.api.setRailSearchQuery('초기');

  const keystrokes = ['프', '프로', '프로젝', '프로젝트', '회', '회의', '작', '작업', 'example', 'common'];
  const tRsOff0 = performance.now();
  for (const q of keystrokes) hOff.api.setRailSearchQuery(q);
  const rsOffMs = (performance.now() - tRsOff0) / keystrokes.length;

  const tRsOn0 = performance.now();
  for (const q of keystrokes) hOn.api.setRailSearchQuery(q);
  const rsOnMs = (performance.now() - tRsOn0) / keystrokes.length;
  assert.deepStrictEqual(hOn.getLastRendered(), hOff.getLastRendered());
  assert.ok(rsOnMs < rsOffMs, `Rail Search keystroke faster (${rsOnMs.toFixed(2)}ms < ${rsOffMs.toFixed(2)}ms)`);

  t.diagnostic(
    `[bench 120 boards (${cards.length} cards)] ` +
    `P1-2 refs(200): ${refOffMs.toFixed(2)}ms -> ${refOnMs.toFixed(2)}ms (${(refOffMs / Math.max(refOnMs, 0.01)).toFixed(1)}x) | ` +
    `placement(${cards.length}): ${placeOffMs.toFixed(2)}ms -> ${placeOnMs.toFixed(2)}ms (${(placeOffMs / Math.max(placeOnMs, 0.01)).toFixed(1)}x) | ` +
    `focusLabels(120): ${lblOffMs.toFixed(2)}ms -> ${lblOnMs.toFixed(2)}ms (${(lblOffMs / Math.max(lblOnMs, 0.01)).toFixed(1)}x) | ` +
    `clusters(${proximityItems.length}): ${clusOffMs.toFixed(2)}ms -> ${clusOnMs.toFixed(2)}ms (${(clusOffMs / Math.max(clusOnMs, 0.01)).toFixed(1)}x) | ` +
    `P1-3 listBoards(120): ${listOffMs.toFixed(2)}ms -> ${listOnMs.toFixed(2)}ms (${(listOffMs / Math.max(listOnMs, 0.01)).toFixed(1)}x) | ` +
    `visibleBoardsForAgent(4x120): ${visOffMs.toFixed(2)}ms -> ${visOnMs.toFixed(2)}ms (${(visOffMs / Math.max(visOnMs, 0.01)).toFixed(1)}x) | ` +
    `P1-1 railSearch keystroke avg: ${rsOffMs.toFixed(2)}ms -> ${rsOnMs.toFixed(2)}ms (${(rsOffMs / Math.max(rsOnMs, 0.01)).toFixed(1)}x)`,
  );
});
