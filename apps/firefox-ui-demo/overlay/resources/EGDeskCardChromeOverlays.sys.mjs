// EGDeskCardChromeOverlays.sys.mjs (임시 이름: Lane P1F-b screen-fixed card chrome overlays)
//
// Mounts its own container (#egd-card-chrome-overlays) inside Layer 2
// (#egd-card-chrome-layer) to move three card-chrome elements out of the
// camera-scaled canvas layer (#egd-canvas-layer) into fixed screen coordinates:
//   1. Selection / active ring (P7 #5): single fixed-px screen border per
//      active/selected card across all zoom levels (0.25x .. 3x).
//   2. Scroll rail host slot & screen geometry (P7 #8): keeps #egd-card-scroll-rail
//      at fixed screen width (18px) across all zoom levels.
//   3. Quick-action bar (P7 #7, legacy zoom-out bar): fixed screen-size action
//      toolbar for the active card without the 0.65 zoom cutoff or 2.2x cap.
//
// When the card chrome layer is OFF, this module clears its DOM, returns null
// from getRailHost(), and leaves legacy Layer 1 behavior untouched.
//
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible (zero relative imports so data:-URL Gecko harnesses can import standalone).

// 임시 이름 (Lane P7FIX, N-1): EGDeskCardChromeLayer.cardHasVisibleChromeBar 와 동일한 시맨틱·상태 판정 규칙.
// 줌 축소 순서(detail -> outline -> marker)에서 크롬 바가 단조롭게 숨겨지며, 두 모듈이 같은 결과를 낸다.
export function cardHasVisibleChromeBar(card) {
  if (!card || card.isConnected === false || card.hidden) return false;
  const cl = card.classList;
  if (cl?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return false;
  if (cl?.contains?.('egd-card-collapsed')) return false;
  const sem = String(card.dataset?.egdSemanticLevel || card.getAttribute?.('data-egd-semantic-level') || '');
  if (sem === 'outline' || sem === 'marker') return false;
  if (card.dataset?.chromeless === 'true' || cl?.contains?.('egd-widget-chromeless')) return false;
  return Boolean(card.querySelector?.('.egd-chat-card-header, .egd-card-header'));
}

// 임시 이름: container IDs, class names, testids, and screen-fixed constants.
export const CARD_CHROME_OVERLAYS_ID = 'egd-card-chrome-overlays';
export const CARD_CHROME_RINGS_ID = 'egd-card-chrome-rings';
export const CARD_CHROME_RAIL_SLOT_ID = 'egd-card-chrome-rail-slot';
export const CARD_CHROME_QUICKBAR_ID = 'egd-card-chrome-quickbar';

// 임시 이름 (Lane QBAR, Option B): default-off flag/capability to hide quickbar at zoom >= 1x.
export const CARD_CHROME_QUICKBAR_HIDE_AT_1X_FLAG = 'EGDESK_QUICKBAR_HIDE_AT_1X';
export const CARD_CHROME_QUICKBAR_HIDE_AT_1X_CAPABILITY = 'quickbarHideAtZoomOne';
export const CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD = 1;

export const CARD_CHROME_RING_BORDER_PX = 2;
export const CARD_CHROME_RAIL_WIDTH_PX = 18;
export const CARD_CHROME_RAIL_OFFSET_X_PX = 8;
export const CARD_CHROME_RAIL_MIN_HEIGHT_PX = 80;
export const CARD_CHROME_BAR_HEIGHT_PX = 32;
export const CARD_CHROME_QUICKBAR_HEIGHT_PX = 36;
export const CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX = 212;
export const CARD_CHROME_QUICKBAR_GAP_PX = 8;
export const CARD_CHROME_TOPBAR_SAFE_Y_PX = 56;
export const CARD_CHROME_BOTTOM_SAFE_MARGIN_PX = 12;
export const CARD_CHROME_OFFSCREEN_MARGIN_PX = 64;

// 임시 이름: behavior-describing labels for quick-action buttons (no new feature names).
export const CARD_CHROME_QUICKBAR_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'focus',
    label: '집중 보기',
    ariaLabel: '집중 보기',
    testid: 'card-chrome-quickbar-focus',
    tone: 'default',
  }),
  Object.freeze({
    id: 'side-dock',
    label: '사이드 고정',
    ariaLabel: '사이드 고정',
    testid: 'card-chrome-quickbar-side-dock',
    tone: 'default',
  }),
  Object.freeze({
    id: 'close',
    label: '닫기',
    ariaLabel: '닫기',
    testid: 'card-chrome-quickbar-close',
    tone: 'danger',
  }),
]);

function parseNum(value, fallback = 0) {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

// 임시 이름 (Lane QBAR, Option B): default-off capability predicate (strictly true).
export function isQuickbarHideAtZoomOneCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_QUICKBAR_HIDE_AT_1X_CAPABILITY] === true;
}

// 임시 이름 (Lane QBAR, Option B): hides quickbar when zoom >= threshold (default 1.0) only while enabled === true.
export function shouldHideQuickbarAtZoom(zoom, {
  enabled = false,
  threshold = CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD,
} = {}) {
  if (enabled !== true) return false;
  const z = Number(zoom);
  if (!Number.isFinite(z)) return false;
  const cutoff = Number.isFinite(Number(threshold)) && Number(threshold) > 0
    ? Number(threshold)
    : CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD;
  return z >= cutoff;
}

function readViewportRect(viewport, win) {
  if (viewport && typeof viewport.getBoundingClientRect === 'function') {
    try {
      const r = viewport.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top)) {
        return {
          left: r.left,
          top: r.top,
          width: r.width > 0 ? r.width : (win?.innerWidth || 1280),
          height: r.height > 0 ? r.height : (win?.innerHeight || 720),
        };
      }
    } catch { /* fall through */ }
  }
  return {
    left: 0,
    top: 0,
    width: win?.innerWidth || 1280,
    height: win?.innerHeight || 720,
  };
}

// 임시 이름: compute card screen rectangle relative to #egd-canvas-viewport.
export function computeOverlayCardScreenRect(card, viewportRect = { left: 0, top: 0 }, camera = { pan: { x: 0, y: 0 }, zoom: 1 }) {
  if (!card) return null;
  const vpLeft = parseNum(viewportRect?.left, 0);
  const vpTop = parseNum(viewportRect?.top, 0);

  if (typeof card.getBoundingClientRect === 'function') {
    try {
      const r = card.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top) && r.width > 0 && r.height > 0) {
        const left = r.left - vpLeft;
        const top = r.top - vpTop;
        return {
          left,
          top,
          width: r.width,
          height: r.height,
          right: left + r.width,
          bottom: top + r.height,
        };
      }
    } catch { /* fall through */ }
  }

  // Fallback for outline/marker cards whose proxy holds live geometry
  const semanticLevel = card.dataset?.egdSemanticLevel || card.getAttribute?.('data-egd-semantic-level') || '';
  if ((semanticLevel === 'outline' || semanticLevel === 'marker') && typeof card.querySelector === 'function') {
    try {
      const proxy = card.querySelector('.egd-semantic-proxy');
      if (proxy && typeof proxy.getBoundingClientRect === 'function') {
        const pr = proxy.getBoundingClientRect();
        if (pr && Number.isFinite(pr.left) && Number.isFinite(pr.top) && pr.width > 0 && pr.height > 0) {
          const left = pr.left - vpLeft;
          const top = pr.top - vpTop;
          return {
            left,
            top,
            width: pr.width,
            height: pr.height,
            right: left + pr.width,
            bottom: top + pr.height,
          };
        }
      }
    } catch { /* fall through */ }
  }

  const zoom = Math.max(0.01, parseNum(camera?.zoom, 1));
  const panX = parseNum(camera?.pan?.x, 0);
  const panY = parseNum(camera?.pan?.y, 0);
  const worldLeft = parseNum(card.style?.left, parseNum(card.offsetLeft, NaN));
  const worldTop = parseNum(card.style?.top, parseNum(card.offsetTop, NaN));
  const worldWidth = parseNum(card.offsetWidth, 0) || parseNum(card.style?.width, 0);
  const worldHeight = parseNum(card.offsetHeight, 0) || parseNum(card.style?.height, 0);
  if (!Number.isFinite(worldLeft) || !Number.isFinite(worldTop) || worldWidth <= 0 || worldHeight <= 0) {
    return null;
  }
  const left = panX + worldLeft * zoom;
  const top = panY + worldTop * zoom;
  const width = worldWidth * zoom;
  const height = worldHeight * zoom;
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

// 임시 이름: determine whether a card should get a Layer 2 selection/active ring.
export function computeSelectionRingState(card, {
  activeEntityId = null,
  fullscreenCardId = null,
  layerId = 'egd-canvas-layer',
} = {}) {
  if (!card || card.isConnected === false || !card.id || card.hidden) return null;
  const cl = card.classList;
  if (!cl?.contains?.('egd-canvas-card')) return null;
  if (cl.contains('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return null;
  if (cl.contains('egd-card-collapsed') || cl.contains('egd-card-minimized')) return null;
  if (cl.contains('egd-card-fullscreen') || (fullscreenCardId && card.id === fullscreenCardId)) return null;
  const parentId = card.parentElement?.id || card.parentNode?.id || '';
  if (parentId !== layerId) return null;
  if (cl.contains('egd-entity-active') || (activeEntityId && card.id === activeEntityId)) return 'active';
  if (cl.contains('egd-entity-selected')) return 'selected';
  return null;
}

// 임시 이름: compute screen-fixed geometry for #egd-card-scroll-rail inside #egd-card-chrome-layer.
export function computeScrollRailScreenGeometry(card, viewportRect = { left: 0, top: 0, width: 1280, height: 720 }, camera = { pan: { x: 0, y: 0 }, zoom: 1 }, {
  screenRect = null, // 임시 이름: Lane PERF pre-measured screen rect reuse (avoids redundant getBoundingClientRect)
  offsetX = CARD_CHROME_RAIL_OFFSET_X_PX,
  minHeight = CARD_CHROME_RAIL_MIN_HEIGHT_PX,
  topSafeY = CARD_CHROME_TOPBAR_SAFE_Y_PX,
  bottomSafeMargin = CARD_CHROME_BOTTOM_SAFE_MARGIN_PX,
} = {}) {
  const rect = screenRect || computeOverlayCardScreenRect(card, viewportRect, camera);
  if (!rect || rect.width <= 4 || rect.height <= 4) return null;

  const vpH = parseNum(viewportRect?.height, 0);
  let top = Math.round(rect.top);
  let height = Math.round(rect.height);

  if (vpH > 0) {
    const safeBottom = Math.max(topSafeY + minHeight, vpH - bottomSafeMargin);
    const visTop = Math.max(topSafeY, rect.top);
    const visBottom = Math.min(safeBottom, rect.bottom);
    const visHeight = visBottom - visTop;
    if ((rect.top < topSafeY || rect.bottom > safeBottom) && visHeight >= minHeight) {
      top = Math.round(visTop);
      height = Math.round(visHeight);
    }
  }

  if (height < minHeight) {
    top = Math.round(rect.top + (rect.height - minHeight) / 2);
    height = minHeight;
  }

  const cardZ = parseInt(card.style?.zIndex, 10);
  const zIndex = Math.max(40050, (Number.isFinite(cardZ) ? cardZ : 40000) + 2);
  return {
    left: Math.round(rect.right + offsetX),
    top,
    height,
    width: CARD_CHROME_RAIL_WIDTH_PX,
    zIndex,
  };
}

// 임시 이름: compute screen-fixed position for the active card's quick-action bar.
export function computeQuickbarPlacement(cardRect, {
  viewportWidth = 1280,
  viewportHeight = 720,
  hasChromeBar = true,
  chromeBarHeight = CARD_CHROME_BAR_HEIGHT_PX,
  barWidth = CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX,
  barHeight = CARD_CHROME_QUICKBAR_HEIGHT_PX,
  gap = CARD_CHROME_QUICKBAR_GAP_PX,
  topSafeY = CARD_CHROME_TOPBAR_SAFE_Y_PX,
  bottomSafeMargin = CARD_CHROME_BOTTOM_SAFE_MARGIN_PX,
  dockRect = null,
} = {}) {
  if (!cardRect || cardRect.width <= 0 || cardRect.height <= 0) return null;
  const vpW = Math.max(1, parseNum(viewportWidth, 1280));
  const vpH = Math.max(1, parseNum(viewportHeight, 720));
  const w = Math.max(40, parseNum(barWidth, CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX));
  const h = Math.max(24, parseNum(barHeight, CARD_CHROME_QUICKBAR_HEIGHT_PX));
  const safeBottom = Math.max(topSafeY + h, vpH - bottomSafeMargin);

  const visLeft = Math.max(8, Math.min(vpW - 8, cardRect.left));
  const visRight = Math.max(visLeft, Math.min(vpW - 8, cardRect.right));
  const centerX = (visLeft + visRight) / 2;
  const clampX = (x) => Math.round(Math.max(8, Math.min(Math.max(8, vpW - w - 8), x)));
  const centeredLeft = clampX(centerX - w / 2);

  const overlapsDock = (x, y) => {
    if (!dockRect || !(dockRect.width > 0 && dockRect.height > 0)) return false;
    const pad = 4;
    return x < dockRect.right + pad
      && x + w > dockRect.left - pad
      && y < dockRect.bottom + pad
      && y + h > dockRect.top - pad;
  };

  const anchorTop = hasChromeBar ? (cardRect.top - chromeBarHeight) : cardRect.top;
  const aboveY = Math.round(anchorTop - gap - h);
  if (aboveY >= topSafeY && aboveY + h <= safeBottom && !overlapsDock(centeredLeft, aboveY)) {
    return { left: centeredLeft, top: aboveY, placement: 'above' };
  }

  const belowY = Math.round(cardRect.bottom + gap);
  if (belowY >= topSafeY && belowY + h <= safeBottom) {
    if (!overlapsDock(centeredLeft, belowY)) {
      return { left: centeredLeft, top: belowY, placement: 'below' };
    }
    if (dockRect) {
      const leftOfDock = clampX(dockRect.left - w - 8);
      if (!overlapsDock(leftOfDock, belowY) && leftOfDock + w > visLeft) {
        return { left: leftOfDock, top: belowY, placement: 'below' };
      }
      const rightOfDock = clampX(dockRect.right + 8);
      if (!overlapsDock(rightOfDock, belowY) && rightOfDock < visRight) {
        return { left: rightOfDock, top: belowY, placement: 'below' };
      }
    }
  }

  const pinnedY = Math.round(Math.max(topSafeY, Math.min(safeBottom - h, topSafeY)));
  return { left: centeredLeft, top: pinnedY, placement: 'pinned-top' };
}

// 임시 이름: controller managing selection rings, rail slot, and quick-action bar inside #egd-card-chrome-layer.
export function createCardChromeOverlaysController({
  window: win,
  document: doc,
  viewport,
  layer,
  chromeLayerHost = null,
  state,
  getCamera = null,
  enterFocusView = null,
  pinToSideDock = null,
  closeCard = null,
  isCardFullscreen = null,
  hasVisibleChromeBar = cardHasVisibleChromeBar,
  onRailHostChange = null,
  onSyncGeometry = null, // 임시 이름: Lane P1F-b keeps scroll rail synced on layer/card mutations
  initialEnabled = true,
  initialHideQuickbarAtZoomOne = false, // 임시 이름 (Lane QBAR, Option B): default off
} = {}) {
  if (!doc || !viewport || !layer) return null;
  const parentHost = chromeLayerHost || doc.getElementById?.('egd-card-chrome-layer') || null;
  if (!parentHost) return null;

  let host = doc.getElementById?.(CARD_CHROME_OVERLAYS_ID) || null;
  if (!host) {
    host = doc.createElement('div');
    host.id = CARD_CHROME_OVERLAYS_ID;
    host.className = 'egd-card-chrome-overlays';
    host.setAttribute('data-testid', 'card-chrome-overlays');
    parentHost.appendChild(host);
  } else if (host.parentNode !== parentHost) {
    parentHost.appendChild(host);
  }

  let ringsHost = doc.getElementById?.(CARD_CHROME_RINGS_ID) || null;
  if (!ringsHost) {
    ringsHost = doc.createElement('div');
    ringsHost.id = CARD_CHROME_RINGS_ID;
    ringsHost.className = 'egd-card-chrome-rings';
    ringsHost.setAttribute('aria-hidden', 'true');
    ringsHost.setAttribute('data-testid', 'card-chrome-rings');
    host.appendChild(ringsHost);
  }

  let railSlot = doc.getElementById?.(CARD_CHROME_RAIL_SLOT_ID) || null;
  if (!railSlot) {
    railSlot = doc.createElement('div');
    railSlot.id = CARD_CHROME_RAIL_SLOT_ID;
    railSlot.className = 'egd-card-chrome-rail-slot';
    railSlot.setAttribute('data-testid', 'card-chrome-rail-slot');
    host.appendChild(railSlot);
  }

  let quickbar = doc.getElementById?.(CARD_CHROME_QUICKBAR_ID) || null;
  if (!quickbar) {
    quickbar = doc.createElement('div');
    quickbar.id = CARD_CHROME_QUICKBAR_ID;
    quickbar.className = 'egd-card-chrome-quickbar';
    quickbar.setAttribute('role', 'toolbar');
    quickbar.setAttribute('aria-label', '카드 빠른 작업');
    quickbar.setAttribute('data-testid', 'card-chrome-quickbar');
    quickbar.setAttribute('data-no-window-drag', 'true');
    quickbar.hidden = true;
    quickbar.addEventListener('pointerdown', (ev) => { if (!enabled) return; ev.stopPropagation?.(); });
    quickbar.addEventListener('mousedown', (ev) => { if (!enabled) return; ev.stopPropagation?.(); });
    host.appendChild(quickbar);
  }

  const quickbarButtons = new Map();
  let quickbarCardId = null;

  const ensureQuickbarButtons = () => {
    if (quickbarButtons.size > 0) return;
    for (const action of CARD_CHROME_QUICKBAR_ACTIONS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'egd-card-chrome-quickbar-btn';
      btn.textContent = action.label;
      btn.title = action.label;
      btn.setAttribute('aria-label', action.ariaLabel);
      btn.setAttribute('data-testid', action.testid);
      btn.setAttribute('data-action', action.id);
      btn.setAttribute('data-tone', action.tone);
      btn.setAttribute('data-no-window-drag', 'true');
      btn.addEventListener('mousedown', (ev) => { if (!enabled) return; ev.stopPropagation?.(); });
      btn.addEventListener('pointerdown', (ev) => { if (!enabled) return; ev.stopPropagation?.(); });
      btn.addEventListener('click', (ev) => {
        if (!enabled || !quickbarCardId) return;
        ev.stopPropagation?.();
        const liveCard = doc.getElementById?.(quickbarCardId) || null;
        if (!liveCard || liveCard.isConnected === false) return;
        if (action.id === 'focus') enterFocusView?.(liveCard);
        else if (action.id === 'side-dock') pinToSideDock?.(liveCard);
        else if (action.id === 'close') closeCard?.(liveCard);
        scheduleSync();
      });
      quickbar.appendChild(btn);
      quickbarButtons.set(action.id, btn);
    }
  };
  ensureQuickbarButtons();

  let enabled = false;
  let hideQuickbarAtZoomOne = initialHideQuickbarAtZoomOne === true; // 임시 이름 (Lane QBAR)
  let destroyed = false;
  let rafId = 0;
  let frameCoordinator = null; // 임시 이름: Lane PERF single-rAF coordinator (EGDeskCardChromeLayer)
  const rings = new Map(); // cardId -> { el, cache }
  const cardObservers = new Map(); // cardId -> { card, observer }
  const quickbarCache = {};

  const readCamera = () => {
    if (typeof getCamera === 'function') {
      const c = getCamera();
      if (c) return c;
    }
    return {
      pan: { x: parseNum(state?.pan?.x, 0), y: parseNum(state?.pan?.y, 0) },
      zoom: Math.max(0.01, parseNum(state?.zoom, 1)),
    };
  };

  const MutationObserverCtor = win?.MutationObserver || (typeof globalThis.MutationObserver === 'function' ? globalThis.MutationObserver : null);

  const clearRings = () => {
    for (const rec of rings.values()) {
      try { rec.el.remove(); } catch {}
    }
    rings.clear();
  };

  const clearCardObservers = () => {
    for (const rec of cardObservers.values()) {
      try { rec.observer.disconnect(); } catch {}
    }
    cardObservers.clear();
  };

  const hideQuickbar = () => {
    quickbarCardId = null;
    if (!quickbar.hidden) quickbar.hidden = true;
    if (quickbar.getAttribute?.('aria-hidden') !== 'true') quickbar.setAttribute('aria-hidden', 'true');
    if (quickbar.hasAttribute?.('data-card-id')) quickbar.removeAttribute('data-card-id');
    delete quickbar.dataset.cardId;
  };

  const isVisibleInViewport = (rect, vpW, vpH, margin = CARD_CHROME_OFFSCREEN_MARGIN_PX) => (
    rect.right >= -margin
    && rect.left <= vpW + margin
    && rect.bottom >= -margin
    && rect.top <= vpH + margin
  );

  // 임시 이름 (Lane P7FIX, N-1): EGDeskCardChromeLayer 와 동일한 크롬 바 표시 판정 함수 사용(필요 시 외부 주입).
  const checkCardHasVisibleChromeBar = typeof hasVisibleChromeBar === 'function' ? hasVisibleChromeBar : cardHasVisibleChromeBar;

  const isQuickbarBlockedGlobally = () => {
    if (state?.cardFullscreen?.cardId || state?.surface?.initialBrowserFocus) return true;
    const rootCl = doc.documentElement?.classList;
    if (rootCl?.contains?.('egd-initial-browser-focus')
      || rootCl?.contains?.('egd-card-fullscreen-active')
      || rootCl?.contains?.('egd-camera-focus-active')) {
      return true;
    }
    if (layer.dataset?.deskConnectMode === 'true' || layer.dataset?.deskConnecting === 'true'
      || layer.getAttribute?.('data-desk-connect-mode') === 'true'
      || layer.getAttribute?.('data-desk-connecting') === 'true') {
      return true;
    }
    const storyline = doc.getElementById?.('egd-storyline-hud');
    if (storyline && (storyline.dataset?.playing === 'true' || storyline.getAttribute?.('data-playing') === 'true')) {
      return true;
    }
    return false;
  };

  const collectDirectCards = () => (
    layer.querySelectorAll
      ? Array.from(layer.querySelectorAll(':scope > .egd-canvas-card'))
      : Array.from(layer.children || []).filter(n => n?.classList?.contains?.('egd-canvas-card'))
  );

  const syncCardObservers = (cards) => {
    if (typeof MutationObserverCtor !== 'function') return;
    const keepIds = new Set();
    for (const card of cards) {
      if (!card?.id) continue;
      keepIds.add(card.id);
      const existing = cardObservers.get(card.id);
      if (existing && existing.card === card) continue;
      if (existing) {
        try { existing.observer.disconnect(); } catch {}
      }
      let observer = null;
      try {
        observer = new MutationObserverCtor(() => scheduleSync());
        observer.observe(card, {
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'data-egd-semantic-level'],
        });
      } catch { /* ignore in mock DOMs */ }
      if (observer) cardObservers.set(card.id, { card, observer });
    }
    for (const [id, rec] of cardObservers) {
      if (keepIds.has(id)) continue;
      try { rec.observer.disconnect(); } catch {}
      cardObservers.delete(id);
    }
  };

  const readDockRect = (vpRect) => {
    const dock = doc.getElementById?.('egd-dock');
    if (!dock || dock.hidden || dock.classList?.contains?.('egd-hud-hidden')) return null;
    if (typeof dock.getBoundingClientRect !== 'function') return null;
    try {
      const r = dock.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        return {
          left: r.left - vpRect.left,
          top: r.top - vpRect.top,
          right: r.right - vpRect.left,
          bottom: r.bottom - vpRect.top,
          width: r.width,
          height: r.height,
        };
      }
    } catch {}
    return null;
  };

  // Phase 1 (READ-ONLY): reads viewport, card rects (reusing shared Layer 2 measurements when available),
  // dock rect, quickbar size, and precomputes scroll-rail screen geometry before ANY DOM write occurs.
  const readWithContext = (shared = null) => {
    if (destroyed) return { destroyed: true };
    if (!enabled) return { disabled: true };

    const camera = shared?.camera || readCamera();
    const vpRect = shared?.vpRect || readViewportRect(viewport, win);
    const vpW = vpRect.width;
    const vpH = vpRect.height;
    const layerId = layer.id || 'egd-canvas-layer';
    const activeEntityId = state?.activeEntityId || null;
    const fullscreenCardId = state?.cardFullscreen?.cardId || null;
    const directCards = shared?.directCards || collectDirectCards();
    const cameraOnly = Boolean(shared?.cameraOnly);
    if (!cameraOnly || directCards.length !== cardObservers.size || directCards.some(c => c?.id && cardObservers.get(c.id)?.card !== c)) {
      syncCardObservers(directCards);
    }

    const sharedRects = shared?.screenRects || null;
    const ringItems = [];
    let activeQuickbarTarget = null;
    for (const card of directCards) {
      const ringState = computeSelectionRingState(card, { activeEntityId, fullscreenCardId, layerId });
      if (!ringState) continue;
      const screenRect = (sharedRects && sharedRects.get(card.id)) || computeOverlayCardScreenRect(card, vpRect, camera);
      if (!screenRect || !isVisibleInViewport(screenRect, vpW, vpH)) continue;
      const zVal = parseInt(card.style?.zIndex, 10);
      const zIndex = Number.isFinite(zVal) ? zVal : 1;
      const hasChromeBar = shared?.eligibleCardIds
        ? shared.eligibleCardIds.has(card.id)
        : checkCardHasVisibleChromeBar(card);
      ringItems.push({ card, ringState, screenRect, zIndex, hasChromeBar });
      if (ringState === 'active') {
        activeQuickbarTarget = { card, screenRect, zIndex, hasChromeBar };
      }
    }

    const blocked = isQuickbarBlockedGlobally();
    const quickbarHiddenByZoom = shouldHideQuickbarAtZoom(camera.zoom, { enabled: hideQuickbarAtZoomOne });
    const dockRect = activeQuickbarTarget && !quickbarHiddenByZoom && !blocked ? readDockRect(vpRect) : null;
    let measuredBarW = CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX;
    let measuredBarH = CARD_CHROME_QUICKBAR_HEIGHT_PX;
    if (activeQuickbarTarget && !quickbarHiddenByZoom && !blocked && !quickbar.hidden && typeof quickbar.getBoundingClientRect === 'function') {
      try {
        const qb = quickbar.getBoundingClientRect();
        if (qb && qb.width >= 60) measuredBarW = qb.width;
        if (qb && qb.height >= 24) measuredBarH = qb.height;
      } catch {}
    }

    // Precompute active card's scroll-rail screen geometry in Phase 1 (zero forced reflow in Phase 2).
    let railGeometry = null;
    const railCard = activeQuickbarTarget?.card || (activeEntityId ? doc.getElementById?.(activeEntityId) : null);
    if (railCard && railCard.isConnected !== false) {
      const railRect = activeQuickbarTarget?.card === railCard
        ? activeQuickbarTarget.screenRect
        : ((sharedRects && sharedRects.get(railCard.id)) || null);
      if (railRect) {
        const geom = computeScrollRailScreenGeometry(railCard, vpRect, camera, { screenRect: railRect });
        if (geom) railGeometry = { ...geom, cardId: railCard.id };
      }
    }

    return {
      disabled: false,
      vpW,
      vpH,
      ringItems,
      activeQuickbarTarget,
      blocked,
      quickbarHiddenByZoom,
      dockRect,
      measuredBarW,
      measuredBarH,
      railGeometry,
    };
  };

  // Phase 2 (WRITE-ONLY): applies dirty-checked ring, quickbar, and precomputed rail geometry.
  const writeWithContext = (snap) => {
    if (destroyed || !snap || snap.destroyed) return;
    if (snap.disabled || !enabled) {
      if (rings.size > 0) clearRings();
      hideQuickbar();
      if (!host.hidden) host.hidden = true;
      if (!ringsHost.hidden) ringsHost.hidden = true;
      if (!railSlot.hidden) railSlot.hidden = true;
      return;
    }
    if (host.hidden) host.hidden = false;
    if (ringsHost.hidden) ringsHost.hidden = false;
    if (railSlot.hidden) railSlot.hidden = false;

    const { vpW, vpH, ringItems, activeQuickbarTarget, blocked, quickbarHiddenByZoom, dockRect, measuredBarW, measuredBarH, railGeometry } = snap;

    // WRITE selection rings (dirty-checked).
    const seenRingIds = new Set();
    for (const item of ringItems) {
      const { card, ringState, screenRect, zIndex, hasChromeBar } = item;
      seenRingIds.add(card.id);
      let rec = rings.get(card.id);
      if (!rec || !rec.el.isConnected) {
        if (rec) { try { rec.el.remove(); } catch {} }
        const el = doc.createElement('div');
        el.className = 'egd-card-chrome-ring';
        el.setAttribute('data-testid', 'card-chrome-ring');
        el.setAttribute('aria-hidden', 'true');
        ringsHost.appendChild(el);
        rec = { el, cache: {} };
        rings.set(card.id, rec);
      }

      const leftPx = `${Math.round(screenRect.left * 10) / 10}px`;
      const topPx = `${Math.round(screenRect.top * 10) / 10}px`;
      const widthPx = `${Math.round(screenRect.width * 10) / 10}px`;
      const heightPx = `${Math.round(screenRect.height * 10) / 10}px`;
      const zStr = String(zIndex);
      const chromeBarAttr = hasChromeBar ? '1' : '0';

      if (rec.cache.cardId !== card.id) {
        rec.cache.cardId = card.id;
        rec.el.dataset.cardId = card.id;
        rec.el.setAttribute('data-card-id', card.id);
      }
      if (rec.cache.ringState !== ringState) {
        rec.cache.ringState = ringState;
        rec.el.dataset.ringState = ringState;
        rec.el.setAttribute('data-ring-state', ringState);
      }
      if (rec.cache.hasChromeBar !== chromeBarAttr) {
        rec.cache.hasChromeBar = chromeBarAttr;
        rec.el.dataset.hasChromeBar = chromeBarAttr;
        rec.el.setAttribute('data-has-chrome-bar', chromeBarAttr);
      }
      if (rec.cache.left !== leftPx) { rec.cache.left = leftPx; rec.el.style.left = leftPx; }
      if (rec.cache.top !== topPx) { rec.cache.top = topPx; rec.el.style.top = topPx; }
      if (rec.cache.width !== widthPx) { rec.cache.width = widthPx; rec.el.style.width = widthPx; }
      if (rec.cache.height !== heightPx) { rec.cache.height = heightPx; rec.el.style.height = heightPx; }
      if (rec.cache.zIndex !== zStr) { rec.cache.zIndex = zStr; rec.el.style.zIndex = zStr; }
    }

    for (const [id, rec] of rings) {
      if (seenRingIds.has(id)) continue;
      try { rec.el.remove(); } catch {}
      rings.delete(id);
    }

    // WRITE quick-action bar for active visible card.
    if (!activeQuickbarTarget || blocked || quickbarHiddenByZoom
      || (typeof isCardFullscreen === 'function' && isCardFullscreen(activeQuickbarTarget.card))) {
      if (quickbarHiddenByZoom) delete quickbarCache.cardId;
      hideQuickbar();
      try { onSyncGeometry?.(railGeometry); } catch {}
      return;
    }

    const { card: activeCard, screenRect: activeRect, zIndex: activeZ, hasChromeBar: activeHasBar } = activeQuickbarTarget;
    const canSideDock = !activeCard.dataset?.jointManaged && typeof pinToSideDock === 'function';
    const sideDockBtn = quickbarButtons.get('side-dock');
    if (sideDockBtn && sideDockBtn.hidden !== !canSideDock) {
      sideDockBtn.hidden = !canSideDock;
    }

    const placement = computeQuickbarPlacement(activeRect, {
      viewportWidth: vpW,
      viewportHeight: vpH,
      hasChromeBar: activeHasBar,
      barWidth: measuredBarW,
      barHeight: measuredBarH,
      dockRect,
    });
    if (!placement) {
      hideQuickbar();
      try { onSyncGeometry?.(railGeometry); } catch {}
      return;
    }

    quickbarCardId = activeCard.id;
    const qbLeft = `${placement.left}px`;
    const qbTop = `${placement.top}px`;
    const qbZ = String(Math.max(activeZ + 4, 40060));
    if (quickbar.hidden) quickbar.hidden = false;
    if (quickbar.getAttribute?.('aria-hidden') !== 'false') quickbar.setAttribute('aria-hidden', 'false');
    if (quickbarCache.cardId !== activeCard.id) {
      quickbarCache.cardId = activeCard.id;
      quickbar.dataset.cardId = activeCard.id;
      quickbar.setAttribute('data-card-id', activeCard.id);
    }
    if (quickbarCache.placement !== placement.placement) {
      quickbarCache.placement = placement.placement;
      quickbar.dataset.placement = placement.placement;
      quickbar.setAttribute('data-placement', placement.placement);
    }
    if (quickbarCache.left !== qbLeft) { quickbarCache.left = qbLeft; quickbar.style.left = qbLeft; }
    if (quickbarCache.top !== qbTop) { quickbarCache.top = qbTop; quickbar.style.top = qbTop; }
    if (quickbarCache.zIndex !== qbZ) { quickbarCache.zIndex = qbZ; quickbar.style.zIndex = qbZ; }
    try { onSyncGeometry?.(railGeometry); } catch {}
  };

  const flushSync = () => {
    rafId = 0;
    if (destroyed) return;
    writeWithContext(readWithContext(null));
  };

  const cancelLocalRaf = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const scheduleSync = (cameraOnly = false) => {
    if (destroyed || !enabled) return;
    if (frameCoordinator && frameCoordinator.isEnabled?.()) {
      cancelLocalRaf();
      if (cameraOnly && typeof frameCoordinator.scheduleCameraSync === 'function') {
        frameCoordinator.scheduleCameraSync();
      } else {
        frameCoordinator.scheduleSync?.();
      }
      return;
    }
    if (rafId) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(flushSync);
    } else {
      flushSync();
    }
  };

  let layerObserver = null;
  let layerObserverActive = false;
  const connectLayerObserver = () => {
    if (destroyed || layerObserverActive || typeof MutationObserverCtor !== 'function') return;
    try {
      layerObserver ||= new MutationObserverCtor((mutations) => {
        const styleOnly = Array.isArray(mutations) && mutations.length > 0
          && mutations.every(m => m && m.type === 'attributes' && m.attributeName === 'style');
        scheduleSync(styleOnly);
      });
      layerObserver.observe(layer, {
        childList: true,
        attributes: true,
        attributeFilter: ['style', 'data-desk-connect-mode', 'data-desk-connecting'],
      });
      layerObserverActive = true;
    } catch {
      layerObserver = null;
      layerObserverActive = false;
    }
  };
  const disconnectLayerObserver = () => {
    if (!layerObserverActive) return;
    try { layerObserver?.disconnect(); } catch {}
    layerObserverActive = false;
  };

  const onResize = () => scheduleSync();
  win?.addEventListener?.('resize', onResize);

  const setEnabled = (next) => {
    const target = Boolean(next);
    if (target === enabled) return enabled;
    enabled = target;
    if (!enabled) {
      cancelLocalRaf();
      disconnectLayerObserver();
      clearRings();
      clearCardObservers();
      hideQuickbar();
      host.hidden = true;
      ringsHost.hidden = true;
      railSlot.hidden = true;
      try { onRailHostChange?.(null); } catch {}
    } else {
      host.hidden = false;
      ringsHost.hidden = false;
      railSlot.hidden = false;
      connectLayerObserver();
      try { onRailHostChange?.(railSlot); } catch {}
      scheduleSync();
    }
    return enabled;
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    enabled = false;
    frameCoordinator = null;
    cancelLocalRaf();
    disconnectLayerObserver();
    clearRings();
    clearCardObservers();
    hideQuickbar();
    win?.removeEventListener?.('resize', onResize);
    try { onRailHostChange?.(null); } catch {}
    try { host.remove(); } catch {}
  };

  const setHideQuickbarAtZoomOne = (next) => {
    const target = next === true;
    if (target === hideQuickbarAtZoomOne) return hideQuickbarAtZoomOne;
    hideQuickbarAtZoomOne = target;
    if (enabled && !destroyed) scheduleSync();
    return hideQuickbarAtZoomOne;
  };

  setEnabled(initialEnabled);
  // 임시 이름 (Lane P1F-d, R2-H2 / Lane LOFIX): starting off (capability or look off) changes nothing in setEnabled, so hide every overlay container here.
  if (!enabled) {
    hideQuickbar();
    host.hidden = true;
    ringsHost.hidden = true;
    railSlot.hidden = true;
  }

  return {
    host,
    ringsHost,
    railSlot,
    quickbar,
    isEnabled: () => enabled,
    setEnabled,
    isHideQuickbarAtZoomOne: () => hideQuickbarAtZoomOne, // 임시 이름 (Lane QBAR)
    setHideQuickbarAtZoomOne, // 임시 이름 (Lane QBAR)
    setFrameCoordinator: (coordinator) => { // 임시 이름: Lane PERF single-rAF coordinator
      frameCoordinator = coordinator || null;
      if (frameCoordinator) cancelLocalRaf();
    },
    readWithContext, // 임시 이름: Lane PERF read phase hook
    writeWithContext, // 임시 이름: Lane PERF write phase hook
    getRailHost: () => (enabled && !destroyed ? railSlot : null),
    computeRailGeometry: (card) => {
      if (!enabled || destroyed || !card) return null;
      return computeScrollRailScreenGeometry(card, readViewportRect(viewport, win), readCamera());
    },
    getRingForCard: (cardId) => rings.get(cardId)?.el || null,
    getRingCount: () => rings.size,
    scheduleSync: () => scheduleSync(false),
    syncNow: flushSync,
    destroy,
  };
}
