import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeskStore, MAX_DESK_STATE_BYTES } from '../helper/egdesk-desk-store.mjs';
import { handleDeskHttp } from '../helper/egdesk-desk-http.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { gitShowCached } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '../..');
const BASE_COMMIT = '6e1d08c1567e2eab6f348827f0d94e20166aa81a';
const STAGE1_COMMIT = '2d1f132b0ad6956058675b406e4f6b2e0e0ff3e8';

const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';
const RECOVERY_REL = 'overlay/resources/EGDeskRecoveryState.sys.mjs';

function extractResourceTree(sha, entryRel, destDir, seen = new Set()) {
  if (seen.has(entryRel)) return;
  seen.add(entryRel);
  const src = gitShowApp(sha, entryRel);
  fs.writeFileSync(path.join(destDir, path.basename(entryRel)), src, 'utf8');
  for (const m of src.matchAll(/\bfrom\s+['"]\.\/([^'"]+)['"]/g)) {
    const nextRel = path.posix.join(path.posix.dirname(entryRel), m[1]);
    extractResourceTree(sha, nextRel, destDir, seen);
  }
}

const UNCHANGED_RELS = [
  'helper/codex-bridge-server.mjs',
  'helper/egdesk-real-engine-check.mjs',
  'helper/egdesk-desk-store.mjs',
  'helper/egdesk-desk-http.mjs',
  'helper/egdesk-portable-service.mjs',
  'scripts/egdesk-round-m-off-path.test.mjs',
];

const readApp = rel => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8');

function gitShowApp(sha, rel) {
  return gitShowCached(sha, `apps/firefox-ui-demo/${rel}`, {
    cwd: REPO_ROOT,
    repoRoot: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
}

function gitOnly(fn) {
  return async t => {
    try { return await fn(t); } catch (error) {
      if (error?.code === 'EGUARD') { t.skip('git is blocked by guard.mjs'); return; }
      throw error;
    }
  };
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function canonicalJsonEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

function makeBoardSnapshot(boardIdx, cardsPerBoard = 10) {
  const boardId = `board-${String(boardIdx).padStart(4, '0')}`;
  const cards = [];
  const memberCardIds = [];
  const kinds = ['browser', 'memo', 'result', 'file', 'terminal'];
  for (let c = 0; c < cardsPerBoard; c++) {
    const id = `egd-card-${boardIdx}-${c}`;
    const type = kinds[c % kinds.length];
    memberCardIds.push(id);
    const runtimeState = type === 'browser'
      ? {
        url: `https://example.test/project/${boardIdx}/doc/${c}?tab=overview`,
        title: `Project ${boardIdx} Spec ${c}`,
        favicon: '',
        scroll: { x: 0, y: c * 80 },
      }
      : type === 'memo'
      ? {
        text: `Board ${boardIdx} card ${c} memo body.`,
        updatedAt: 1730000000000 + boardIdx * 1000 + c,
        anchor: c > 0 ? { kind: 'card', cardId: `egd-card-${boardIdx}-${c - 1}` } : null,
        replies: [],
      }
      : type === 'result'
      ? { title: `Result ${boardIdx}-${c}`, summary: `Summary ${boardIdx}-${c}`, body: `Body ${boardIdx}-${c}`, status: 'done' }
      : type === 'file'
      ? { path: `/workspace/project-${boardIdx}/src/mod-${c}.mjs`, name: `mod-${c}.mjs`, preview: `export const id = ${c};` }
      : { cwd: `/workspace/project-${boardIdx}`, command: `echo ${c}`, title: `Term ${boardIdx}-${c}`, outputTail: `ok ${c}\n` };
    cards.push({
      id,
      type,
      geometry: { x: (c % 5) * 380, y: Math.floor(c / 5) * 260, width: 340, height: 220 },
      sourceRef: { kind: type, label: `${type}-${boardIdx}-${c}`, uri: `egdesk://${boardId}/${id}` },
      runtimeState,
    });
  }
  return {
    version: 1,
    savedAt: 1730000000000 + boardIdx * 100,
    agenda: {
      id: boardId,
      title: `Board ${boardIdx}`,
      memberCardIds,
      contextBindings: [],
    },
    cards,
    shapes: [],
    groups: [],
  };
}

function buildSyntheticDeskSnapshot(boardCount, { cardsPerBoard = 10, savedAt = 1730000999000 } = {}) {
  const projections = {};
  const liveCards = [];
  for (let b = 0; b < boardCount; b++) {
    const boardSnap = makeBoardSnapshot(b, cardsPerBoard);
    const projId = `egd-board-${b + 1}`;
    const proj = SurfaceState.planBoardProjection(boardSnap, projId);
    proj.offset = { x: (b % 10) * 2200, y: Math.floor(b / 10) * 800 };
    projections[projId] = proj;
    for (const m of proj.members) {
      const liveRecord = structuredClone(m.record);
      liveRecord.id = m.viewId;
      liveRecord.geometry = {
        ...liveRecord.geometry,
        x: liveRecord.geometry.x + proj.offset.x,
        y: liveRecord.geometry.y + proj.offset.y,
      };
      if (liveRecord.type === 'memo' && proj.idMap) {
        liveRecord.runtimeState = SurfaceState.remapMemberReferences(liveRecord.runtimeState, proj.idMap);
      }
      liveCards.push(liveRecord);
    }
  }
  return {
    version: 1,
    savedAt,
    desk: {
      pan: { x: 0, y: 0 },
      zoom: 1,
      snap: true,
      activeAgendaId: boardCount > 0 ? 'board-0000' : null,
      activeCardId: liveCards[0]?.id || null,
      collapsedViewIds: [],
    },
    agenda: {
      id: 'board-0000',
      title: 'Board 0',
      memberCardIds: liveCards.map(c => c.id),
      contextBindings: [],
    },
    cards: liveCards,
    shapes: [],
    annotations: [],
    groups: [],
    surface: {
      mode: 'desk',
      browserCardId: null,
      initialBrowserFocus: false,
      recoveryBackupKey: null,
      recoveryAcknowledged: false,
    },
    boardProjections: {
      projections,
      activeProjectionId: boardCount > 0 ? 'egd-board-1' : null,
    },
    chat: {
      threads: [],
      activeThreadId: null,
      codexAccountKey: null,
      unobservedPreviousRun: false,
      threadDrafts: {},
      hudView: 'conversation',
      recentEngineId: null,
      localHistoryBackupKey: null,
    },
  };
}

function buildEmptyBoardGhostSnapshot() {
  const emptySource = {
    version: 1,
    savedAt: 1730000500000,
    agenda: { id: 'board-empty-ghost', title: 'Empty With Ghost', memberCardIds: ['ghost-1'], contextBindings: [] },
    cards: [],
    shapes: [],
    groups: [],
  };
  const proj = SurfaceState.planBoardProjection(emptySource, 'egd-board-empty-ghost');
  proj.offset = { x: 0, y: 0 };
  assert.equal(proj.source.cards.length, 0);
  assert.equal(proj.members.length, 1);
  assert.equal(proj.members[0].record.type, 'missing');
  return {
    version: 1,
    savedAt: 1730000500100,
    desk: { pan: { x: 0, y: 0 }, zoom: 1, snap: true, activeAgendaId: 'board-empty-ghost', activeCardId: null, collapsedViewIds: [] },
    agenda: { id: 'board-empty-ghost', title: 'Empty With Ghost', memberCardIds: [], contextBindings: [] },
    cards: [],
    shapes: [],
    annotations: [],
    groups: [],
    boardProjections: {
      projections: { [proj.id]: proj },
      activeProjectionId: proj.id,
    },
  };
}

function buildEmptyBoardAddedMemberSnapshot() {
  const emptySource = {
    version: 1,
    savedAt: 1730000600000,
    agenda: { id: 'board-empty-add', title: 'Empty Then Added', memberCardIds: [], contextBindings: [] },
    cards: [],
    shapes: [],
    groups: [],
  };
  const proj = SurfaceState.planBoardProjection(emptySource, 'egd-board-empty-add');
  proj.offset = { x: 100, y: 50 };
  const addedCard = {
    id: 'live-added-1',
    type: 'browser',
    geometry: { x: 240, y: 120, width: 320, height: 220 },
    sourceRef: { kind: 'browser', label: 'Added', uri: 'https://example.test/added' },
    runtimeState: { url: 'https://example.test/added', title: 'Added' },
  };
  const projections = { [proj.id]: proj };
  const updated = CanvasLayout.addProjectionMember(projections, {
    projectionId: proj.id,
    viewId: addedCard.id,
    kind: 'card',
    record: structuredClone(addedCard),
  });
  assert.equal(updated.changed, true);
  assert.equal(updated.projections[proj.id].source.cards.length, 0);
  assert.equal(updated.projections[proj.id].members.length, 1);
  return {
    version: 1,
    savedAt: 1730000600100,
    desk: { pan: { x: 0, y: 0 }, zoom: 1, snap: true, activeAgendaId: 'board-empty-add', activeCardId: addedCard.id, collapsedViewIds: [] },
    agenda: { id: 'board-empty-add', title: 'Empty Then Added', memberCardIds: [addedCard.id], contextBindings: [] },
    cards: [addedCard],
    shapes: [],
    annotations: [],
    groups: [],
    boardProjections: {
      projections: updated.projections,
      activeProjectionId: proj.id,
    },
  };
}

function buildManualCompactedFixture() {
  // Original uncompacted snapshot covering Tier 1, Tier 2a, Tier 2b-Lossless ({g}, {g:null}, {noGeo:true}),
  // memo idMap inverse remapping (including absent anchor), shapes, missing member, -0 normalization,
  // and an uncompacted sibling projection.
  const card0 = {
    id: 'src-card-0',
    type: 'browser',
    geometry: { x: 0, y: 0, width: 360, height: 240 },
    sourceRef: { kind: 'browser', label: 'Spec', uri: 'https://example.test/spec' },
    runtimeState: { url: 'https://example.test/spec', title: 'Spec Page' },
  };
  const card1 = {
    id: 'src-card-1',
    type: 'memo',
    geometry: { x: 400, y: 20, width: 280, height: 200 },
    sourceRef: { kind: 'memo', label: 'Note 1' },
    runtimeState: {
      text: 'Opaque text mentioning proj-1-member-0 must stay untouched.',
      updatedAt: 1730000000111,
      anchor: { kind: 'card', cardId: 'src-card-0' },
      replies: [{ id: 'reply-1', text: 'Linked note' }],
    },
  };
  const card2 = {
    id: 'src-card-2',
    type: 'memo',
    geometry: { x: 40, y: 310, width: 300, height: 190 },
    sourceRef: { kind: 'memo', label: 'Moved Note' },
    runtimeState: {
      text: 'Dirty geometry memo with absent anchor.',
      updatedAt: 1730000000222,
      anchor: { kind: 'card', cardId: 'absent-card-99' },
      replies: [],
    },
  };
  const card3 = {
    id: 'src-card-3',
    type: 'file',
    geometry: null,
    sourceRef: { kind: 'file', label: 'null-geo.mjs' },
    runtimeState: { path: '/workspace/null-geo.mjs', name: 'null-geo.mjs' },
  };
  const card4 = {
    id: 'src-card-4',
    type: 'terminal',
    sourceRef: { kind: 'terminal', label: 'no-geo-term' },
    runtimeState: { cwd: '/workspace', command: 'echo ok', outputTail: 'ok\n' },
  };
  const shape0 = {
    id: 'src-shape-0',
    type: 'rect',
    geometry: { x: 0, y: 50, width: 120, height: 80 },
    style: { fill: '#ffffff', stroke: '#111111' },
  };
  const shape1 = {
    id: 'src-shape-1',
    type: 'ellipse',
    geometry: { x: 200, y: 150, width: 90, height: 90 },
    style: { fill: '#eeeeee', stroke: '#222222' },
  };

  const board1Source = {
    version: 1,
    savedAt: 1730000100000,
    agenda: {
      id: 'board-compact-1',
      title: 'Compact Board 1',
      memberCardIds: ['src-card-0', 'src-card-1', 'src-card-2', 'src-card-3', 'src-card-4', 'src-ghost-5'],
      contextBindings: [],
    },
    cards: [card0, card1, card2, card3, card4],
    shapes: [shape0, shape1],
    groups: [],
  };
  const proj1 = SurfaceState.planBoardProjection(board1Source, 'proj-1');
  proj1.offset = { x: 1000, y: 500 };

  // Build live cards/shapes (with card2 and shape1 moved via boardMoveApply delta,
  // and live card3/card4 having geometries while saved records had null / omitted geometry).
  const liveCards = [];
  const liveShapes = [];
  for (const m of proj1.members) {
    if (m.record.type === 'missing') continue;
    const live = structuredClone(m.record);
    live.id = m.viewId;
    if (m.sourceId === 'src-card-2') {
      live.geometry = { x: 1340, y: 960, width: 300, height: 190 };
    } else if (m.sourceId === 'src-card-3') {
      live.geometry = { x: 1500, y: 600, width: 260, height: 180 };
    } else if (m.sourceId === 'src-card-4') {
      live.geometry = { x: 1600, y: 620, width: 280, height: 190 };
    } else if (m.sourceId === 'src-shape-1') {
      live.geometry = { x: 1500, y: 800, width: 90, height: 90 };
    } else if (live.geometry) {
      live.geometry.x += proj1.offset.x;
      live.geometry.y += proj1.offset.y;
    }
    if (live.type === 'memo') {
      live.runtimeState = SurfaceState.remapMemberReferences(live.runtimeState, proj1.idMap);
    }
    if (m.kind === 'shape') liveShapes.push(live);
    else liveCards.push(live);
  }

  // Projection 2: Tier 1 only (members[].record stays full, only source.cards compacted).
  const board2Source = makeBoardSnapshot(2, 2);
  const proj2 = SurfaceState.planBoardProjection(board2Source, 'proj-2');
  proj2.offset = { x: 3000, y: 0 };
  for (const m of proj2.members) {
    const live = structuredClone(m.record);
    live.id = m.viewId;
    live.geometry.x += proj2.offset.x;
    live.geometry.y += proj2.offset.y;
    if (live.type === 'memo') live.runtimeState = SurfaceState.remapMemberReferences(live.runtimeState, proj2.idMap);
    liveCards.push(live);
  }

  // Projection 3: uncompacted sibling projection.
  const board3Source = makeBoardSnapshot(3, 1);
  const proj3 = SurfaceState.planBoardProjection(board3Source, 'proj-3');
  proj3.offset = { x: 4000, y: 0 };
  for (const m of proj3.members) {
    const live = structuredClone(m.record);
    live.id = m.viewId;
    live.geometry.x += proj3.offset.x;
    live.geometry.y += proj3.offset.y;
    liveCards.push(live);
  }

  const original = {
    version: 1,
    savedAt: 1730000999000,
    desk: {
      pan: { x: 10, y: 20 },
      zoom: 1,
      snap: true,
      activeAgendaId: 'board-compact-1',
      activeCardId: liveCards[0].id,
      collapsedViewIds: [],
    },
    agenda: {
      id: 'board-compact-1',
      title: 'Compact Board 1',
      memberCardIds: liveCards.map(c => c.id),
      contextBindings: [],
    },
    cards: liveCards,
    shapes: liveShapes,
    annotations: [],
    groups: [],
    boardProjections: {
      projections: { 'proj-1': proj1, 'proj-2': proj2, 'proj-3': proj3 },
      activeProjectionId: 'proj-1',
    },
    chat: {
      threads: [],
      activeThreadId: null,
      codexAccountKey: null,
      unobservedPreviousRun: false,
      threadDrafts: {},
      hudView: 'conversation',
      recentEngineId: null,
      localHistoryBackupKey: null,
    },
  };

  // Build compacted v1 payload manually per section 3.1.
  const compacted = structuredClone(original);
  const cp1 = compacted.boardProjections.projections['proj-1'];
  cp1.source.cards = [];
  cp1.source.shapes = [];
  const memberSpecs = {};
  cp1.members.forEach((m, idx) => {
    if (m.sourceId === 'src-card-0' || m.sourceId === 'src-card-1' || m.sourceId === 'src-shape-0') {
      m.record = { id: m.sourceId, type: m.record.type };
      memberSpecs[String(idx)] = 'live';
    } else if (m.sourceId === 'src-card-2') {
      const geo = structuredClone(m.record.geometry);
      m.record = { id: m.sourceId, type: m.record.type };
      memberSpecs[String(idx)] = { g: geo };
    } else if (m.sourceId === 'src-card-3') {
      m.record = { id: m.sourceId, type: m.record.type };
      memberSpecs[String(idx)] = { g: null };
    } else if (m.sourceId === 'src-card-4') {
      m.record = { id: m.sourceId, type: m.record.type };
      memberSpecs[String(idx)] = { noGeo: true };
    } else if (m.sourceId === 'src-shape-1') {
      const geo = structuredClone(m.record.geometry);
      m.record = { id: m.sourceId, type: m.record.type };
      memberSpecs[String(idx)] = { g: geo };
    }
  });
  compacted.boardProjections.projections['proj-2'].source.cards = [];
  compacted._deskCompact = {
    v: 1,
    projections: {
      'proj-1': {
        sourceCards: 'members',
        sourceShapes: 'members',
        members: memberSpecs,
      },
      'proj-2': {
        sourceCards: 'members',
      },
    },
  };

  return { original, compacted };
}

function createRealBridgeHarness(t, { now = () => 1730001000000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-compact-hydrate-'));
  const dataDir = path.join(dir, 'desk-store');
  const store = openDeskStore({ dataDir, ownerScope: 'test-compact-hydrate', now });
  t.after(() => {
    try { store.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const requests = [];
  async function request(method, reqPath, body) {
    const rawText = body === undefined ? null : JSON.stringify(body);
    const rawBuf = rawText === null ? null : Buffer.from(rawText, 'utf8');
    const req = Readable.from(rawBuf ? [rawBuf] : []);
    req.method = method;
    req.url = reqPath;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = {
      host: '127.0.0.1:39218',
      ...(rawBuf ? { 'content-type': 'application/json', 'content-length': String(rawBuf.length) } : {}),
    };
    let status = 0;
    let resBody = null;
    await handleDeskHttp(req, new URL(`http://127.0.0.1:39218${reqPath}`), {
      store,
      port: 39218,
      send: (s, data) => { status = s; resBody = data; },
    });
    requests.push({ method, path: reqPath, rawText, reqBytes: rawBuf ? rawBuf.length : 0, status, code: resBody?.code || null });
    return { status, body: resBody };
  }
  return { dir, dataDir, store, request, requests };
}

function compileRestoreDeskSessionHarness() {
  const src = readApp(SURFACE_REL);
  const decl = name => {
    const start = src.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `declaration not found: ${name}`);
    const end = src.indexOf('\n  }\n', start);
    assert.ok(end >= 0, `declaration end not found: ${name}`);
    return src.slice(start, end + 4);
  };
  const mounted = [];
  const mountedShapes = [];
  const state = {
    agenda: { activeAgendaId: null, activeTitle: null, hasSavedState: false, lastSavedAt: null, restoreInProgress: false, suppressDirty: false },
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      chatProtocol: { unobservedPreviousRun: false },
      threads: [],
      activeThreadId: null,
      threadDrafts: {},
      hudView: 'conversation',
      recentEngineId: null,
      authStatus: null,
      chatCardEntityId: null,
    },
    zoomTarget: 1,
    activeEntityId: null,
  };
  const elements = new Map();
  const makeView = (id, kind) => {
    const view = {
      id,
      kind,
      dataset: {},
      style: {},
      _boardSelectBound: false,
      addEventListener() {},
    };
    elements.set(id, view);
    return view;
  };
  const document = {
    querySelector: sel => {
      if (sel === '.egd-canvas-card, .egd-canvas-shape') return elements.size > 0 ? elements.values().next().value : null;
      return null;
    },
    querySelectorAll: sel => {
      if (sel === '.egd-canvas-card, .egd-canvas-shape') return [...elements.values()];
      return [];
    },
    getElementById: id => elements.get(id) || null,
  };
  const deps = {
    RecoveryState,
    MinimapLayout: {
      owningProjectionByView: projections => {
        const owners = new Map();
        for (const proj of Object.values(projections || {})) {
          for (const member of proj.members || []) {
            if (!owners.has(member.viewId)) owners.set(member.viewId, proj.id);
          }
        }
        return owners;
      },
      normalizeCollapsedIds: ids => (Array.isArray(ids) ? ids : []),
    },
    ChatState: {
      reconcileNativeThread: t => t,
      detachNativeThread: t => t,
      chatSpeechOnly: m => m || [],
    },
    document,
    state,
    surfaceZones: undefined,
    cloneJson: v => (v == null ? v : JSON.parse(JSON.stringify(v))),
    invalidateReviewContext() {},
    normalizeChatRequestProjectDraft: t => t,
    chatBindingNonce: () => 'nonce-1',
    spawnCodexChatCard: () => makeView('chat-card-1', 'chat'),
    retargetRestoredEntityId() {},
    applyPersistentEntityGeometry() {},
    mountBoardMember: (_proj, member) => {
      mounted.push(structuredClone(member));
      return makeView(member.viewId, 'card');
    },
    restoreShapeFromState: shape => {
      mountedShapes.push(structuredClone(shape));
      return makeView(shape.id, 'shape');
    },
    remapRestoredProjectionIds() {},
    refreshBoardRegion() {},
    selectBoardProjection() {},
    syncRestoredMemoReferences() {},
    setActiveEntity() {},
    applyCanvasZoom() {},
    applyCanvasPan() {},
    syncViewportAgendaRail() {},
    syncAllDeskWindowBoardMetadata() {},
    refreshDeskMinimap() {},
    restoreCanvasGroups() {},
    activeBoardProjection: () => null,
  };
  const code = `${decl('canRestoreDeskSnapshotIdentity')}\n${decl('restoreDeskSession')}\nreturn { restoreDeskSession };`;
  const { restoreDeskSession } = new Function(...Object.keys(deps), code)(...Object.values(deps));
  return { restoreDeskSession, state, mounted, mountedShapes, elements };
}

test('Section 5.1 (1): uncompacted snapshots return exact reference identity (===) with zero false positives', () => {
  assert.equal(RecoveryState.DESK_COMPACT_VERSION, 1);
  for (const nonPlain of [null, undefined, 0, 42, '', 'snapshot', true, false, [1, 2]]) {
    assert.equal(RecoveryState.isCompactedDeskSnapshot(nonPlain), false);
    assert.equal(RecoveryState.hydrateCompactedDeskSnapshot(nonPlain), nonPlain);
  }

  for (const boardCount of [1, 5, 20, 120]) {
    const snap = buildSyntheticDeskSnapshot(boardCount);
    const before = JSON.stringify(snap);
    assert.equal(RecoveryState.isCompactedDeskSnapshot(snap), false, `boards=${boardCount}`);
    const result = RecoveryState.hydrateCompactedDeskSnapshot(snap);
    assert.equal(result, snap, `boards=${boardCount}: must return exact same reference (===)`);
    assert.equal(JSON.stringify(result), before, `boards=${boardCount}: zero mutation`);
  }

  // Empty board + ghost missing member
  const emptyGhost = buildEmptyBoardGhostSnapshot();
  const emptyGhostBefore = JSON.stringify(emptyGhost);
  assert.equal(RecoveryState.isCompactedDeskSnapshot(emptyGhost), false);
  const emptyGhostOut = RecoveryState.hydrateCompactedDeskSnapshot(emptyGhost);
  assert.equal(emptyGhostOut, emptyGhost);
  assert.deepEqual(emptyGhostOut.boardProjections.projections['egd-board-empty-ghost'].source.cards, []);
  assert.equal(JSON.stringify(emptyGhostOut), emptyGhostBefore);

  // Empty board + addProjectionMember (unsaved new member)
  const emptyAdded = buildEmptyBoardAddedMemberSnapshot();
  const emptyAddedBefore = JSON.stringify(emptyAdded);
  assert.equal(RecoveryState.isCompactedDeskSnapshot(emptyAdded), false);
  const emptyAddedOut = RecoveryState.hydrateCompactedDeskSnapshot(emptyAdded);
  assert.equal(emptyAddedOut, emptyAdded);
  assert.deepEqual(emptyAddedOut.boardProjections.projections['egd-board-empty-add'].source.cards, []);
  assert.equal(JSON.stringify(emptyAddedOut), emptyAddedBefore);
});

test('Section 5.1 (2): manual _deskCompact v1 fixture (Tier 1 + Tier 2a + Tier 2b-Lossless + memo idMap + shapes) hydrates losslessly and strips _deskCompact', () => {
  const { original, compacted } = buildManualCompactedFixture();
  assert.equal(RecoveryState.isCompactedDeskSnapshot(compacted), true);
  assert.equal(RecoveryState.isCompactedDeskSnapshot(original), false);

  const compactedBefore = JSON.stringify(compacted);
  const hydrated = RecoveryState.hydrateCompactedDeskSnapshot(compacted);

  assert.notEqual(hydrated, compacted, 'compacted snapshot must return a new hydrated object');
  assert.equal(JSON.stringify(compacted), compactedBefore, 'input compacted object must not be mutated');
  assert.equal(Object.hasOwn(hydrated, '_deskCompact'), false, '_deskCompact marker must be completely removed');
  assert.equal(RecoveryState.isCompactedDeskSnapshot(hydrated), false);
  assert.equal(canonicalJsonEqual(hydrated, original), true, 'hydrated snapshot must be canonicalJsonEqual to original');
  assert.deepEqual(hydrated, original);

  const p1 = hydrated.boardProjections.projections['proj-1'];
  // Verify -0 normalization on card 0 and shape 0 where live.x === offset.x
  assert.equal(Object.is(p1.members[0].record.geometry.x, 0), true);
  assert.equal(Object.is(p1.members[0].record.geometry.y, 0), true);
  assert.equal(Object.is(p1.source.shapes[0].geometry.x, 0), true);
  // Verify Tier 2b-Lossless { g }, { g: null }, { noGeo: true }
  const m2 = p1.members.find(m => m.sourceId === 'src-card-2');
  const m3 = p1.members.find(m => m.sourceId === 'src-card-3');
  const m4 = p1.members.find(m => m.sourceId === 'src-card-4');
  assert.deepEqual(m2.record.geometry, { x: 40, y: 310, width: 300, height: 190 });
  assert.equal(m2.record.runtimeState.anchor.cardId, 'absent-card-99');
  assert.equal(m3.record.geometry, null);
  assert.equal(Object.hasOwn(m4.record, 'geometry'), false);
  // Verify memo opaque text was untouched while anchor cardId was inverse-remapped
  const m1 = p1.members.find(m => m.sourceId === 'src-card-1');
  assert.equal(m1.record.runtimeState.anchor.cardId, 'src-card-0');
  assert.equal(m1.record.runtimeState.text, 'Opaque text mentioning proj-1-member-0 must stay untouched.');
  // Verify missing ghost member stayed in members[] and was NOT injected into source.cards
  assert.equal(p1.members.some(m => m.sourceId === 'src-ghost-5' && m.record.type === 'missing'), true);
  assert.equal(p1.source.cards.some(c => c.id === 'src-ghost-5' || c.type === 'missing'), false);
  assert.equal(p1.source.cards.length, 5);
  assert.equal(p1.source.shapes.length, 2);
  // Verify source.cards entries are independent clones from members[].record
  assert.notEqual(p1.source.cards[0], p1.members[0].record);

  // Direct unit check on reconstructCompactedMemberRecord (-0 normalization + memo without runtimeState)
  const rebuiltZero = RecoveryState.reconstructCompactedMemberRecord(
    { id: 'v0', type: 'memo', geometry: { x: -0, y: 100, width: 10, height: 10 } },
    { offset: { x: 0, y: 100 }, idMap: { s0: 'v0' } },
    { sourceId: 's0', viewId: 'v0', kind: 'card' },
  );
  assert.equal(rebuiltZero.id, 's0');
  assert.equal(Object.is(rebuiltZero.geometry.x, 0), true);
  assert.equal(Object.is(rebuiltZero.geometry.y, 0), true);
  assert.equal(Object.hasOwn(rebuiltZero, 'runtimeState'), false);
});

test('Section 5.1 (3): Fail-Closed protection on invalid _deskCompact preserves raw backup and blocks overwrite on backup failure', () => {
  const { original, compacted } = buildManualCompactedFixture();

  const cases = [
    ['unsupported version v=2', () => { const c = structuredClone(compacted); c._deskCompact.v = 2; return c; }, 'UNSUPPORTED_COMPACT_VERSION'],
    ['unsupported version v=0', () => { const c = structuredClone(compacted); c._deskCompact.v = 0; return c; }, 'UNSUPPORTED_COMPACT_VERSION'],
    ['null _deskCompact', () => { const c = structuredClone(compacted); c._deskCompact = null; return c; }, 'UNSUPPORTED_COMPACT_VERSION'],
    ['array projections', () => { const c = structuredClone(compacted); c._deskCompact.projections = []; return c; }, 'UNSUPPORTED_COMPACT_VERSION'],
    ['unknown top-level compact key', () => { const c = structuredClone(compacted); c._deskCompact.future = 1; return c; }, 'INVALID_COMPACT_SPEC'],
    ['missing projection', () => { const c = structuredClone(compacted); c._deskCompact.projections['no-such-proj'] = { sourceCards: 'members' }; return c; }, 'COMPACT_PROJECTION_MISSING'],
    ['missing referenced live card', () => { const c = structuredClone(compacted); c.cards = c.cards.filter(card => card.id !== 'proj-1-member-0'); return c; }, 'COMPACT_LIVE_MISSING'],
    ['missing referenced live shape', () => { const c = structuredClone(compacted); c.shapes = []; return c; }, 'COMPACT_LIVE_MISSING'],
    ['out-of-bounds member index', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['999'] = 'live'; return c; }, 'COMPACT_LIVE_MISSING'],
    ['non-canonical member index', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['-1'] = 'live'; return c; }, 'INVALID_COMPACT_SPEC'],
    ['unknown member spec string', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = 'delta'; return c; }, 'INVALID_COMPACT_SPEC'],
    ['unknown member spec object', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = { patch: {} }; return c; }, 'INVALID_COMPACT_SPEC'],
    ['extra key on g spec', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = { g: { x: 1 }, extra: 1 }; return c; }, 'INVALID_COMPACT_SPEC'],
    ['non-object g value', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = { g: 42 }; return c; }, 'INVALID_COMPACT_SPEC'],
    ['noGeo false spec', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = { noGeo: false }; return c; }, 'INVALID_COMPACT_SPEC'],
    ['unknown sourceCards value', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].sourceCards = 'live'; return c; }, 'INVALID_COMPACT_SPEC'],
    ['unknown projection meta key', () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].extraMeta = true; return c; }, 'INVALID_COMPACT_SPEC'],
  ];

  for (const [label, makeBad, expectedError] of cases) {
    const bad = makeBad();
    const res = RecoveryState.hydrateCompactedDeskSnapshot(bad);
    assert.equal(res.unreadable, true, `${label}: must return unreadable: true`);
    assert.equal(res.compactError, expectedError, `${label}: compactError`);
  }

  // createDeskRecoveryStore.recover preserves raw bytes and never invokes restore on Fail-Closed
  for (const makeBad of [
    () => { const c = structuredClone(compacted); c._deskCompact.v = 2; return c; },
    () => { const c = structuredClone(compacted); c.cards = c.cards.filter(card => card.id !== 'proj-1-member-0'); return c; },
    () => { const c = structuredClone(compacted); c._deskCompact.projections['proj-1'].members['0'] = { bad: true }; return c; },
  ]) {
    const raw = JSON.stringify(makeBad());
    const values = new Map([['current-desk', raw]]);
    let id = 0;
    const store = RecoveryState.createDeskRecoveryStore({
      read: key => values.get(key) ?? null,
      write: (key, value) => { values.set(key, value); },
      listKeys: prefix => [...values.keys()].filter(k => k.startsWith(prefix)),
      makeId: () => String(++id),
      now: () => 1000,
    });
    let restoreCalls = 0;
    const recovered = store.recover(raw, () => { restoreCalls++; return true; });
    assert.equal(restoreCalls, 0, 'Fail-Closed snapshot must never reach restore callback');
    assert.equal(recovered.restored, false);
    assert.equal(recovered.protected, true);
    assert.ok(recovered.backupKey);
    assert.equal(store.get(recovered.backupKey).raw, raw, 'exact raw bytes must be preserved in backup');
    assert.equal(values.get('current-desk'), raw);

    // When backup write fails, recoveryProtected becomes true and blocks overwrite
    const failingStore = RecoveryState.createDeskRecoveryStore({
      read: () => null,
      write: () => {},
      listKeys: () => [],
      makeId: () => 'fail',
      now: () => 1000,
    });
    const blocked = failingStore.recover(raw, () => { restoreCalls++; return true; });
    assert.equal(restoreCalls, 0);
    assert.equal(blocked.restored, false);
    assert.equal(blocked.protected, true);
    assert.equal(blocked.backupKey, null);
    assert.equal(blocked.recoveryProtected, true);
    assert.equal(SurfaceState.canPersistDeskSession({ restoring: false, recoveryProtected: blocked.recoveryProtected }), false);
  }

  // Valid _deskCompact v1 passes through createDeskRecoveryStore.recover fully hydrated
  const validRaw = JSON.stringify(compacted);
  const validStore = RecoveryState.createDeskRecoveryStore({
    read: () => null,
    write: () => {},
    listKeys: () => [],
  });
  let seenByRestore = null;
  const okRes = validStore.recover(validRaw, snap => { seenByRestore = snap; return true; });
  assert.equal(okRes.restored, true);
  assert.equal(okRes.protected, false);
  assert.equal(okRes.backupKey, null);
  assert.equal(Object.hasOwn(seenByRestore, '_deskCompact'), false);
  assert.deepEqual(seenByRestore, original);
});

test('Section 5.1 (4): restoreGeneration, generation, reloadAfterImport, and restoreDeskSession hydrate 100% with zero capability flags', async t => {
  const { original, compacted } = buildManualCompactedFixture();
  const harness = createRealBridgeHarness(t);

  // Seed compacted v1 generation directly into SQLite DeskStore via HTTP PUT
  const seeded = await harness.request('PUT', '/v1/desk/current', {
    state: compacted,
    parentGeneration: null,
    reason: 'explicit',
  });
  assert.equal(seeded.status, 201);
  assert.equal(seeded.body.generation, 1);

  // Connect DeskStoreSync with NO capability flags at all
  const sync = RecoveryState.createDeskStoreSync({ request: harness.request });
  await sync.observeBridge({ deskStorageReady: true });

  // 1) generation(id)
  const gen = await sync.generation(1);
  assert.equal(Object.hasOwn(gen.state, '_deskCompact'), false);
  assert.deepEqual(gen.state, original);
  assert.equal(gen.preview.cardCount, original.cards.length);
  assert.equal(gen.preview.shapeCount, original.shapes.length);

  // 2) restoreGeneration(id)
  const restored = await sync.restoreGeneration(1);
  assert.equal(restored.restored, true);
  assert.equal(Object.hasOwn(restored.state, '_deskCompact'), false);
  assert.deepEqual(restored.state, original);

  // 3) reloadAfterImport({ desk: true })
  const reloaded = await sync.reloadAfterImport({ desk: true });
  assert.equal(reloaded.reloaded, true);
  assert.equal(Object.hasOwn(reloaded.state, '_deskCompact'), false);
  assert.deepEqual(reloaded.state, original);

  // Fail-Closed through store sync endpoints when bridge returns broken _deskCompact v2
  const badV2 = structuredClone(compacted);
  badV2._deskCompact.v = 2;
  const badSync = RecoveryState.createDeskStoreSync({
    request: async (method, reqPath) => {
      if (method === 'GET' && reqPath === '/v1/desk/current') return { status: 200, body: { generation: 5, lastImport: { at: 1 }, state: badV2 } };
      if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
      if (method === 'GET' && reqPath === '/v1/desk/generations/5') return { status: 200, body: { generation: 5, state: badV2 } };
      if (method === 'POST' && reqPath === '/v1/desk/restore') return { status: 201, body: { generation: 6, unchanged: false } };
      return { status: 404, body: {} };
    },
  });
  await badSync.observeBridge({ deskStorageReady: true });
  assert.deepEqual(await badSync.generation(5), { error: 'UNSUPPORTED_COMPACT_VERSION' });
  assert.deepEqual(await badSync.restoreGeneration(5), { error: 'UNSUPPORTED_COMPACT_VERSION' });
  assert.deepEqual(await badSync.reloadAfterImport({ desk: true }), { error: 'UNSUPPORTED_COMPACT_VERSION' });

  // 4) restoreDeskSession from overlay/JS/eg-desk-surface.uc.js (fresh restore + merge + Fail-Closed)
  const hFresh = compileRestoreDeskSessionHarness();
  assert.equal(hFresh.restoreDeskSession(compacted), true);
  assert.equal(Object.hasOwn(hFresh.state.boards, '_deskCompact'), false);
  assert.deepEqual(hFresh.state.boards, original.boardProjections);
  assert.equal(hFresh.mounted.length, original.cards.length);
  assert.equal(hFresh.mountedShapes.length, original.shapes.length);

  const hMerge = compileRestoreDeskSessionHarness();
  assert.equal(hMerge.restoreDeskSession(compacted, { merge: true }), true);
  assert.deepEqual(hMerge.state.boards.projections, original.boardProjections.projections);

  const hFail = compileRestoreDeskSessionHarness();
  assert.equal(hFail.restoreDeskSession(badV2), false);
  assert.equal(hFail.mounted.length, 0);
  assert.deepEqual(hFail.state.boards, { projections: {}, activeProjectionId: null });
  const badMissingLive = structuredClone(compacted);
  badMissingLive.cards = [];
  assert.equal(hFail.restoreDeskSession(badMissingLive), false);
  assert.equal(hFail.mounted.length, 0);
});

test('Pinned BASE_COMMIT (6e1d08c1) byte-identity and behavioral equivalence on uncompacted data via git show (no HEAD or branch refs)', gitOnly(async t => {
  assert.equal(execFileSync('git', ['rev-parse', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), BASE_COMMIT);

  // Extract BASE_COMMIT recovery module closure into a temp dir via git show
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-base-6e1d08c1-'));
  t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }));
  extractResourceTree(BASE_COMMIT, RECOVERY_REL, tmpBase);
  const baseRecovery = await import(pathToFileURL(path.join(tmpBase, 'EGDeskRecoveryState.sys.mjs')).href);

  // If STAGE1_COMMIT is pinned, also load STAGE1_COMMIT via git show and verify against BASE_COMMIT
  let stage1Recovery = RecoveryState;
  if (STAGE1_COMMIT) {
    assert.equal(execFileSync('git', ['rev-parse', `${STAGE1_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), STAGE1_COMMIT);
    execFileSync('git', ['merge-base', '--is-ancestor', BASE_COMMIT, STAGE1_COMMIT], { cwd: REPO_ROOT });
    const tmpStage1 = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-stage1-'));
    t.after(() => fs.rmSync(tmpStage1, { recursive: true, force: true }));
    extractResourceTree(STAGE1_COMMIT, RECOVERY_REL, tmpStage1);
    stage1Recovery = await import(pathToFileURL(path.join(tmpStage1, 'EGDeskRecoveryState.sys.mjs')).href);

    // Zero changes to write-path / server / capability / off-path files between BASE_COMMIT and STAGE1_COMMIT
    for (const rel of UNCHANGED_RELS) {
      assert.equal(gitShowApp(STAGE1_COMMIT, rel), gitShowApp(BASE_COMMIT, rel), `${rel} must be byte-identical to ${BASE_COMMIT}`);
    }
    const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, STAGE1_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' })
      .trim().split('\n').filter(Boolean).sort();
    assert.deepEqual(changed, [
      `apps/firefox-ui-demo/${SURFACE_REL}`,
      `apps/firefox-ui-demo/${RECOVERY_REL}`,
      path.relative(REPO_ROOT, fileURLToPath(import.meta.url)).split(path.sep).join('/'),
    ].sort());
  }

  // Verify zero changes to write-path functions in EGDeskRecoveryState.sys.mjs relative to BASE_COMMIT
  const baseRecSrc = gitShowApp(BASE_COMMIT, RECOVERY_REL);
  const curRecSrc = STAGE1_COMMIT ? gitShowApp(STAGE1_COMMIT, RECOVERY_REL) : readApp(RECOVERY_REL);
  const extractBlock = (src, startMarker, endMarker) => {
    const start = src.indexOf(startMarker);
    assert.ok(start >= 0, `start marker not found: ${startMarker}`);
    const end = src.indexOf(endMarker, start);
    assert.ok(end > start, `end marker not found: ${endMarker}`);
    return src.slice(start, end);
  };
  assert.equal(
    extractBlock(curRecSrc, 'export function storeSafeCopy(', '/** Month, day and time'),
    extractBlock(baseRecSrc, 'export function storeSafeCopy(', '/** Month, day and time'),
    'storeSafeCopy, deskLayoutKey, deskImportBody must be byte-identical to BASE_COMMIT',
  );
  assert.equal(
    extractBlock(curRecSrc, 'export const DESK_STORE_NOTICES =', 'export function createDeskStoreSync('),
    extractBlock(baseRecSrc, 'export const DESK_STORE_NOTICES =', 'export function createDeskStoreSync('),
    'DESK_STORE_NOTICES must be byte-identical to BASE_COMMIT',
  );
  assert.equal(
    extractBlock(curRecSrc, '  async function sendDesk(', '  async function generations('),
    extractBlock(baseRecSrc, '  async function sendDesk(', '  async function generations('),
    'sendDesk and saveDesk write paths must be byte-identical to BASE_COMMIT',
  );

  // Runtime saved-byte and behavioral identity on uncompacted snapshots (1, 5, 20, 120 boards + empty boards)
  const samples = [
    ['1-board', buildSyntheticDeskSnapshot(1)],
    ['5-boards', buildSyntheticDeskSnapshot(5)],
    ['20-boards', buildSyntheticDeskSnapshot(20)],
    ['120-boards', buildSyntheticDeskSnapshot(120)],
    ['empty-ghost', buildEmptyBoardGhostSnapshot()],
    ['empty-added', buildEmptyBoardAddedMemberSnapshot()],
  ];

  for (const [label, snap] of samples) {
    const raw = JSON.stringify(snap);
    assert.ok(Buffer.byteLength(raw) <= MAX_DESK_STATE_BYTES, `${label} fits within 4 MiB`);

    // 1) deskImportBody byte-identity
    const baseImport = baseRecovery.deskImportBody({ rawDesk: raw, agendaStore: { agendas: {}, meta: {} } });
    const curImport = stage1Recovery.deskImportBody({ rawDesk: raw, agendaStore: { agendas: {}, meta: {} } });
    assert.equal(JSON.stringify(curImport), JSON.stringify(baseImport), `${label}: deskImportBody bytes must match ${BASE_COMMIT}`);

    // 2) createDeskRecoveryStore.recover behavioral identity
    const runRecover = mod => {
      const seen = [];
      const vals = new Map();
      let seq = 0;
      const store = mod.createDeskRecoveryStore({
        read: k => vals.get(k) ?? null,
        write: (k, v) => vals.set(k, v),
        listKeys: p => [...vals.keys()].filter(k => k.startsWith(p)),
        makeId: () => String(++seq),
        now: () => 500,
      });
      const res = store.recover(raw, s => { seen.push(s); return true; });
      return { res, seenJson: JSON.stringify(seen) };
    };
    assert.deepEqual(runRecover(stage1Recovery), runRecover(baseRecovery), `${label}: recover must match ${BASE_COMMIT}`);

    // 3) Real SQLite + HTTP saveDesk / generation / restoreGeneration / reloadAfterImport byte-identity
    const fixedNow = () => 1730001000000;
    const hBase = createRealBridgeHarness(t, { now: fixedNow });
    const hCur = createRealBridgeHarness(t, { now: fixedNow });
    const syncBase = baseRecovery.createDeskStoreSync({ request: hBase.request, now: fixedNow });
    const syncCur = stage1Recovery.createDeskStoreSync({ request: hCur.request, now: fixedNow });
    await syncBase.observeBridge({ deskStorageReady: true });
    await syncCur.observeBridge({ deskStorageReady: true });

    const rBase = await syncBase.saveDesk(snap, { reason: 'autosave' });
    const rCur = await syncCur.saveDesk(snap, { reason: 'autosave' });
    assert.deepEqual(rCur, rBase, `${label}: saveDesk result must match ${BASE_COMMIT}`);

    const putBase = hBase.requests.at(-1);
    const putCur = hCur.requests.at(-1);
    assert.equal(putCur.rawText, putBase.rawText, `${label}: PUT wire bytes must match ${BASE_COMMIT}`);
    assert.equal(putCur.reqBytes, putBase.reqBytes);

    const curRowBase = hBase.store.current();
    const curRowCur = hCur.store.current();
    assert.equal(curRowCur.bytes, curRowBase.bytes);
    assert.equal(curRowCur.stateHash, curRowBase.stateHash);
    assert.equal(JSON.stringify(curRowCur.state), JSON.stringify(curRowBase.state));

    assert.equal(JSON.stringify(await syncCur.generation(1)), JSON.stringify(await syncBase.generation(1)), `${label}: generation()`);
    assert.equal(JSON.stringify(await syncCur.restoreGeneration(1)), JSON.stringify(await syncBase.restoreGeneration(1)), `${label}: restoreGeneration()`);
    assert.equal(JSON.stringify(await syncCur.reloadAfterImport({ desk: true })), JSON.stringify(await syncBase.reloadAfterImport({ desk: true })), `${label}: reloadAfterImport()`);
  }

  // Corrupt JSON recover identity
  const corrupt = '{ broken json';
  const runCorrupt = mod => {
    const vals = new Map();
    const store = mod.createDeskRecoveryStore({
      read: k => vals.get(k) ?? null,
      write: (k, v) => vals.set(k, v),
      listKeys: p => [...vals.keys()].filter(k => k.startsWith(p)),
      makeId: () => '1',
      now: () => 500,
    });
    return { res: store.recover(corrupt, () => true), entries: [...vals.entries()] };
  };
  assert.deepEqual(runCorrupt(stage1Recovery), runCorrupt(baseRecovery), 'corrupt recover must match BASE_COMMIT');
}));

test('Static invariants: V9 hook scope, onCodexChange first line, zero new user strings, zero new flags', () => {
  const surface = readApp(SURFACE_REL);
  assert.deepEqual(scopeProblems(surface).problems, []);
  const onCodexIdx = surface.indexOf('const onCodexChange = () => {');
  assert.ok(onCodexIdx > 0);
  const firstLineAfter = surface.slice(onCodexIdx).split('\n')[1].trim();
  assert.equal(firstLineAfter, 'refreshDecisionOnTurnEnd();');

  assert.deepEqual(Object.keys(RecoveryState.DESK_STORE_NOTICES), [
    'importFailed', 'importSkipped', 'deskTooLarge', 'deskPrivate', 'deskFailed', 'boardFailed',
  ]);
  assert.doesNotMatch(readApp('helper/codex-bridge-server.mjs'), /EGDESK_DESK_AUTOSAVE_COMPACT|deskAutosaveCompact/);
  assert.doesNotMatch(readApp('helper/egdesk-real-engine-check.mjs'), /EGDESK_DESK_AUTOSAVE_COMPACT/);
});
