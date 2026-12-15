// 임시 이름 (Lane FOCUSEXIT): 집중 보기 종료 경로 최적화 플래그(egdesk.focusExitSmooth / EGDESK_FOCUS_EXIT_SMOOTH, 기본 꺼짐)의
// 음성 대조(플래그 꺼짐 = 기존과 동일), 강제 레이아웃 및 동기 투영 갱신 이연, 그리고 꺼짐/켬 최종 화면(카드 위치, 카메라, 의미 단계) 동치를 검증한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const surfaceJs = fs.readFileSync(path.join(rootDir, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');

const DeskReveal = await import(pathToFileURL(path.join(rootDir, 'overlay', 'resources', 'EGDeskRevealTransition.sys.mjs')).href);
const FocusStage = await import(pathToFileURL(path.join(rootDir, 'overlay', 'resources', 'EGDeskFocusStage.sys.mjs')).href);
const CameraFocus = await import(pathToFileURL(path.join(rootDir, 'overlay', 'resources', 'EGDeskCameraFocus.sys.mjs')).href);
const SurfaceState = await import(pathToFileURL(path.join(rootDir, 'overlay', 'resources', 'EGDeskSurfaceState.sys.mjs')).href);

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing function ${name} in eg-desk-surface.uc.js`);
  let paren = 0;
  let i = source.indexOf('(', start);
  for (; i < source.length; i++) {
    if (source[i] === '(') paren++;
    else if (source[i] === ')') { paren--; if (paren === 0) break; }
  }
  const openBrace = source.indexOf('{', i);
  assert.notEqual(openBrace, -1, `missing body for ${name}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let j = openBrace; j < source.length; j++) {
    const ch = source[j];
    const next = source[j + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; j++; } continue; }
    if (escaped) { escaped = false; continue; }
    if (inSingle) { if (ch === '\\') escaped = true; else if (ch === "'") inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') escaped = true; else if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') escaped = true; else if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; j++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; j++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, j + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function extractMarkedBlock(source, beginMarker, endMarker) {
  const b = source.indexOf(beginMarker);
  const e = source.indexOf(endMarker);
  assert.notEqual(b, -1, `missing ${beginMarker}`);
  assert.notEqual(e, -1, `missing ${endMarker}`);
  return source.slice(b + beginMarker.length, e);
}

function makeClassList(set) {
  return {
    add(...names) { for (const n of names) if (n) set.add(n); },
    remove(...names) { for (const n of names) set.delete(n); },
    contains(n) { return set.has(n); },
    toggle(n, force) {
      if (force === true) { set.add(n); return true; }
      if (force === false) { set.delete(n); return false; }
      if (set.has(n)) { set.delete(n); return false; }
      set.add(n);
      return true;
    },
    [Symbol.iterator]() { return set[Symbol.iterator](); },
  };
}

function createFocusExitHarness({
  smooth = false,
  firstFrameClock = false, // 임시 이름 (Lane FOCUSFRAME / M7): false | true | 'pref' | 'env'
  deskRevealOn = true,
  initialZoom = 0.4,
  initialPan = { x: 120, y: 80 },
  focusZoom = 1.25,
  focusPan = { x: 240, y: 120 },
  ambientOn = true,
  reducedMotion = false, // 임시 이름 (Lane R10FIX): focusReducedMotionNow 가 읽는 data-egd-motion="reduce" 를 흉내 낸다.
  revealReducedMotion = false, // 임시 이름 (Lane M7): deskRevealAnimateTo 의 prefersReducedMotion() 을 흉내 낸다.
} = {}) {
  let now = 1000;
  let rafSeq = 0;
  let timerSeq = 0;
  const rafs = new Map();
  const timers = new Map();

  const metrics = {
    rootOffsetHeightReads: 0,
    chromeGbcrReads: 0,
    cardGbcrReads: 0,
    revealVarWrites: 0,
    renderSemanticCalls: 0,
    renderSemanticDuringInFlight: 0,
    perfZoomCompositeCalls: [],
    syncSideDockCalls: 0,
    syncAgendaRailCalls: 0,
    entityFramesSyncAllCalls: 0,
    canvasConnectorsSyncAllCalls: 0,
    scrollRailSyncCalls: 0,
    ambientSyncStateCalls: 0,
    refreshEdgeDotsCalls: 0,
    syncZoomOutScaleCalls: 0,
    cameraTargets: [],
  };

  const rootClasses = new Set(['egd-design-virtual', 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-camera-focus-active']);
  const rootProps = new Map();
  const rootAttrs = new Map();
  const rootEl = {
    classList: makeClassList(rootClasses),
    dataset: reducedMotion ? { egdMotion: 'reduce' } : {},
    style: {
      setProperty(k, v) {
        if (k.startsWith('--egd-reveal-')) metrics.revealVarWrites++;
        rootProps.set(k, String(v));
      },
      removeProperty(k) { rootProps.delete(k); },
      getPropertyValue(k) { return rootProps.get(k) || ''; },
    },
    get offsetHeight() {
      metrics.rootOffsetHeightReads++;
      return 720;
    },
    getAttribute(k) { return rootAttrs.has(k) ? rootAttrs.get(k) : null; },
    setAttribute(k, v) { rootAttrs.set(k, String(v)); },
    hasAttribute(k) { return rootAttrs.has(k); },
    removeAttribute(k) { rootAttrs.delete(k); },
  };

  const viewportClasses = new Set();
  const viewportEl = {
    id: 'egd-canvas-viewport',
    classList: makeClassList(viewportClasses),
    style: { setProperty() {}, removeProperty() {} },
  };

  const makeChromeBar = (id, rect) => {
    const attrs = new Map();
    return {
      id,
      getBoundingClientRect() {
        metrics.chromeGbcrReads++;
        return rect;
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      attrs,
    };
  };

  const railBar = makeChromeBar('egd-desk-rail', { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 });
  const dockBar = makeChromeBar('egd-dock', { left: 400, top: 662, right: 880, bottom: 720, width: 480, height: 58 });
  const bagBar = makeChromeBar('egd-preset-bag', { left: 0, top: 80, right: 120, bottom: 520, width: 120, height: 440 });
  const zoomBar = makeChromeBar('egd-zoom-indicator', { left: 1120, top: 670, right: 1260, bottom: 710, width: 140, height: 40 });

  let semanticObserverRaf = 0;
  const scheduleObserverSemanticRefresh = () => {
    if (semanticObserverRaf) return;
    semanticObserverRaf = windowObj.requestAnimationFrame(() => {
      semanticObserverRaf = 0;
      state.renderSemanticProjections();
    });
  };
  const makeCard = (id, kind, rect) => {
    const cls = new Set(['egd-canvas-card', 'egd-desk-window', `egd-${kind}-card`]);
    if (id === 'card-chat') cls.add('egd-card-fullscreen');
    const baseCl = makeClassList(cls);
    const cardCl = {
      ...baseCl,
      remove(...names) {
        const hadFs = cls.has('egd-card-fullscreen');
        baseCl.remove(...names);
        if (hadFs && !cls.has('egd-card-fullscreen')) scheduleObserverSemanticRefresh();
      },
    };
    const style = {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.w}px`,
      height: `${rect.h}px`,
      zIndex: String(rect.z),
      maxWidth: '',
      maxHeight: '',
    };
    const dataset = { deskWindowKind: kind, egdSemanticLevel: 'detail' };
    return {
      id,
      isConnected: true,
      hidden: false,
      classList: cardCl,
      classes: cls,
      style,
      dataset,
      getBoundingClientRect() {
        metrics.cardGbcrReads++;
        const x = parseFloat(style.left) * state.zoom + state.pan.x;
        const y = parseFloat(style.top) * state.zoom + state.pan.y;
        const w = parseFloat(style.width) * state.zoom;
        const h = parseFloat(style.height) * state.zoom;
        return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
      },
      focus() {},
      contains() { return false; },
      querySelector() { return null; },
    };
  };

  const cards = [
    makeCard('card-chat', 'chat', { x: 100, y: 100, w: 472, h: 540, z: 40020 }),
    makeCard('card-browser', 'browser', { x: 640, y: 100, w: 560, h: 540, z: 40015 }),
    makeCard('card-memo', 'memo', { x: 1260, y: 100, w: 320, h: 260, z: 40010 }),
    makeCard('widget-artboard', 'widget', { x: 1640, y: 100, w: 420, h: 340, z: 40012 }),
  ];
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const elById = new Map([
    ['egd-canvas-viewport', viewportEl],
    ['egd-desk-rail', railBar],
    ['egd-dock', dockBar],
    ['egd-preset-bag', bagBar],
    ['egd-zoom-indicator', zoomBar],
    ...cards.map((c) => [c.id, c]),
  ]);

  const state = {
    pan: { ...focusPan },
    zoom: focusZoom,
    panTarget: { ...focusPan },
    zoomTarget: focusZoom,
    activeEntityId: 'card-chat',
    canvasSelectionRevision: 0,
    surface: { initialBrowserFocus: false, browserCardId: 'card-browser' },
    cardFullscreen: {
      cardId: 'card-chat',
      mode: 'focus',
      rect: { left: '100px', top: '100px', width: '472px', height: '540px', zIndex: '40020' },
      previousCamera: { pan: { ...initialPan }, zoom: initialZoom },
      previousHudHidden: true,
      previousMinimapOpen: false,
      previousActiveElement: null,
      _focusStageApplied: true,
      _cameraFocusZoom: true,
      focusCamera: { pan: { ...focusPan }, zoom: focusZoom },
    },
    entityFrames: {
      syncAll() { metrics.entityFramesSyncAllCalls++; },
    },
    canvasConnectors: {
      syncAll() { metrics.canvasConnectorsSyncAllCalls++; },
    },
    cardScrollRail: {
      sync() { metrics.scrollRailSyncCalls++; },
    },
    cardChromeLayer: {
      scheduleSync() {},
      syncCameraNow() {},
    },
    cardChromeOverlays: {
      scheduleSync() {},
    },
    renderSemanticProjections() {
      if (state._focusStageTransitionInFlight) {
        metrics.renderSemanticDuringInFlight++;
        return;
      }
      metrics.renderSemanticCalls++;
      const level = state.zoom < 0.5 ? 'outline' : 'detail';
      for (const c of cards) {
        c.dataset.egdSemanticLevel = c.classList.contains('egd-card-fullscreen') ? 'detail' : level;
      }
    },
    refreshSemanticProjections() {
      scheduleObserverSemanticRefresh();
    },
    refreshCanvasEdgeDots() {
      metrics.refreshEdgeDotsCalls++;
    },
    setCanvasViewportTarget(next) {
      if (next?.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next?.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
      metrics.cameraTargets.push({ zoom: state.zoom, pan: { ...state.pan }, inFlight: Boolean(state._focusStageTransitionInFlight) });
      state.renderSemanticProjections();
      api.deskRevealSyncVisuals();
      api.ambientChromeScheduleSync();
    },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    performance: { now: () => now },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafs.delete(id); },
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      timers.set(id, { fn, at: now + (Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener() {},
    removeEventListener() {},
  };

  const documentObj = {
    documentElement: rootEl,
    body: {},
    activeElement: null,
    getElementById(id) { return elById.get(id) || null; },
    querySelectorAll(sel) {
      if (sel.includes('egd-entity-active')) {
        return cards.filter((c) => c.classes.has('egd-entity-active') || c.classes.has('egd-entity-selected'));
      }
      if (sel.includes('egd-canvas-card')) return cards;
      return [];
    },
  };

  let ambientChromeSyncFrame = 0;
  const AMBIENT_CHROME_OVERLAP_IDS = ['egd-desk-rail', 'egd-dock', 'egd-zoom-indicator'];
  const AMBIENT_CHROME_OVERLAP_ATTR = 'data-egd-ambient-overlap';
  const AMBIENT_CHROME_REST_ATTR = 'data-egd-ambient-rest';
  const ambientDeskChromeOn = () => ambientOn;
  // 임시 이름 (Lane R10FIX): ambientChromeSyncState 는 호출마다 정확히 한 번 ambientChromeSyncSurfaceAttrs 를 부르므로 그 횟수로 센다.
  const ambientChromeSyncSurfaceAttrs = () => { metrics.ambientSyncStateCalls++; };
  const ambientChromeCardWorkingNow = () => !state.cardFullscreen && Boolean(state.activeEntityId);
  const ambientChromeRectsOverlap = (a, b, pad = 0) => (
    a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad
  );

  const revealBlock = extractMarkedBlock(
    surfaceJs,
    '// EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN (W1; flag EGDESK_DESK_REVEAL_TRANSITION, capability deskRevealTransition, default off):',
    '// EGD-DESIGN-V9-DESKREVEAL-JS-END',
  );

  const compiledSrc = `
    let focusStageAnimator = null;
    let sideDockInstance = null;
    let ambientChromeSyncFrame = 0;
    const AMBIENT_CHROME_OVERLAP_IDS = ${JSON.stringify(AMBIENT_CHROME_OVERLAP_IDS)};
    const AMBIENT_CHROME_OVERLAP_ATTR = ${JSON.stringify(AMBIENT_CHROME_OVERLAP_ATTR)};
    const AMBIENT_CHROME_REST_ATTR = ${JSON.stringify(AMBIENT_CHROME_REST_ATTR)};
    const FOCUS_CLOCK_ON_FIRST_FRAME_PREF = 'egdesk.focusClockOnFirstFrame';
    ${extractFunction(surfaceJs, 'focusClockOnFirstFrameOn')}
    ${extractFunction(surfaceJs, 'focusExitSmoothOn')}
    ${extractFunction(surfaceJs, 'cancelFocusExitPostSync')}
    ${extractFunction(surfaceJs, 'flushFocusExitPostSyncNow')}
    ${extractFunction(surfaceJs, 'scheduleFocusExitPostSync')}
    ${extractFunction(surfaceJs, 'ambientChromeSyncOverlap')}
    ${extractFunction(surfaceJs, 'ambientChromeSyncState')}
    ${extractFunction(surfaceJs, 'ambientChromeScheduleSync')}
    ${extractFunction(surfaceJs, 'ambientChromeOnSelectionChange')}
    ${extractFunction(surfaceJs, 'applyCardRect')}
    ${extractFunction(surfaceJs, 'focusReducedMotionNow')}
    ${extractFunction(surfaceJs, 'ensureFocusStageAnimator')}
    ${extractFunction(surfaceJs, 'focusStageCleanup')}
    ${extractFunction(surfaceJs, 'focusStageAnimateExit')}
    ${extractFunction(surfaceJs, 'setActiveEntity')}
    ${extractFunction(surfaceJs, 'exitCardFullscreen')}
    ${revealBlock}
    return {
      focusClockOnFirstFrameOn,
      focusExitSmoothOn,
      bridgeDeskRevealTransitionField,
      deskRevealTransitionOn,
      deskRevealOnFocusStart,
      deskRevealSyncVisuals,
      deskRevealTargetForExit,
      deskRevealStartChromeEnter,
      deskRevealAnimateTo,
      deskRevealResetState,
      deskRevealInterceptExit,
      deskRevealAfterExit,
      exitCardFullscreen,
      focusStageAnimateExit,
      ambientChromeSyncState,
      ambientChromeScheduleSync,
      ambientChromeOnSelectionChange,
      flushFocusExitPostSyncNow,
    };
  `;

  const syncSideDockTriggers = () => { metrics.syncSideDockCalls++; };
  const syncViewportAgendaRail = () => { metrics.syncAgendaRailCalls++; };
  const restoreHudAfterCardFullscreen = () => {};
  const syncAllBrowserCardWheelLocks = () => {};
  const syncBrowserCardWheelLock = () => {};
  const syncZoomOutControlScaleCss = () => { metrics.syncZoomOutScaleCalls++; };
  const perfZoomCompositeFrame = (_vp, settled) => { metrics.perfZoomCompositeCalls.push(Boolean(settled)); };
  const readSurfacePref = (pref) => {
    if (pref === 'egdesk.focusExitSmooth' && smooth) return 'on';
    if (pref === 'egdesk.focusClockOnFirstFrame' && (firstFrameClock === true || firstFrameClock === 'pref')) return 'on';
    return '';
  };
  const servicesRef = () => ({
    prefs: { getStringPref: () => '' },
    env: {
      get: (k) => (k === 'EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME' && firstFrameClock === 'env' ? 'on' : ''),
    },
  });
  const persistentEntityGeometry = (c) => ({
    x: parseFloat(c.style.left),
    y: parseFloat(c.style.top),
    width: parseFloat(c.style.width),
    height: parseFloat(c.style.height),
  });

  const api = new Function(
    'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state',
    'FocusStage', 'CameraFocus', 'SurfaceState', 'FirstRun',
    'persistentEntityGeometry', 'prefersReducedMotion', 'designVirtualWatch',
    'scheduleDeskSessionSave', 'syncStartPageDeskEntry', 'ZOOM_MIN', 'ZOOM_MAX', 'performance',
    'syncSideDockTriggers', 'syncViewportAgendaRail', 'restoreHudAfterCardFullscreen',
    'syncAllBrowserCardWheelLocks', 'syncBrowserCardWheelLock', 'syncZoomOutControlScaleCss',
    'perfZoomCompositeFrame', 'readSurfacePref', 'servicesRef',
    'ambientDeskChromeOn', 'ambientChromeSyncSurfaceAttrs', 'ambientChromeCardWorkingNow', 'ambientChromeRectsOverlap',
    compiledSrc,
  )(
    { importESModule: () => DeskReveal }, console, '[test]', windowObj, documentObj, state,
    FocusStage, CameraFocus, SurfaceState, {},
    persistentEntityGeometry, () => Boolean(revealReducedMotion), { isOn: () => true },
    () => {}, () => {}, 0.01, 4, windowObj.performance,
    syncSideDockTriggers, syncViewportAgendaRail, restoreHudAfterCardFullscreen,
    syncAllBrowserCardWheelLocks, syncBrowserCardWheelLock, syncZoomOutControlScaleCss,
    perfZoomCompositeFrame, readSurfacePref, servicesRef,
    ambientDeskChromeOn, ambientChromeSyncSurfaceAttrs, ambientChromeCardWorkingNow, ambientChromeRectsOverlap,
  );

  const origAmbientSync = api.ambientChromeSyncState;
  void origAmbientSync;

  api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: deskRevealOn } });
  if (deskRevealOn) api.deskRevealOnFocusStart(cardById.get('card-chat'));

  const stepRaf = (dt = 16, overrideTs = undefined, hasOverride = false) => {
    now += dt;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(hasOverride ? overrideTs : now);
    return batch.length;
  };
  const drainAll = (maxSteps = 40) => {
    for (let i = 0; i < maxSteps; i++) {
      const ranRaf = stepRaf(20);
      let ranTimer = 0;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) { timers.delete(id); entry.fn(); ranTimer++; }
      }
      if (!ranRaf && !ranTimer && rafs.size === 0 && timers.size === 0) break;
    }
  };
  const snapshotFinal = () => ({
    camera: { zoom: +state.zoom.toFixed(4), panX: +state.pan.x.toFixed(2), panY: +state.pan.y.toFixed(2) },
    cardFullscreen: state.cardFullscreen,
    activeEntityId: state.activeEntityId,
    inFlight: Boolean(state._focusStageTransitionInFlight),
    rootClasses: [...rootClasses].sort(),
    cards: cards.map((c) => ({
      id: c.id,
      left: c.style.left,
      top: c.style.top,
      width: c.style.width,
      height: c.style.height,
      zIndex: c.style.zIndex,
      semanticLevel: c.dataset.egdSemanticLevel,
      fullscreen: c.classes.has('egd-card-fullscreen'),
      active: c.classes.has('egd-entity-active'),
      selected: c.classes.has('egd-entity-selected'),
    })),
    ambientRest: rootAttrs.get(AMBIENT_CHROME_REST_ATTR) || null,
    overlaps: {
      rail: railBar.attrs.get(AMBIENT_CHROME_OVERLAP_ATTR) || null,
      dock: dockBar.attrs.get(AMBIENT_CHROME_OVERLAP_ATTR) || null,
      zoom: zoomBar.attrs.get(AMBIENT_CHROME_OVERLAP_ATTR) || null,
    },
  });

  return { api, state, cards, cardById, rootClasses, rootProps, metrics, stepRaf, drainAll, snapshotFinal, rafs, timers };
}

test('FOCUSEXIT 1. flag defaults OFF and activates only via pref or env opt-in', () => {
  let prefVal = '';
  let servicePrefVal = '';
  let envVal = '';
  const compiled = new Function(
    'readSurfacePref',
    'servicesRef',
    `${extractFunction(surfaceJs, 'focusExitSmoothOn')}\nreturn focusExitSmoothOn;`,
  )(
    (k) => (k === 'egdesk.focusExitSmooth' ? prefVal : ''),
    () => ({
      prefs: { getStringPref: (k) => (k === 'egdesk.focusExitSmooth' ? servicePrefVal : '') },
      env: { get: (k) => (k === 'EGDESK_FOCUS_EXIT_SMOOTH' ? envVal : '') },
    }),
  );

  assert.equal(compiled(), false, 'default must be OFF');
  prefVal = 'off';
  assert.equal(compiled(), false, 'off string stays OFF');
  prefVal = 'on';
  assert.equal(compiled(), true, 'readSurfacePref on turns flag ON');
  prefVal = '';
  servicePrefVal = 'on';
  assert.equal(compiled(), true, 'Services.prefs string on turns flag ON');
  servicePrefVal = '';
  envVal = 'on';
  assert.equal(compiled(), true, 'EGDESK_FOCUS_EXIT_SMOOTH=on turns flag ON');
  envVal = 'off';
  assert.equal(compiled(), false, 'EGDESK_FOCUS_EXIT_SMOOTH=off stays OFF');
});

test('FOCUSEXIT 2. negative control (flag OFF) preserves exact baseline layout/projection behavior', () => {
  const off = createFocusExitHarness({ smooth: false, deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(off.api.focusExitSmoothOn(), false);

  assert.equal(off.api.exitCardFullscreen(), true);
  assert.ok(off.metrics.chromeGbcrReads >= 3, 'flag OFF keeps baseline deskRevealTargetForExit rail/dock/bag gBCR reads');
  assert.equal(off.state._focusStageTransitionInFlight, undefined, 'flag OFF does not mark transition in-flight in deskRevealAnimateTo');

  off.stepRaf(40);
  assert.ok(off.metrics.renderSemanticCalls >= 1, 'flag OFF still runs renderSemanticProjections synchronously on intermediate exit frames');
  assert.equal(off.metrics.perfZoomCompositeCalls.length, 0, 'flag OFF does not invoke perfZoomCompositeFrame in deskRevealAnimateTo');

  off.drainAll();
  assert.ok(off.metrics.rootOffsetHeightReads >= 1, 'flag OFF still performs baseline offsetHeight read in deskRevealStartChromeEnter');
  assert.ok(off.metrics.cardGbcrReads >= 1, 'flag OFF still runs synchronous ambientChromeSyncOverlap card gBCR');
});

test('FOCUSEXIT 3. flag ON eliminates forced layouts and intermediate renderSemanticProjections on Desk Reveal exit', () => {
  const on = createFocusExitHarness({ smooth: true, deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(on.api.focusExitSmoothOn(), true);

  assert.equal(on.api.exitCardFullscreen(), true);
  assert.equal(on.metrics.chromeGbcrReads, 0, 'flag ON skips hidden rail/dock/bag gBCR on exit start');
  assert.equal(on.state._focusStageTransitionInFlight, true, 'flag ON marks exit transition in-flight immediately');

  // Same-vsync tick (now === startAt, t === 0) is skipped cleanly without redundant camera apply
  on.stepRaf(0);
  assert.equal(on.metrics.cameraTargets.length, 0, 'same-vsync t=0 tick skips no-op camera apply');

  // Intermediate frames defer renderSemanticProjections and engage perfZoomCompositeFrame
  on.stepRaf(40);
  on.stepRaf(40);
  on.stepRaf(40);
  assert.equal(on.metrics.renderSemanticCalls, 0, 'no full renderSemanticProjections during intermediate exit frames');
  assert.ok(on.metrics.perfZoomCompositeCalls.includes(false), 'perfZoomCompositeFrame(viewport, false) active during exit glide');
  assert.equal(on.metrics.cardGbcrReads, 0, 'no ambient overlap gBCR during exit glide');

  on.drainAll();
  assert.equal(on.metrics.rootOffsetHeightReads, 0, 'flag ON eliminates forced offsetHeight reflow in deskRevealStartChromeEnter');
  assert.equal(on.state._focusStageTransitionInFlight, false, 'in-flight flag cleared after settle');
  assert.ok(on.metrics.perfZoomCompositeCalls.at(-1) === true, 'perfZoomCompositeFrame(viewport, true) called on settle');
  assert.equal(on.metrics.renderSemanticCalls, 1, 'renderSemanticProjections runs once after settle');
  assert.equal(on.metrics.entityFramesSyncAllCalls, 1, 'entityFrames.syncAll runs once after settle');
  assert.equal(on.metrics.canvasConnectorsSyncAllCalls, 1, 'canvasConnectors.syncAll runs once after settle');
  assert.equal(on.metrics.syncSideDockCalls, 1, 'syncSideDockTriggers deduplicated to 1 call');
  assert.equal(on.metrics.syncAgendaRailCalls, 1, 'syncViewportAgendaRail deduplicated to 1 call');
});

test('FOCUSEXIT 4. flag ON defers sync forced layouts on non-Desk-Reveal (focusStageAnimateExit) exit path and cleans up on cancel', () => {
  const on = createFocusExitHarness({ smooth: true, deskRevealOn: false, initialZoom: 0.4 });
  assert.equal(on.api.exitCardFullscreen(), true);

  // Immediately after exitCardFullscreen returns (before first rAF), zero forced card gBCR or connector syncAll happened
  assert.equal(on.metrics.cardGbcrReads, 0, 'ambientChromeSyncOverlap deferred before first rAF');
  assert.equal(on.metrics.canvasConnectorsSyncAllCalls, 0, 'canvasConnectors.syncAll deferred until settle');
  assert.equal(on.metrics.entityFramesSyncAllCalls, 0, 'entityFrames.syncAll deferred until settle');
  assert.equal(on.metrics.syncSideDockCalls, 1, 'syncSideDockTriggers called once');
  assert.equal(on.metrics.syncAgendaRailCalls, 1, 'syncViewportAgendaRail called once');
  assert.equal(on.state._focusStageTransitionInFlight, true, 'stage animator marks transition in-flight');

  on.drainAll();
  assert.equal(on.state._focusStageTransitionInFlight, false, 'in-flight cleared on settle');
  assert.equal(on.metrics.entityFramesSyncAllCalls, 1, 'entityFrames.syncAll flushed after settle');
  assert.equal(on.metrics.canvasConnectorsSyncAllCalls, 1, 'canvasConnectors.syncAll flushed after settle');
  assert.ok(on.metrics.cardGbcrReads >= 1, 'ambient overlap synced once after settle');

  // Verify cancel/abort mid-reveal restores transition flag cleanly
  const aborted = createFocusExitHarness({ smooth: true, deskRevealOn: true, initialZoom: 0.4 });
  aborted.api.exitCardFullscreen();
  aborted.stepRaf(40);
  assert.equal(aborted.state._focusStageTransitionInFlight, true);
  aborted.api.deskRevealResetState();
  assert.equal(aborted.state._focusStageTransitionInFlight, false, 'deskRevealResetState clears in-flight flag on cancel');
  assert.ok(aborted.metrics.renderSemanticCalls >= 1, 'cancel flushes semantic projections');
});

test('FOCUSEXIT 5. flag OFF vs flag ON produce identical final screen state (cards, camera, semantic levels, classes, overlaps) across zooms 0.4 / 1 / 2', () => {
  for (const deskRevealOn of [true, false]) {
    for (const z of [0.4, 1, 2]) {
      const pan = { x: Math.round(140 - 100 * z), y: Math.round(150 - 100 * z) };
      const off = createFocusExitHarness({ smooth: false, deskRevealOn, initialZoom: z, initialPan: pan });
      const on = createFocusExitHarness({ smooth: true, deskRevealOn, initialZoom: z, initialPan: pan });

      off.api.exitCardFullscreen();
      on.api.exitCardFullscreen();
      off.drainAll();
      on.drainAll();

      assert.deepEqual(
        on.snapshotFinal(),
        off.snapshotFinal(),
        `final state must match exactly for deskReveal=${deskRevealOn} zoom=${z}`,
      );
      const expectedSem = z < 0.5 ? 'outline' : 'detail';
      for (const c of on.snapshotFinal().cards) {
        assert.equal(c.semanticLevel, expectedSem, `card ${c.id} semantic level at zoom=${z}`);
      }
    }
  }
});

// 임시 이름 (Lane R10FIX): R10 검토 M1 회귀 시험. 플래그 켬 + 비-Desk-Reveal 종료에서 FocusStage 애니메이터가
// 줄인 움직임(reducedMotion) 또는 같은 자리(samePose)로 애니메이션 없이 false 를 돌려줄 때도 이연 동기화가 한 번 실행되어야 한다.
test('FOCUSEXIT 6 (R10 M1). flag ON non-Desk-Reveal exit with reduced motion or same pose still flushes the deferred post-sync once', () => {
  const cases = [
    { name: 'reducedMotion', opts: { reducedMotion: true, initialZoom: 0.4 } },
    { name: 'samePose', opts: { initialZoom: 1.25, initialPan: { x: 240, y: 120 } } },
  ];
  for (const { name, opts } of cases) {
    const on = createFocusExitHarness({ smooth: true, deskRevealOn: false, ...opts });
    assert.equal(on.api.focusExitSmoothOn(), true);
    assert.equal(on.api.exitCardFullscreen(), true, `${name}: exit succeeds`);
    assert.ok(!on.state._focusStageTransitionInFlight, `${name}: animator never started (no settle/cancel callback will come)`);
    assert.equal(on.metrics.entityFramesSyncAllCalls, 0, `${name}: entityFrames.syncAll deferred to the next frame`);
    assert.equal(on.metrics.canvasConnectorsSyncAllCalls, 0, `${name}: canvasConnectors.syncAll deferred to the next frame`);
    // setActiveEntity 가 꺼짐·켬 모두 cardScrollRail.sync 를 직접 부르므로, 이연 동기화 몸은 '흐리기 전 + 1' 로 본다.
    const railBeforeFlush = on.metrics.scrollRailSyncCalls;
    on.drainAll();
    assert.equal(on.metrics.entityFramesSyncAllCalls, 1, `${name}: entityFrames.syncAll runs once`);
    assert.equal(on.metrics.canvasConnectorsSyncAllCalls, 1, `${name}: canvasConnectors.syncAll runs once`);
    assert.equal(on.metrics.scrollRailSyncCalls, railBeforeFlush + 1, `${name}: deferred cardScrollRail.sync runs once`);
    assert.ok(on.metrics.ambientSyncStateCalls >= 1, `${name}: ambientChromeSyncState runs after exit`);
    assert.equal(on.state._focusExitPostSyncPending, false, `${name}: post-sync pending cleared`);
    assert.equal(on.state._focusExitAmbientPending, false, `${name}: ambient pending cleared`);
    assert.equal(on.state._focusExitPostSyncRaf, 0, `${name}: no post-sync frame left behind`);
    assert.equal(on.state.zoom, opts.initialZoom, `${name}: camera returned to previousCamera`);

    // 음성 대조: 플래그 끔 경로는 그대로(동기 호출 1회씩) 이고 최종 화면이 켬과 같다.
    const off = createFocusExitHarness({ smooth: false, deskRevealOn: false, ...opts });
    assert.equal(off.api.exitCardFullscreen(), true);
    assert.equal(off.metrics.entityFramesSyncAllCalls, 1, `${name}: flag OFF syncs entity frames synchronously`);
    assert.equal(off.metrics.canvasConnectorsSyncAllCalls, 1, `${name}: flag OFF syncs connectors synchronously`);
    assert.equal(off.metrics.scrollRailSyncCalls, on.metrics.scrollRailSyncCalls, `${name}: flag OFF syncs scroll rail synchronously, same total as flag ON`);
    assert.equal(off.state._focusExitPostSyncPending, undefined, `${name}: flag OFF never marks post-sync pending`);
    off.drainAll();
    assert.deepEqual(on.snapshotFinal(), off.snapshotFinal(), `${name}: flag ON final screen equals flag OFF`);
  }
});

// 임시 이름 (Lane R10FIX): R10 검토 L4(가). Desk Reveal 활주 도중 취소(deskRevealResetState)와 returnToFocus 끝에서
// 이연된 _focusExitAmbientPending 이 남지 않고 ambient 동기화가 다시 예약되어야 한다.
test('FOCUSEXIT 7 (R10 L4 a). flag ON Desk Reveal mid-cancel and returnToFocus flush the deferred ambient sync', () => {
  const aborted = createFocusExitHarness({ smooth: true, deskRevealOn: true, initialZoom: 0.4 });
  aborted.api.exitCardFullscreen();
  aborted.stepRaf(0);
  aborted.stepRaf(40);
  assert.equal(aborted.state._focusStageTransitionInFlight, true, 'precondition: glide in flight');
  assert.equal(aborted.state._focusExitAmbientPending, true, 'precondition: ambient sync deferred during glide');
  const beforeCancel = aborted.metrics.ambientSyncStateCalls;
  aborted.api.deskRevealResetState();
  assert.equal(aborted.state._focusStageTransitionInFlight, false);
  assert.equal(aborted.state._focusExitAmbientPending, false, 'mid-cancel clears the deferred ambient flag');
  aborted.drainAll();
  assert.ok(aborted.metrics.ambientSyncStateCalls > beforeCancel, 'mid-cancel re-schedules ambientChromeSyncState');

  const back = createFocusExitHarness({ smooth: true, deskRevealOn: true, initialZoom: 0.4 });
  back.state.pan = { x: 180, y: 90 };
  back.state.zoom = 0.8;
  assert.equal(back.api.deskRevealAnimateTo({ pan: { x: 240, y: 120 }, zoom: 1.25 }, { commitOnDone: false, returnToFocus: true }), true);
  back.stepRaf(0);
  back.stepRaf(40);
  assert.equal(back.state._focusStageTransitionInFlight, true, 'precondition: returnToFocus glide in flight');
  assert.equal(back.state._focusExitAmbientPending, true, 'precondition: ambient sync deferred during returnToFocus glide');
  const beforeReturn = back.metrics.ambientSyncStateCalls;
  back.drainAll();
  assert.equal(back.state._focusStageTransitionInFlight, false);
  assert.equal(back.state._focusExitAmbientPending, false, 'returnToFocus end clears the deferred ambient flag');
  assert.ok(back.metrics.ambientSyncStateCalls > beforeReturn, 'returnToFocus end runs ambientChromeSyncState');
  assert.equal(back.state.zoom, 1.25, 'returned to focus camera');
  assert.ok(back.state.cardFullscreen, 'returnToFocus keeps focus view');

  // 음성 대조: 플래그 끔이면 ambient 이연 표시 자체가 세워지지 않는다(기존과 동일).
  const offBack = createFocusExitHarness({ smooth: false, deskRevealOn: true, initialZoom: 0.4 });
  offBack.state.pan = { x: 180, y: 90 };
  offBack.state.zoom = 0.8;
  offBack.api.deskRevealAnimateTo({ pan: { x: 240, y: 120 }, zoom: 1.25 }, { commitOnDone: false, returnToFocus: true });
  offBack.drainAll();
  assert.equal(offBack.state._focusExitAmbientPending, undefined, 'flag OFF never marks ambient pending');
  assert.equal(offBack.state.zoom, 1.25);
});

// 임시 이름 (Lane R10FIX): R10 검토 L5. ambientChromeOnSelectionChange 를 state 바인딩 없이 잘라 써도
// 플래그 끔이면 state 를 읽지 않아야 한다(w5pub 의 ambientChromeScheduleSync 와 같은 단락 순서).
test('FOCUSEXIT 8 (R10 L5). ambientChromeOnSelectionChange does not read state while the flag is OFF', () => {
  let syncCalls = 0;
  let scheduleCalls = 0;
  const make = (smoothOn, withState) => new Function(
    'ambientDeskChromeOn', 'focusExitSmoothOn', 'ambientChromeSyncState', 'ambientChromeScheduleSync',
    ...(withState ? ['state'] : []),
    `${extractFunction(surfaceJs, 'ambientChromeOnSelectionChange')}\nreturn ambientChromeOnSelectionChange;`,
  )(
    () => true, () => smoothOn, () => { syncCalls++; }, () => { scheduleCalls++; },
    ...(withState ? [withState] : []),
  );
  const offNoState = make(false, null);
  assert.doesNotThrow(() => offNoState(), 'flag OFF must not touch state');
  assert.equal(syncCalls, 1, 'flag OFF syncs immediately');
  assert.equal(scheduleCalls, 0);

  const st = { _focusExitDeferSyncLayout: true };
  make(true, st)();
  assert.equal(st._focusExitAmbientPending, true, 'flag ON + deferred layout marks ambient pending');
  assert.equal(scheduleCalls, 1, 'flag ON + deferred layout schedules');
  assert.equal(syncCalls, 1, 'flag ON + deferred layout does not sync synchronously');

  const st2 = { _focusExitDeferSyncLayout: false };
  make(true, st2)();
  assert.equal(st2._focusExitAmbientPending, undefined);
  assert.equal(syncCalls, 2, 'flag ON without deferred layout syncs immediately');
});

// 임시 이름 (Lane M7 / FOCUSFRAME): egdesk.focusClockOnFirstFrame / EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME 가 켜지면
// deskRevealAnimateTo 도 첫 그려지는 rAF 타임스탬프를 시작 시각으로 고정해 첫 프레임 건너뛰기를 막는다(꺼짐은 기존 계약 100% 유지).
test('FOCUSEXIT 9 (M7). deskRevealAnimateTo honors focusClockOnFirstFrame on 60ms & 280ms pre-rAF stalls while OFF keeps baseline jump', () => {
  const fromCam = { pan: { x: 240, y: 120 }, zoom: 1.25 };
  const toCam = { pan: { x: 120, y: 80 }, zoom: 0.4 };
  const dur = DeskReveal.REVEAL_DURATION_MS;
  const poseAt60 = DeskReveal.interpolateRevealCamera(fromCam, toCam, 60 / dur);
  const poseAt16 = DeskReveal.interpolateRevealCamera(fromCam, toCam, 16 / dur);

  // 1. Default OFF (baseline negative control): 60ms pre-rAF stall jumps >50% of ease-out curve on frame 1; 280ms stall instant-commits.
  const off60 = createFocusExitHarness({ smooth: false, firstFrameClock: false, deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(off60.api.focusClockOnFirstFrameOn(), false, 'focusClockOnFirstFrame defaults OFF');
  assert.equal(off60.api.exitCardFullscreen(), true);
  off60.stepRaf(60);
  assert.equal(off60.metrics.cameraTargets.length, 1);
  assert.ok(Math.abs(off60.metrics.cameraTargets[0].zoom - poseAt60.zoom) < 1e-6, 'OFF jumps straight to t=60/280 on frame 1');
  assert.ok(off60.metrics.cameraTargets[0].zoom < 0.8, 'OFF skips over half the zoom-out curve on 60ms stall');
  off60.drainAll();

  const off280 = createFocusExitHarness({ smooth: false, firstFrameClock: false, deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(off280.api.exitCardFullscreen(), true);
  off280.stepRaf(280);
  assert.equal(off280.state.zoom, 0.4, 'OFF completes immediately on a 280ms pre-rAF stall');
  assert.equal(off280.state.cardFullscreen, null, 'OFF commits exit on frame 1 under 280ms stall');

  // 2. ON via both pref and env (smooth=false): 60ms pre-rAF stall starts cleanly at t=0 (fromCamera), frame 2 moves by 16ms delta, final state matches OFF.
  for (const mode of ['pref', 'env']) {
    const on60 = createFocusExitHarness({ smooth: false, firstFrameClock: mode, deskRevealOn: true, initialZoom: 0.4 });
    assert.equal(on60.api.focusClockOnFirstFrameOn(), true, `${mode}: focusClockOnFirstFrame activates`);
    assert.equal(on60.api.exitCardFullscreen(), true);
    on60.stepRaf(60); // 60ms pre-rAF stall -> frame 1 anchors startAt=1060, t=0
    assert.equal(on60.metrics.cameraTargets.length, 1, `${mode}: frame 1 applies start pose`);
    assert.ok(Math.abs(on60.metrics.cameraTargets[0].zoom - fromCam.zoom) < 1e-9, `${mode}: frame 1 stays at exact fromCamera (progress === 0)`);
    assert.ok(on60.state.cardFullscreen, `${mode}: still in focus context on frame 1`);
    assert.ok(on60.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), `${mode}: revealing class remains active`);

    on60.stepRaf(16); // +16ms after frame 1 -> t = 16/280 (NOT 76/280)
    assert.equal(on60.metrics.cameraTargets.length, 2, `${mode}: frame 2 applies first motion step`);
    assert.ok(Math.abs(on60.metrics.cameraTargets[1].zoom - poseAt16.zoom) < 1e-6, `${mode}: frame 2 matches exact 16ms delta (${on60.metrics.cameraTargets[1].zoom} vs ${poseAt16.zoom})`);
    assert.ok(on60.state.cardFullscreen, `${mode}: not committed prematurely`);

    on60.stepRaf(dur - 16); // +280ms from frame 1 -> t = 1, commit
    assert.equal(on60.state.zoom, 0.4, `${mode}: finishes at exact target zoom`);
    assert.equal(on60.state.cardFullscreen, null, `${mode}: commits exit at frame1 + durationMs`);
    on60.drainAll();
    assert.deepEqual(on60.snapshotFinal(), off60.snapshotFinal(), `${mode}: final screen state matches OFF`);

    // 280ms pre-rAF cold stall must NOT instant-commit on frame 1
    const on280 = createFocusExitHarness({ smooth: false, firstFrameClock: mode, deskRevealOn: true, initialZoom: 0.4 });
    assert.equal(on280.api.exitCardFullscreen(), true);
    on280.stepRaf(280);
    assert.ok(Math.abs(on280.state.zoom - fromCam.zoom) < 1e-9, `${mode}: 280ms stall still anchors at fromCamera on frame 1`);
    assert.ok(on280.state.cardFullscreen, `${mode}: 280ms stall does not commit early`);
    on280.stepRaf(140);
    assert.ok(on280.state.zoom < fromCam.zoom && on280.state.zoom > toCam.zoom, `${mode}: midpoint glides smoothly after 280ms stall`);
    on280.stepRaf(140);
    assert.equal(on280.state.zoom, 0.4);
    assert.equal(on280.state.cardFullscreen, null);
  }

  // 3. ON combined with focusExitSmooth=on: frame 1 anchors clock and skips no-op apply; frame 2 starts smoothly at +16ms delta (NOT +76ms).
  const smoothOn = createFocusExitHarness({ smooth: true, firstFrameClock: 'env', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(smoothOn.api.exitCardFullscreen(), true);
  smoothOn.stepRaf(60); // frame 1 anchors startAt=1060, t=0, smooth skips no-op camera apply
  assert.equal(smoothOn.metrics.cameraTargets.length, 0, 'smooth+ffclock skips redundant fromCamera apply on frame 1');
  assert.equal(smoothOn.state.zoom, fromCam.zoom, 'smooth+ffclock keeps exact fromCamera on frame 1');
  assert.equal(smoothOn.state._focusStageTransitionInFlight, true);

  smoothOn.stepRaf(16); // +16ms from frame 1 -> t = 16/280
  assert.equal(smoothOn.metrics.cameraTargets.length, 1);
  assert.ok(Math.abs(smoothOn.metrics.cameraTargets[0].zoom - poseAt16.zoom) < 1e-6, 'smooth+ffclock frame 2 matches exact 16ms delta');
  assert.ok(smoothOn.metrics.perfZoomCompositeCalls.includes(false), 'perfZoomCompositeFrame(vp, false) active on glide');

  smoothOn.stepRaf(dur - 16);
  assert.equal(smoothOn.state.zoom, 0.4);
  assert.equal(smoothOn.state.cardFullscreen, null);
  assert.equal(smoothOn.state._focusStageTransitionInFlight, false);
  assert.equal(smoothOn.metrics.perfZoomCompositeCalls.at(-1), true);
  smoothOn.drainAll();
  assert.deepEqual(smoothOn.snapshotFinal(), off60.snapshotFinal(), 'smooth+ffclock final screen state matches OFF');

  // Smooth + ffclock under 280ms pre-rAF cold stall also does not instant-commit
  const smooth280 = createFocusExitHarness({ smooth: true, firstFrameClock: 'pref', deskRevealOn: true, initialZoom: 0.4 });
  smooth280.api.exitCardFullscreen();
  smooth280.stepRaf(280);
  assert.equal(smooth280.metrics.cameraTargets.length, 0);
  assert.ok(smooth280.state.cardFullscreen, 'smooth+ffclock 280ms stall does not commit early');
  smooth280.stepRaf(16);
  assert.ok(Math.abs(smooth280.state.zoom - poseAt16.zoom) < 1e-6);
  smooth280.drainAll();
  assert.equal(smooth280.state.cardFullscreen, null);
});

test('FOCUSEXIT 10 (M7). focusClockOnFirstFrame preserves reduced-motion, duration<=0 floor, cancellation/supersede, returnToFocus, and non-finite rAF timestamps', () => {
  // 1. prefers-reduced-motion still snaps synchronously with 0 reveal animation rAFs (identical to OFF)
  const reducedOff = createFocusExitHarness({ smooth: false, firstFrameClock: false, deskRevealOn: true, initialZoom: 0.4, revealReducedMotion: true });
  assert.equal(reducedOff.api.exitCardFullscreen(), true);
  const reduced = createFocusExitHarness({ smooth: false, firstFrameClock: 'env', deskRevealOn: true, initialZoom: 0.4, revealReducedMotion: true });
  assert.equal(reduced.api.exitCardFullscreen(), true);
  assert.equal(reduced.metrics.cameraTargets.length, 1, 'reduced-motion snaps camera in a single synchronous apply');
  assert.equal(reduced.state.zoom, 0.4, 'reduced-motion snaps camera immediately');
  assert.equal(reduced.state.cardFullscreen, null, 'reduced-motion commits exit immediately');
  assert.equal(reduced.rafs.size, reducedOff.rafs.size, 'reduced-motion schedules no extra rAF beyond baseline commit observers');
  reduced.drainAll();
  reducedOff.drainAll();
  assert.equal(reduced.metrics.cameraTargets.length, 1, 'reduced-motion produces zero animation frames on subsequent rAFs');
  assert.deepEqual(reduced.snapshotFinal(), reducedOff.snapshotFinal(), 'reduced-motion final state matches OFF');

  // 2. durationMs <= 0 preserves Math.max(80, durationMs) 80ms floor without NaN and anchors to first rAF
  const zeroDur = createFocusExitHarness({ smooth: false, firstFrameClock: 'pref', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(zeroDur.api.deskRevealAnimateTo({ pan: { x: 120, y: 80 }, zoom: 0.4 }, { durationMs: 0, commitOnDone: true }), true);
  zeroDur.stepRaf(60); // anchors at t=0
  assert.equal(zeroDur.state.zoom, 1.25, 'durationMs=0 anchors at fromCamera on frame 1');
  assert.ok(zeroDur.state.cardFullscreen);
  zeroDur.stepRaf(40); // t=0.5 of 80ms floor
  assert.ok(Number.isFinite(zeroDur.state.zoom) && zeroDur.state.zoom < 1.25 && zeroDur.state.zoom > 0.4, 'durationMs=0 interpolates smoothly over 80ms floor');
  zeroDur.stepRaf(40); // t=1.0 -> commits
  assert.equal(zeroDur.state.zoom, 0.4);
  assert.equal(zeroDur.state.cardFullscreen, null);

  // 3. Rapid supersede before frame 1 (double Esc / re-trigger) cancels old rAF and anchors cleanly on new frame 1
  const sup = createFocusExitHarness({ smooth: false, firstFrameClock: 'env', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(sup.api.exitCardFullscreen(), true);
  assert.equal(sup.rafs.size, 1);
  // Supersede before first rAF runs
  assert.equal(sup.api.deskRevealAnimateTo({ pan: { x: 120, y: 80 }, zoom: 0.4 }, { durationMs: 280, commitOnDone: true }), true);
  assert.equal(sup.rafs.size, 1, 'old rAF cancelled cleanly on supersede');
  sup.stepRaf(75); // frame 1 of superseding animation -> anchors cleanly at t=0
  assert.equal(sup.state.zoom, 1.25);
  assert.ok(sup.state.cardFullscreen);
  sup.stepRaf(280);
  assert.equal(sup.state.zoom, 0.4);
  assert.equal(sup.state.cardFullscreen, null);

  // 4. Mid-exit supersede by returnToFocus (Cmd+ reverse) + smooth=true flushes ambient pending without committing exit
  const rev = createFocusExitHarness({ smooth: true, firstFrameClock: 'pref', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(rev.api.exitCardFullscreen(), true);
  rev.stepRaf(60); // frame 1 anchor
  rev.stepRaf(80); // mid-exit glide
  const midZoom = rev.state.zoom;
  assert.ok(midZoom < 1.25 && midZoom > 0.4);
  assert.equal(rev.api.deskRevealAnimateTo({ pan: { x: 240, y: 120 }, zoom: 1.25 }, { durationMs: 200, commitOnDone: false, returnToFocus: true }), true);
  rev.stepRaf(60); // reverse frame 1 anchors cleanly at midZoom (skips no-op under smooth)
  assert.equal(rev.state.zoom, midZoom, 'returnToFocus anchors on first rAF without jumping back');
  const beforeRevDone = rev.metrics.ambientSyncStateCalls;
  rev.stepRaf(16);
  assert.ok(rev.state.zoom > midZoom && rev.state.zoom < 1.25, 'returnToFocus glides smoothly toward focusCamera');
  rev.drainAll();
  assert.equal(rev.state.zoom, 1.25, 'returnToFocus finishes at focusCamera');
  assert.ok(rev.state.cardFullscreen, 'returnToFocus does not commit exit');
  assert.equal(rev.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);
  assert.equal(rev.state._focusStageTransitionInFlight, false);
  assert.equal(rev.state._focusExitAmbientPending, false);
  assert.ok(rev.metrics.ambientSyncStateCalls > beforeRevDone, 'returnToFocus flushes deferred ambient sync');

  // 5. Abort before frame 1 (rapid re-entry / reset) leaves zero dangling rAFs or in-flight flags
  const abortPre = createFocusExitHarness({ smooth: true, firstFrameClock: 'env', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(abortPre.api.exitCardFullscreen(), true);
  assert.equal(abortPre.rafs.size, 1);
  abortPre.api.deskRevealResetState();
  assert.equal(abortPre.rafs.size, 0, 'abort before frame 1 cancels rAF');
  assert.equal(abortPre.state._focusStageTransitionInFlight, false, 'abort before frame 1 clears in-flight flag');
  assert.equal(abortPre.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);

  // 6. Non-finite rAF timestamp (undefined) falls back to performance.now() cleanly without NaN
  const undefTs = createFocusExitHarness({ smooth: false, firstFrameClock: 'pref', deskRevealOn: true, initialZoom: 0.4 });
  assert.equal(undefTs.api.exitCardFullscreen(), true);
  undefTs.stepRaf(60, undefined, true); // frame 1 receives undefined -> falls back to performance.now() (1060)
  assert.equal(undefTs.state.zoom, 1.25, 'undefined rAF ts anchors cleanly via performance.now()');
  undefTs.stepRaf(140, undefined, true); // +140ms -> midpoint
  assert.ok(Number.isFinite(undefTs.state.zoom) && undefTs.state.zoom < 1.25 && undefTs.state.zoom > 0.4);
  undefTs.stepRaf(140, undefined, true); // +280ms -> complete
  assert.equal(undefTs.state.zoom, 0.4);
  assert.equal(undefTs.state.cardFullscreen, null);
});
