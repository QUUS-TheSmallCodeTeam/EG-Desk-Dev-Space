// 임시 이름(승인 대기): Wave 9 Live Headless Gecko P1/P2 Fixes (W9-D1..W9-D11)
// Pure-Node regression suite (0 browser launches; supports EGDESK_W9_APP_DIR for positive vs negative control against base e2abb610).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_W9_APP_DIR
  ? path.resolve(process.env.EGDESK_W9_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const keysSrc = readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceKeys.mjs'), 'utf8').replace(/\r\n/g, '\n');

const { readCssRules } = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDesignTokens.sys.mjs')).href);
const SurfaceKeys = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceKeys.mjs')).href);
const Connectors = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function getWave9CssBlock() {
  const begin = '/* -- Wave 9 Collab, Attachments, Activity Panel, Stacked Modals & Design-Bar Clearance Fixes BEGIN -- */';
  const end = '/* -- Wave 9 Collab, Attachments, Activity Panel, Stacked Modals & Design-Bar Clearance Fixes END -- */';
  return sliceBetween(surfaceCss, begin, end);
}

function parseWave9CssRules() {
  return readCssRules(getWave9CssBlock()).map((r) => ({
    selectors: r.selectors || [],
    selectorText: (r.selectors || []).join(', '),
    decls: new Map(r.declarations || []),
  }));
}

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ix * iy;
}

// ---------------------------------------------------------------------------
// 1. W9-D1: Multi-Board Spatial Brief Ghost Leak Cleanup
// ---------------------------------------------------------------------------
test('W9-D1: clearSpatialBriefsForBoard isolates and clears mounted spatial frames/nodes on board close & switch', () => {
  const fnSrc = sliceBetween(
    surfaceJs,
    '  function clearSpatialBriefsForBoard(boardId = null, { clearAll = false } = {}) {',
    '\n  function highlightSpatialBriefNode(',
  );

  const expanded = new Set(['brief-b2-a', 'brief-b2-b', 'brief-b1-c']);
  const collapsedLog = [];
  let clearCalled = 0;
  let cancelledArc = 0;
  let cancelledRaf = 0;
  let emptyHintSynced = 0;

  const spatialBriefBoardByBriefId = new Map([
    ['brief-b2-a', 'board-b2'],
    ['brief-b2-b', 'board-b2'],
    ['brief-b1-c', 'board-b1'],
  ]);

  const ctrl = {
    getState: () => ({ expandedBriefIds: [...expanded] }),
    collapse: (id) => { expanded.delete(id); collapsedLog.push(id); return { collapsed: true, briefId: id }; },
    clear: () => {
      clearCalled += 1;
      const ids = [...expanded];
      expanded.clear();
      return { collapsedIds: ids };
    },
  };

  const runClear = new Function(
    'window', 'spatialCardEdgeRefreshRaf', 'preziArcPlayerInstance',
    'spatialBriefControllerInstance', 'spatialBriefBoardByBriefId', 'syncEmptyCanvasHint',
    `${fnSrc}\nreturn clearSpatialBriefsForBoard;`,
  )(
    { cancelAnimationFrame: () => { cancelledRaf += 1; } },
    42,
    { cancel: () => { cancelledArc += 1; } },
    ctrl,
    spatialBriefBoardByBriefId,
    () => { emptyHintSynced += 1; },
  );

  // Scoped board close clears only board-b2's briefs, keeping board-b1 intact.
  const resScoped = runClear('board-b2');
  assert.deepEqual(resScoped.collapsedIds.sort(), ['brief-b2-a', 'brief-b2-b']);
  assert.deepEqual([...expanded], ['brief-b1-c']);
  assert.equal(spatialBriefBoardByBriefId.has('brief-b2-a'), false);
  assert.equal(spatialBriefBoardByBriefId.get('brief-b1-c'), 'board-b1');
  assert.equal(cancelledRaf, 1);
  assert.equal(cancelledArc, 1);
  assert.equal(emptyHintSynced, 1);

  // Full board teardown (clearAll) wipes all remaining spatial frames/nodes.
  const resAll = runClear(null, { clearAll: true });
  assert.deepEqual(resAll.collapsedIds, ['brief-b1-c']);
  assert.equal(expanded.size, 0);
  assert.equal(spatialBriefBoardByBriefId.size, 0);
  assert.equal(clearCalled, 1);

  // Verify wiring in expand/collapse, board switch, and finishAgendaClose.
  const expandSrc = sliceBetween(surfaceJs, '  function expandSpatialBriefOnCanvas(', '\n  function collapseSpatialBriefOnCanvas(');
  assert.match(expandSrc, /spatialBriefBoardByBriefId\.set\(brief\.id,/);
  const switchSrc = sliceBetween(surfaceJs, '  function selectBoardProjection(', '\n  function ');
  assert.match(switchSrc, /clearSpatialBriefsForBoard\(/);
  const closeSrc = sliceBetween(surfaceJs, '  async function finishAgendaClose(', '\n  function ');
  assert.match(closeSrc, /clearSpatialBriefsForBoard\(projection\.boardId\)/);
});

// ---------------------------------------------------------------------------
// 2. W9-D2: Multi-Agent Member Chip Row Wraps Cleanly Without Pushing [초대] Off-Card
// ---------------------------------------------------------------------------
test('W9-D2: Wave 9 CSS constrains non-empty member chip rows so chips wrap left and [초대] stays pinned right', () => {
  const rules = parseWave9CssRules();

  const headRule = rules.find(r => r.selectors.some(s => s.endsWith('.egd-codex-thread-active-head') && !s.includes(':has(.egd-chat-input-chip')));
  assert.ok(headRule, 'active-head constraint rule present');
  assert.equal(headRule.decls.get('min-width'), '0');
  assert.equal(headRule.decls.get('max-width'), '100%');
  assert.equal(headRule.decls.get('flex-shrink'), '0');

  const rowRule = rules.find(r => r.selectors.some(s => s.endsWith('.egd-codex-thread-members-row:not(:has(> .egd-codex-thread-members:empty))')));
  assert.ok(rowRule, 'non-empty members-row constraint rule present');
  assert.equal(rowRule.decls.get('flex-wrap'), 'nowrap');
  assert.equal(rowRule.decls.get('max-width'), '100%');
  assert.equal(rowRule.decls.get('min-width'), '0');

  const listRule = rules.find(r => r.selectors.some(s => s.endsWith('> .egd-codex-thread-members')));
  assert.ok(listRule, 'non-empty members list wrap rule present');
  assert.equal(listRule.decls.get('flex-wrap'), 'wrap');
  assert.equal(listRule.decls.get('min-width'), '0');

  const actionRule = rules.find(r => r.selectors.some(s => s.endsWith('> .egd-codex-thread-members-action')));
  assert.ok(actionRule, 'invite action pinned flex-shrink:0 rule present');
  assert.equal(actionRule.decls.get('flex'), '0 0 auto');
});

// ---------------------------------------------------------------------------
// 3. W9-D3: Layer-2 Chrome Bar Right-Click & #egd-placement-menu Esc Focus Restoration
// ---------------------------------------------------------------------------
test('W9-D3: right-clicking Layer-2 .egd-card-chrome-bar opens placement menu and Esc restores focus to visible chrome grip', () => {
  const opsSrc = sliceBetween(
    surfaceJs,
    '    // --- the placement menu (right-click on a View bar or on the empty Canvas with a selection) ---',
    '    viewport.addEventListener(\'contextmenu\', ev => {',
  );

  // Verify Layer-2 chrome bar right-click handler exists and delegates to openPlacementMenu.
  assert.match(opsSrc, /window\.addEventListener\('contextmenu',\s*ev => \{/);
  assert.match(opsSrc, /ev\.target\?\.closest\?\.\('\.egd-card-chrome-bar'\)/);
  assert.match(opsSrc, /ev\.preventDefault\(\);/);
  assert.match(opsSrc, /openPlacementMenu\(ev\.clientX,\s*ev\.clientY,\s*card\);/);

  // Behaviorally execute return-target selection when in-card header is hidden (Layer-2 owns chrome).
  const isVisibleSrc = sliceBetween(opsSrc, '      const isReturnVisible = (node) => {', '      menu._returnTo =');
  const resolveReturn = new Function(
    'document', 'target', 'HEADER_SELECTOR', 'viewport', 'getComputedStyle',
    `${isVisibleSrc}
      return chromeReturn || (isReturnVisible(headerReturn) ? headerReturn : null) || (isReturnVisible(target) ? target : null) || viewport;`,
  );

  const grip = {
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 280, height: 32 }),
    focus: () => {},
  };
  const hiddenHeader = {
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    focus: () => {},
  };
  const card = {
    id: 'egd-card-chat-1',
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    querySelector: () => hiddenHeader,
    getBoundingClientRect: () => ({ width: 520, height: 500 }),
    focus: () => {},
  };
  const chromeItem = {
    querySelector: (sel) => (sel.includes('.egd-card-chrome-grip') ? grip : null),
  };
  const viewport = { focus: () => {} };
  const doc = {
    querySelector: (sel) => (sel.includes('data-card-id="egd-card-chat-1"') ? chromeItem : null),
  };

  const chosen = resolveReturn(doc, card, '.egd-chat-card-header', viewport, (el) => ({
    display: el === hiddenHeader ? 'none' : 'flex',
    visibility: 'visible',
  }));
  assert.equal(chosen, grip, 'Esc from #egd-placement-menu restores focus to visible Layer-2 .egd-card-chrome-grip');
});

// ---------------------------------------------------------------------------
// 4. W9-D4 & W9-D11: #egd-codex-activity-panel Esc, Room/Board Switch Cleanup, Above-Fold & Heading Dedup
// ---------------------------------------------------------------------------
test('W9-D4: codex-activity-panel registers in EscapeLayerStack, closes on Esc/room/board switch, and restores opener focus', () => {
  // Registry entry in EGDeskSurfaceKeys.mjs
  const regEntry = SurfaceKeys.ESCAPE_LAYER_REGISTRY.find(entry => entry.id === 'codex-activity-panel');
  assert.ok(regEntry, 'codex-activity-panel registered in ESCAPE_LAYER_REGISTRY');
  assert.equal(regEntry.kind, 'panel');
  assert.match(keysSrc, /id:\s*'codex-activity-panel'/);

  // Execute closeCodexActivityPanel behaviorally
  const closeFnSrc = sliceBetween(
    surfaceJs,
    '  function closeCodexActivityPanel({ restoreFocus = false } = {}) {',
    '\n  const ZOOM_MIN =',
  );
  let removed = false;
  let focusedNode = null;
  let replacedDetails = 0;
  const openerBtn = {
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    focus: () => { focusedNode = openerBtn; },
  };
  const panelNode = { remove: () => { removed = true; } };
  const state = {
    codex: {
      activityThreadId: 'thread-b',
      activityFocus: 'approval',
      _activityPanelOpener: openerBtn,
    },
  };
  const closeActivity = new Function(
    'document', 'state', 'activityPanelComposing', 'activityPanelDeferred', 'replaceCodexActivityDetails', 'getComputedStyle',
    `${closeFnSrc}\nreturn closeCodexActivityPanel;`,
  )(
    { body: {}, documentElement: {}, getElementById: (id) => (id === 'egd-codex-activity-panel' ? panelNode : null), querySelector: () => null },
    state,
    false,
    false,
    () => { replacedDetails += 1; },
    () => ({ display: 'inline-flex', visibility: 'visible' }),
  );

  const closed = closeActivity({ restoreFocus: true });
  assert.equal(closed, true);
  assert.equal(removed, true);
  assert.equal(replacedDetails, 1);
  assert.equal(state.codex.activityThreadId, null);
  assert.equal(state.codex._activityPanelOpener, null);
  assert.equal(focusedNode, openerBtn, 'restores focus to activity opener button');

  // Verify Escape layer registration + capture yield + room/board switch cleanup hooks
  const escSrc = sliceBetween(surfaceJs, '  function installEscapeLayers() {', '\n  function ');
  assert.match(escSrc, /id:\s*'codex-activity-panel'/);
  assert.match(escSrc, /attention-notice[\s\S]{0,200}#egd-codex-activity-panel/);

  const selectThreadSrc = sliceBetween(surfaceJs, '      selectThread(threadId, options = {}) {', '\n      detachBoardThread(');
  assert.match(selectThreadSrc, /closeCodexActivityPanel\(\{ restoreFocus: false \}\)/);

  const finishCloseSrc = sliceBetween(surfaceJs, '  async function finishAgendaClose(', '\n  function ');
  assert.match(finishCloseSrc, /closeCodexActivityPanel\(\{ restoreFocus: false \}\)/);

  // Compact approval CSS rules keep approval buttons above fold while preserving pre max-height: 220px
  const rules = parseWave9CssRules();
  const approvalBtnRule = rules.find(r => r.selectorText.includes('#egd-codex-activity-panel .egd-codex-approval-pending > button[data-testid="chat-approval-choice"]'));
  assert.ok(approvalBtnRule, 'compact approval button CSS rule present');
  assert.equal(approvalBtnRule.decls.get('min-height'), '30px');
});

test('W9-D11: renderCodexActivityPanel deduplicates consecutive identical empty legacy run headings', () => {
  const renderSrc = sliceBetween(
    surfaceJs,
    '  function renderCodexActivityPanel() {',
    '\n  function closeCodexActivityPanel(',
  );
  assert.match(renderSrc, /let lastEmptyRunHeading = null;/);
  assert.match(renderSrc, /if \(!hasRunBody && !run\.runId && lastEmptyRunHeading === runLabel\)/);
  assert.match(renderSrc, /lastEmptyRunHeading = hasRunBody \? null : runLabel;/);
});

// ---------------------------------------------------------------------------
// 5. W9-D5: Stacked Modal Mutual Exclusion & Z-Index vs Escape LIFO Alignment
// ---------------------------------------------------------------------------
test('W9-D5: portable dialog sits strictly at z-index 100120 above standing store panels (100115) and closes on transient popover switch', () => {
  const rules = parseWave9CssRules();
  const modalZRule = rules.find(r => r.selectorText.includes('#egd-portable-dialog') && r.selectorText.includes('.egd-store-panel[aria-modal="true"]'));
  assert.ok(modalZRule, 'modal z-index hierarchy rule present');
  assert.equal(modalZRule.decls.get('z-index'), '100120');

  const dismissSrc = sliceBetween(
    surfaceJs,
    '  function dismissTransientDeskPopovers({ except = null, exceptCard = null } = {}) {',
    '\n  function ',
  );
  assert.match(dismissSrc, /except !== 'portable-dialog'/);
  assert.match(dismissSrc, /closePortableDialog\(\{ restoreFocus: false \}\)/);

  const closePortSrc = sliceBetween(
    surfaceJs,
    '  function closePortableDialog(',
    '\n  function ',
  );
  assert.match(closePortSrc, /function closePortableDialog\(\{ restoreFocus = true \} = \{\}\)/);
});

// ---------------------------------------------------------------------------
// 6. W9-D6: Attachment Chip x Hit Target >= 20x20px & Bounded 6-Chip Tray Protecting Composer
// ---------------------------------------------------------------------------
test('W9-D6: attachment remove button meets 20x20px hit target and staged-attachment cards bound tray height without crushing composer', () => {
  const rules = parseWave9CssRules();

  const removeRule = rules.find(r => r.selectorText.includes('button.egd-chat-chip-remove'));
  assert.ok(removeRule, 'chip remove 20x20 rule present');
  assert.equal(removeRule.decls.get('width'), '20px');
  assert.equal(removeRule.decls.get('height'), '20px');
  assert.equal(removeRule.decls.get('min-width'), '20px');
  assert.equal(removeRule.decls.get('min-height'), '20px');

  const trayRule = rules.find(r => r.selectorText.includes('.egd-codex-input-row > .egd-chat-input-tray'));
  assert.ok(trayRule, 'bounded attachment tray rule present');
  assert.ok(Number.parseInt(trayRule.decls.get('max-height'), 10) <= 60, 'tray max-height capped <= 60px');
  assert.equal(trayRule.decls.get('overflow-y'), 'auto');

  const attachedMsgRule = rules.find(r => r.selectorText.includes(':has(.egd-chat-input-chip[data-testid="chat-attachment"]) .egd-codex-messages'));
  assert.ok(attachedMsgRule, 'attachment-staged message padding compaction present');
  assert.equal(attachedMsgRule.decls.get('padding-top'), '8px');
  assert.equal(attachedMsgRule.decls.get('padding-bottom'), '8px');
});

// ---------------------------------------------------------------------------
// 7. W9-D7: Narrow-Gap Connector Pill Outer Escape Width & 0px-Detachment Bridge Curve
// ---------------------------------------------------------------------------
test('W9-D7: narrow-gap connector escapes cleanly to unobstructed bottom with wide Korean maxWidthPx and 0px curve detachment', () => {
  assert.equal(typeof Connectors.buildNarrowGapOuterBridgeGeom, 'function', 'buildNarrowGapOuterBridgeGeom exported');

  // Exact restored Board 1 geometry from Wave 9 (Browser x=616..1018, File x=1051..1435 -> 33px narrow gap!)
  const fromRect = { id: 'card-browser', x: 616, y: 245, width: 402, height: 312 };
  const toRect = { id: 'card-file', x: 1051, y: 245, width: 384, height: 344 };
  const geom = Connectors.computeCanvasConnectorPath(fromRect, toRect);
  const pill = Connectors.resolveConnectorPillPlacement(geom, { label: '배포 체크리스트 참조' });
  const resolved = Connectors.resolveConnectorPillClearOfObstacles(pill, geom, {
    fromRect,
    toRect,
    otherCardRects: [
      { x: 616, y: 213, width: 402, height: 32 },
      { x: 1051, y: 213, width: 384, height: 32 },
    ],
    zoom: 1,
  });

  assert.equal(resolved.outerEscaped, true, 'narrow-gap connector escapes outside corridor');
  assert.equal(resolved.outerSide, 'bottom', 'prefers unobstructed bottom over top chrome bar');
  assert.ok(resolved.maxWidthPx >= 180, `maxWidthPx (${resolved.maxWidthPx}) prevents 1-syllable Korean truncation`);

  // Verify SVG bridge curve passes dead-center through the pill (B(0.5) === pill center, 0px detachment!)
  const bridged = Connectors.buildNarrowGapOuterBridgeGeom(geom, resolved, fromRect, toRect);
  assert.notEqual(bridged.d, geom.d, 'bridges narrow-gap outer-escaped path');
  const m = bridged.d.match(/^M\s+([\d.-]+)\s+([\d.-]+)\s+C\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+)$/);
  assert.ok(m, `valid cubic Bezier path: ${bridged.d}`);
  const [, x0, y0, c1x, c1y, c2x, c2y, x3, y3] = m.map(Number);
  const midX = 0.125 * x0 + 0.375 * c1x + 0.375 * c2x + 0.125 * x3;
  const midY = 0.125 * y0 + 0.375 * c1y + 0.375 * c2y + 0.125 * y3;
  assert.ok(Math.hypot(midX - resolved.x, midY - resolved.y) < 0.5,
    `Bezier midpoint (${midX.toFixed(1)}, ${midY.toFixed(1)}) matches pill center (${resolved.x.toFixed(1)}, ${resolved.y.toFixed(1)})`);

  // Negative control: wide-gap connector stays direct & untouched
  const wideTo = { id: 'card-wide', x: 1220, y: 245, width: 384, height: 344 };
  const wideGeom = Connectors.computeCanvasConnectorPath(fromRect, wideTo);
  const widePill = Connectors.resolveConnectorPillPlacement(wideGeom, { label: '배포 체크리스트 참조' });
  const wideResolved = Connectors.resolveConnectorPillClearOfObstacles(widePill, wideGeom, { fromRect, toRect: wideTo, zoom: 1 });
  assert.ok(!wideResolved.outerEscaped, 'wide gap does not trigger outer escape');
  assert.equal(Connectors.buildNarrowGapOuterBridgeGeom(wideGeom, wideResolved, fromRect, wideTo), wideGeom);
});

// ---------------------------------------------------------------------------
// 8. W9-D8a & W9-D8b: Per-Thread Scroll Memory & #egd-attention-notice Chrome Bar Clearance
// ---------------------------------------------------------------------------
test('W9-D8a: per-thread scroll memory persists non-bottom scrollTop across room switches', () => {
  const restoreSlice = sliceBetween(
    surfaceJs,
    '      const msgEl = body.querySelector(".egd-codex-messages");',
    '        pendingMessageScroll = scrollIntent;',
  );
  assert.match(restoreSlice, /const savedRoomScroll = messageState\?\.threadId !== activeThread\?\.id && activeThread\?\.id/);
  assert.match(restoreSlice, /body\._egdThreadScrollMemory\?\.get\?\.\(activeThread\.id\)/);
  assert.match(restoreSlice, /const preserveAnchor = savedRoomScroll\n\s+\? !savedRoomScroll\.atBottom && !sentNewMessage && !askReveal\n\s+: messageState\?\.threadId === activeThread\?\.id && !messageState\.atBottom && !sentNewMessage && !askReveal;/);

  // Execute the extracted restore logic behaviorally: switching back from Room B to mid-scrolled Room A
  const body = {
    _egdThreadScrollMemory: new Map([
      ['room-a', { threadId: 'room-a', lastUserMessageId: 'u-14', lastAnswerId: 'a-14', top: 549, atBottom: false, anchor: null }],
    ]),
    querySelector: () => msgEl,
  };
  const msgEl = {
    dataset: { threadId: 'room-a', lastUserMessageId: 'u-14', lastAnswerId: 'a-14' },
    scrollTop: 0,
    scrollHeight: 1774,
    querySelectorAll: () => [],
  };
  let pendingMessageScroll = null;
  new Function(
    'body', 'messageState', 'activeThread', 'askRevealThreadId', 'newMessageNotice', 'ChatHistoryView', 'setPending',
    `${restoreSlice}\n        setPending(scrollIntent);\n      }`,
  )(
    body,
    // messageState came from Room B (different threadId!)
    { threadId: 'room-b', lastUserMessageId: 'u-2', lastAnswerId: 'a-2', top: 135, atBottom: true, anchor: null },
    { id: 'room-a' },
    null,
    null,
    { nextNewMessageNotice: () => null },
    (intent) => { pendingMessageScroll = intent; },
  );
  assert.ok(pendingMessageScroll, 'scrollIntent created');
  assert.equal(pendingMessageScroll.state.atBottom, false, 'does NOT snap Room A to bottom');
  assert.equal(pendingMessageScroll.state.top, 549, 'restores Room A saved scrollTop');
  pendingMessageScroll.place();
  assert.equal(msgEl.scrollTop, 549, 'place() restores exact mid-history scrollTop=549');
});

test('W9-D8b: positionAttentionNoticeClearOfChrome relocates notice out of colliding Layer-2 chrome bar with 0 px² overlap', () => {
  const fnSrc = sliceBetween(
    surfaceJs,
    '  function positionAttentionNoticeClearOfChrome(node) {',
    '\n  function viewportWorldRect(',
  );

  const railRect = { left: 0, top: 0, width: 1440, height: 52, right: 1440, bottom: 52 };
  const railChildren = [
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 16, top: 10, width: 180, height: 32, right: 196, bottom: 42 }) },
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 504, top: 10, width: 432, height: 32, right: 936, bottom: 42 }) },
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 1196, top: 10, width: 228, height: 32, right: 1424, bottom: 42 }) },
  ];
  const chromeBarRect = { left: 600, top: 60, width: 520, height: 32, right: 1120, bottom: 92 };
  const chromeBars = [{ isConnected: true, hidden: false, getBoundingClientRect: () => chromeBarRect }];
  const railEl = { children: railChildren, getBoundingClientRect: () => railRect };

  const runPosition = new Function(
    'window', 'document', 'SurfaceAttention', 'getComputedStyle',
    `${fnSrc}\nreturn positionAttentionNoticeClearOfChrome;`,
  )(
    { innerWidth: 1440, innerHeight: 900 },
    {
      getElementById: (id) => (id === 'egd-desk-rail' ? railEl : null),
      querySelectorAll: (sel) => (sel.includes('.egd-card-chrome-bar') ? chromeBars : []),
    },
    { attentionNoticeTop: () => 60 },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  );

  const notice = {
    isConnected: true,
    offsetWidth: 196,
    offsetHeight: 30,
    style: {},
    getBoundingClientRect: () => ({ width: 196, height: 30 }),
  };

  runPosition(notice);
  const placed = {
    left: parseFloat(notice.style.left),
    top: parseFloat(notice.style.top),
    right: parseFloat(notice.style.left) + 196,
    bottom: parseFloat(notice.style.top) + 30,
  };
  assert.equal(notice.style.transform, 'none', 'relocated to explicit unobstructed coordinates');
  assert.equal(rectOverlapArea(placed, chromeBarRect), 0, '0 px² overlap with Layer-2 chrome bar');
  for (const child of railChildren) {
    assert.equal(rectOverlapArea(placed, child.getBoundingClientRect()), 0, '0 px² overlap with top rail controls');
  }
});

// ---------------------------------------------------------------------------
// 9. W9-D9: Remove Hardcoded Personal Path in railSearchFileRoots & Clear Query on Esc
// ---------------------------------------------------------------------------
test('W9-D9: railSearchFileRoots has zero hardcoded personal paths and Rail Search Esc clears query', () => {
  const rootsSrc = sliceBetween(
    surfaceJs,
    '  function railSearchFileRoots() {',
    '\n  function railSearchShouldSkipFileEntry(',
  );
  assert.equal(rootsSrc.includes('EG-Desk-Dev-Space'), false, 'no hardcoded developer repo path');
  assert.match(rootsSrc, /function railSearchFileRoots\(\) \{\n    const home = railSearchDirsvcPath\('Home'\);/);

  const existingDirs = new Set([
    '/tmp/dynamic-project',
    '/tmp/isolated-home/Desktop',
    '/tmp/isolated-home/Documents',
    '/tmp/isolated-home/Downloads',
  ]);
  const runRoots = new Function(
    'railSearchDirsvcPath', 'servicesRef', 'document', 'railSearchNsFileFromPath',
    `${rootsSrc}\nreturn railSearchFileRoots;`,
  )(
    (key) => (key === 'Home' ? '/Users/real-host-user' : `/Users/real-host-user/${key}`),
    () => ({
      env: {
        get: (k) => (k === 'HOME' ? '/tmp/isolated-home' : k === 'EGDESK_CONTEXT_ROOTS' ? '/tmp/dynamic-project' : ''),
      },
    }),
    { querySelectorAll: () => [] },
    (p) => ({ exists: () => existingDirs.has(p), isDirectory: () => existingDirs.has(p) }),
  );

  const roots = runRoots();
  assert.deepEqual(roots.map(r => r.label), ['프로젝트', '데스크톱', '문서', '다운로드']);
  assert.equal(roots[0].path, '/tmp/dynamic-project');
  assert.equal(roots[1].path, '/tmp/isolated-home/Desktop');
  assert.ok(roots.every(r => !r.path.includes('EG-Desk-Dev-Space')));

  // Rail Search Esc handler clears query cleanly
  const escBlock = sliceBetween(surfaceJs, '      panel._escapeHandler = (ev) => {', '      panel._resizeHandler =');
  assert.match(escBlock, /closeRailSearchPanel\(\{ restoreFocus: true, clearQuery: true \}\);/);
});

// ---------------------------------------------------------------------------
// 10. W9-D10: 1024x640 Right-Edge #egd-canvas-design-bar Avoidance
// ---------------------------------------------------------------------------
test('W9-D10: syncDesignBarClearance yields #egd-canvas-design-bar to top-row at 1024x640 and restores vertical when clear', () => {
  const designBarSrc = sliceBetween(
    surfaceJs,
    '    const syncDesignBarClearance = () => {',
    '    let designBarClearanceRaf = 0;',
  );

  let viewport = { innerWidth: 1024, innerHeight: 640 };
  let cards = [{ isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 560, top: 180, width: 430, height: 340, right: 990, bottom: 520 }) }];
  const attrs = new Map();
  const bar = {
    isConnected: true,
    hidden: false,
    dataset: {},
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) || null,
  };

  const runSync = new Function(
    'bar', 'window', 'document', 'getComputedStyle',
    `${designBarSrc}\nreturn syncDesignBarClearance;`,
  )(
    bar,
    { get innerWidth() { return viewport.innerWidth; }, get innerHeight() { return viewport.innerHeight; } },
    {
      getElementById: (id) => (id === 'egd-dock' ? { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 320, top: 580, width: 384, height: 48, right: 704, bottom: 628 }) } : null),
      querySelectorAll: (sel) => (sel.includes('.egd-canvas-card') ? cards : []),
    },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  );

  // At 1024x640 with card near right edge -> yields to top-row horizontal bar!
  runSync();
  assert.equal(bar.dataset.egdAvoid, 'top-row');
  assert.equal(bar.getAttribute('aria-orientation'), 'horizontal');

  // Clear of the right edge, and the row at the foot too short for the tools -> the default vertical bar.
  viewport = { innerWidth: 1040, innerHeight: 640 };
  cards = [{ isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 110, top: 120, width: 500, height: 460, right: 610, bottom: 580 }) }];
  runSync();
  assert.equal(bar.dataset.egdAvoid, undefined);
  assert.equal(bar.getAttribute('aria-orientation'), 'vertical');
  // A wider window has that room: the tools have their one place there.
  viewport = { innerWidth: 1440, innerHeight: 900 };
  runSync();
  assert.equal(bar.dataset.egdAvoid, 'bottom-row');
  assert.equal(bar.getAttribute('aria-orientation'), 'horizontal');

  // CSS avoidance rules omit display so existing display:none yield rules stay authoritative
  const avoidRules = parseWave9CssRules().filter(r => r.selectorText.includes('#egd-canvas-design-bar[data-egd-avoid='));
  assert.ok(avoidRules.length >= 4, '4 avoidance CSS modes present');
  for (const r of avoidRules) {
    assert.equal(r.decls.has('display'), false, `${r.selectorText} must not override display`);
  }
});

// ---------------------------------------------------------------------------
// 11. Wave 9 CSS Token Hygiene Guard
// ---------------------------------------------------------------------------
test('Wave 9 CSS tail obeys design-token rules (zero raw color literals, zero forced-color-adjust:none on :disabled)', () => {
  const w9Css = getWave9CssBlock();
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(w9Css), false, 'no raw hex color literals in Wave 9 CSS');
  assert.equal(/\brgba?\s*\(/.test(w9Css), false, 'no raw rgb/rgba color literals in Wave 9 CSS');
  assert.equal(/forced-color-adjust\s*:\s*none/.test(w9Css), false, 'no forced-color-adjust: none in Wave 9 CSS');
});
