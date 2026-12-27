import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractBalancedBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `signature not found: ${signature}`);
  const braceStart = signature.endsWith('{') ? start + signature.length - 1 : source.indexOf('{', start);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (inSingle) { if (ch === '\\') { i += 1; continue; } if (ch === "'") inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') { i += 1; continue; } if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') { i += 1; continue; } if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unbalanced block for: ${signature}`);
}

test('FirstRun recognizes shapes, boardProjections, and runtimeState.uri in empty/untouched checks', () => {
  assert.equal(
    FirstRun.isDeskSessionEmpty({ cards: [], strokes: [], shapes: [{ id: 'shape-1', type: 'rect' }] }),
    false,
    'desk session with shapes must not be classified as empty',
  );
  assert.equal(
    FirstRun.isDeskSessionEmpty({
      cards: [],
      strokes: [],
      boardProjections: { projections: { 'proj-1': { boardId: 'b1' } } },
    }),
    false,
    'desk session with boardProjections must not be classified as empty',
  );
  assert.equal(
    FirstRun.isUntouchedStartBrowserOnly({
      cards: [{ id: 'b1', type: 'browser', runtimeState: { uri: 'https://example.com' } }],
    }),
    false,
    'browser card with navigated runtimeState.uri must not be treated as untouched start browser',
  );
});

test('delayed first-run URL focus aborts when user already exited initial focus or moved focus elsewhere', () => {
  const startMarker = 'let card = document.getElementById(state.surface.browserCardId)';
  const endMarker = 'if (!focusInitialBrowser)';
  const startIdx = surfaceSource.indexOf(startMarker);
  const endIdx = surfaceSource.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const block = surfaceSource.slice(startIdx, endIdx).replace(/\}\s*$/, '');

  let focusCalls = 0;
  const timers = [];
  const otherInput = { id: 'other-input', isConnected: true };
  const urlInput = {
    value: 'chrome://userchrome/content/egdesk-start.html',
    placeholder: '',
    focus() { focusCalls += 1; },
  };
  const browserCard = {
    id: 'egd-browser-card-1',
    isConnected: true,
    querySelector: (sel) => (sel === '.egd-card-url' ? urlInput : null),
  };
  const state = {
    surface: { browserCardId: 'egd-browser-card-1', initialBrowserFocus: true },
  };
  const doc = {
    body: { id: 'body' },
    documentElement: { id: 'html' },
    activeElement: null,
    hasFocus: () => true,
    getElementById: (id) => (id === 'egd-browser-card-1' ? browserCard : null),
    querySelector: () => browserCard,
  };

  const runBranch = new Function(
    'document', 'window', 'state', 'launchPlan', 'EGDESK_START_URI', 'spawnBrowserCard', 'focusInitialBrowserCard',
    block,
  );

  // Case 1: user exits initialBrowserFocus before 0ms callback fires
  runBranch(doc, { setTimeout: (fn) => timers.push(fn) }, state, null, 'chrome://userchrome/content/egdesk-start.html', () => browserCard, () => true);
  assert.equal(timers.length, 1);
  state.surface.initialBrowserFocus = false;
  timers.shift()();
  assert.equal(focusCalls, 0, 'must not focus URL input after user exited initial browser focus');

  // Case 2: user moves focus to another input before 0ms callback fires
  state.surface.initialBrowserFocus = true;
  runBranch(doc, { setTimeout: (fn) => timers.push(fn) }, state, null, 'chrome://userchrome/content/egdesk-start.html', () => browserCard, () => true);
  doc.activeElement = otherInput;
  timers.shift()();
  assert.equal(focusCalls, 0, 'must not steal focus when user focused another input');
});

test('restoreSideDockSession aborts delayed camera nudge if user panned or zoomed after restore started', () => {
  const fnSrc = extractBalancedBlock(surfaceSource, '  function restoreSideDockSession() {');
  const timers = [];
  const rafs = [];
  const cameraCalls = [];
  const state = {
    canvasUserCameraRevision: 5,
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    panTarget: { x: 200, y: 0 },
    zoomTarget: 1,
    setCanvasViewportTarget(target, opts) { cameraCalls.push({ target, opts }); },
  };
  const card = {
    id: 'card-1',
    isConnected: true,
    hidden: false,
    classList: { contains: () => true },
    dataset: {},
    getBoundingClientRect: () => ({ left: 160, right: 940, width: 780, height: 400 }),
  };
  const restore = new Function(
    'readSurfacePref', 'SideDock', 'deskSideDock', 'syncSideDockTriggers',
    'sideDockInstance', 'safeViewportRect', 'state', 'document', 'window',
    `${fnSrc}\nreturn restoreSideDockSession;`,
  )(
    () => ({ pinnedCards: [{ id: 'side-1' }] }),
    { SIDE_DOCK_PREF_KEY: 'egdesk.sideDock' },
    () => ({ restoreSavedSession: () => ({ restored: 1, restoredIds: ['side-1'], pending: 0 }) }),
    () => {},
    { isVisible: () => true, getSide: () => 'right' },
    () => ({ left: 100, right: 900, top: 60, bottom: 860 }),
    state,
    { getElementById: () => null, querySelectorAll: () => [card] },
    { requestAnimationFrame: (fn) => rafs.push(fn), setTimeout: (fn) => timers.push(fn) },
  );

  restore();
  // User manually pans/zooms before delayed callbacks fire
  state.canvasUserCameraRevision = 6;
  while (rafs.length) rafs.shift()();
  while (timers.length) timers.shift()();
  assert.equal(cameraCalls.length, 0, 'must not yank camera after user changed canvasUserCameraRevision');
});

test('expandToSpatialCanvas rolls back expanded state and side-dock hide when onSpatialExpand fails or returns null', () => {
  let hiddenTab = false;
  let collapsedDock = false;
  const dock = {
    isPinned: () => true,
    setTabHidden: (_id, val) => { hiddenTab = val; },
    setCollapsed: (val) => { collapsedDock = val; },
    setStackItemCollapsed: () => {},
    selectTab: () => {},
    getLayoutMode: () => 'tabs',
    isCollapsed: () => collapsedDock,
    listEntries: () => [{ id: 'egd-visual-brief-dock-tab' }],
  };
  const host = createVisualBriefHost({
    enabled: true,
    hostMode: 'side-dock',
    getSideDock: () => dock,
    onSpatialExpand: () => null,
  });
  const ok = host.expandToSpatialCanvas({ id: 'brief-fail-1', title: '테스트 브리핑' });
  assert.equal(ok, false, 'expandToSpatialCanvas must return false when onSpatialExpand returns null');
  assert.equal(host.getState().spatialExpandedBriefId, null, 'spatialExpandedBriefId must roll back on failure');
  assert.equal(hiddenTab, false, 'side-dock tab must be restored when spatial expand fails');
});

test('browser URL input 0ms select aborts if focus moved or user changed selection or IME is composing', () => {
  const startMarker = "urlInput.addEventListener('focus', () => {";
  const endMarker = "urlInput.addEventListener('blur', () => {";
  const startIdx = surfaceSource.indexOf(startMarker);
  const endIdx = surfaceSource.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const block = surfaceSource.slice(startIdx, endIdx);

  const timers = [];
  let selectCalls = 0;
  let focusHandler = null;
  const urlInput = {
    isConnected: true,
    value: 'https://example.com',
    selectionStart: 0,
    selectionEnd: 0,
    _egdImeComposing: false,
    addEventListener(type, fn) { if (type === 'focus') focusHandler = fn; },
    select() { selectCalls += 1; },
  };
  const doc = { activeElement: urlInput };
  const card = { _egdImeComposing: false };
  new Function('urlInput', 'window', 'document', 'card', block)(
    urlInput,
    { setTimeout: (fn) => timers.push(fn) },
    doc,
    card,
  );
  assert.equal(typeof focusHandler, 'function');

  // Case 1: focus moved away before 0ms select fires
  focusHandler();
  doc.activeElement = { id: 'other' };
  timers.shift()();
  assert.equal(selectCalls, 0, 'must not call select() after focus moved elsewhere');

  // Case 2: user moved cursor before 0ms select fires
  doc.activeElement = urlInput;
  urlInput.selectionStart = 0;
  urlInput.selectionEnd = 0;
  focusHandler();
  urlInput.selectionStart = 5;
  urlInput.selectionEnd = 5;
  timers.shift()();
  assert.equal(selectCalls, 0, 'must not clobber user cursor position');
});
