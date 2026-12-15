/**
 * EGDeskCardScrollRail.sys.mjs
 *
 * Option A Right-Side Card Scroll Rail for EG-Desk (Desk Mode).
 *
 * Interaction contract:
 *  - Inactive / resting Desk cards: rail completely hidden (zero visual noise).
 *  - Focus Mode / Side-Dock cards: rail hidden; native wheel scrolls card normally.
 *  - Active Desk card (non-Focus, non-Side-Dock, non-collapsed, non-agent-locked):
 *      - Only shown when the card actually has vertical overflow (`maxScroll > 4`).
 *      - Docked cleanly outside the right outer edge of the card inside
 *        `#egd-canvas-layer` (never clipped by card `overflow: hidden`).
 *      - Deliberate pointer drag on thumb, click on track, or ▲/▼ step clicks
 *        scroll the card smoothly.
 *      - Wheel / trackpad glide over the rail STILL pans the canvas (0% accidental
 *        scroll when gliding across the Desk with a trackpad).
 */

// Firefox's system scope has no bare setTimeout; fall back to the shared system timer (EGDeskSystemTimer).
import { setSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

export const SCROLL_OVERFLOW_EPSILON = 4;
export const RAIL_MIN_THUMB_PX = 24;
export const RAIL_OFFSET_X = 8;
export const RAIL_TOP_INSET = 0;
export const RAIL_BOTTOM_INSET = 0;
export const RAIL_STEP_RATIO = 0.72;

// 임시 이름 (Lane PERFXLATE): 화면 좌표(px)를 translate3d 문자열로 직렬화한다.
export function formatRailTranslate3d(x, y) {
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  return `translate3d(${nx}px, ${ny}px, 0)`;
}

const PREFERRED_SCROLL_SELECTORS = Object.freeze([
  '.egd-codex-messages',
  '.egd-codex-thread-rail',
  '.cm-scroller',
  '.egdesk-file-viewer',
  '.egdesk-file-tree-panel',
  '.egdesk-file-tree',
  '.egdesk-file-workspace',
  'textarea.egd-memo-textarea',
  '.egd-memo-detail',
  '.egd-memo-thread',
  '.egd-memo-body',
  '.egd-settings-content',
  '.egd-settings-body',
  '.egd-widget-body',
  '.egd-result-body',
  '.egd-card-body',
]);

export function clampScrollRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function computeRailThumbMetrics({
  scrollTop = 0,
  scrollHeight = 0,
  clientHeight = 0,
  trackHeight = 0,
  minThumbPx = RAIL_MIN_THUMB_PX,
} = {}) {
  const safeClient = Math.max(0, Number(clientHeight) || 0);
  const safeScroll = Math.max(safeClient, Number(scrollHeight) || 0);
  const maxScroll = Math.max(0, safeScroll - safeClient);
  const scrollable = maxScroll > SCROLL_OVERFLOW_EPSILON;
  const ratio = scrollable ? clampScrollRatio((Number(scrollTop) || 0) / maxScroll) : 0;
  const safeTrack = Math.max(0, Number(trackHeight) || 0);
  if (!scrollable || safeTrack <= 0) {
    return { scrollable: false, maxScroll: 0, ratio: 0, thumbHeight: 0, thumbTop: 0 };
  }
  const visibleFraction = safeScroll > 0 ? Math.min(1, safeClient / safeScroll) : 1;
  const thumbHeight = Math.min(safeTrack, Math.max(minThumbPx, Math.round(safeTrack * visibleFraction)));
  const maxThumbTop = Math.max(0, safeTrack - thumbHeight);
  const thumbTop = Math.round(ratio * maxThumbTop);
  return { scrollable: true, maxScroll, ratio, thumbHeight, thumbTop };
}

export function findPrimaryScrollableElement(card, getComputedStyleFn = null, preferredNode = null) {
  if (!card || typeof card.querySelector !== 'function') return null;
  const isScrollable = (node) => {
    if (!node) return false;
    const ch = Number(node.clientHeight) || 0;
    const sh = Number(node.scrollHeight) || 0;
    if (ch <= 0 || (sh - ch) <= SCROLL_OVERFLOW_EPSILON) return false;
    if (typeof getComputedStyleFn === 'function') {
      try {
        const st = getComputedStyleFn(node);
        if (st?.display === 'none' || st?.visibility === 'hidden') return false;
        const ov = st?.overflowY || '';
        if (ov && ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay' && node.localName !== 'textarea') {
          return false;
        }
      } catch {}
    }
    return true;
  };
  if (preferredNode && (preferredNode === card || card.contains?.(preferredNode)) && isScrollable(preferredNode)) {
    return preferredNode;
  }
  for (const sel of PREFERRED_SCROLL_SELECTORS) {
    const candidate = card.querySelector(sel);
    if (isScrollable(candidate)) return candidate;
  }
  // Fallback: largest visible scrollable descendant inside card
  if (typeof card.querySelectorAll === 'function') {
    let best = null;
    let bestArea = 0;
    const nodes = card.querySelectorAll('*');
    const limit = Math.min(nodes.length, 160);
    for (let i = 0; i < limit; i += 1) {
      const node = nodes[i];
      if (!isScrollable(node)) continue;
      const area = (Number(node.clientWidth) || 0) * (Number(node.clientHeight) || 0);
      if (area > bestArea) {
        bestArea = area;
        best = node;
      }
    }
    if (best) return best;
  }
  return null;
}

export function computeRailWorldGeometry(card) {
  if (!card) return null;
  const left = parseFloat(card.style?.left);
  const top = parseFloat(card.style?.top);
  const width = card.offsetWidth || parseFloat(card.style?.width) || 0;
  const height = card.offsetHeight || parseFloat(card.style?.height) || 0;
  if (!Number.isFinite(left) || !Number.isFinite(top) || width <= 20 || height <= 80) return null;
  const railHeight = Math.max(80, Math.round(height - RAIL_TOP_INSET - RAIL_BOTTOM_INSET));
  return {
    left: Math.round(left + width + RAIL_OFFSET_X),
    top: Math.round(top + RAIL_TOP_INSET),
    height: railHeight,
    zIndex: Math.max(40050, (parseInt(card.style?.zIndex, 10) || 40000) + 2),
  };
}

export function createDeskCardScrollRailController({
  document,
  window,
  layer,
  state,
  isEnabled = () => true,
  isCardInFocusOrSideDock = () => false,
  isCanvasWheelInProgress = () => false,
  queryBrowserScroll = null,
  driveBrowserScroll = null,
  onWheelPassthrough = null,
  getChromeHost = null, // 임시 이름: Lane P1F-b screen-fixed chrome host slot
  computeChromeGeometry = null, // 임시 이름: Lane P1F-b screen-fixed rail geometry
  // 임시 이름 (Lane P1F-d, R2-M2): look on/off. Every rail rule sits under :root.egd-design-virtual, so with the look off the rail
  // would be an unstyled block in the canvas; it then never shows. null = no look gate (module-only tests).
  isLookOn = null,
  // 임시 이름 (Lane PERFXLATE, 기본 꺼짐): Layer 2 화면 고정 스크롤 레일을 translate3d 로 이동하고 syncNow 에서 직전 계산 위치를 재사용한다.
  initialTranslatePosition = false,
} = {}) {
  if (!document || !layer) return null;

  const lookOn = () => {
    if (typeof isLookOn !== 'function') return true;
    try { return isLookOn() === true; } catch { return false; }
  };

  const rail = document.createElement('div');
  rail.id = 'egd-card-scroll-rail';
  rail.className = 'egd-card-scroll-rail';
  rail.setAttribute('role', 'region');
  rail.setAttribute('aria-label', '활성 카드 스크롤 조절');
  rail.dataset.testid = 'card-scroll-rail';
  rail.dataset.visible = '0';
  // 임시 이름 (Lane P1F-d, R2-M2): hidden whenever the rail must not be seen, whatever the look (the UA [hidden] rule hides it
  // even when no rail rule applies). With the look on, the rail rule's display wins over [hidden], so the look's fade stays.
  rail.hidden = true;

  const btnUp = document.createElement('button');
  btnUp.type = 'button';
  btnUp.className = 'egd-card-scroll-rail-btn';
  btnUp.setAttribute('aria-label', '카드 위로 스크롤');
  btnUp.dataset.testid = 'card-scroll-rail-up';
  btnUp.textContent = '▲';

  const track = document.createElement('div');
  track.className = 'egd-card-scroll-rail-track';
  track.setAttribute('role', 'scrollbar');
  track.setAttribute('aria-orientation', 'vertical');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', '0');
  track.setAttribute('tabindex', '0');
  track.dataset.testid = 'card-scroll-rail-track';

  const thumb = document.createElement('div');
  thumb.className = 'egd-card-scroll-rail-thumb';
  thumb.dataset.testid = 'card-scroll-rail-thumb';
  track.appendChild(thumb);

  const btnDown = document.createElement('button');
  btnDown.type = 'button';
  btnDown.className = 'egd-card-scroll-rail-btn';
  btnDown.setAttribute('aria-label', '카드 아래로 스크롤');
  btnDown.dataset.testid = 'card-scroll-rail-down';
  btnDown.textContent = '▼';

  rail.append(btnUp, track, btnDown);
  layer.appendChild(rail);

  let boundCard = null;
  let boundScroller = null;
  let preferredPaneScroller = null;
  let boundCardObserver = null;
  let boundCardPaneListenerCard = null;
  let lastMetrics = { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
  let syncSeq = 0;
  let dragging = false;
  let dragStartY = 0;
  let dragStartScrollTop = 0;
  let dragMaxScroll = 0;
  let dragTrackTravel = 1;
  let pollTimer = 0;
  let rafId = 0;
  let disposed = false; // 임시 이름 (Lane R4LOWFIX, R4-L7)
  let wheelActiveTimer = 0;
  let browserWheelInFlight = false;
  let pendingBrowserWheelDelta = 0;
  const posCache = {}; // 임시 이름: Lane PERF dirty-check cache for rail style writes
  let translatePositionEnabled = initialTranslatePosition === true; // 임시 이름 (Lane PERFXLATE): 기본 꺼짐
  let lastPrecomputedGeom = null; // 임시 이름 (Lane PERFXLATE): syncGeometry/computeChromeGeometry 직전 화면 좌표 재사용 캐시

  const readRailCameraKey = () => {
    const px = Number(state?.pan?.x);
    const py = Number(state?.pan?.y);
    const z = Number(state?.zoom);
    return `${Number.isFinite(px) ? px : 0}|${Number.isFinite(py) ? py : 0}|${Number.isFinite(z) ? z : 1}`;
  };

  const readCardGeomSig = (card) => {
    if (!card) return '';
    const s = card.style || {};
    const sem = String(card.dataset?.egdSemanticLevel || card.getAttribute?.('data-egd-semantic-level') || '');
    return `${s.left || ''}|${s.top || ''}|${s.width || ''}|${s.height || ''}|${s.maxWidth || ''}|${s.maxHeight || ''}|${s.minWidth || ''}|${s.minHeight || ''}|${s.zIndex || ''}|${s.transform || ''}|${s.display || ''}|${card.hidden ? '1' : '0'}|${card.className || ''}|${sem}`;
  };

  const hasExplicitCardBox = (card) => {
    const w = String(card?.style?.width || '').trim();
    const h = String(card?.style?.height || '').trim();
    return Boolean(w && w !== 'auto' && h && h !== 'auto');
  };

  const savePrecomputedGeom = (card, geom) => {
    if (!translatePositionEnabled || !geom || !card || !card.id) return;
    lastPrecomputedGeom = {
      card,
      cardId: card.id,
      geom,
      cameraKey: readRailCameraKey(),
      layerTransform: String(layer.style?.transform || ''),
      winW: window?.innerWidth || 0,
      winH: window?.innerHeight || 0,
      cardSig: readCardGeomSig(card),
    };
  };

  const reusePrecomputedGeom = (card) => {
    if (!translatePositionEnabled || !lastPrecomputedGeom || !card || !card.id) return null;
    const c = lastPrecomputedGeom;
    if (c.card !== card || c.cardId !== card.id) return null;
    if (c.cameraKey !== readRailCameraKey()) return null;
    if (c.layerTransform !== String(layer.style?.transform || '')) return null;
    if (c.winW !== (window?.innerWidth || 0) || c.winH !== (window?.innerHeight || 0)) return null;
    if (c.cardSig !== readCardGeomSig(card)) return null;
    return c.geom;
  };

  const isBrowserCard = (card) => Boolean(card?.classList?.contains?.('egd-browser-card'));

  const findScrollableAncestorInCard = (card, target) => {
    let cur = target;
    const getStyle = window?.getComputedStyle?.bind(window);
    while (cur && cur !== card) {
      const ch = Number(cur.clientHeight) || 0;
      const sh = Number(cur.scrollHeight) || 0;
      if (ch > 0 && (sh - ch) > SCROLL_OVERFLOW_EPSILON) {
        let ok = true;
        if (typeof getStyle === 'function') {
          try {
            const st = getStyle(cur);
            const ov = st?.overflowY || '';
            if (st?.display === 'none' || st?.visibility === 'hidden' || (ov && ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay' && cur.localName !== 'textarea')) {
              ok = false;
            }
          } catch {}
        }
        if (ok) return cur;
      }
      cur = cur.parentElement || cur.parentNode;
    }
    return null;
  };

  const onBoundCardPaneInteract = (ev) => {
    if (!boundCard) return;
    const picked = findScrollableAncestorInCard(boundCard, ev?.target);
    if (picked && picked !== preferredPaneScroller) {
      preferredPaneScroller = picked;
      scheduleSync();
    }
  };

  const detachCardObserver = () => {
    if (boundCardObserver) {
      try { boundCardObserver.disconnect(); } catch {}
      boundCardObserver = null;
    }
    if (boundCardPaneListenerCard) {
      try { boundCardPaneListenerCard.removeEventListener('mousedown', onBoundCardPaneInteract, true); } catch {}
      boundCardPaneListenerCard = null;
    }
    preferredPaneScroller = null;
  };

  const attachCardObserver = (card) => {
    detachCardObserver();
    if (!card) return;
    try {
      card.addEventListener('mousedown', onBoundCardPaneInteract, true);
      boundCardPaneListenerCard = card;
    } catch {}
    const MO = window?.MutationObserver || globalThis.MutationObserver;
    if (typeof MO !== 'function') return;
    try {
      boundCardObserver = new MO(() => {
        if (translatePositionEnabled && !hasExplicitCardBox(card)) {
          lastPrecomputedGeom = null;
        }
        if (!cardEligibleForRail(card)) {
          hide();
          return;
        }
        if (rail.dataset.visible === '1') applyPosition(card);
        scheduleSync();
      });
      boundCardObserver.observe(card, {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'data-egd-card-lease'],
        childList: true,
        subtree: true,
      });
    } catch {
      boundCardObserver = null;
    }
  };

  // 임시 이름: reparent rail between Layer 2 chrome slot (when ON) and Layer 1 canvas (when OFF).
  const ensureRailHost = () => {
    let chromeHost = null;
    if (typeof getChromeHost === 'function') {
      try { chromeHost = getChromeHost() || null; } catch { chromeHost = null; }
    }
    if (chromeHost && chromeHost.isConnected !== false) {
      if (rail.parentNode !== chromeHost) {
        try { chromeHost.appendChild(rail); } catch {}
      }
      if (rail.dataset.chromeFixed !== '1') rail.dataset.chromeFixed = '1';
      return chromeHost;
    }
    if (rail.parentNode !== layer) {
      try { layer.appendChild(rail); } catch {}
    }
    if ('chromeFixed' in rail.dataset) delete rail.dataset.chromeFixed;
    return null;
  };

  // 임시 이름 (Lane P1F-d, R2-M2): rail.hidden follows data-visible and the look.
  const syncRailHidden = () => {
    const show = rail.dataset.visible === '1' && lookOn();
    if (rail.hidden !== !show) rail.hidden = !show;
  };

  const hide = () => {
    ensureRailHost();
    rail.dataset.visible = '0';
    syncRailHidden();
    rail.removeAttribute('data-card-id');
    detachScrollerListener();
  };

  const onNativeScrollerScroll = () => {
    if (dragging) return;
    if (!boundCard || !boundScroller) return;
    applyMetricsToDom({
      scrollTop: boundScroller.scrollTop || 0,
      scrollHeight: boundScroller.scrollHeight || 0,
      clientHeight: boundScroller.clientHeight || 0,
      maxScroll: Math.max(0, (boundScroller.scrollHeight || 0) - (boundScroller.clientHeight || 0)),
      scrollable: ((boundScroller.scrollHeight || 0) - (boundScroller.clientHeight || 0)) > SCROLL_OVERFLOW_EPSILON,
    });
  };

  function detachScrollerListener() {
    if (boundScroller) {
      try { boundScroller.removeEventListener('scroll', onNativeScrollerScroll); } catch {}
      boundScroller = null;
    }
  }

  function writeRailBox(leftPx, topPx, heightPx, zStr, counterScaleStr, translateStr = '') {
    if (translateStr) {
      if (posCache.left !== '0px') { posCache.left = '0px'; rail.style.left = '0px'; }
      if (posCache.top !== '0px') { posCache.top = '0px'; rail.style.top = '0px'; }
      if (posCache.transform !== translateStr) { posCache.transform = translateStr; rail.style.transform = translateStr; }
    } else {
      if (posCache.transform) { posCache.transform = ''; rail.style.transform = ''; }
      if (posCache.left !== leftPx) { posCache.left = leftPx; rail.style.left = leftPx; }
      if (posCache.top !== topPx) { posCache.top = topPx; rail.style.top = topPx; }
    }
    if (posCache.height !== heightPx) { posCache.height = heightPx; rail.style.height = heightPx; }
    if (posCache.zIndex !== zStr) { posCache.zIndex = zStr; rail.style.zIndex = zStr; }
    if (posCache.counterScale !== counterScaleStr) {
      posCache.counterScale = counterScaleStr;
      rail.style.setProperty('--egd-rail-counter-scale', counterScaleStr);
    }
  }

  function applyPosition(card, precomputedScreenGeom = undefined) {
    const chromeHost = ensureRailHost();
    if (chromeHost && typeof computeChromeGeometry === 'function') {
      const hasPrecomputedSlot = precomputedScreenGeom !== undefined;
      let screenGeom = null;
      if (precomputedScreenGeom && precomputedScreenGeom.cardId === card?.id) {
        screenGeom = precomputedScreenGeom;
        savePrecomputedGeom(card, screenGeom);
      } else if (hasPrecomputedSlot) {
        if (translatePositionEnabled) lastPrecomputedGeom = null;
        // 임시 이름 (Lane R4LOWFIX, R4-L7): Phase 2 쓰기 패스(onSyncGeometry)에서 미리 계산한 레일 기하가 없거나
        // 다른 카드의 값이면 쓰기 직후 레이아웃 읽기(강제 리플로우)를 하지 않고 다음 읽기 프레임으로 미룬다.
        scheduleSync();
        return false;
      } else {
        // 임시 이름 (Lane PERFXLATE): syncNow·관찰자 경로는 직전 Phase 1(syncGeometry) 계산 좌표를 우선 재사용해 반복 getBoundingClientRect 를 피한다.
        screenGeom = reusePrecomputedGeom(card);
        if (!screenGeom) {
          screenGeom = computeChromeGeometry(card);
          if (screenGeom) savePrecomputedGeom(card, screenGeom);
        }
      }
      if (!screenGeom) {
        hide();
        return false;
      }
      if (translatePositionEnabled) {
        writeRailBox(
          '0px',
          '0px',
          `${screenGeom.height}px`,
          String(screenGeom.zIndex),
          '1',
          formatRailTranslate3d(screenGeom.left, screenGeom.top),
        );
      } else {
        writeRailBox(
          `${screenGeom.left}px`,
          `${screenGeom.top}px`,
          `${screenGeom.height}px`,
          String(screenGeom.zIndex),
          '1',
        );
      }
      return true;
    }
    const geom = computeRailWorldGeometry(card);
    if (!geom) {
      hide();
      return false;
    }
    const zoom = Math.max(0.25, Number(state?.zoom || state?.zoomTarget || 1));
    const counterScale = zoom < 0.85 ? Math.min(1.4, 0.85 / zoom) : 1;
    // Compensate vertical counterScale around left-center origin so scaled rail
    // matches the card's exact top and bottom edges 1:1 at every zoom level.
    const adjustedHeight = Math.max(80, Math.round(geom.height / counterScale));
    const centerTop = Math.round(geom.top + (geom.height - adjustedHeight) / 2);
    writeRailBox(
      `${geom.left}px`,
      `${centerTop}px`,
      `${adjustedHeight}px`,
      String(geom.zIndex),
      counterScale.toFixed(3),
    );
    return true;
  }

  function applyMetricsToDom(metrics) {
    lastMetrics = metrics || { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
    if (!boundCard || !lastMetrics.scrollable) {
      rail.dataset.visible = '0';
      syncRailHidden();
      return;
    }
    if (!applyPosition(boundCard)) return;
    rail.dataset.cardId = boundCard.id || '';
    rail.dataset.visible = '1';
    syncRailHidden();
    const trackH = track.clientHeight || Math.max(60, (parseFloat(rail.style.height) || 200) - 68);
    const computed = computeRailThumbMetrics({
      scrollTop: lastMetrics.scrollTop,
      scrollHeight: lastMetrics.scrollHeight,
      clientHeight: lastMetrics.clientHeight,
      trackHeight: trackH,
    });
    if (!computed.scrollable) {
      rail.dataset.visible = '0';
      syncRailHidden();
      return;
    }
    thumb.style.height = `${computed.thumbHeight}px`;
    thumb.style.transform = `translateY(${computed.thumbTop}px)`;
    const pct = Math.round(computed.ratio * 100);
    track.setAttribute('aria-valuenow', String(pct));
    btnUp.disabled = computed.ratio <= 0.001;
    btnDown.disabled = computed.ratio >= 0.999;
  }

  async function driveScroll(mode, value) {
    const card = boundCard;
    if (!card || !card.isConnected) return;
    if (isBrowserCard(card)) {
      if (typeof driveBrowserScroll === 'function') {
        const updated = await driveBrowserScroll(card, { mode, value });
        if (updated && boundCard === card) applyMetricsToDom(updated);
      }
      return;
    }
    const scroller = boundScroller || findPrimaryScrollableElement(card, window?.getComputedStyle?.bind(window), preferredPaneScroller);
    if (!scroller) return;
    const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
    const nextTop = mode === 'by' ? (scroller.scrollTop || 0) + value : value;
    scroller.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(nextTop)));
    applyMetricsToDom({
      scrollTop: scroller.scrollTop || 0,
      scrollHeight: scroller.scrollHeight || 0,
      clientHeight: scroller.clientHeight || 0,
      maxScroll,
      scrollable: maxScroll > SCROLL_OVERFLOW_EPSILON,
    });
  }

  function cardEligibleForRail(card) {
    if (!isEnabled()) return false;
    if (!lookOn()) return false; // 임시 이름 (Lane P1F-d, R2-M2)
    if (!card || !card.isConnected) return false;
    if (!card.classList?.contains?.('egd-canvas-card')) return false;
    if (card.classList.contains('egd-card-collapsed') || card.classList.contains('egd-card-minimized')) return false;
    if (card.dataset?.egdCardLease === 'agent') return false;
    if (card.hidden) return false;
    if (isCardInFocusOrSideDock(card)) return false;
    if (state?.cardFullscreen?.cardId || state?.surface?.initialBrowserFocus) return false;
    if (card.classList.contains('egd-ontology-card')) return false;
    return true;
  }

  async function syncNow() {
    if (disposed) return;
    const seq = ++syncSeq;
    const activeId = state?.activeEntityId || null;
    const card = activeId ? document.getElementById(activeId) : null;
    if (!cardEligibleForRail(card)) {
      boundCard = null;
      detachCardObserver();
      hide();
      stopBrowserPoll();
      return;
    }
    if (boundCard !== card) {
      detachScrollerListener();
      boundCard = card;
      attachCardObserver(card);
    }
    if (isBrowserCard(card)) {
      detachScrollerListener();
      startBrowserPoll();
      if (typeof queryBrowserScroll !== 'function') {
        hide();
        return;
      }
      let metrics = null;
      try { metrics = await queryBrowserScroll(card); } catch { metrics = null; }
      if (seq !== syncSeq || boundCard !== card || !cardEligibleForRail(card)) return;
      applyMetricsToDom(metrics);
      return;
    }
    stopBrowserPoll();
    const scroller = findPrimaryScrollableElement(card, window?.getComputedStyle?.bind(window), preferredPaneScroller);
    if (!scroller) {
      detachScrollerListener();
      hide();
      return;
    }
    if (boundScroller !== scroller) {
      detachScrollerListener();
      boundScroller = scroller;
      try { scroller.addEventListener('scroll', onNativeScrollerScroll, { passive: true }); } catch {}
    }
    const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
    applyMetricsToDom({
      scrollTop: scroller.scrollTop || 0,
      scrollHeight: scroller.scrollHeight || 0,
      clientHeight: scroller.clientHeight || 0,
      maxScroll,
      scrollable: maxScroll > SCROLL_OVERFLOW_EPSILON,
    });
  }

  function scheduleSync() {
    if (disposed || rafId) return;
    const schedule = typeof window?.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (fn) => setSystemTimeout(fn, 0);
    rafId = schedule(() => {
      rafId = 0;
      syncNow();
    });
  }

  function startBrowserPoll() {
    if (pollTimer || typeof window?.setInterval !== 'function') return;
    pollTimer = window.setInterval(() => {
      if (dragging || !boundCard || !isBrowserCard(boundCard)) return;
      syncNow();
    }, 650);
  }

  function stopBrowserPoll() {
    if (pollTimer && typeof window?.clearInterval === 'function') {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  function pulseWheelActive() {
    rail.dataset.wheelActive = '1';
    if (wheelActiveTimer && typeof window?.clearTimeout === 'function') {
      window.clearTimeout(wheelActiveTimer);
    }
    const setT = typeof window?.setTimeout === 'function' ? window.setTimeout.bind(window) : setSystemTimeout;
    wheelActiveTimer = setT(() => {
      wheelActiveTimer = 0;
      delete rail.dataset.wheelActive;
    }, 240);
  }

  function normalizeRailWheelDeltaY(ev) {
    const raw = Number(ev?.deltaY) || 0;
    if (!raw) return 0;
    const mode = ev?.deltaMode || 0;
    if (mode === 1) return raw * 20;
    if (mode === 2) return raw * Math.max(120, (lastMetrics.clientHeight || 360) * RAIL_STEP_RATIO);
    return raw;
  }

  async function flushBrowserWheelDelta(card) {
    if (browserWheelInFlight) return;
    browserWheelInFlight = true;
    try {
      while (pendingBrowserWheelDelta !== 0 && boundCard === card && card?.isConnected) {
        const delta = pendingBrowserWheelDelta;
        pendingBrowserWheelDelta = 0;
        if (typeof driveBrowserScroll === 'function') {
          const updated = await driveBrowserScroll(card, { mode: 'by', value: delta });
          if (updated && boundCard === card) applyMetricsToDom(updated);
        }
      }
    } finally {
      browserWheelInFlight = false;
      if (pendingBrowserWheelDelta !== 0 && boundCard === card && card?.isConnected) {
        flushBrowserWheelDelta(card);
      }
    }
  }

  // Hybrid Option A + B on active rail ONLY:
  //  - Pinch / Ctrl+wheel or Cmd+wheel: always passes to canvas zoom/pan.
  //  - Mid-flight canvas pan glide grazing the rail: passes to canvas pan (0% accidental scroll).
  //  - Deliberate hover + wheel/trackpad started on the active rail: smoothly scrolls this card!
  rail.addEventListener('wheel', (ev) => {
    const passToCanvas = ev.ctrlKey || ev.metaKey || isCanvasWheelInProgress();
    if (passToCanvas) {
      if (typeof onWheelPassthrough === 'function') {
        ev.preventDefault();
        ev.stopPropagation();
        onWheelPassthrough(ev);
      }
      return;
    }
    const deltaY = normalizeRailWheelDeltaY(ev);
    if (!deltaY) return;
    ev.preventDefault();
    ev.stopPropagation();
    pulseWheelActive();
    const card = boundCard;
    if (!card || !card.isConnected) return;
    if (isBrowserCard(card)) {
      // Scale browser logical delta gently since Browser Card wrap is 1440px logical viewport
      const logicalDelta = Math.round(deltaY * 1.35);
      pendingBrowserWheelDelta += logicalDelta;
      flushBrowserWheelDelta(card);
      return;
    }
    driveScroll('by', Math.round(deltaY));
  }, { passive: false });

  // Prevent canvas marquee/deselect when interacting with the rail
  rail.addEventListener('mousedown', (ev) => {
    ev.stopPropagation();
  });

  btnUp.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const step = Math.max(80, Math.round((lastMetrics.clientHeight || 360) * RAIL_STEP_RATIO));
    driveScroll('by', -step);
  });

  btnDown.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const step = Math.max(80, Math.round((lastMetrics.clientHeight || 360) * RAIL_STEP_RATIO));
    driveScroll('by', step);
  });

  track.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || ev.target === thumb) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0 || lastMetrics.maxScroll <= 0) return;
    const ratio = clampScrollRatio((ev.clientY - rect.top) / rect.height);
    driveScroll('to', Math.round(ratio * lastMetrics.maxScroll));
  });

  thumb.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = track.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    dragging = true;
    rail.dataset.dragging = '1';
    dragStartY = ev.clientY;
    dragStartScrollTop = lastMetrics.scrollTop || 0;
    dragMaxScroll = lastMetrics.maxScroll || 0;
    dragTrackTravel = Math.max(1, rect.height - thumbRect.height);
    try { thumb.setPointerCapture(ev.pointerId); } catch {}
  });

  thumb.addEventListener('pointermove', (ev) => {
    if (!dragging || dragMaxScroll <= 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const dy = ev.clientY - dragStartY;
    const nextTop = dragStartScrollTop + (dy / dragTrackTravel) * dragMaxScroll;
    driveScroll('to', nextTop);
  });

  const endDrag = (ev) => {
    if (!dragging) return;
    dragging = false;
    delete rail.dataset.dragging;
    try { thumb.releasePointerCapture(ev.pointerId); } catch {}
  };
  thumb.addEventListener('pointerup', endDrag);
  thumb.addEventListener('pointercancel', endDrag);

  track.addEventListener('keydown', (ev) => {
    const page = Math.max(80, Math.round((lastMetrics.clientHeight || 360) * RAIL_STEP_RATIO));
    if (ev.key === 'ArrowUp') { ev.preventDefault(); driveScroll('by', -64); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); driveScroll('by', 64); }
    else if (ev.key === 'PageUp') { ev.preventDefault(); driveScroll('by', -page); }
    else if (ev.key === 'PageDown') { ev.preventDefault(); driveScroll('by', page); }
    else if (ev.key === 'Home') { ev.preventDefault(); driveScroll('to', 0); }
    else if (ev.key === 'End') { ev.preventDefault(); driveScroll('to', lastMetrics.maxScroll || 0); }
  });

  // 임시 이름 (Lane P1F-d, R2-M2): the look can flip at any time (pref or bridge capability); follow the root class.
  let lookObserver = null;
  const MO = window?.MutationObserver || globalThis.MutationObserver;
  if (typeof isLookOn === 'function' && typeof MO === 'function' && document.documentElement) {
    try {
      lookObserver = new MO(() => { syncRailHidden(); scheduleSync(); });
      lookObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    } catch {
      lookObserver = null;
    }
  }

  return {
    element: rail,
    sync: scheduleSync,
    syncImmediate: syncNow,
    isTranslatePositionEnabled: () => translatePositionEnabled, // 임시 이름 (Lane PERFXLATE)
    setTranslatePositionEnabled: (next) => { // 임시 이름 (Lane PERFXLATE)
      const target = next === true;
      if (target === translatePositionEnabled) return translatePositionEnabled;
      translatePositionEnabled = target;
      lastPrecomputedGeom = null;
      if (!disposed && boundCard && rail.dataset.visible === '1') {
        applyPosition(boundCard);
      }
      return translatePositionEnabled;
    },
    syncGeometry: (precomputedScreenGeom) => {
      ensureRailHost();
      if (translatePositionEnabled) {
        if (precomputedScreenGeom && precomputedScreenGeom.cardId) {
          const targetCard = (boundCard && boundCard.id === precomputedScreenGeom.cardId)
            ? boundCard
            : (document.getElementById?.(precomputedScreenGeom.cardId) || null);
          if (targetCard) savePrecomputedGeom(targetCard, precomputedScreenGeom);
        } else {
          lastPrecomputedGeom = null;
        }
      }
      if (boundCard && rail.dataset.visible === '1') applyPosition(boundCard, precomputedScreenGeom);
    },
    hide,
    dispose: () => {
      disposed = true;
      lastPrecomputedGeom = null; // 임시 이름 (Lane PERFXLATE)
      if (rafId && typeof window?.cancelAnimationFrame === 'function') {
        try { window.cancelAnimationFrame(rafId); } catch {}
        rafId = 0;
      }
      if (wheelActiveTimer && typeof window?.clearTimeout === 'function') {
        try { window.clearTimeout(wheelActiveTimer); } catch {}
        wheelActiveTimer = 0;
      }
      stopBrowserPoll();
      detachCardObserver();
      detachScrollerListener();
      try { lookObserver?.disconnect(); } catch {}
      try { rail.remove(); } catch {}
    },
  };
}
