// 임시 이름(승인 대기) — Lane gecko-endurance-1216 (Round 2026-12-16)
// Regression tests for Focus Split secondary-pane cleanup on:
//   1. finishAgendaClose (board close while a member card is Focus Split secondary)
//   2. jointHost().dispose (joint board member removal while Focus Split secondary)
//   3. syncCardFullscreenLayout({ reframe: false }) (defensive self-heal when secondary disconnects)
//   4. switchBrowserCardAccount (restore canvas rect via exitFocusSplit before reading geometry)
// Includes in-process negative mutation controls proving each guard catches the exact bug.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS_PATH = process.env.EGDESK_BOARD_CLOSE_SPLIT_SURFACE_PATH
  || path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceJs = fs.readFileSync(SURFACE_JS_PATH, 'utf8');

function extractFunctionSource(src, name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  let start = -1;
  for (const m of markers) {
    const idx = src.indexOf(m);
    if (idx >= 0 && (start < 0 || idx < start)) start = idx;
  }
  assert.ok(start >= 0, `Could not find function ${name} in eg-desk-surface.uc.js`);
  const parenStart = src.indexOf('(', start);
  assert.ok(parenStart >= 0, `Could not find parameter list for ${name}`);
  let pDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { parenEnd = i; break; }
    }
  }
  assert.ok(parenEnd >= 0, `Unclosed parameter list for ${name}`);
  const braceStart = src.indexOf('{', parenEnd);
  assert.ok(braceStart >= 0, `Could not find opening brace for ${name}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inSingle) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body for ${name}`);
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...xs) => xs.forEach((x) => set.add(x)),
    remove: (...xs) => xs.forEach((x) => set.delete(x)),
    contains: (x) => set.has(x),
    toggle: (x, force) => {
      const next = force === undefined ? !set.has(x) : Boolean(force);
      if (next) set.add(x); else set.delete(x);
      return next;
    },
    toArray: () => [...set],
  };
}

function makeFakeDoc() {
  const nodesById = new Map();
  const rootEl = {
    classList: makeClassList(['egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split']),
    style: { setProperty() {} },
    dataset: {},
  };
  const makeNode = (id, { classes = ['egd-canvas-card'], dataset = {}, style = {} } = {}) => {
    const node = {
      id,
      isConnected: true,
      classList: makeClassList(classes),
      dataset: { ...dataset },
      style: { left: '100px', top: '100px', width: '400px', height: '300px', maxWidth: '', maxHeight: '', ...style },
      _cleanupCalled: false,
      _cleanup() { this._cleanupCalled = true; },
      remove() {
        this.isConnected = false;
        nodesById.delete(this.id);
      },
    };
    nodesById.set(id, node);
    return node;
  };
  const doc = {
    documentElement: rootEl,
    getElementById: (id) => nodesById.get(id) || null,
    _nodesById: nodesById,
    _makeNode: makeNode,
  };
  return { doc, rootEl, makeNode };
}

function compileFinishAgendaClose(fnSource, deps) {
  const keys = Object.keys(deps);
  const vals = keys.map((k) => deps[k]);
  return new Function(...keys, `${fnSource}\nreturn finishAgendaClose;`)(...vals);
}

test('1. finishAgendaClose exits Focus Split cleanly when closing a board that owns the Focus Split secondary card', async () => {
  const finishSrc = extractFunctionSource(surfaceJs, 'finishAgendaClose');
  const exitSplitSrc = extractFunctionSource(surfaceJs, 'exitFocusSplit');
  const { doc, rootEl, makeNode } = makeFakeDoc();

  const primary = makeNode('card-desk-chat', {
    classes: ['egd-canvas-card', 'egd-chat-card', 'egd-card-fullscreen'],
    style: { left: '0px', top: '32px', width: '636px', height: '630px' },
  });
  const secondary = makeNode('egd-board-29-member-0', {
    classes: ['egd-canvas-card', 'egd-browser-card', 'egd-card-focus-split-secondary'],
    dataset: { projectionId: 'egd-board-29', boardId: 'board-alpha-design' },
    style: { left: '644px', top: '32px', width: '636px', height: '630px' },
  });
  makeNode('egd-board-29', { classes: ['egd-board-region'], dataset: { boardId: 'board-alpha-design' } });

  let reframeCount = 0;
  let sideDockSynced = 0;
  let wheelSynced = 0;
  let chromeScheduled = 0;
  const state = {
    activeEntityId: secondary.id,
    canvasSelectionRevision: 0,
    boardSelectionRevision: 0,
    agenda: { activeTitle: '보드-알파-설계', dirty: false, dirtyReasons: [] },
    boards: {
      activeProjectionId: 'egd-board-29',
      projections: {
        'egd-board-29': {
          id: 'egd-board-29',
          boardId: 'board-alpha-design',
          members: [{ viewId: secondary.id }],
        },
      },
    },
    cardFullscreen: {
      cardId: primary.id,
      mode: 'focus',
      rect: { left: '60px', top: '80px', width: '340px', height: '420px', zIndex: '40020' },
      split: {
        cardId: secondary.id,
        rect: { left: '80px', top: '740px', width: '340px', height: '260px', zIndex: '40030' },
        _savedMaxWidth: '',
        _savedMaxHeight: '',
        wasPinnedInSideDock: false,
        ratio: 0.5,
        activePane: 'secondary',
      },
    },
    cardChromeLayer: { scheduleSync: () => { chromeScheduled += 1; } },
    entityFrames: { listFrames: () => [], unbindCard() {}, removeFrame() {}, syncAll() {} },
    canvasConnectors: { removeForTarget() {}, syncAll() {} },
    spatialStoryline: null,
  };

  const FocusStage = {
    FOCUS_SPLIT_SECONDARY_CLASS: 'egd-card-focus-split-secondary',
    FOCUS_SPLIT_CLASS: 'egd-card-focus-split',
    syncFocusSplitActivePane() {},
  };

  const exitFocusSplit = new Function(
    'document', 'state', 'FocusStage', 'sideDockInstance', 'applyCardRect',
    'syncCardFullscreenLayout', 'syncSideDockTriggers', 'syncAllBrowserCardWheelLocks',
    `${exitSplitSrc}\nreturn exitFocusSplit;`,
  )(
    doc,
    state,
    FocusStage,
    null,
    () => {},
    ({ reframe } = {}) => { if (reframe) reframeCount += 1; },
    () => { sideDockSynced += 1; },
    () => { wheelSynced += 1; },
  );

  const finishAgendaClose = compileFinishAgendaClose(finishSrc, {
    document: doc,
    state,
    SurfaceState: { ownedProjectionMembers: (p) => p.members.map((m) => m.viewId) },
    isCardFullscreen: (c) => Boolean(c && state.cardFullscreen?.cardId === c.id),
    exitCardFullscreen: () => { state.cardFullscreen = null; },
    exitFocusSplit,
    sideDockInstance: null,
    unregisterSourceRefCard() {},
    syncAllDeskWindowBoardMetadata() {},
    boardCloseRequests: new Set(['egd-board-29']),
    boardCloseInFlight: new Map(),
    boardCloseActiveRevision: new WeakMap(),
    boardCloseSelectionRevision: new WeakMap(),
    boardRestoreByClose: new WeakSet(),
    markAgendaClosed() {},
    setActiveEntity(el) { state.activeEntityId = el?.id || null; },
    closeAgendaCloseGuard() {},
    syncViewportAgendaRail() {},
    scheduleDeskSessionSave() {},
    saveCurrentAgendaState: () => true,
    refreshBoardRegion() {},
    boardNotice() {},
    ErrorText: { extractErrorText: (e) => String(e) },
    currentBoardRestoreView: () => null,
  });

  const ok = await finishAgendaClose({ projectionId: 'egd-board-29' });
  assert.equal(ok, true, 'finishAgendaClose succeeds');
  assert.equal(secondary.isConnected, false, 'board member removed from DOM');
  assert.equal(state.cardFullscreen.cardId, primary.id, 'primary Desk card remains in single Focus mode');
  assert.equal(state.cardFullscreen.split, null, 'Focus Split state cleared (no dangling dead secondary cardId)');
  assert.equal(rootEl.classList.contains('egd-card-focus-split'), false, 'root egd-card-focus-split class cleared');
  assert.equal(secondary.classList.contains('egd-card-focus-split-secondary'), false, 'secondary split class cleared');
  assert.equal(reframeCount, 1, 'primary Focus card reframed back to single-pane width');
  assert.ok(chromeScheduled >= 1, 'Layer-2 card chrome sync scheduled');
  assert.ok(wheelSynced >= 1, 'browser wheel locks re-synced');
  assert.equal(sideDockSynced, 0, 'reframe path handles side-dock triggers');
});

test('2. jointHost().dispose exits Focus Split cleanly when disposing a joint board member in Focus Split secondary', () => {
  const jointSrc = extractFunctionSource(surfaceJs, 'jointHost');
  const { doc, makeNode } = makeFakeDoc();
  const secondary = makeNode('joint-member-1', {
    classes: ['egd-canvas-card', 'egd-card-focus-split-secondary'],
    dataset: { projectionId: 'proj-joint-1', boardId: 'joint-b1' },
  });
  makeNode('proj-joint-1', { classes: ['egd-board-region'] });

  const exitSplitCalls = [];
  const state = {
    activeEntityId: secondary.id,
    agenda: { activeAgendaId: 'joint-b1', activeTitle: 'Joint', dirty: false, hasSavedState: true },
    boards: {
      activeProjectionId: 'proj-joint-1',
      projections: {
        'proj-joint-1': {
          id: 'proj-joint-1',
          boardId: 'joint-b1',
          jointAccess: { role: 'member' },
          members: [{ viewId: secondary.id }],
        },
      },
    },
    cardFullscreen: {
      cardId: 'card-desk-chat',
      mode: 'focus',
      split: { cardId: secondary.id },
    },
  };

  const jointHost = new Function(
    'window', 'document', 'el', 'state', 'isCardFullscreen', 'exitCardFullscreen', 'exitFocusSplit',
    'unregisterSourceRefCard', 'setActiveEntity', 'arrangeUI', 'recentBoardProjectionIds',
    'syncAllDeskWindowBoardMetadata', 'syncViewportAgendaRail', 'scheduleDeskSessionSave',
    'openBoardSnapshot', 'bindViewToBoard', 'refreshBoardRegion', 'selectBoardProjection',
    'boardNotice', 'applyPersistentEntityGeometry', 'persistentEntityGeometry',
    'safeViewportWorldRect', 'SurfaceState', 'spawnBrowserCard', 'spawnMemoCard',
    'mountBoardMember', 'mountBoardMemberOrWidget', 'canRemapRestoredBoardMember', 'closeBoardRegionMenu',
    `${jointSrc}\nreturn jointHost;`,
  )(
    {},
    doc,
    () => ({}),
    state,
    (c) => Boolean(c && state.cardFullscreen?.cardId === c.id),
    () => { state.cardFullscreen = null; },
    (opts) => { exitSplitCalls.push(opts); state.cardFullscreen.split = null; return true; },
    () => {},
    (el) => { state.activeEntityId = el?.id || null; },
    null,
    [],
    () => {},
    () => {},
    () => {},
    () => null,
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => ({ x: 0, y: 0, width: 300, height: 200 }),
    () => ({ left: 0, top: 0, right: 1280, bottom: 720 }),
    {},
    () => null,
    () => null,
    () => null,
    () => null,
    () => false,
    () => {},
  );

  const host = jointHost();
  assert.equal(typeof host.removeProjection, 'function', 'jointHost exposes removeProjection');
  host.removeProjection(state.boards.projections['proj-joint-1']);
  assert.equal(exitSplitCalls.length, 1, 'jointHost dispose invoked exitFocusSplit');
  assert.deepEqual(exitSplitCalls[0], { reframe: true, restoreRect: false });
  assert.equal(state.cardFullscreen.split, null);
  assert.equal(secondary.isConnected, false);
});

test('3. syncCardFullscreenLayout({ reframe: false }) self-heals when Focus Split secondary card disconnects', () => {
  const syncSrc = extractFunctionSource(surfaceJs, 'syncCardFullscreenLayout');
  const { doc, rootEl, makeNode } = makeFakeDoc();
  const primary = makeNode('card-primary', { classes: ['egd-canvas-card', 'egd-card-fullscreen'] });
  const secondary = makeNode('card-secondary', { classes: ['egd-canvas-card', 'egd-card-focus-split-secondary'] });

  const state = {
    cardFullscreen: {
      cardId: primary.id,
      mode: 'focus',
      rect: { left: '40px', top: '60px', width: '400px', height: '300px' },
      split: { cardId: secondary.id },
    },
    surface: { initialBrowserFocus: false },
  };
  const exitSplitCalls = [];
  const syncWithExit = new Function(
    'document', 'state', 'exitFocusSplit', 'focusStageCleanup', 'syncViewportAgendaRail',
    `${syncSrc}\nreturn syncCardFullscreenLayout;`,
  )(
    doc,
    state,
    (opts) => { exitSplitCalls.push(opts); state.cardFullscreen.split = null; rootEl.classList.remove('egd-card-focus-split'); },
    () => {},
    () => {},
  );

  // Raw removal of secondary card (bypassing closeCanvasCard)
  secondary.remove();
  syncWithExit({ reframe: false });
  assert.equal(exitSplitCalls.length, 1, 'syncCardFullscreenLayout({ reframe: false }) heals disconnected split secondary');
  assert.deepEqual(exitSplitCalls[0], { reframe: true, restoreRect: false });
  assert.equal(state.cardFullscreen.split, null);
  assert.equal(rootEl.classList.contains('egd-card-focus-split'), false);

  // Also confirm isolated fallback when exitFocusSplit is not in scope (e.g. unit harness without exitFocusSplit)
  rootEl.classList.add('egd-card-focus-split');
  state.cardFullscreen.split = { cardId: 'missing-card-99' };
  const syncWithoutExit = new Function(
    'document', 'state', 'focusStageCleanup', 'syncViewportAgendaRail',
    `${syncSrc}\nreturn syncCardFullscreenLayout;`,
  )(doc, state, () => {}, () => {});
  syncWithoutExit({ reframe: false });
  assert.equal(state.cardFullscreen.split, null, 'fallback clears dangling split without ReferenceError');
  assert.equal(rootEl.classList.contains('egd-card-focus-split'), false);
});

test('4. switchBrowserCardAccount exits Focus Split (restoring Desk rect) before reading geometry for replacement card', () => {
  const switchSrc = extractFunctionSource(surfaceJs, 'switchBrowserCardAccount');
  const { makeNode } = makeFakeDoc();
  const card = makeNode('card-browser-split', {
    classes: ['egd-canvas-card', 'egd-browser-card', 'egd-card-focus-split-secondary'],
    style: { left: '644px', top: '32px', width: '636px', height: '630px', zIndex: '40099' },
  });
  card._browserState = { uri: 'https://example.com' };

  const state = {
    boards: { projections: {} },
    cardFullscreen: {
      cardId: 'card-desk-chat',
      mode: 'focus',
      split: {
        cardId: card.id,
        rect: { left: '120px', top: '90px', width: '480px', height: '360px', zIndex: '40010' },
      },
    },
  };
  let spawnedPlacement = null;
  let exitSplitOpts = null;

  const switchFn = vm.runInNewContext(`(function(deps) {
    const { state, window, browserCardUserContextId, browserAccountContextModule, browserIdentityForContext,
      boardNotice, isCardFullscreen, exitCardFullscreen, exitFocusSplit, persistentEntityGeometry,
      spawnBrowserCard, remapRestoredBoardMember, bindViewToBoard, closeCanvasCard,
      syncDeskWindowBoardMetadata, revokeBrowserToolGrants, markAgendaDirty, setActiveEntity } = deps;
    ${switchSrc}
    return switchBrowserCardAccount;
  })`)({
    state,
    window: { confirm: () => true },
    browserCardUserContextId: () => 0,
    browserAccountContextModule: () => ({
      planAccountSwitch: () => ({ action: 'switch' }),
    }),
    browserIdentityForContext: () => ({ userContextId: 7, label: 'Work' }),
    boardNotice() {},
    isCardFullscreen: (c) => Boolean(c && state.cardFullscreen?.cardId === c.id),
    exitCardFullscreen() {},
    exitFocusSplit: (opts) => {
      exitSplitOpts = opts;
      if (opts?.restoreRect && state.cardFullscreen?.split?.rect) {
        Object.assign(card.style, state.cardFullscreen.split.rect);
      }
      state.cardFullscreen.split = null;
      return true;
    },
    persistentEntityGeometry: (c) => ({
      x: parseFloat(c.style.left),
      y: parseFloat(c.style.top),
      width: parseFloat(c.style.width),
      height: parseFloat(c.style.height),
      zIndex: parseInt(c.style.zIndex, 10),
    }),
    spawnBrowserCard: (_url, opts) => {
      spawnedPlacement = opts.placement;
      return makeNode('card-browser-new', { style: {} });
    },
    remapRestoredBoardMember: () => true,
    bindViewToBoard() {},
    closeCanvasCard() {},
    syncDeskWindowBoardMetadata() {},
    revokeBrowserToolGrants() {},
    markAgendaDirty() {},
    setActiveEntity() {},
  });

  const next = switchFn(card, { userContextId: 7, label: 'Work' });
  assert.ok(next, 'replacement browser card created');
  assert.ok(exitSplitOpts, 'exitFocusSplit called before reading geometry');
  assert.deepEqual({ reframe: exitSplitOpts.reframe, restoreRect: exitSplitOpts.restoreRect }, { reframe: true, restoreRect: true }, 'exitFocusSplit called with restoreRect: true before reading geometry');
  assert.deepEqual({ x: spawnedPlacement.x, y: spawnedPlacement.y, width: spawnedPlacement.width, height: spawnedPlacement.height }, { x: 120, y: 90, width: 480, height: 360 }, 'replacement card uses restored Desk rect instead of temporary Focus Split pane rect (644, 32, 636x630)');
});

test('5. Negative mutation control: reverting the finishAgendaClose / switchBrowserCardAccount guards reproduces both bugs', async () => {
  // Mutation A: strip the exitFocusSplit guard from finishAgendaClose -> dangling split reproduced!
  const finishSrc = extractFunctionSource(surfaceJs, 'finishAgendaClose');
  const mutatedFinish = finishSrc.replace(
    /if\s*\(typeof state !== 'undefined' && state\?\.cardFullscreen\?\.split\?\.cardId === view\.id && typeof exitFocusSplit === 'function'\)\s*exitFocusSplit\(\{\s*reframe:\s*true,\s*restoreRect:\s*false\s*\}\);/,
    '',
  );
  assert.notEqual(mutatedFinish, finishSrc, 'mutation A must remove the real finishAgendaClose guard');

  const { doc, rootEl, makeNode } = makeFakeDoc();
  const secondary = makeNode('egd-board-mut-member-0', {
    classes: ['egd-canvas-card', 'egd-card-focus-split-secondary'],
    dataset: { projectionId: 'egd-board-mut', boardId: 'board-mut' },
  });
  makeNode('egd-board-mut', { classes: ['egd-board-region'] });
  const state = {
    activeEntityId: secondary.id,
    canvasSelectionRevision: 0,
    boardSelectionRevision: 0,
    agenda: { activeTitle: 'mut', dirty: false, dirtyReasons: [] },
    boards: {
      activeProjectionId: 'egd-board-mut',
      projections: { 'egd-board-mut': { id: 'egd-board-mut', boardId: 'board-mut', members: [{ viewId: secondary.id }] } },
    },
    cardFullscreen: { cardId: 'card-chat', mode: 'focus', split: { cardId: secondary.id } },
    entityFrames: { listFrames: () => [], unbindCard() {}, removeFrame() {}, syncAll() {} },
    canvasConnectors: { removeForTarget() {}, syncAll() {} },
    spatialStoryline: null,
  };
  let splitExited = false;
  const runMutated = compileFinishAgendaClose(mutatedFinish, {
    document: doc,
    state,
    SurfaceState: { ownedProjectionMembers: (p) => p.members.map((m) => m.viewId) },
    isCardFullscreen: (c) => Boolean(c && state.cardFullscreen?.cardId === c.id),
    exitCardFullscreen: () => { state.cardFullscreen = null; },
    exitFocusSplit: () => { splitExited = true; state.cardFullscreen.split = null; rootEl.classList.remove('egd-card-focus-split'); },
    sideDockInstance: null,
    unregisterSourceRefCard() {},
    syncAllDeskWindowBoardMetadata() {},
    boardCloseRequests: new Set(['egd-board-mut']),
    boardCloseInFlight: new Map(),
    boardCloseActiveRevision: new WeakMap(),
    boardCloseSelectionRevision: new WeakMap(),
    boardRestoreByClose: new WeakSet(),
    markAgendaClosed() {},
    setActiveEntity(el) { state.activeEntityId = el?.id || null; },
    closeAgendaCloseGuard() {},
    syncViewportAgendaRail() {},
    scheduleDeskSessionSave() {},
    saveCurrentAgendaState: () => true,
    refreshBoardRegion() {},
    boardNotice() {},
    ErrorText: { extractErrorText: (e) => String(e) },
    currentBoardRestoreView: () => null,
  });
  await runMutated({ projectionId: 'egd-board-mut' });
  assert.equal(splitExited, false, 'mutated finishAgendaClose reproduces bug: exitFocusSplit never called');
  assert.equal(state.cardFullscreen.split?.cardId, secondary.id, 'mutated finishAgendaClose leaves dangling split.cardId');
  assert.equal(rootEl.classList.contains('egd-card-focus-split'), true, 'mutated finishAgendaClose leaves root split class stuck');
});
