// Wave 15 Multi-Card Stress / Minimap / Undo-Redo / Cold-Restart Fixes (Cycle AT Fix)
// Permanent regression suite + mutation/negative controls for W15-01..W15-08 under default production flags.
// 임시 이름(승인 대기)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(DEMO_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = fs.readFileSync(path.join(DEMO_DIR, 'overlay', 'CSS', 'eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMark, endMark) {
  const from = src.indexOf(startMark);
  assert.ok(from >= 0, `found start marker: ${startMark}`);
  const to = src.indexOf(endMark, from + startMark.length);
  assert.ok(to > from, `found end marker: ${endMark}`);
  return src.slice(from, to);
}

function extractTopLevelFn(src, name) {
  const re = new RegExp(`^  (?:async )?function ${name}\\(`, 'm');
  const m = re.exec(src);
  assert.ok(m, `found top-level function ${name}`);
  const start = m.index;
  let i = src.indexOf('(', start);
  let pDepth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { i += 1; break; }
    }
  }
  i = src.indexOf('{', i);
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

function rectOverlapArea(a, b) {
  const ow = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oh = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ow * oh;
}

// ---------------------------------------------------------------------------
// 1. W15-01 [P0]: rectOf subtracts content-box border/padding -> 0px Cmd+Z swell & 0px Cmd+Shift+Z Redo drift
// ---------------------------------------------------------------------------
test('W15-01 [P0]: rectOf avoids content-box border inflation on Cmd+Z / Cmd+Shift+Z while keeping border-box Chat min-height clamp', () => {
  const rectOfSrc = sliceBetween(surfaceJs, '    const rectOf = node => {', '    // W10-07:');

  const makeCard = ({ id, x, y, styleW, styleH, boxSizing = 'content-box', border = 1, minW = 0, minH = 0 }) => {
    const card = {
      id,
      isConnected: true,
      classList: { contains: c => c === 'egd-canvas-card' },
      style: { left: `${x}px`, top: `${y}px`, width: `${styleW}px`, height: `${styleH}px` },
      get offsetWidth() {
        const w = Math.max(parseFloat(this.style.width) || 0, minW);
        return boxSizing === 'content-box' ? w + border * 2 : w;
      },
      get offsetHeight() {
        const h = Math.max(parseFloat(this.style.height) || 0, minH);
        return boxSizing === 'content-box' ? h + border * 2 : h;
      },
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({
            boxSizing,
            borderLeftWidth: `${border}px`,
            borderRightWidth: `${border}px`,
            borderTopWidth: `${border}px`,
            borderBottomWidth: `${border}px`,
            paddingLeft: '0px',
            paddingRight: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
          }),
        },
      },
    };
    return card;
  };

  const persistentEntityGeometry = node => ({
    x: parseFloat(node.style.left) || 0,
    y: parseFloat(node.style.top) || 0,
    width: parseFloat(node.style.width) || 0,
    height: parseFloat(node.style.height) || 0,
  });
  const applyGeom = (node, g) => {
    if (Number.isFinite(g.x)) node.style.left = `${Math.round(g.x)}px`;
    if (Number.isFinite(g.y)) node.style.top = `${Math.round(g.y)}px`;
    if (Number.isFinite(g.width)) node.style.width = `${Math.round(g.width)}px`;
    if (Number.isFinite(g.height)) node.style.height = `${Math.round(g.height)}px`;
  };

  const runScenario = (src) => {
    const rectOf = new Function('persistentEntityGeometry', 'isCardFullscreen', 'CanvasLayout', `${src}\nreturn rectOf;`)(
      persistentEntityGeometry,
      () => false,
      CanvasLayout,
    );
    const cards = [
      makeCard({ id: 'widget-13', x: 120, y: 1180, styleW: 380, styleH: 320 }),
      makeCard({ id: 'terminal-12', x: 560, y: 1180, styleW: 380, styleH: 320, minW: 400 }),
      makeCard({ id: 'file-5', x: 1000, y: 1180, styleW: 380, styleH: 320 }),
      makeCard({ id: 'browser-7', x: 1720, y: 1180, styleW: 420, styleH: 320 }),
      makeCard({ id: 'memo-15', x: 1020, y: 1200, styleW: 260, styleH: 170 }),
    ];
    const byId = new Map(cards.map(c => [c.id, c]));
    const readLiveRect = id => rectOf(byId.get(id));
    const history = CanvasLayout.createLayoutHistory();
    const initialOffsetW = new Map(cards.map(c => [c.id, c.offsetWidth]));
    const initialOffsetH = new Map(cards.map(c => [c.id, c.offsetHeight]));

    const step = history.startGesture('move', cards.map(c => ({ id: c.id, rect: rectOf(c) })));
    for (const c of cards) applyGeom(c, { x: parseFloat(c.style.left) + 140, y: parseFloat(c.style.top) + 90 });
    assert.equal(step.commit(cards.map(c => ({ id: c.id, rect: rectOf(c) }))), true);

    const undoRes = history.undo(readLiveRect);
    assert.equal(undoRes.status, 'undone');
    for (const item of undoRes.rects) applyGeom(byId.get(item.id), item);
    const maxSwellW = Math.max(...cards.map(c => Math.abs(c.offsetWidth - initialOffsetW.get(c.id))));
    const maxSwellH = Math.max(...cards.map(c => Math.abs(c.offsetHeight - initialOffsetH.get(c.id))));

    const redoRes = history.redo(readLiveRect);
    if (redoRes.status === 'redone') {
      for (const item of redoRes.rects) applyGeom(byId.get(item.id), item);
    }
    const chatCard = makeCard({ id: 'chat-2', x: 100, y: 100, styleW: 360, styleH: 380, boxSizing: 'border-box', minH: 420 });
    return { maxSwellW, maxSwellH, redoRes, widgetStyleW: byId.get('widget-13').style.width, chatRect: rectOf(chatCard) };
  };

  const fixed = runScenario(rectOfSrc);
  assert.equal(fixed.maxSwellW, 0, 'Cmd+Z produces 0px rendered width swell across all 5 content-box cards');
  assert.equal(fixed.maxSwellH, 0, 'Cmd+Z produces 0px rendered height swell across all 5 content-box cards');
  assert.equal(fixed.widgetStyleW, '380px', 'widget style.width remains untouched at 380px');
  assert.equal(fixed.redoRes.status, 'redone', 'Cmd+Shift+Z Redo succeeds with zero stale skip');
  assert.equal(fixed.chatRect.height, 420, 'Wave 14 W14-03 border-box Chat CSS min-height 420px clamp preserved');

  // Negative/mutation control: legacy offsetWidth/offsetHeight without content-box subtraction reproduces P0 swell + stale Redo
  const legacyRectOf = `
    const rectOf = node => {
      if (!node?.isConnected) return null;
      const geom = persistentEntityGeometry(node);
      if (geom && node.classList?.contains?.('egd-canvas-card') && !isCardFullscreen(node) && !node._sideDockSnapshot) {
        const ow = Number(node.offsetWidth) || 0;
        const oh = Number(node.offsetHeight) || 0;
        if (ow > geom.width) geom.width = Math.round(ow);
        if (oh > geom.height) geom.height = Math.round(oh);
      }
      return CanvasLayout.toWorldRect(geom);
    };`;
  const broken = runScenario(legacyRectOf);
  assert.equal(broken.maxSwellW, 2, 'negative control confirms legacy rectOf swelled content-box cards by +2px on Cmd+Z');
  assert.equal(broken.redoRes.status, 'stale', 'negative control confirms legacy rectOf broke Cmd+Shift+Z Redo (stale)');
  assert.equal(broken.redoRes.staleIds.length, 5);
});

// ---------------------------------------------------------------------------
// 2. W15-02 [P1]: clearCanvasEntitiesForRestore clears Spatial Briefs & restoreDeskSession preserves Bridge-backed Chat threads
// ---------------------------------------------------------------------------
test('W15-02 [P1]: clearCanvasEntitiesForRestore clears Spatial Briefs (0 leaks) and restoreDeskSession preserves mid-session Chat thread messages', async () => {
  // Part A: clearCanvasEntitiesForRestore clears Spatial Briefs across board switches
  const clearSrc = extractTopLevelFn(surfaceJs, 'clearCanvasEntitiesForRestore');
  const clearCalls = [];
  const state = {
    cardFullscreen: null,
    sourceRefs: { cardsByKey: {} },
    activeEntityId: 'c1',
    codex: { chatCardEntityId: 'c1', chatDockMode: 'canvas' },
    entityFrames: { hydrate() {} },
    canvasConnectors: { hydrate() {} },
    spatialStoryline: { stop() {} },
    canvasLayoutHistory: { clear() {} },
  };
  const clearFn = new Function(
    'document', 'state', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard',
    'clearSpatialBriefsForBoard', 'spatialBriefControllerInstance', 'boardNotice', 'ErrorText',
    `${clearSrc}\nreturn clearCanvasEntitiesForRestore;`,
  )(
    { querySelectorAll: () => [] },
    state, () => false, () => {}, () => {},
    (boardId, opts) => { clearCalls.push({ boardId, opts }); },
    null, () => {}, { extractErrorText: () => '' },
  );
  assert.equal(await clearFn(), true);
  assert.deepEqual(clearCalls, [{ boardId: null, opts: { clearAll: true } }],
    'clearCanvasEntitiesForRestore must clear all expanded Spatial Briefs');

  // Fallback path when only spatialBriefControllerInstance is present
  let fallbackCleared = 0;
  const clearFallbackFn = new Function(
    'document', 'state', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard',
    'spatialBriefControllerInstance', 'boardNotice', 'ErrorText',
    `${clearSrc}\nreturn clearCanvasEntitiesForRestore;`,
  )(
    { querySelectorAll: () => [] },
    state, () => false, () => {}, () => {},
    { clear: () => { fallbackCleared += 1; } },
    () => {}, { extractErrorText: () => '' },
  );
  assert.equal(await clearFallbackFn(), true);
  assert.equal(fallbackCleared, 1, 'fallback calls spatialBriefControllerInstance.clear()');

  // Part B: restoreDeskSession preserves in-memory messages for Bridge-backed threads AND triggers loadLocalHistory if emptied
  const restoreSrc = extractTopLevelFn(surfaceJs, 'restoreDeskSession');
  const runRestore = (initialThreads, snapshotThreads, { activeThreadId = 'thread-arch', withChatCard = true } = {}) => {
    const queued = [];
    let localHistoryReloads = 0;
    const restoredBindings = [];
    const rState = {
      zoom: 1,
      zoomTarget: 1,
      pan: { x: 0, y: 0 },
      panTarget: { x: 0, y: 0 },
      agenda: { activeAgendaId: 'desk', activeTitle: 'EG-Desk', restoreInProgress: false, suppressDirty: false },
      boards: { projections: {}, activeProjectionId: null },
      surface: { restoring: false },
      codex: {
        chatProtocol: { unobservedPreviousRun: false },
        threads: initialThreads,
        activeThreadId,
        detachedBoardThread: false,
        threadDrafts: {},
        hudView: 'conversation',
        authStatus: { isLoggedIn: false },
        chatCardEntityId: null,
      },
      codexBridge: {
        resumeVerifiedThreads() {},
        loadLocalHistory(_legacy, opts) { if (opts?.force) localHistoryReloads += 1; },
      },
    };
    const restoreFn = new Function(
      'RecoveryState', 'canRestoreDeskSnapshotIdentity', 'document', 'invalidateReviewContext',
      'state', 'ChatState', 'normalizeChatRequestProjectDraft', 'chatBindingNonce',
      'restoreChatCardThreadBinding', 'getCodexThreadById', 'spawnCodexChatCard',
      'retargetRestoredEntityId', 'applyPersistentEntityGeometry', 'MinimapLayout',
      'syncRestoredMemoReferences', 'activeBoardProjection', 'syncViewportAgendaRail',
      'refreshDeskMinimap', 'queueMicrotask', 'cloneJson', 'restoreChatCard',
      `${restoreSrc}\nreturn restoreDeskSession;`,
    )(
      { hydrateCompactedDeskSnapshot: s => s },
      () => true,
      { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
      () => {},
      rState,
      {
        chatSpeechOnly: msgs => (Array.isArray(msgs) ? msgs.map(m => ({ ...m })) : []),
        settleLeftSends: msgs => msgs,
        detachNativeThread: t => ({ ...t }),
        reconcileNativeThread: t => ({ ...t }),
      },
      t => ({ ...t }),
      () => 'nonce-1',
      b => restoredBindings.push(b),
      (codex, id) => (codex.threads || []).find(t => t.id === id) || null,
      () => ({ id: 'egd-chat-card-2', style: {}, dataset: {}, classList: { contains: () => false } }),
      () => {},
      () => {},
      { owningProjectionByView: () => new Map(), normalizeCollapsedIds: () => [] },
      () => {},
      () => null,
      () => {},
      () => {},
      fn => queued.push(fn),
      v => JSON.parse(JSON.stringify(v)),
      runtime => { if (runtime?.threadBinding) restoredBindings.push(runtime.threadBinding); return { id: 'egd-chat-card-2', style: {}, dataset: {}, classList: { contains: () => false } }; },
    );
    const ok = restoreFn({
      agenda: { id: 'desk', title: 'Desk' },
      cards: withChatCard
        ? [{ id: 'egd-chat-card-2', type: 'chat', geometry: { x: 40, y: 40, width: 390, height: 420 }, runtimeState: { threadBinding: { clientThreadId: activeThreadId } } }]
        : [],
      shapes: [],
      chat: { threads: snapshotThreads, activeThreadId, threadDrafts: {}, hudView: 'conversation' },
    });
    for (const fn of queued) fn();
    return { ok, rState, localHistoryReloads, restoredBindings };
  };

  // Same-session restore preserves live messages immediately (0 login-screen flash)
  const sampleMsgs = [
    { id: 'm1', role: 'user', text: '결제 API v2 배포 점검' },
    { id: 'm2', role: 'assistant', text: '카나리 10% -> 50% 승격 준비 완료' },
  ];
  const sameHop = runRestore(
    [{ id: 'thread-arch', localConversationId: 'conv-arch', messages: sampleMsgs }],
    [{ id: 'thread-arch', localConversationId: 'conv-arch', messages: [] }],
  );
  assert.equal(sameHop.ok, true);
  assert.equal(sameHop.rState.codex.threads[0].messages.length, 2, 'live messages preserved on mid-session restore');
  assert.equal(sameHop.restoredBindings.length, 1, 'Chat card threadBinding re-applied');
  assert.equal(sameHop.localHistoryReloads, 0, 'no redundant reload when messages already preserved');

  // Multi-hop board switch (intermediate board cleared state.codex.threads): schedules loadLocalHistory force reload
  const multiHop = runRestore(
    [],
    [{ id: 'thread-arch', localConversationId: 'conv-arch', messages: [] }],
  );
  assert.equal(multiHop.ok, true);
  assert.equal(multiHop.localHistoryReloads, 1, 'schedules loadLocalHistory force reload when Bridge-backed thread has empty messages');

  // Unauthenticated clean boot (no localConversationId, no messages): stays empty so login gate still displays
  const cleanBoot = runRestore(
    [],
    [{ id: 'dm-default', localConversationId: null, messages: [] }],
    { activeThreadId: 'dm-default' },
  );
  assert.equal(cleanBoot.rState.codex.threads[0].messages.length, 0, 'unauthenticated clean boot preserves login gate');
  assert.equal(cleanBoot.localHistoryReloads, 0);
});

// ---------------------------------------------------------------------------
// 3. W15-03 [P1]: Minimap renders Entity Frames & Spatial Briefs even when member cards macro-fold at 0.40x/0.25x
// ---------------------------------------------------------------------------
test('W15-03 [P1]: minimapDeskBounds & renderDeskMinimapWorld include Entity Frames & Spatial Briefs at 0.40x/0.25x and navigate on click', () => {
  const fns = [
    'minimapTargetAvailable', 'boardRegionWorldRects', 'minimapDeskBounds',
    'minimapDimensionsForBounds', 'applyMinimapDynamicSizing', 'minimapWorldModel',
    'worldRectToMinimapStyle', 'minimapEntityTitle', 'buildMinimapEntityMarker',
    'buildMinimapBoardRegion', 'renderDeskMinimapWorld', 'moveCameraToMinimapNode',
    'focusEntityFromMinimap',
  ].map(name => extractTopLevelFn(surfaceJs, name)).join('\n');

  const panTargets = [];
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 0.4,
    zoomTarget: 0.4,
    activeEntityId: null,
    cardFullscreen: null,
    boards: { projections: {}, activeProjectionId: null },
    entityFrames: {
      listFrames: () => [
        { frameId: 'eframe:design', label: '결제 v2 설계·검증 그룹', bounds: { x: 80, y: 100, width: 1200, height: 480 }, collapsed: false },
        { frameId: 'eframe:incident', label: '장애 대응·운영 그룹', bounds: { x: 80, y: 640, width: 1200, height: 440 }, collapsed: false },
      ],
      getFrame: id => id === 'eframe:design'
        ? { frameId: 'eframe:design', label: '결제 v2 설계·검증 그룹', bounds: { x: 80, y: 100, width: 1200, height: 480 }, collapsed: false }
        : null,
    },
    rememberCanvasReturnView() {},
    setCanvasPanTarget(p) { panTargets.push(p); },
  };
  const spatialBriefControllerInstance = {
    getState: () => ({
      expandedBriefIds: ['brief-w15-pay-v2'],
      frameBounds: { 'brief-w15-pay-v2': { x: 100, y: 1620, width: 1120, height: 320 } },
    }),
  };
  const visualBriefHostInstance = {
    getActive: () => ({ id: 'brief-w15-pay-v2', title: '결제API v2 배포 종합 브리프' }),
  };

  // Simulate 10 visible cards + 6 hidden macro-folded cards (hidden: true) + 1 highlight shape
  const makeCardNode = (id, x, y, hidden = false, isCard = true) => ({
    id,
    isConnected: true,
    hidden,
    inert: false,
    style: { left: `${x}px`, top: `${y}px`, width: '380px', height: '320px', zIndex: '40010' },
    dataset: isCard ? { deskWindowKind: 'file' } : { shapeType: 'highlight' },
    classList: { contains: c => (isCard ? c === 'egd-canvas-card' : c === 'egd-canvas-shape') },
    querySelector: () => null,
    getClientRects: () => (hidden ? [] : [{}]),
  });
  const domNodes = [
    ...Array.from({ length: 6 }, (_, i) => makeCardNode(`folded-${i}`, 120 + i * 200, 140, true, true)),
    ...Array.from({ length: 10 }, (_, i) => makeCardNode(`open-${i}`, 1480 + (i % 3) * 420, 140 + Math.floor(i / 3) * 380, false, true)),
    makeCardNode('egd-shape-18', 96, 1148, false, false),
  ];

  const makeEl = (tag, props = {}, ...children) => {
    const node = {
      tagName: tag,
      className: props.class || '',
      title: props.title || '',
      style: { ...(props.style || {}) },
      dataset: { ...(props.data || {}) },
      children: [],
      parentNode: null,
      clientWidth: 280,
      clientHeight: 190,
      textContent: '',
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      querySelector(sel) {
        const cls = sel.replace(/^\./, '');
        return this.children.find(c => String(c.className).split(/\s+/).includes(cls)) || null;
      },
      querySelectorAll(sel) {
        const cls = sel.replace(/^\./, '');
        return this.children.filter(c => String(c.className).split(/\s+/).includes(cls));
      },
      closest() { return panel; },
    };
    for (const c of children) if (typeof c === 'string') node.textContent += c; else if (c) node.appendChild(c);
    return node;
  };
  const caption = makeEl('span', { class: 'egd-minimap-caption' });
  const map = makeEl('div', { class: 'egd-minimap-map' });
  const panel = makeEl('div', { id: 'egd-desk-minimap' }, map, caption);

  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'el', 'clampNumber', 'parsePxNumber',
    'viewportWorldRect', 'entityWorldRect', 'persistentEntityGeometry', 'safeViewportRect',
    'CANVAS_SHAPE_TITLES', 'cardLabelForViewportRail', 'closeMinimapStack', 'refreshDeskMinimap',
    'spatialBriefControllerInstance', 'visualBriefHostInstance', 'goToMinimapTarget',
    `${fns}\nreturn { minimapDeskBounds, renderDeskMinimapWorld, focusEntityFromMinimap };`,
  )(
    state,
    {
      querySelectorAll: () => domNodes,
      getElementById: () => null,
      activeElement: null,
    },
    { innerWidth: 1440, innerHeight: 900, getComputedStyle: () => ({ visibility: 'visible' }) },
    SurfaceState,
    makeEl,
    (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    (v, fb = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fb; },
    () => ({ left: 0, top: 0, right: 3600, bottom: 2250, width: 3600, height: 2250 }),
    node => ({ left: parseFloat(node.style.left), top: parseFloat(node.style.top), right: parseFloat(node.style.left) + 380, bottom: parseFloat(node.style.top) + 320, width: 380, height: 320 }),
    node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top), width: 380, height: 320 }),
    () => ({ left: 24, top: 76, right: 1416, bottom: 818, width: 1392, height: 742 }),
    { highlight: '강조' },
    () => '카드',
    () => {},
    () => {},
    spatialBriefControllerInstance,
    visualBriefHostInstance,
    () => {},
  );

  const model = api.renderDeskMinimapWorld(panel);
  assert.equal(model.entities.length, 14, '10 open cards + 1 shape + 2 Entity Frames + 1 Spatial Brief = 14');
  const frameMarkers = map.querySelectorAll('.egd-minimap-entity-frame');
  const briefMarkers = map.querySelectorAll('.egd-minimap-entity-brief');
  assert.equal(frameMarkers.length, 2, 'both macro-folded Entity Frames render as minimap frame markers');
  assert.equal(briefMarkers.length, 1, 'expanded Spatial Brief renders as minimap brief marker');
  assert.equal(frameMarkers[0].title, '결제 v2 설계·검증 그룹');
  assert.equal(briefMarkers[0].title, '결제API v2 배포 종합 브리프');
  assert.ok(model.bounds.bottom >= 1940, 'minimap world bounds expand to cover Spatial Brief bottom');

  // Clicking a Frame or Spatial Brief navigates camera cleanly
  assert.equal(api.focusEntityFromMinimap('eframe:design'), true, 'clicking Entity Frame marker pans camera');
  assert.equal(api.focusEntityFromMinimap('spatial-brief:brief-w15-pay-v2'), true, 'clicking Spatial Brief marker pans camera');
  assert.ok(panTargets.length >= 1, 'camera pan target updated');

  // Negative/mutation control: omitting entityFrames & spatialBrief leaves only 11 entities (6 folded cards + 2 frames + brief lost!)
  const origFrames = state.entityFrames;
  state.entityFrames = null;
  spatialBriefControllerInstance.getState = () => ({ expandedBriefIds: [], frameBounds: {} });
  const degraded = api.minimapDeskBounds();
  assert.equal(degraded.entities.length, 11, 'negative control confirms macro-folded cards vanish without Frame/Brief entries');
  state.entityFrames = origFrames;
});

// ---------------------------------------------------------------------------
// 4. W15-04 [P1]: Zoom-Fit (맞춤) includes expanded Spatial Brief frameBounds (0px bottom clip & 0 px² Dock overlap)
// ---------------------------------------------------------------------------
test('W15-04 [P1]: zoomFitButton includes expanded Spatial Brief frameBounds so 맞춤 clears bottom edge & Dock', () => {
  const fitBlock = sliceBetween(surfaceJs, "    zoomFitButton.addEventListener('click', () => {", '    const beginCanvasPan =');
  const clickListeners = [];
  let fittedTarget = null;
  const cards = [
    { id: 'c1', isConnected: true, hidden: false, getClientRects: () => [{}], _geom: { x: 100, y: 120, width: 1200, height: 1100 } },
    { id: 'c2', isConnected: true, hidden: false, getClientRects: () => [{}], _geom: { x: 1400, y: 120, width: 1000, height: 1100 } },
  ];
  const safeRect = { left: 112, top: 84, right: 1408, bottom: 810, width: 1296, height: 726 }; // Dock top is 842 (842 - 32 = 810)
  const spatialRect = { x: 120, y: 1620, width: 1120, height: 340 };

  const runFit = (withSpatial) => {
    clickListeners.length = 0;
    fittedTarget = null;
    new Function(
      'zoomFitButton', 'state', 'layer', 'window', 'document', 'persistentEntityGeometry',
      'spatialBriefControllerInstance', 'setCanvasViewportTarget', 'SurfaceState', 'safeViewportRect',
      fitBlock,
    )(
      { addEventListener: (_t, fn) => clickListeners.push(fn) },
      { panTarget: { x: 0, y: 0 }, zoomTarget: 1, entityFrames: { listFrames: () => [] }, boards: { projections: {} } },
      { querySelectorAll: () => cards },
      { getComputedStyle: () => ({ visibility: 'visible' }) },
      { getElementById: () => null },
      node => node._geom,
      withSpatial ? { getState: () => ({ frameBounds: { 'brief-w15-pay-v2': spatialRect } }) } : null,
      cam => { fittedTarget = cam; },
      SurfaceState,
      () => safeRect,
    );
    clickListeners[0]();
    const screenBottom = fittedTarget.pan.y + (spatialRect.y + spatialRect.height) * fittedTarget.zoom;
    return { fittedTarget, screenBottom };
  };

  const fixed = runFit(true);
  assert.ok(fixed.screenBottom <= 810.5, `Spatial Brief bottom (${fixed.screenBottom.toFixed(1)}) stays strictly above Dock safe floor 810px`);
  assert.ok(fixed.screenBottom < 842, '0 px² overlap with #egd-dock (y=842..888) and 0px bottom clipping (<900px)');

  // Negative/mutation control: without Spatial Brief in zoomFitButton, Spatial Brief clips off bottom (> 900px) & hits Dock (> 842px)
  const broken = runFit(false);
  assert.ok(broken.screenBottom > 900, `negative control confirms omitting Spatial Brief clips past 900px bottom (${broken.screenBottom.toFixed(1)})`);
});

// ---------------------------------------------------------------------------
// 5. W15-05 [P1]: Cold-restart syncZoomLod + expandedSpatialBriefIds persistence + low-zoom tidy chrome-bar clearance
// ---------------------------------------------------------------------------
test('W15-05 [P1]: restoreDeskSession calls syncZoomLod, persists expandedSpatialBriefIds across unload/hydrate, and low-zoom tidy has 0px² chrome overlap', async () => {
  // 5A: restoreDeskSession calls entityFramesRuntime.controller.syncZoomLod(state.zoom) AFTER hydrate & syncAll, BEFORE canvasConnectors.syncAll
  const restoreSrc = extractTopLevelFn(surfaceJs, 'restoreDeskSession');
  const order = [];
  const rState = {
    zoom: 0.52,
    zoomTarget: 0.52,
    pan: { x: 40, y: 30 },
    panTarget: { x: 40, y: 30 },
    agenda: { activeAgendaId: 'desk', activeTitle: 'Desk', restoreInProgress: false, suppressDirty: false },
    boards: { projections: {}, activeProjectionId: null },
    surface: { restoring: false },
    codex: { chatProtocol: {}, threads: [], activeThreadId: null, threadDrafts: {}, hudView: 'conversation', authStatus: {} },
    setCanvasViewportTarget(cam) { rState.zoom = cam.zoom; rState.pan = cam.pan; order.push(`camera:${cam.zoom}`); },
    entityFrames: {
      hydrate() { order.push('frames:hydrate'); },
      syncAll() { order.push('frames:syncAll'); },
    },
    canvasConnectors: {
      hydrate() { order.push('conns:hydrate'); },
      syncAll() { order.push('conns:syncAll'); },
    },
    cardChromeLayer: { syncNow() { order.push('chrome:syncNow'); } },
  };
  const entityFramesRuntime = {
    controller: {
      syncZoomLod(z) { order.push(`frames:syncZoomLod:${z}`); },
    },
  };
  const restoreFn = new Function(
    'RecoveryState', 'canRestoreDeskSnapshotIdentity', 'document', 'invalidateReviewContext',
    'state', 'entityFramesRuntime', 'MinimapLayout', 'syncRestoredMemoReferences',
    'activeBoardProjection', 'syncViewportAgendaRail', 'refreshDeskMinimap', 'queueMicrotask', 'cloneJson',
    `${restoreSrc}\nreturn restoreDeskSession;`,
  )(
    { hydrateCompactedDeskSnapshot: s => s },
    () => true,
    { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
    () => {},
    rState,
    entityFramesRuntime,
    { owningProjectionByView: () => new Map(), normalizeCollapsedIds: () => [] },
    () => {},
    () => null,
    () => {},
    () => {},
    () => {},
    v => JSON.parse(JSON.stringify(v)),
  );
  assert.equal(restoreFn({
    agenda: { id: 'desk', title: 'Desk' },
    desk: { pan: { x: 40, y: 30 }, zoom: 0.52, expandedSpatialBriefIds: ['brief-w15-pay-v2'] },
    cards: [],
    shapes: [],
    entityFrames: { version: 1, frames: [{ frameId: 'f1', cardIds: ['c1'] }] },
    canvasConnectors: { version: 1, connectors: [] },
  }), true);
  assert.ok(order.indexOf('frames:syncZoomLod:0.52') > order.indexOf('frames:syncAll'), 'syncZoomLod runs after frames:syncAll');
  assert.ok(order.indexOf('frames:syncZoomLod:0.52') < order.indexOf('conns:syncAll'), 'syncZoomLod runs before connectors syncAll');
  assert.ok(order.indexOf('frames:syncZoomLod:0.52') < order.indexOf('chrome:syncNow'), 'syncZoomLod runs before cardChromeLayer syncNow');
  assert.deepEqual(rState.deskPendingExpandedSpatialBriefIds, ['brief-w15-pay-v2'], 'expandedSpatialBriefIds queued for bridge hydrate');

  // 5A-2: Live EntityFrameController.syncZoomLod(0.52) hides freshly mounted DOM cards even if macroFoldedByFrame was pre-populated before card mount (cold-restart race)
  const domById = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    return {
      tagName: tag, style: {}, dataset: {}, children: [], hidden: false, textContent: '',
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: c => classes.has(c),
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...list) { this.children = list; },
      addEventListener() {},
      remove() {},
    };
  };
  const docStub = {
    createElement: tag => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    getElementById: id => domById.get(id) || null,
  };
  const container = makeNode('div');
  const hiddenEvents = [];
  const store = EntityFrames.createEntityFrameStore();
  store.promoteSubjectToFrame({
    frameId: 'eframe:cold-1', subjectId: 'subj:cold-1', label: '설계 그룹',
    cardIds: ['c-chat', 'c-file'], bounds: { x: 100, y: 100, width: 900, height: 420 },
  });
  const ctrl = EntityFrames.createEntityFrameController(docStub, {
    store, container, autoMacroFold: true,
    onCardVisibilityChange: (cid, hidden) => {
      hiddenEvents.push([cid, hidden]);
      const el = domById.get(cid);
      if (el) el.hidden = hidden;
    },
  });
  ctrl.syncAll();
  // Step 1 (early boot before card DOM exists): syncZoomLod records c-chat/c-file in macroFoldedByFrame while DOM is null
  ctrl.syncZoomLod(0.52);
  // Step 2 (restoreDeskSession mounts fresh visible DOM cards with hidden=false):
  domById.set('c-chat', { id: 'c-chat', hidden: false });
  domById.set('c-file', { id: 'c-file', hidden: false });
  // Step 3: syncZoomLod(0.52) reconciles visible DOM cards and hides them cleanly!
  ctrl.syncZoomLod(0.52, { force: true });
  assert.equal(domById.get('c-chat').hidden, true, 'freshly mounted member card c-chat hidden after cold-restart syncZoomLod');
  assert.equal(domById.get('c-file').hidden, true, 'freshly mounted member card c-file hidden after cold-restart syncZoomLod');

  // 5B: syncVisualBriefFromBridge expands queued brief without opening Side Dock or moving camera
  const syncBriefSrc = extractTopLevelFn(surfaceJs, 'syncVisualBriefFromBridge');
  const expandCalls = [];
  const syncState = { deskPendingExpandedSpatialBriefIds: ['brief-w15-pay-v2'], canvasDesignBar: { scheduleClearance() {} } };
  const syncBrief = new Function(
    'visualBriefLastCaps', 'deskVisualBriefHost', 'state', 'refreshDeskMinimap', 'syncSideDockTriggers',
    `${syncBriefSrc}\nreturn syncVisualBriefFromBridge;`,
  )(
    { visualBrief: true },
    () => ({
      syncFromBridge: async () => true,
      getActive: () => ({ id: 'brief-w15-pay-v2', title: '결제API v2' }),
      expandToSpatialCanvas: (brief, opts) => { expandCalls.push({ id: brief.id, opts }); return true; },
    }),
    syncState,
    () => {},
    () => {},
  );
  assert.equal(await syncBrief({ skipCamera: true, isHydrate: true }), true);
  assert.deepEqual(expandCalls, [{ id: 'brief-w15-pay-v2', opts: { skipCamera: true, isHydrate: true } }]);
  assert.deepEqual(syncState.deskPendingExpandedSpatialBriefIds, [], 'consumed pending spatial brief ID');

  // 5B-2: snapW34 + serializeDeskSnapshot preserve expandedSpatialBriefIds across unload teardown
  const snapW34Src = extractTopLevelFn(surfaceJs, 'snapW34');
  const unloadState = {};
  const snapW34Fn = new Function('state', 'spatialBriefControllerInstance', `${snapW34Src}\nreturn snapW34;`)(
    unloadState,
    { getState: () => ({ expandedBriefIds: ['brief-w15-pay-v2'] }) },
  );
  snapW34Fn();
  assert.deepEqual(unloadState._unloadExpandedSpatialBriefIds, ['brief-w15-pay-v2'], 'snapW34 caches expandedSpatialBriefIds before teardown clears spatialBriefControllerInstance');
  assert.match(extractTopLevelFn(surfaceJs, 'serializeDeskSnapshot'), /expandedSpatialBriefIds/, 'serializeDeskSnapshot persists expandedSpatialBriefIds in desk snapshot');

  // 5C: Low-zoom tidy row spacing accounts for 32px fixed-screen-height Layer-2 chrome bar at 0.52x & 0.41x
  const items = [
    { id: 'chat', x: 100, y: 100, width: 390, height: 420 },
    { id: 'file', x: 120, y: 120, width: 390, height: 360 },
  ];
  const narrow = { left: 50, top: 50, right: 500, bottom: 1600 };
  for (const zoom of [0.52, 0.41, 0.25]) {
    const arranged = CanvasLayout.arrangeInVisibleArea({ items, visible: narrow, chromeTopInset: 32, zoom });
    const row1 = arranged.placements.find(p => p.id === 'chat');
    const row2 = arranged.placements.find(p => p.id === 'file');
    const worldGap = row2.y - (row1.y + row1.height);
    const screenGap = worldGap * zoom;
    assert.ok(screenGap >= 32, `at ${zoom}x, screen row gap (${screenGap.toFixed(1)}px) >= 32px Layer-2 chrome bar height (0 px² overlap)`);
  }
  // Negative/mutation control: omitting low-zoom scaling causes 29.12px < 32px overlap at 0.52x
  const unscaled = CanvasLayout.arrangeInVisibleArea({ items, visible: narrow, chromeTopInset: 32 });
  const uRow1 = unscaled.placements.find(p => p.id === 'chat');
  const uRow2 = unscaled.placements.find(p => p.id === 'file');
  assert.ok((uRow2.y - (uRow1.y + uRow1.height)) * 0.52 < 32, 'negative control confirms fixed 56px world gap overlaps 32px chrome bar at 0.52x');
});

// ---------------------------------------------------------------------------
// 6. W15-06 [P2]: #egd-board-notice clears BOTH #egd-desk-minimap and top-center Codex banner
// ---------------------------------------------------------------------------
test('W15-06 [P2]: Wave 15 CSS keeps #egd-board-notice clear of #egd-desk-minimap and #egd-first-entry-notice at 1440x900 & 1024x640', () => {
  const w15Css = sliceBetween(surfaceCss, '/* -- Wave 15 Overlay Fixes BEGIN -- */', '/* -- Wave 15 Overlay Fixes END -- */');
  const m = w15Css.match(/:root\.egd-design-virtual:has\(> #egd-desk-minimap:not\(\[hidden\]\)\)\s*#egd-board-notice#egd-board-notice\s*\{([^}]+)\}/);
  assert.ok(m, 'Wave 15 CSS defines #egd-board-notice clearance rule when Minimap is open');
  const body = m[1];
  const topPx = Number(body.match(/top:\s*(\d+)px;/)?.[1]);
  const rightPx = Number(body.match(/right:\s*(\d+)px;/)?.[1]);
  assert.ok(topPx >= 110, `notice top (${topPx}px) clears top-center #egd-first-entry-notice (y <= 100px)`);
  assert.ok(rightPx >= 470, `notice right (${rightPx}px) clears max-width 390px minimap at right:72px (462px)`);

  for (const vw of [1440, 1024]) {
    for (const mmWidth of [246, 302, 390]) {
      const minimap = { left: vw - 72 - mmWidth, top: 70, right: vw - 72, bottom: 360 };
      const banner = { left: vw / 2 - 140, top: 58, right: vw / 2 + 140, bottom: 100 };
      const noticeW = Math.min(400, vw - 500);
      const notice = { left: vw - rightPx - noticeW, top: topPx, right: vw - rightPx, bottom: topPx + 52 };
      assert.equal(rectOverlapArea(notice, minimap), 0, `0 px² notice/minimap overlap at vw=${vw}, mmW=${mmWidth}`);
      assert.equal(rectOverlapArea(notice, banner), 0, `0 px² notice/Codex-banner overlap at vw=${vw}`);
      assert.ok(notice.left >= 110, `clears left #egd-preset-bag (r=96px) at vw=${vw}`);
    }
  }

  // Negative/mutation control: pre-fix right:348px, top:64px overlapped minimap (302px wide) at 1440px
  const legacyNotice = { left: 1440 - 348 - 340, top: 64, right: 1440 - 348, bottom: 116 };
  const minimap302 = { left: 1066, top: 70, right: 1368, bottom: 324 };
  assert.ok(rectOverlapArea(legacyNotice, minimap302) > 500, 'negative control confirms pre-fix right:348px overlapped minimap (>500 px²)');
});

// ---------------------------------------------------------------------------
// 7. W15-07 [P2]: Low-zoom connector pill de-conflictor (0 px² pill overlap), 0.52x narrow-gap Korean label escape, & 0.25x frame title floor
// ---------------------------------------------------------------------------
test('W15-07 [P2]: deconflictConnectorPillPlacements eliminates 0.25x corridor pill collisions, 0.52x narrow gap escapes cleanly, and 0.25x frame title stays >=10px', () => {
  // 7A: Two pills sharing a corridor at 0.25x zoom -> 0 px² overlap after deconflictConnectorPillPlacements
  const mkEntry = (id, label, x, y) => ({
    item: { id, label },
    geom: { d: `M 400 ${y} C 460 ${y}, 540 ${y}, 600 ${y}`, from: { x: 400, y, side: 'right' }, to: { x: 600, y, side: 'left' }, midpoint: { x: 500, y } },
    resolvedPlacement: { x, y, tight: false, placement: 'center', maxWidthPx: 180 },
    occluded: false,
  });
  const e1 = mkEntry('c1', '승인 게이트', 500, 320);
  const e2 = mkEntry('c2', '온톨로지 반영', 508, 355);

  const boxAt025 = entry => Connectors.computeConnectorPillWorldBox(entry.resolvedPlacement, {
    label: entry.item.label, zoom: 0.25, screenLabels: true,
  });
  const toRect = b => ({ left: b.x - b.halfWidth, top: b.y - b.halfHeight, right: b.x + b.halfWidth, bottom: b.y + b.halfHeight });

  // Negative/mutation control: before de-confliction, the two 0.25x pills heavily collide
  const beforeOverlap = rectOverlapArea(toRect(boxAt025(e1)), toRect(boxAt025(e2)));
  assert.ok(beforeOverlap > 1000, `negative control confirms pre-fix 0.25x pills collided (${beforeOverlap} world px²)`);

  const moved = Connectors.deconflictConnectorPillPlacements([e1, e2], {
    zoom: 0.25,
    screenLabels: true,
    safeTopWorldY: 200,
    safeLeftWorldX: 0,
  });
  assert.equal(moved, 1, 'second colliding pill nudged clear');
  const afterOverlap = rectOverlapArea(toRect(boxAt025(e1)), toRect(boxAt025(e2)));
  assert.equal(afterOverlap, 0, '0 px² pill-to-pill overlap after de-confliction at 0.25x');
  assert.ok(toRect(boxAt025(e2)).top >= 200, 'nudged pill stays below safeTopWorldY');

  // 7B: Narrow corridor at 0.52x zoom escapes to outer arc so Korean label "설계 근거" is never truncated/overlapping
  const fromRect = { x: 120, y: 140, width: 390, height: 420 };
  const toRectCard = { x: 560, y: 140, width: 390, height: 360 }; // 50px corridor
  const geom = Connectors.computeCanvasConnectorPath(fromRect, toRectCard, { fromSide: 'right', toSide: 'left' });
  const basePill = Connectors.resolveConnectorPillPlacement(geom, geom.midpoint, { label: '설계 근거', zoom: 0.52, cardRects: [fromRect, toRectCard] });
  const resolved = Connectors.resolveConnectorPillClearOfObstacles(basePill, geom, {
    fromRect, toRect: toRectCard, cardRects: [fromRect, toRectCard], label: '설계 근거', zoom: 0.52, screenLabels: true,
  });
  assert.equal(resolved.outerEscaped, true, '0.52x narrow corridor escapes to clean outer arc');
  assert.ok(resolved.maxWidthPx >= 180, 'outer-escaped Korean label gets full width (no "설계 ..." truncation)');

  // 7C: Entity Frame title inverse-zoom legibility floor at 0.25x
  const w15Css = sliceBetween(surfaceCss, '/* -- Wave 15 Overlay Fixes BEGIN -- */', '/* -- Wave 15 Overlay Fixes END -- */');
  assert.match(w15Css, /\.egd-entity-frame\.egd-entity-frame-macro-folded \.egd-entity-frame-title\s*\{[^}]*font-size:\s*clamp\(22px,\s*calc\(12px \/ max\(0\.25,\s*var\(--egd-camera-zoom,\s*1\)\)\),\s*48px\);/);
  const effectiveHeightAt025 = 48 * 1.2 * 0.25;
  assert.ok(effectiveHeightAt025 >= 10, `0.25x macro-folded frame title effective height (${effectiveHeightAt025}px) >= 10px`);
  const legacyHeightAt025 = 22 * 1.25 * 0.25;
  assert.ok(legacyHeightAt025 < 10, `negative control confirms pre-fix 0.25x title shrank to ${legacyHeightAt025}px (<10px)`);
});

// ---------------------------------------------------------------------------
// 8. W15-08 [P2]: deskTools annotate(highlight, label) populates .egd-canvas-shape-label-text & survives cold restart
// ---------------------------------------------------------------------------
test('W15-08 [P2]: deskTools annotate(highlight, label) renders .egd-canvas-shape-label-text and persists across serialize/restore', () => {
  const annotateSlice = sliceBetween(surfaceJs, "      } else if (safePayload.kind === 'highlight' || safePayload.kind === 'arrow') {", "      } else {\n        return { ok: false, status: 400, error: '지원하지 않는 주석 종류입니다.' };");
  assert.match(annotateSlice, /shape\._labelText = safeLabel;/);
  assert.match(annotateSlice, /shape\.querySelector\?\.\('\.egd-canvas-shape-label-text'\)/);

  const serializeSrc = extractTopLevelFn(surfaceJs, 'serializeShapeState');
  const restoreShapeSrc = extractTopLevelFn(surfaceJs, 'restoreShapeFromState');

  const makeHighlight = () => {
    const lbl = { className: 'egd-canvas-shape-label-text', textContent: '' };
    const attrs = new Map();
    return {
      id: 'egd-shape-18',
      isConnected: true,
      title: '',
      dataset: { shapeType: 'highlight' },
      style: { left: '96px', top: '1148px', width: '884px', height: '382px', zIndex: '39980', transform: '' },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      querySelector: sel => (sel === '.egd-canvas-shape-label-text' ? lbl : null),
    };
  };

  const canvasChildren = [];
  const createdShapes = [];
  const runAnnotate = (slice) => {
    canvasChildren.length = 0;
    createdShapes.length = 0;
    const body = slice.replace(/^\s*\}\s*else if\s*\([^)]+\)\s*\{/, '');
    let createdId = null;
    const serializeShapeState = new Function('persistentEntityGeometry', 'cleanSourceRef', 'SurfaceState', `${serializeSrc}\nreturn serializeShapeState;`)(
      s => ({ x: parseFloat(s.style.left), y: parseFloat(s.style.top), width: parseFloat(s.style.width), height: parseFloat(s.style.height), zIndex: Number(s.style.zIndex) }),
      r => r || null,
      SurfaceState,
    );
    new Function(
      'safePayload', 'safeRequestedId', 'document', 'sanitizeDeskGeometry', 'createCanvasShape',
      'updateCanvasShapeGeometry', 'serializeShapeState', 'createdShapes', 'setCreatedId', 'hand', 'agent', 'whereLaid',
      `${body.replace(/createdId = shape\.id;/, 'setCreatedId(shape.id);')}\n`,
    )(
      { kind: 'highlight', label: '핵심 배포 경계', geometry: { x: 96, y: 1148, width: 884, height: 382 } },
      'egd-shape-18',
      { getElementById: id => (id === 'egd-canvas-layer' ? { appendChild: n => canvasChildren.push(n) } : null) },
      g => g,
      () => makeHighlight(),
      () => {},
      serializeShapeState,
      createdShapes,
      id => { createdId = id; },
      null, null, () => ({}),
    );
    return { shape: canvasChildren[0], serialized: createdShapes[0], createdId };
  };

  const res = runAnnotate(annotateSlice);
  assert.equal(res.shape.querySelector('.egd-canvas-shape-label-text').textContent, '핵심 배포 경계', 'highlight label text renders immediately');
  assert.equal(res.shape._labelText, '핵심 배포 경계');
  assert.equal(res.serialized.runtimeState.text, '핵심 배포 경계', 'serialized highlight preserves custom label text');

  // Restore round-trip (cold restart)
  const restoredHost = [];
  const restoreShape = new Function(
    'SurfaceState', 'createCanvasShape', 'retargetRestoredEntityId', 'applyPersistentEntityGeometry',
    'renderCanvasPath', 'document',
    `${restoreShapeSrc}\nreturn restoreShapeFromState;`,
  )(
    SurfaceState,
    () => makeHighlight(),
    (s, id) => { if (id) s.id = id; },
    () => {},
    () => {},
    { getElementById: () => ({ appendChild: n => restoredHost.push(n) }) },
  );
  const restored = restoreShape(res.serialized);
  assert.equal(restored.querySelector('.egd-canvas-shape-label-text').textContent, '핵심 배포 경계', 'custom label survives cold restart');
  assert.equal(restored.title, '핵심 배포 경계');
  assert.equal(restored.getAttribute('aria-label'), '핵심 배포 경계');
  assert.equal(restored.style.zIndex, '39980');

  // Negative/mutation control: legacy annotate without _labelText / .egd-canvas-shape-label-text loses custom label on render & reload
  const legacySlice = annotateSlice.replace(/if \(safePayload\.kind === 'highlight'\) \{[\s\S]*?\n          \}/, '');
  const broken = runAnnotate(legacySlice);
  assert.equal(broken.shape.querySelector('.egd-canvas-shape-label-text').textContent, '', 'negative control confirms legacy annotate rendered empty label');
  assert.equal(broken.serialized.runtimeState.text ?? '', '', 'negative control confirms legacy annotate lost label across reload');
});
