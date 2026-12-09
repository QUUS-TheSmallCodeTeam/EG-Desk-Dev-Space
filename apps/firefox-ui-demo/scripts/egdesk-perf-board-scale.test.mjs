// w-E7b (flag EGDESK_PERF_BOARD_SCALE, capability perfBoardScale, default off):
// Tests parity, cache invalidation, static invariants, off-path byte identity (git show BASE_COMMIT vs CANDIDATE_COMMIT),
// and 120/250 board scale benchmarks for:
//   (a) syncPlaceGraph indexed/batched O(B) update
//   (b) nearestFreeCanvasSpot 2D spatial grid hash placement
//   (c) Board switcher invalidation-key JSON.parse cache + single-pass counts + O(B+P) parent index
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import { syncPlaceGraph, recordPlaceTopicsGraph } from '../helper/egdesk-place-topics-graph.mjs';
import { placeTopicPicks } from '../helper/egdesk-place-topics.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

export const BASE_COMMIT = '15a033e0';
export const CANDIDATE_COMMIT = '1709cd31';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');
const RAW_GRAPH = JSON.parse(readApp('overlay/resources/ontology/graph.json'));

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

function stripLogMeta(graph) {
  const clone = JSON.parse(JSON.stringify(graph));
  if (Array.isArray(clone.membrainLog)) {
    clone.membrainLog = clone.membrainLog.map(entry => {
      const next = { ...entry };
      delete next.changeId;
      delete next.at;
      delete next.revertedAt;
      return next;
    });
  }
  return clone;
}

function makeSyntheticBoardStore(boardCount, { seed = 77 } = {}) {
  const rng = makePrng(seed);
  const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const agendas = {};
  const meta = {};
  const projections = {};
  for (let i = 0; i < boardCount; i++) {
    const id = `board-${String(i).padStart(3, '0')}`;
    const title = i % 5 === 0 ? `프로젝트 설계 ${i}` : i % 3 === 0 ? `회의 기록 ${i}` : `작업 공간 ${i}`;
    const cardCount = 5 + Math.floor(rng() * 11);
    const cards = [];
    for (let c = 0; c < cardCount; c++) {
      cards.push({
        id: `card-${i}-${c}`,
        kind: c % 2 === 0 ? 'browser' : 'memo',
        title: `Card ${i}-${c}`,
        url: `https://example.invalid/b/${i}/c/${c}`,
        x: (c % 5) * 340,
        y: Math.floor(c / 5) * 260,
        width: 300,
        height: 220,
      });
    }
    const parentBoardId = i > 0 && rng() < 0.3 ? `board-${String(Math.floor(rng() * Math.min(i, 10))).padStart(3, '0')}` : null;
    const savedAt = T0 + i * 60_000;
    const isTrashed = i >= 10 && rng() < 0.04;
    const isArchived = !isTrashed && i >= 10 && rng() < 0.08;
    const isClosed = !isTrashed && i > 0 && rng() < 0.35;
    agendas[id] = {
      version: 1,
      savedAt,
      agenda: { id, title, ...(parentBoardId ? { parentBoardId } : {}) },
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
    if (!isTrashed && !isClosed && i < Math.min(boardCount, 60)) {
      projections[`proj-${i}`] = {
        id: `proj-${i}`,
        boardId: id,
        title,
        source: { agenda: { id, title, ...(parentBoardId ? { parentBoardId } : {}) } },
      };
    }
  }
  return {
    store: { version: 2, updatedAt: T0 + boardCount * 60_000, activeAgendaId: 'board-000', agendas, meta },
    projections,
  };
}

function makeFakeNode(tag, props = {}, children = []) {
  const node = {
    tag,
    className: '',
    id: '',
    value: '',
    dataset: {},
    attrs: {},
    listeners: {},
    children: [],
    replaceChildren(...items) { this.children = items.filter(x => x != null); },
    appendChild(item) { if (item != null) this.children.push(item); return item; },
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        const walk = list => {
          for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            if (String(item.className || '').split(/\s+/).includes(cls)) return item;
            const hit = walk(item.children || []);
            if (hit) return hit;
          }
          return null;
        };
        return walk(this.children);
      }
      return null;
    },
    focus() {},
    setSelectionRange() {},
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'id') node.id = v;
    else if (k === 'value') node.value = v;
    else if (k === 'data') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.listeners[k.slice(2).toLowerCase()] = v;
    else node.attrs[k] = v;
  }
  for (const c of children) if (c != null) node.children.push(c);
  return node;
}

function createSwitcherHarness(surfaceSrc, { storeObj, projections = {}, boardDrawUi = false } = {}) {
  let prefValue = JSON.stringify(storeObj);
  let parseCount = 0;
  let prefReads = 0;
  const realParse = JSON.parse;
  const trackedJson = {
    parse(text, reviver) {
      parseCount += 1;
      return realParse(text, reviver);
    },
    stringify: JSON.stringify,
  };
  const prefs = {
    getStringPref(_key, fallback = '') { prefReads += 1; return prefValue ?? fallback; },
    prefHasUserValue() { return prefValue != null; },
    setStringPref(_key, val) { prefValue = val; },
    clearUserPref() { prefValue = null; },
    savePrefFile() {},
  };
  const state = {
    agenda: { activeAgendaId: storeObj.activeAgendaId || 'board-000', dirty: false, switcherFilter: 'all', switcherQuery: '' },
    boards: { projections },
    codex: { boardDrawUi },
  };
  const el = (tag, props = {}, ...children) => makeFakeNode(tag, props, children);
  const deskIcon = name => makeFakeNode('i', { class: 'egd-ui-icon', data: { icon: name } });
  const document = {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const v9Block = extractBetween(
    surfaceSrc,
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-BEGIN',
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-END',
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
    'agendaFilterCounts',
    'agendaSwitcherEmptyState',
    'renderAgendaSwitcherPanel',
  ].map(name => extractFn(surfaceSrc, name)).join('\n');

  const compiled = new Function(
    'JSON', 'servicesRef', 'AGENDA_STORAGE_PREF', 'TAG', 'state', 'document', 'el', 'deskIcon',
    'SurfaceState', 'BoardLifecycle', 'LeftRail',
    'currentViewportAgendaLabel', 'agendaCardCountForSnapshot', 'portableImportReady',
    'createNewAgenda', 'closeAgendaSwitcher', 'openPortableImport', 'switchAgenda',
    'handleAgendaRowKey', 'buildAgendaRenameField', 'beginAgendaRename', 'duplicateAgenda',
    'setAgendaArchived', 'deleteAgenda', 'restoreAgendaFromTrash', 'purgeAgendaFromTrash',
    'focusBoardTrashToggle', 'saveBoardWithNotice', 'arrange', 'jointUI', 'console',
    `let boardTrashOpen = false;
     let boardRenamingId = null;
     ${v9Block}
     ${fns}
     return {
       readAgendaStore,
       writeAgendaPref,
       coerceAgendaStore,
       agendaListEntries,
       agendaFilterCounts,
       renderAgendaSwitcherPanel,
       bridgePerfBoardScaleField,
       perfBoardScaleOn,
       perfBoardScaleInvalidateAgendaCache,
     };`,
  )(
    trackedJson, () => ({ prefs }), 'egdesk.agenda.store', 'test', state, document, el, deskIcon,
    SurfaceState, BoardLifecycle, LeftRail,
    () => '현재 보드', snap => (Array.isArray(snap?.cards) ? snap.cards.length : 0), () => false,
    () => {}, () => {}, () => {}, () => {},
    () => {}, () => makeFakeNode('input'), () => {}, () => {},
    () => {}, () => {}, () => {}, () => {},
    () => {}, () => {}, () => ({ open() {} }), null, { warn() {} },
  );

  return {
    api: compiled,
    state,
    prefs,
    getParseCount: () => parseCount,
    getPrefReads: () => prefReads,
    resetCounters: () => { parseCount = 0; prefReads = 0; },
    setPrefDirect: val => { prefValue = val; },
    getPrefRaw: () => prefValue,
    makePanel: () => makeFakeNode('div', { id: 'egd-agenda-switcher' }),
  };
}

function buildPlaceGraphFixture(t, boardCount, { seed = 99 } = {}) {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'perf-board-scale-pg.'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const ontoOff = openOntologyStore({ dbPath: path.join(dir, 'onto-off.sqlite') });
  const ontoOn = openOntologyStore({ dbPath: path.join(dir, 'onto-on.sqlite') });
  ontoOff.importGraph(RAW_GRAPH);
  ontoOn.importGraph(RAW_GRAPH);
  const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const desk = openDeskStore({ dataDir: path.join(dir, 'desk'), ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 });
  t.after(() => { ontoOff.close(); ontoOn.close(); desk.close(); });

  const conceptIds = RAW_GRAPH.nodes.filter(n => n.type !== 'place' && !n.snapshotId).slice(0, 12).map(n => n.id);
  const snapshotIds = RAW_GRAPH.snapshots.slice(0, 6).map(s => s.snapshotId);
  const rng = makePrng(seed);
  const boardIds = [];

  for (let i = 0; i < boardCount; i++) {
    const id = `b-${String(i).padStart(3, '0')}`;
    boardIds.push(id);
    const title = `Board ${i}`;
    desk.saveBoard(id, {
      body: { version: 1, savedAt: T0 + i, agenda: { id, title, memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] },
      expectedRevision: null,
    });
    const sel = [];
    for (let k = 0; k < 4; k++) {
      const cid = conceptIds[(i + k * 3) % conceptIds.length];
      sel.push({ id: `ontology:${cid}`, title: cid, timeSlice: 'present' });
    }
    if (snapshotIds.length) {
      const sid = snapshotIds[i % snapshotIds.length];
      sel.push({ id: `ontology-snapshot:${sid}`, title: sid, timeSlice: 'present' });
    }
    if (rng() < 0.25) {
      sel.push({ id: 'ontology:unknown-concept-skip', title: 'Unknown', timeSlice: 'present' });
    }
    const picks = placeTopicPicks(sel);
    desk.recordPlaceTopics(id, picks, { turnId: `t-${i}-1`, at: T0 + i * 100 });
    if (i % 4 === 0) {
      desk.recordPlaceTopics(id, picks.slice(0, 2), { turnId: `t-${i}-2`, at: T0 + i * 100 + 50 });
    }
  }
  return { ontoOff, ontoOn, desk, boardIds, T0 };
}

// =========================================================================
// A. (a) syncPlaceGraph parity: OFF vs ON produce 100% identical ontology graph
// =========================================================================

test('(a) syncPlaceGraph parity: cold sync, rename, trash, restore, purge, and revertChange match 100%', (t) => {
  const { ontoOff, ontoOn, desk, boardIds, T0 } = buildPlaceGraphFixture(t, 20, { seed: 42 });

  // 1. Cold sync (all 20 boards seeded from Desk)
  const rOff1 = syncPlaceGraph({ ontology: ontoOff, desk, perfBoardScale: false });
  const rOn1 = syncPlaceGraph({ ontology: ontoOn, desk, perfBoardScale: true });
  assert.deepEqual(rOn1, rOff1);
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  assert.deepEqual(ontoOff.integrity(), { ok: true, issues: [] });
  assert.deepEqual(ontoOn.integrity(), { ok: true, issues: [] });

  // 2. No-op sync
  assert.deepEqual(
    syncPlaceGraph({ ontology: ontoOn, desk, perfBoardScale: true }),
    syncPlaceGraph({ ontology: ontoOff, desk, perfBoardScale: false }),
  );
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));

  // 3. Rename 3 boards + trash 2 boards + purge 1 board
  for (let i = 0; i < 3; i++) {
    const id = boardIds[i];
    desk.saveBoard(id, {
      body: { version: 1, savedAt: T0 + 999, agenda: { id, title: `Renamed ${i}`, memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] },
      expectedRevision: 1,
      title: `Renamed ${i}`,
    });
  }
  for (const id of [boardIds[5], boardIds[6]]) {
    const lc = desk.boardAgentAskLifecycle(id, 'get');
    desk.boardAgentAskLifecycle(id, 'trash', lc.version);
  }
  {
    const lc = desk.boardAgentAskLifecycle(boardIds[7], 'get');
    desk.boardAgentAskLifecycle(boardIds[7], 'purge', lc.version);
  }
  const rOff2 = syncPlaceGraph({ ontology: ontoOff, desk, perfBoardScale: false });
  const rOn2 = syncPlaceGraph({ ontology: ontoOn, desk, perfBoardScale: true });
  assert.equal(rOn2.changed, rOff2.changed);
  assert.ok(rOn2.changed > 0);
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  assert.deepEqual(ontoOn.integrity(), { ok: true, issues: [] });

  // 4. Revert the place_sync change on ON and verify integrity & graph parity with OFF revert
  ontoOff.revertChange(rOff2.changeId);
  ontoOn.revertChange(rOn2.changeId);
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  assert.deepEqual(ontoOn.integrity(), { ok: true, issues: [] });

  // 5. Re-apply sync, then restore boardIds[5] and re-sync
  syncPlaceGraph({ ontology: ontoOff, desk, perfBoardScale: false });
  syncPlaceGraph({ ontology: ontoOn, desk, perfBoardScale: true });
  {
    const lc = desk.boardAgentAskLifecycle(boardIds[5], 'get');
    desk.boardAgentAskLifecycle(boardIds[5], 'restore', lc.version);
  }
  syncPlaceGraph({ ontology: ontoOff, desk, perfBoardScale: false });
  syncPlaceGraph({ ontology: ontoOn, desk, perfBoardScale: true });
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  assert.deepEqual(ontoOn.integrity(), { ok: true, issues: [] });

  // 6. Env flag EGDESK_PERF_BOARD_SCALE=on parity
  const savedEnv = process.env.EGDESK_PERF_BOARD_SCALE;
  try {
    process.env.EGDESK_PERF_BOARD_SCALE = 'on';
    const rEnv = syncPlaceGraph({ ontology: ontoOn, desk });
    assert.deepEqual(rEnv, { changed: 0 });
  } finally {
    if (savedEnv === undefined) delete process.env.EGDESK_PERF_BOARD_SCALE;
    else process.env.EGDESK_PERF_BOARD_SCALE = savedEnv;
  }
});

test('(a) regression (Medium #1): duplicate boardId in applyPlaceObservationsBatch keeps added log snapshots immutable for reverse revertChange', (t) => {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'perf-board-scale-dup.'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const ontoOff = openOntologyStore({ dbPath: path.join(dir, 'dup-off.sqlite') });
  const ontoOn = openOntologyStore({ dbPath: path.join(dir, 'dup-on.sqlite') });
  t.after(() => { ontoOff.close(); ontoOn.close(); });
  ontoOff.importGraph(RAW_GRAPH);
  ontoOn.importGraph(RAW_GRAPH);
  const conceptId = RAW_GRAPH.nodes.find(n => n.type !== 'place' && !n.snapshotId).id;
  const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);
  const items = [
    { boardId: 'dup-1', boardTitle: 'First Title', topics: [{ conceptId }], turnId: 't1', at: T0 },
    { boardId: 'dup-1', boardTitle: 'Second Title', topics: [{ conceptId }], turnId: 't2', at: T0 + 50 },
  ];
  for (const item of items) ontoOff.applyPlaceObservations(item);
  ontoOn.applyPlaceObservationsBatch(items);

  const gOff = ontoOff.readGraph();
  const gOn = ontoOn.readGraph();
  assert.deepEqual(stripLogMeta(gOn), stripLogMeta(gOff));
  const onLogs = gOn.membrainLog.slice(-2);
  const offLogs = gOff.membrainLog.slice(-2);
  assert.equal(onLogs[0].added[0].record.label, 'First Title');
  assert.equal(onLogs[0].added[1].record.count, 1);

  // Reverse-order revertChange must succeed on both OFF and ON and return to identical pre-batch state
  ontoOff.revertChange(offLogs[1].changeId);
  ontoOn.revertChange(onLogs[1].changeId);
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  ontoOff.revertChange(offLogs[0].changeId);
  ontoOn.revertChange(onLogs[0].changeId);
  assert.deepEqual(stripLogMeta(ontoOn.readGraph()), stripLogMeta(ontoOff.readGraph()));
  assert.equal(ontoOn.readGraph().nodes.find(n => n.id === 'board:dup-1'), undefined);
  assert.deepEqual(ontoOn.integrity(), { ok: true, issues: [] });
});

// =========================================================================
// B. (b) nearestFreeCanvasSpot parity: 2D spatial grid vs O(N^3) baseline
// =========================================================================

test('(b) nearestFreeCanvasSpot parity: 240+ randomized, adversarial, bounded, fractional, and reach cases match 100%', () => {
  const rng = makePrng(20261206);

  const checkPair = (args, label) => {
    const off = SurfaceState.nearestFreeCanvasSpot({ ...args, perfBoardScale: false });
    const on = SurfaceState.nearestFreeCanvasSpot({ ...args, perfBoardScale: true });
    assert.deepEqual(on, off, `mismatch on ${label}: on=${JSON.stringify(on)} off=${JSON.stringify(off)}`);
  };

  // Edge cases: empty, invalid, half-integer target inside bounds, fully covered bounds, touching, duplicates, giant blocks
  checkPair({ width: 0, height: 100, target: { x: 0, y: 0 }, occupied: [] }, 'invalid width');
  checkPair({ width: 300, height: 200, target: { x: 10.5, y: 10.5 }, occupied: [], bounds: { left: 10, top: 10, right: 500, bottom: 500 } }, 'empty half-int target');
  checkPair({
    width: 400, height: 300, target: { x: 100, y: 100 },
    occupied: [{ x: 0, y: 0, width: 1000, height: 800 }],
    bounds: { left: 0, top: 0, right: 900, bottom: 700 },
  }, 'fully covered bounds -> null');
  checkPair({
    width: 200, height: 150, target: { x: 50, y: 50 },
    occupied: [
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 100, y: 0, width: 100, height: 100 },
      { x: 0, y: 100, width: 100, height: 100 },
    ],
  }, 'duplicate + touching blocks');
  checkPair({
    width: 220, height: 180, target: { x: 200, y: 200 },
    occupied: [
      { x: -10000, y: -10000, width: 20500, height: 20500 },
      { x: 100, y: 100, width: 200, height: 200 },
    ],
  }, 'giant largeBlock + small block');

  // 200 randomized scenarios (scattered, dense clusters, overlapping, bounded, unbounded, reach, fractional targets)
  for (let trial = 0; trial < 200; trial++) {
    const n = trial < 40 ? 1 + (trial % 8) : trial < 120 ? 15 + (trial % 35) : 50 + (trial % 50);
    const spread = trial % 3 === 0 ? 600 : trial % 3 === 1 ? 1800 : 4000;
    const occupied = [];
    for (let i = 0; i < n; i++) {
      occupied.push({
        x: Math.round((rng() - 0.5) * spread),
        y: Math.round((rng() - 0.5) * spread),
        width: 120 + Math.round(rng() * 420),
        height: 100 + Math.round(rng() * 340),
      });
    }
    if (trial % 7 === 0) {
      occupied.push({ x: -3000, y: -200, width: 6500, height: 400 }); // oversized block spanning >25 cells
    }
    const width = 180 + Math.round(rng() * 480);
    const height = 140 + Math.round(rng() * 360);
    const target = {
      x: (rng() - 0.5) * (spread * 0.5) + (trial % 5 === 0 ? 0.5 : trial % 5 === 1 ? 0.3 : 0),
      y: (rng() - 0.5) * (spread * 0.5) + (trial % 5 === 0 ? 0.5 : trial % 5 === 2 ? 0.7 : 0),
    };
    const gap = trial % 4 === 0 ? 0 : 24;
    const bounds = trial % 3 === 0
      ? { left: -600, top: -400, right: 600, bottom: 400 }
      : null;
    const reach = trial % 2 === 0 ? { width: 1280, height: 720 } : null;
    checkPair({ width, height, target, occupied, gap, bounds, reach }, `trial-${trial}(n=${n})`);
  }

  // placeCanvasView and placeBesideOpener parity via module-level toggle
  const safe = { left: 92, top: 64, right: 1264, bottom: 740 };
  const occupied = Array.from({ length: 60 }, (_, i) => ({
    x: (i % 10) * 280 - 200,
    y: Math.floor(i / 10) * 220 - 100,
    width: 240 + (i % 3) * 30,
    height: 180 + (i % 4) * 25,
  }));
  const opener = occupied[12];
  try {
    SurfaceState.setPerfBoardScaleEnabled(false);
    assert.equal(SurfaceState.isPerfBoardScaleEnabled(), false);
    const offPlace = SurfaceState.placeCanvasView({ size: { width: 640, height: 480 }, safe, occupied, gap: 24 });
    const offBeside = SurfaceState.placeBesideOpener({ size: { width: 520, height: 400 }, opener, safe, occupied, gap: 24 });

    SurfaceState.setPerfBoardScaleEnabled(true);
    assert.equal(SurfaceState.isPerfBoardScaleEnabled(), true);
    const onPlace = SurfaceState.placeCanvasView({ size: { width: 640, height: 480 }, safe, occupied, gap: 24 });
    const onBeside = SurfaceState.placeBesideOpener({ size: { width: 520, height: 400 }, opener, safe, occupied, gap: 24 });

    assert.deepEqual(onPlace, offPlace);
    assert.deepEqual(onBeside, offBeside);
  } finally {
    SurfaceState.setPerfBoardScaleEnabled(false);
  }
});

test('(b) regression (Medium #2): reach=Infinity, negative gap, bestD>1.34e154 overflow, and giant cards match OFF 100% without scan stalls', () => {
  const checkExact = (args, label) => {
    const off = SurfaceState.nearestFreeCanvasSpot({ ...args, perfBoardScale: false });
    const t0 = performance.now();
    const on = SurfaceState.nearestFreeCanvasSpot({ ...args, perfBoardScale: true });
    const onMs = performance.now() - t0;
    assert.deepEqual(on, off, `mismatch on ${label}: on=${JSON.stringify(on)} off=${JSON.stringify(off)}`);
    return onMs;
  };

  // 1. reach = Infinity (obstructed and free target)
  const sampleBlocks = [
    { x: 100, y: 0, width: 250, height: 200 },
    { x: 0, y: -300, width: 400, height: 250 },
  ];
  checkExact({ width: 250, height: 200, target: { x: 150, y: 50 }, occupied: sampleBlocks, gap: 24, reach: { width: Infinity, height: Infinity } }, 'reach=Infinity/Infinity');
  checkExact({ width: 250, height: 200, target: { x: 500, y: 0 }, occupied: sampleBlocks, gap: 24, reach: { width: Infinity, height: 720 } }, 'reach=Infinity/720 free target');
  checkExact({ width: 250, height: 200, target: { x: 150, y: 50 }, occupied: sampleBlocks, gap: 24, reach: { width: 1280, height: Infinity } }, 'reach=1280/Infinity');

  // 2. Negative gap fallback
  checkExact({ width: 200, height: 150, target: { x: 120, y: 80 }, occupied: sampleBlocks, gap: -20 }, 'negative gap');

  // 3. bestD > 1.34e154 intersection (no bestD*bestD Infinity - Infinity = NaN)
  const hugeScale = 1e160;
  checkExact({
    width: 1e158, height: 1e158,
    target: { x: 0, y: 0 },
    occupied: [
      { x: -hugeScale, y: -2 * hugeScale, width: 2 * hugeScale, height: 4 * hugeScale },
      { x: -2 * hugeScale, y: -hugeScale, width: 4 * hugeScale, height: 2 * hugeScale },
      { x: -0.5 * hugeScale, y: -3 * hugeScale, width: 1 * hugeScale, height: 6 * hugeScale },
    ],
    gap: 0,
  }, 'bestD > 1.34e154 L-intersection');

  // 4. Giant cards: grid.size === 0 and sparse far-apart small cards with (cyEnd - cyStart) > grid.size
  const giant1Ms = checkExact({
    width: 300, height: 200,
    target: { x: 0, y: 0 },
    occupied: [{ x: -5e8, y: -5e8, width: 1e9, height: 1e9 }],
    gap: 24,
  }, 'giant card 1e9 (grid empty)');
  assert.ok(giant1Ms < 50, `giant card 1e9 completed fast (${giant1Ms.toFixed(2)}ms)`);

  const giant2Ms = checkExact({
    width: 300, height: 200,
    target: { x: 0, y: 0 },
    occupied: [
      { x: -1e12, y: -1e12, width: 2e12, height: 2e12 },
      { x: -1e12 - 400, y: -1e12, width: 200, height: 200 },
      { x: -1e12 - 400, y: 1e12, width: 200, height: 200 },
    ],
    gap: 24,
  }, 'giant card 2e12 + sparse distant small cards');
  assert.ok(giant2Ms < 50, `giant card 2e12 + sparse grid completed fast (${giant2Ms.toFixed(2)}ms)`);
});

// =========================================================================
// C. (c) Board switcher JSON.parse cache parity & invalidation
// =========================================================================

test('(c) Board switcher parse cache: 100% entry/sort/count/DOM parity, 6->0 parses per keystroke, and full invalidation', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const { store, projections } = makeSyntheticBoardStore(40, { seed: 123 });

  for (const boardDrawUi of [false, true]) {
    const hOff = createSwitcherHarness(surfaceSrc, { storeObj: store, projections, boardDrawUi });
    const hOn = createSwitcherHarness(surfaceSrc, { storeObj: store, projections, boardDrawUi });

    // Off path returns {} and never adds key
    assert.deepEqual(hOff.api.bridgePerfBoardScaleField({ capabilities: {} }), {});
    assert.deepEqual(hOn.api.bridgePerfBoardScaleField({ capabilities: { perfBoardScale: true } }), { perfBoardScaleUi: true });

    const queries = ['', '프', '프로', '프로젝트', '회의', '작업'];
    const pOff = hOff.makePanel();
    const pOn = hOn.makePanel();

    for (const q of queries) {
      hOff.state.agenda.switcherQuery = q;
      hOn.state.agenda.switcherQuery = q;
      hOff.api.renderAgendaSwitcherPanel(pOff);
      hOn.api.renderAgendaSwitcherPanel(pOn);
      // Compare list entries, sort order, and filter counts
      assert.deepEqual(hOn.api.agendaListEntries(), hOff.api.agendaListEntries(), `entries match for q="${q}" boardDrawUi=${boardDrawUi}`);
      assert.deepEqual(hOn.api.agendaFilterCounts(), hOff.api.agendaFilterCounts(), `counts match for q="${q}" boardDrawUi=${boardDrawUi}`);
    }

    // Keystroke-only render parse counts
    hOff.resetCounters();
    hOn.resetCounters();
    for (const q of ['설', '설계', '기록', '공간', '']) {
      hOff.state.agenda.switcherQuery = q;
      hOn.state.agenda.switcherQuery = q;
      hOff.api.renderAgendaSwitcherPanel(pOff);
      hOn.api.renderAgendaSwitcherPanel(pOn);
    }
    assert.equal(hOff.getParseCount(), 5 * 6, 'OFF path performs 6 JSON.parse calls per render');
    assert.equal(hOn.getParseCount(), 0, 'ON warm cache performs 0 JSON.parse calls across 5 keystrokes');

    // Invalidation 1: writeAgendaPref bumps epoch and invalidates immediately
    const mutated = JSON.parse(hOn.getPrefRaw());
    mutated.meta['board-001'].title = '수정된 보드 이름';
    mutated.agendas['board-001'].agenda.title = '수정된 보드 이름';
    const nextRaw = JSON.stringify(mutated);
    hOff.api.writeAgendaPref(nextRaw, false);
    hOn.api.writeAgendaPref(nextRaw, false);
    hOn.resetCounters();
    hOn.api.renderAgendaSwitcherPanel(pOn);
    assert.equal(hOn.getParseCount(), 1, 'after writeAgendaPref, next render parses exactly once');
    assert.deepEqual(hOn.api.agendaListEntries(), hOff.api.agendaListEntries());
    assert.ok(hOn.api.agendaListEntries().some(e => e.id === 'board-001' && e.title === '수정된 보드 이름'));

    // Invalidation 2: external pref edit (without writeAgendaPref) detected by raw string mismatch
    const ext = JSON.parse(nextRaw);
    ext.meta['board-002'].title = '외부 변경 보드';
    ext.agendas['board-002'].agenda.title = '외부 변경 보드';
    const extRaw = JSON.stringify(ext);
    hOff.setPrefDirect(extRaw);
    hOn.setPrefDirect(extRaw);
    hOn.resetCounters();
    hOn.api.renderAgendaSwitcherPanel(pOn);
    assert.equal(hOn.getParseCount(), 1, 'external pref change triggers exactly one re-parse');
    assert.deepEqual(hOn.api.agendaListEntries(), hOff.api.agendaListEntries());
    assert.ok(hOn.api.agendaListEntries().some(e => e.id === 'board-002' && e.title === '외부 변경 보드'));

    // Mutation safety: direct coerceAgendaStore() outside renderAgendaSwitcherPanel returns unshared object
    const writerCopy = hOn.api.coerceAgendaStore();
    writerCopy.meta['board-002'].title = '오염 시도';
    assert.equal(hOn.api.agendaListEntries().find(e => e.id === 'board-002').title, '외부 변경 보드');

    // Toggling flag OFF restores 6-parse behavior and clears cache
    hOn.api.bridgePerfBoardScaleField({ capabilities: {} });
    assert.equal(hOn.api.perfBoardScaleOn(), false);
    hOn.resetCounters();
    hOn.api.renderAgendaSwitcherPanel(pOn);
    assert.equal(hOn.getParseCount(), 6, 'toggling flag OFF restores exact 6-parse off-path behavior');
  }
});

// =========================================================================
// D. Static invariants: BRIDGE_COMPOSITION, capability, V9 hook scope, first lines
// =========================================================================

test('static invariants: BRIDGE_COMPOSITION, bridge capability, V9 hook scope, pinned first lines, no direct look class', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_BOARD_SCALE'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_PERF_BOARD_SCALE').length, 1);

  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_PERF_BOARD_SCALE\) \? \{ perfBoardScale: true \} : \{\}\),/);

  const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
  const v9Block = extractBetween(
    surfaceJs,
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-BEGIN',
    '  // EGD-DESIGN-V9-PERFBOARDSCALE-JS-END',
  );
  assert.doesNotMatch(v9Block, /egd-design-virtual/, 'must not inspect design-virtual CSS class directly');
  assert.match(surfaceJs, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  const { problems } = scopeProblems(surfaceJs);
  assert.deepEqual(problems, []);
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
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
    'apps/firefox-ui-demo/helper/egdesk-place-topics-graph.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 1. egdesk-real-engine-check.mjs
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  assert.equal(
    candCheck.out.replace(/\n           'EGDESK_PERF_BOARD_SCALE',[^\n]*/, ''),
    baseCheck.out,
    'egdesk-real-engine-check.mjs outside flag entry is byte-identical to BASE_COMMIT',
  );

  // 2. codex-bridge-server.mjs
  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  assert.ok(baseBridge.ok && candBridge.ok);
  const stripBridge = src => src
    .replaceAll(", ...(process.env.EGDESK_PERF_BOARD_SCALE === 'on' ? { perfBoardScale: true } : {})", '')
    .replace(/\n        \/\/ Round w-E7b \(EGDESK_PERF_BOARD_SCALE[^\n]*\n        \.\.\.\(process\.env\.EGDESK_PERF_BOARD_SCALE === 'on' \? \{ perfBoardScale: true \} : \{\}\),/, '');
  assert.equal(stripBridge(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside flag is byte-identical to BASE_COMMIT');

  // 3. egdesk-place-topics-graph.mjs
  const basePg = gitShow(BASE_COMMIT, 'helper/egdesk-place-topics-graph.mjs');
  const candPg = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-place-topics-graph.mjs');
  assert.ok(basePg.ok && candPg.ok);
  const stripPg = src => src.replace(/\n[ \t]*\/\/ EGDESK_PERF_BOARD_SCALE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_BOARD_SCALE-END/g, '');
  assert.equal(stripPg(candPg.out), basePg.out, 'egdesk-place-topics-graph.mjs outside flag block is byte-identical to BASE_COMMIT');

  // 4. egdesk-ontology-store.mjs
  const baseOnto = gitShow(BASE_COMMIT, 'helper/egdesk-ontology-store.mjs');
  const candOnto = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-ontology-store.mjs');
  assert.ok(baseOnto.ok && candOnto.ok);
  const stripOnto = src => src
    .replace(/\n[ \t]*\/\/ EGDESK_PERF_BOARD_SCALE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_BOARD_SCALE-END/g, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE\b[^\n]*/g, '');
  assert.equal(stripOnto(candOnto.out), baseOnto.out, 'egdesk-ontology-store.mjs outside flag block is byte-identical to BASE_COMMIT');

  // 5. EGDeskSurfaceState.sys.mjs
  const baseState = gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  const candState = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  assert.ok(baseState.ok && candState.ok);
  const stripState = src => src
    .replace(/\n\n\/\/ EGDESK_PERF_BOARD_SCALE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_BOARD_SCALE-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE \(default off\)[^\n]*/g, '');
  assert.equal(stripState(candState.out), baseState.out, 'EGDeskSurfaceState.sys.mjs outside flag block is byte-identical to BASE_COMMIT');

  // 6. eg-desk-surface.uc.js (outside V9 section + guarded lines + first body line preservation)
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);

  const firstLines = src => {
    const out = new Map();
    const lines = src.split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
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
    .replace(/\n  \/\/ EGD-DESIGN-V9-PERFBOARDSCALE-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-PERFBOARDSCALE-JS-END/, '')
    .replace(
      '      ...(typeof perfBoardScaleOn === \'function\' && perfBoardScaleOn() && !(typeof placeObjectOntologyOn === \'function\' && placeObjectOntologyOn() && state.codex?.boardDrawUi !== true) ? perfBoardScaleAgendaCounts() : // EGDESK_PERF_BOARD_SCALE\n      typeof placeObjectOntologyOn === \'function\'',
      '      ...(typeof placeObjectOntologyOn === \'function\'',
    )
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_BOARD_SCALE[^\n]*/g, '');
  assert.equal(stripSurface(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside flag section/hooks is byte-identical to BASE_COMMIT');
});

// =========================================================================
// F. 120-board and 250-board before/after benchmark measurement
// =========================================================================

test('120-board and 250-board before/after benchmark for all 3 bottlenecks', (t) => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const rows = [];

  for (const boardCount of [120, 250]) {
    // (a) syncPlaceGraph cold sync
    const pg = buildPlaceGraphFixture(t, boardCount, { seed: 500 + boardCount });
    const tA0 = performance.now();
    syncPlaceGraph({ ontology: pg.ontoOff, desk: pg.desk, perfBoardScale: false });
    const aOffMs = performance.now() - tA0;
    const tA1 = performance.now();
    syncPlaceGraph({ ontology: pg.ontoOn, desk: pg.desk, perfBoardScale: true });
    const aOnMs = performance.now() - tA1;
    assert.deepEqual(stripLogMeta(pg.ontoOn.readGraph()), stripLogMeta(pg.ontoOff.readGraph()));
    assert.deepEqual(pg.ontoOn.integrity(), { ok: true, issues: [] });
    assert.ok(aOnMs < aOffMs, `syncPlaceGraph ${boardCount} boards faster (${aOnMs.toFixed(2)}ms < ${aOffMs.toFixed(2)}ms)`);

    // (b) nearestFreeCanvasSpot (boardCount occupied rects with unique jittered coordinates)
    const rng = makePrng(700 + boardCount);
    const cols = Math.ceil(Math.sqrt(boardCount));
    const occupied = Array.from({ length: boardCount }, (_, i) => ({
      x: (i % cols) * 420 + (i * 7) % 113 + Math.round(rng() * 19),
      y: Math.floor(i / cols) * 320 + (i * 11) % 97 + Math.round(rng() * 19),
      width: 340,
      height: 240,
    }));
    const target = {
      x: Math.floor(cols / 2) * 420 + 60,
      y: Math.floor(cols / 2) * 320 + 60,
    };
    const reach = { width: 1280, height: 720 };
    SurfaceState.setPerfBoardScaleEnabled(false);
    const tB0 = performance.now();
    const spotOff = SurfaceState.nearestFreeCanvasSpot({ width: 640, height: 480, target, occupied, gap: 24, reach, perfBoardScale: false });
    const bOffMs = performance.now() - tB0;
    const tB1 = performance.now();
    const spotOn = SurfaceState.nearestFreeCanvasSpot({ width: 640, height: 480, target, occupied, gap: 24, reach, perfBoardScale: true });
    const bOnMs = performance.now() - tB1;
    assert.deepEqual(spotOn, spotOff);
    assert.ok(bOnMs < bOffMs, `nearestFreeCanvasSpot ${boardCount} boards faster (${bOnMs.toFixed(2)}ms < ${bOffMs.toFixed(2)}ms)`);

    // (c) Board switcher render (10 keystrokes, data layer: agendaListEntries + agendaFilterCounts + trashedBoardEntries via renderAgendaSwitcherPanel)
    const { store, projections } = makeSyntheticBoardStore(boardCount, { seed: 900 + boardCount });
    const hOff = createSwitcherHarness(surfaceSrc, { storeObj: store, projections, boardDrawUi: true });
    const hOn = createSwitcherHarness(surfaceSrc, { storeObj: store, projections, boardDrawUi: true });
    hOn.api.bridgePerfBoardScaleField({ capabilities: { perfBoardScale: true } });
    const pOff = hOff.makePanel();
    const pOn = hOn.makePanel();
    // Cold open once before measuring keystroke typing
    hOff.api.renderAgendaSwitcherPanel(pOff);
    hOn.api.renderAgendaSwitcherPanel(pOn);
    hOff.resetCounters();
    hOn.resetCounters();
    const keystrokes = ['프', '프로', '프로젝', '프로젝트', '회', '회의', '작', '작업', '공간', ''];
    const tC0 = performance.now();
    for (const q of keystrokes) {
      hOff.state.agenda.switcherQuery = q;
      hOff.api.renderAgendaSwitcherPanel(pOff);
    }
    const cOffMs = (performance.now() - tC0) / keystrokes.length;
    const tC1 = performance.now();
    for (const q of keystrokes) {
      hOn.state.agenda.switcherQuery = q;
      hOn.api.renderAgendaSwitcherPanel(pOn);
    }
    const cOnMs = (performance.now() - tC1) / keystrokes.length;
    hOn.api.bridgePerfBoardScaleField({ capabilities: {} });
    SurfaceState.setPerfBoardScaleEnabled(false);
    assert.equal(hOff.getParseCount(), keystrokes.length * 6);
    assert.equal(hOn.getParseCount(), 0);
    assert.ok(cOnMs < cOffMs, `switcher render ${boardCount} boards faster (${cOnMs.toFixed(2)}ms < ${cOffMs.toFixed(2)}ms)`);

    rows.push({ boardCount, aOffMs, aOnMs, bOffMs, bOnMs, cOffMs, cOnMs });
  }

  for (const r of rows) {
    t.diagnostic(
      `[bench ${r.boardCount} boards] ` +
      `(a) syncPlaceGraph: ${r.aOffMs.toFixed(2)}ms -> ${r.aOnMs.toFixed(2)}ms (${(r.aOffMs / Math.max(r.aOnMs, 0.01)).toFixed(1)}x) | ` +
      `(b) nearestFreeCanvasSpot: ${r.bOffMs.toFixed(2)}ms -> ${r.bOnMs.toFixed(2)}ms (${(r.bOffMs / Math.max(r.bOnMs, 0.01)).toFixed(1)}x) | ` +
      `(c) switcher keystroke avg: ${r.cOffMs.toFixed(2)}ms -> ${r.cOnMs.toFixed(2)}ms (${(r.cOffMs / Math.max(r.cOnMs, 0.01)).toFixed(1)}x)`,
    );
  }
});
