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

function cancelSystemTimeoutHandle(id) {
  if (!id) return;
  try {
    if (typeof globalThis?.clearTimeout === 'function') {
      globalThis.clearTimeout(id);
      return;
    }
  } catch {}
  try {
    const timer = globalThis?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs');
    if (typeof timer?.clearTimeout === 'function') timer.clearTimeout(id);
  } catch {}
}

const RAIL_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;
const finiteRailNum = (val, fallback = 0) => {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

export const SCROLL_OVERFLOW_EPSILON = 4;
export const RAIL_MIN_THUMB_PX = 24;
export const RAIL_OFFSET_X = 8;
export const RAIL_TOP_INSET = 0;
export const RAIL_BOTTOM_INSET = 0;
export const RAIL_STEP_RATIO = 0.72;

// 임시 이름 (Lane PERFRAIL, 기본 꺼짐): 카메라 이동 중 레일 스크롤 메트릭 재측정을 멈추고
// 마지막 값을 화면 투영으로만 옮긴 뒤 정착 후 한 번만 다시 잰다.
export const SCROLL_RAIL_CAMERA_DEFER_FLAG = 'EGDESK_SCROLL_RAIL_CAMERA_DEFER';
export const SCROLL_RAIL_CAMERA_DEFER_CAPABILITY = 'scrollRailCameraDefer';
const RAIL_SCREEN_WIDTH_PX = 18;
const RAIL_SCREEN_MIN_HEIGHT_PX = 80;
const RAIL_SCREEN_TOPBAR_SAFE_Y_PX = 56;
const RAIL_SCREEN_BOTTOM_SAFE_MARGIN_PX = 12;
const RAIL_DEFAULT_TRACK_OVERHEAD_PX = 68;

// 임시 이름 (Lane PERFRAIL): 브리지 capability 에서 레일 카메라 지연 재측정 플래그를 읽는다(기본 꺼짐).
export function isScrollRailCameraDeferCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[SCROLL_RAIL_CAMERA_DEFER_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFRAIL): 캐시된 카드 월드 사각형과 현재 카메라(pan, zoom)만으로
// Layer 2 화면 고정 스크롤 레일의 화면 좌표를 DOM 읽기 없이 투영한다.
export function projectRailScreenGeometryFromWorld(
  worldRect,
  camera = { pan: { x: 0, y: 0 }, zoom: 1 },
  viewportSize = { width: 1280, height: 720 },
  {
    offsetX = RAIL_OFFSET_X,
    minHeight = RAIL_SCREEN_MIN_HEIGHT_PX,
    topSafeY = RAIL_SCREEN_TOPBAR_SAFE_Y_PX,
    bottomSafeMargin = RAIL_SCREEN_BOTTOM_SAFE_MARGIN_PX,
    width = RAIL_SCREEN_WIDTH_PX,
  } = {},
) {
  if (!worldRect) return null;
  const wl = Number(worldRect.left);
  const wt = Number(worldRect.top);
  const ww = Number(worldRect.width);
  const wh = Number(worldRect.height);
  if (!Number.isFinite(wl) || !Number.isFinite(wt) || !Number.isFinite(ww) || !Number.isFinite(wh) || !(ww > 4) || !(wh > 4)) return null;
  const rawZoom = Number(camera?.zoom);
  const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? Math.max(0.01, rawZoom) : 1;
  const panX = finiteRailNum(camera?.pan?.x, 0);
  const panY = finiteRailNum(camera?.pan?.y, 0);
  const ox = finiteRailNum(worldRect.originOffsetX, 0);
  const oy = finiteRailNum(worldRect.originOffsetY, 0);
  const safeOffsetX = finiteRailNum(offsetX, RAIL_OFFSET_X);
  const safeMinHeight = Math.max(1, finiteRailNum(minHeight, RAIL_SCREEN_MIN_HEIGHT_PX));
  const safeTopSafeY = finiteRailNum(topSafeY, RAIL_SCREEN_TOPBAR_SAFE_Y_PX);
  const safeBottomMargin = finiteRailNum(bottomSafeMargin, RAIL_SCREEN_BOTTOM_SAFE_MARGIN_PX);
  const safeWidth = Math.max(1, finiteRailNum(width, RAIL_SCREEN_WIDTH_PX));
  const rectLeft = ox + panX + wl * zoom;
  const rectTop = oy + panY + wt * zoom;
  const rectWidth = ww * zoom;
  const rectHeight = wh * zoom;
  if (!Number.isFinite(rectLeft) || !Number.isFinite(rectTop) || !Number.isFinite(rectWidth) || !Number.isFinite(rectHeight) || !(rectWidth > 4) || !(rectHeight > 4)) return null;
  const rectRight = rectLeft + rectWidth;
  const rectBottom = rectTop + rectHeight;

  const vpH = finiteRailNum(viewportSize?.height, 0);
  const maxCardHeight = Math.max(1, Math.floor(rectHeight + 1e-6));
  const effectiveMinHeight = Math.min(safeMinHeight, maxCardHeight);
  let top = Math.round(rectTop);
  let height = Math.min(Math.round(rectHeight), maxCardHeight);
  if (vpH > 0) {
    const safeBottom = Math.max(safeTopSafeY + effectiveMinHeight, vpH - safeBottomMargin);
    const visTop = Math.max(safeTopSafeY, rectTop);
    const visBottom = Math.min(safeBottom, rectBottom);
    const visHeight = visBottom - visTop;
    if ((rectTop < safeTopSafeY || rectBottom > safeBottom) && visHeight >= effectiveMinHeight) {
      top = Math.round(visTop);
      height = Math.min(Math.round(visHeight), maxCardHeight);
    }
  }
  if (height < effectiveMinHeight) {
    top = Math.round(rectTop + (rectHeight - effectiveMinHeight) / 2);
    height = effectiveMinHeight;
  }
  const zIndex = Number.isFinite(Number(worldRect.zIndex))
    ? Math.max(40050, Number(worldRect.zIndex))
    : 40050;
  return {
    left: Math.ceil(rectRight + safeOffsetX - 1e-6),
    top,
    height,
    width: safeWidth,
    zIndex,
  };
}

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

const FILE_SCROLL_PANE_LABELS = [
  ['cm-scroller', '파일 본문'],
  ['egdesk-file-editor', '파일 본문'],
  ['egdesk-file-viewer', '파일 본문'],
  ['egdesk-file-tree-panel', '파일 목록'],
  ['egdesk-file-tree', '파일 목록'],
  ['egdesk-file-search-results', '파일 검색 결과'],
];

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
  const safeClient = Math.max(0, finiteRailNum(clientHeight, 0));
  const safeScroll = Math.max(safeClient, finiteRailNum(scrollHeight, 0));
  const maxScroll = Math.max(0, safeScroll - safeClient);
  const scrollable = maxScroll > SCROLL_OVERFLOW_EPSILON;
  const ratio = scrollable ? clampScrollRatio(finiteRailNum(scrollTop, 0) / maxScroll) : 0;
  const safeTrack = Math.max(0, finiteRailNum(trackHeight, 0));
  const safeMinThumb = Math.max(1, finiteRailNum(minThumbPx, RAIL_MIN_THUMB_PX));
  if (!scrollable || safeTrack <= 0) {
    return { scrollable: false, maxScroll: 0, ratio: 0, thumbHeight: 0, thumbTop: 0 };
  }
  const visibleFraction = safeScroll > 0 ? Math.min(1, safeClient / safeScroll) : 1;
  const thumbHeight = Math.min(safeTrack, Math.max(safeMinThumb, Math.round(safeTrack * visibleFraction)));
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
    // The inside of a folded <details> keeps its size, and its own style does not say that it is hidden.
    if (node.checkVisibility?.() === false) return false;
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
  const rawW = Number(card.offsetWidth);
  const rawH = Number(card.offsetHeight);
  const width = (Number.isFinite(rawW) && rawW > 0) ? rawW : (parseFloat(card.style?.width) || 0);
  const height = (Number.isFinite(rawH) && rawH > 0) ? rawH : (parseFloat(card.style?.height) || 0);
  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height) || width <= 20 || height <= 80) return null;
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
  // 임시 이름 (Lane PERFRAIL, 기본 꺼짐): 카메라 이동 중(cameraBatchMoving 등) 스크롤 메트릭 재측정을 멈추고
  // 마지막 값을 화면 투영으로만 옮긴 뒤 정착 후 1회 재측정한다.
  initialCameraDefer = false,
  isCameraMoving = null,
  isRailSuperseded = null,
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

  const DEFAULT_TRACK_ARIA_LABEL = '활성 카드 스크롤 조절';

  const track = document.createElement('div');
  track.className = 'egd-card-scroll-rail-track';
  track.setAttribute('role', 'scrollbar');
  track.setAttribute('aria-label', DEFAULT_TRACK_ARIA_LABEL);
  track.setAttribute('aria-orientation', 'vertical');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', '0');
  track.setAttribute('tabindex', '0');
  track.dataset.testid = 'card-scroll-rail-track';

  const readCardAccessibleTitle = (card) => {
    if (!card) return '';
    const titleNode = card.querySelector?.('.egd-chat-card-title, .egd-card-page-title, .egd-memo-title, .egd-widget-card-title, .egd-card-title, .egd-ontology-title');
    const raw = String(titleNode?.textContent || card.getAttribute?.('aria-label') || card.getAttribute?.('title') || '')
      .replace(RAIL_UNSAFE_CTRL_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const chars = Array.from(raw);
    return chars.length > 48 ? `${chars.slice(0, 47).join('').trimEnd()}…` : raw;
  };

  const syncTrackAccessibility = (card, scroller) => {
    const title = readCardAccessibleTitle(card);
    const filePane = card?.classList?.contains('egd-file-card')
      ? (FILE_SCROLL_PANE_LABELS.find(([name]) => scroller?.classList?.contains(name))?.[1] || '파일 카드')
      : '';
    const label = filePane ? `${filePane} 스크롤` : title ? `${title} 스크롤` : DEFAULT_TRACK_ARIA_LABEL;
    if (filePane) {
      if (rail.getAttribute('title') !== label) rail.setAttribute('title', label);
    } else if (rail.getAttribute('title')) rail.removeAttribute('title');
    if (track.getAttribute?.('aria-label') !== label) track.setAttribute('aria-label', label);
    const controlId = (typeof scroller?.id === 'string' && scroller.id.trim())
      ? scroller.id.trim()
      : (typeof card?.id === 'string' && card.id.trim() ? card.id.trim() : '');
    if (controlId) {
      if (track.getAttribute?.('aria-controls') !== controlId) track.setAttribute('aria-controls', controlId);
    } else {
      track.removeAttribute?.('aria-controls');
    }
  };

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
  let rafUsesSystemTimer = false;
  let disposed = false; // 임시 이름 (Lane R4LOWFIX, R4-L7)
  let wheelActiveTimer = 0;
  let wheelTimerUsesSystem = false;
  let browserWheelInFlight = false;
  let pendingBrowserWheelDelta = 0;
  const posCache = {}; // 임시 이름: Lane PERF dirty-check cache for rail style writes
  let translatePositionEnabled = initialTranslatePosition === true; // 임시 이름 (Lane PERFXLATE): 기본 꺼짐
  let lastPrecomputedGeom = null; // 임시 이름 (Lane PERFXLATE): syncGeometry/computeChromeGeometry 직전 화면 좌표 재사용 캐시
  let cameraDeferEnabled = initialCameraDefer === true; // 임시 이름 (Lane PERFRAIL): 기본 꺼짐
  let wasCameraMoving = false; // 임시 이름 (Lane PERFRAIL)
  let deferredDuringCameraMove = false; // 임시 이름 (Lane PERFRAIL)
  let cameraSettlePending = false; // 임시 이름 (Lane PERFRAIL)
  let immediateRemeasureNeeded = false; // 임시 이름 (Lane PERFRAIL)
  let cachedMetricsCard = null; // 임시 이름 (Lane PERFRAIL)
  let cachedMetricsValid = false; // 임시 이름 (Lane PERFRAIL)
  let cachedWorldGeom = null; // 임시 이름 (Lane PERFRAIL): Layer 1 레일 월드 기하 캐시
  let cachedScreenAnchor = null; // 임시 이름 (Lane PERFRAIL): Layer 2 화면 투영용 월드 기준 캐시
  let lastTrackOverhead = RAIL_DEFAULT_TRACK_OVERHEAD_PX; // 임시 이름 (Lane PERFRAIL): rail height - track.clientHeight 캐시
  let boundResizeObserver = null; // 임시 이름 (Lane PERFRAIL)
  let lastObservedCardSize = null; // 임시 이름 (Lane PERFRAIL)
  let lastObservedScrollerSize = null; // 임시 이름 (Lane PERFRAIL)
  let observedCardBoxSig = ''; // 임시 이름 (Lane PERFRAIL)
  let cameraSettleTimer = 0; // 임시 이름 (Lane PERFRAIL): 휠/활주 완전 정착 대기 타이머
  let settleTimerUsesSystem = false;

  const clearCameraSettleTimer = () => {
    if (cameraSettleTimer) {
      if (settleTimerUsesSystem) {
        try { cancelSystemTimeoutHandle(cameraSettleTimer); } catch {}
      } else if (typeof window?.clearTimeout === 'function') {
        try { window.clearTimeout(cameraSettleTimer); } catch {}
      }
    }
    cameraSettleTimer = 0;
    settleTimerUsesSystem = false;
  };

  const readCardBoxSig = (card) => {
    if (!card) return '';
    const s = card.style || {};
    return `${s.left || ''}|${s.top || ''}|${s.width || ''}|${s.height || ''}|${s.maxWidth || ''}|${s.maxHeight || ''}|${s.minWidth || ''}|${s.minHeight || ''}|${s.zIndex || ''}|${s.transform || ''}|${s.display || ''}|${card.hidden ? '1' : '0'}`;
  };

  const readRailCamera = () => {
    const px = Number(state?.pan?.x);
    const py = Number(state?.pan?.y);
    const z = Number(state?.zoom || state?.zoomTarget || 1);
    return {
      pan: { x: Number.isFinite(px) ? px : 0, y: Number.isFinite(py) ? py : 0 },
      zoom: Number.isFinite(z) && z > 0 ? z : 1,
    };
  };

  // 임시 이름 (Lane M6 / PERFRAIL): 명시적 CSS px 값만 인라인 박스 추정에 쓰고 %, vh, auto 등은 실제 DOM 측정으로 맡긴다.
  const EXPLICIT_PX_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)px$/i;
  const parseExplicitPx = (value) => {
    if (typeof value !== 'string') return NaN;
    const trimmed = value.trim();
    return EXPLICIT_PX_RE.test(trimmed) ? parseFloat(trimmed) : NaN;
  };

  const readExplicitCardWorldBox = (card) => {
    if (!card) return null;
    const left = parseExplicitPx(card.style?.left);
    const top = parseExplicitPx(card.style?.top);
    const rawWidth = parseExplicitPx(card.style?.width);
    const rawHeight = parseExplicitPx(card.style?.height);
    const maxW = parseExplicitPx(card.style?.maxWidth);
    const minW = parseExplicitPx(card.style?.minWidth);
    const maxH = parseExplicitPx(card.style?.maxHeight);
    const minH = parseExplicitPx(card.style?.minHeight);
    let width = rawWidth;
    if (Number.isFinite(width) && Number.isFinite(maxW) && maxW > 0) width = Math.min(width, maxW);
    if (Number.isFinite(width) && Number.isFinite(minW) && minW > 0) width = Math.max(width, minW);
    let height = rawHeight;
    if (Number.isFinite(height) && Number.isFinite(maxH) && maxH > 0) height = Math.min(height, maxH);
    if (Number.isFinite(height) && Number.isFinite(minH) && minH > 0) height = Math.max(height, minH);
    if (!Number.isFinite(left) || !Number.isFinite(top) || !(width > 4) || !(height > 4)) return null;
    const zIndex = Math.max(40050, (parseInt(card.style?.zIndex, 10) || 40000) + 2);
    return { left, top, width, height, zIndex };
  };

  const invalidateCardMetrics = (reason = 'mutation') => {
    if (!cameraDeferEnabled) return;
    immediateRemeasureNeeded = true;
    cachedMetricsValid = false;
    if (reason === 'size' || reason === 'resize' || reason === 'card' || reason === 'host' || reason === 'look' || reason === 'flag') {
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
      lastPrecomputedGeom = null;
    }
  };

  const isCameraCurrentlyMoving = () => {
    if (!cameraDeferEnabled || typeof isCameraMoving !== 'function') return false;
    let moving = false;
    try { moving = isCameraMoving() === true; } catch { moving = false; }
    if (moving) {
      wasCameraMoving = true;
      clearCameraSettleTimer();
    } else if (wasCameraMoving) {
      wasCameraMoving = false;
      if (deferredDuringCameraMove || (boundCard && rail.dataset.visible === '1')) {
        deferredDuringCameraMove = false;
        cameraSettlePending = true;
        scheduleSync();
      }
    }
    return moving;
  };

  const isCameraOverlayMutationTarget = (node, card) => {
    let cur = node;
    let depth = 0;
    while (cur && cur !== card && depth < 256) {
      depth += 1;
      const cl = cur.classList;
      if (
        cl?.contains?.('egd-zoom-out-controls')
        || cl?.contains?.('egd-semantic-proxy')
        || cl?.contains?.('egd-card-resize-hit')
      ) {
        return true;
      }
      cur = cur.parentElement || cur.parentNode;
    }
    return false;
  };

  const classifyCardMutations = (mutations, card) => {
    if (!Array.isArray(mutations) || mutations.length === 0) {
      return { eligibilityChanged: true, sizeChanged: true, contentChanged: true };
    }
    let eligibilityChanged = false;
    let sizeChanged = false;
    let contentChanged = false;
    for (const m of mutations) {
      if (!m) continue;
      if (m.target === card) {
        if (m.type === 'attributes') {
          if (m.attributeName === 'hidden' || m.attributeName === 'data-egd-card-lease') {
            eligibilityChanged = true;
          } else if (m.attributeName === 'class') {
            // ResizeObserver 가 실제 크기 변화를 즉시 감지하므로 비구조적 class 토글(호버/배경 등)은
            // 카메라 이동 중 불필요한 재측정을 유발하지 않는다(ResizeObserver 미지원 환경만 보수적 무효화).
            if (!boundResizeObserver) {
              eligibilityChanged = true;
              sizeChanged = true;
            }
          } else if (m.attributeName === 'style') {
            const nextSig = readCardBoxSig(card);
            if (nextSig !== observedCardBoxSig) {
              observedCardBoxSig = nextSig;
              sizeChanged = true;
            }
          }
        } else if (m.type === 'childList') {
          const touched = [...(m.addedNodes || []), ...(m.removedNodes || [])];
          if (touched.length === 0 || touched.some((n) => !isCameraOverlayMutationTarget(n, card))) {
            contentChanged = true;
          }
        } else if (m.type === 'characterData') {
          contentChanged = true;
        }
      } else {
        if (isCameraOverlayMutationTarget(m.target, card)) continue;
        contentChanged = true;
      }
    }
    return { eligibilityChanged, sizeChanged, contentChanged };
  };

  const saveScreenAnchor = (card, screenGeom, allowDomSizeFallback = false) => {
    if (!cameraDeferEnabled || !card || !card.id) return;
    const boxSig = readCardBoxSig(card);
    // 임시 이름 (Lane M6 / PERFRAIL): 쓰기 단계(allowDomSizeFallback=false)에서는 이미 DOM 실측으로 저장한 같은 카드 앵커를 인라인 추정으로 덮지 않는다.
    if (
      !allowDomSizeFallback
      && cachedScreenAnchor
      && cachedScreenAnchor.card === card
      && cachedScreenAnchor.cardId === card.id
      && cachedScreenAnchor.boxSig === boxSig
    ) {
      return;
    }
    let box = null;
    if (allowDomSizeFallback) {
      const explicitBox = readExplicitCardWorldBox(card);
      const left = Number.isFinite(explicitBox?.left) ? explicitBox.left : parseFloat(card.style?.left);
      const top = Number.isFinite(explicitBox?.top) ? explicitBox.top : parseFloat(card.style?.top);
      // CSS min-height·max-height·border(content-box)·auto 크기를 그대로 반영하도록 실제 레이아웃 경계(offsetWidth/Height)를 우선한다.
      const width = Number(card.offsetWidth) || explicitBox?.width || parseFloat(card.style?.width) || 0;
      const height = Number(card.offsetHeight) || explicitBox?.height || parseFloat(card.style?.height) || 0;
      if (Number.isFinite(left) && Number.isFinite(top) && width > 4 && height > 4) {
        const zIndex = Math.max(40050, (parseInt(card.style?.zIndex, 10) || 40000) + 2);
        box = { left, top, width, height, zIndex };
      }
    } else {
      box = readExplicitCardWorldBox(card);
    }
    if (!box) return;
    const winH = window?.innerHeight || 0;
    let vpH = winH;
    if (allowDomSizeFallback) {
      const vpClientH = Number(layer?.parentElement?.clientHeight) || 0;
      if (vpClientH > 0) vpH = vpClientH;
    } else if (cachedScreenAnchor?.vpH > 0 && cachedScreenAnchor.winH === winH) {
      vpH = cachedScreenAnchor.vpH;
    }
    let originOffsetX = 0;
    let originOffsetY = 0;
    if (screenGeom && Number.isFinite(Number(screenGeom.left))) {
      const cam = readRailCamera();
      const predictedLeft = Math.ceil(cam.pan.x + (box.left + box.width) * cam.zoom + RAIL_OFFSET_X - 1e-6);
      const dx = Number(screenGeom.left) - predictedLeft;
      if (Number.isFinite(dx) && Math.abs(dx) >= 1.5) originOffsetX = dx;
      const rawTop = cam.pan.y + box.top * cam.zoom;
      const rawH = box.height * cam.zoom;
      const safeBottom = vpH > 0 ? Math.max(RAIL_SCREEN_TOPBAR_SAFE_Y_PX + RAIL_SCREEN_MIN_HEIGHT_PX, vpH - RAIL_SCREEN_BOTTOM_SAFE_MARGIN_PX) : Infinity;
      const unclipped = rawTop >= RAIL_SCREEN_TOPBAR_SAFE_Y_PX && (rawTop + rawH) <= safeBottom && rawH >= RAIL_SCREEN_MIN_HEIGHT_PX;
      if (unclipped && Number.isFinite(Number(screenGeom.top))) {
        const dy = Number(screenGeom.top) - Math.round(rawTop);
        if (Number.isFinite(dy) && Math.abs(dy) >= 1.5) originOffsetY = dy;
      }
    }
    cachedScreenAnchor = {
      card,
      cardId: card.id,
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      zIndex: screenGeom?.zIndex ?? box.zIndex,
      originOffsetX,
      originOffsetY,
      vpH,
      winH,
      boxSig,
    };
  };

  const projectCachedScreenGeom = (card) => {
    if (!cameraDeferEnabled || !cachedScreenAnchor || !card || !card.id) return null;
    if (cachedScreenAnchor.card !== card || cachedScreenAnchor.cardId !== card.id) return null;
    if (cachedScreenAnchor.boxSig !== readCardBoxSig(card)) return null;
    const winH = window?.innerHeight || 0;
    const vpH = cachedScreenAnchor.vpH > 0 && cachedScreenAnchor.winH === winH
      ? cachedScreenAnchor.vpH
      : winH;
    return projectRailScreenGeometryFromWorld(
      cachedScreenAnchor,
      readRailCamera(),
      { width: window?.innerWidth || 0, height: vpH },
    );
  };

  const canReuseCachedWorldGeom = (card) => {
    if (!cameraDeferEnabled || !cachedWorldGeom || !card || !card.id) return false;
    return cachedWorldGeom.card === card
      && cachedWorldGeom.cardId === card.id
      && cachedWorldGeom.boxSig === readCardBoxSig(card);
  };

  const detachResizeObserver = () => {
    if (boundResizeObserver) {
      try { boundResizeObserver.disconnect(); } catch {}
      boundResizeObserver = null;
    }
    lastObservedCardSize = null;
    lastObservedScrollerSize = null;
  };

  const observeScrollerResize = (scroller) => {
    if (!cameraDeferEnabled || !boundResizeObserver || !scroller || scroller === boundCard) return;
    lastObservedScrollerSize = null;
    try { boundResizeObserver.observe(scroller); } catch {}
  };

  const attachResizeObserver = (card) => {
    detachResizeObserver();
    if (!cameraDeferEnabled || !card) return;
    const RO = window?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof RO !== 'function') return;
    try {
      boundResizeObserver = new RO((entries) => {
        if (!cameraDeferEnabled || disposed || !boundCard || boundCard !== card) return;
        let resized = false;
        for (const entry of entries || []) {
          const rect = entry?.contentRect;
          if (!rect) continue;
          const w = Number(rect.width) || 0;
          const h = Number(rect.height) || 0;
          if (entry.target === card) {
            if (lastObservedCardSize && (Math.abs(w - lastObservedCardSize.w) > 0.5 || Math.abs(h - lastObservedCardSize.h) > 0.5)) {
              resized = true;
            }
            lastObservedCardSize = { w, h };
          } else if (boundScroller && entry.target === boundScroller) {
            if (lastObservedScrollerSize && (Math.abs(w - lastObservedScrollerSize.w) > 0.5 || Math.abs(h - lastObservedScrollerSize.h) > 0.5)) {
              resized = true;
            }
            lastObservedScrollerSize = { w, h };
          }
        }
        if (resized) {
          invalidateCardMetrics('resize');
          scheduleSync();
        }
      });
      boundResizeObserver.observe(card);
      if (boundScroller && boundScroller !== card) {
        boundResizeObserver.observe(boundScroller);
      }
    } catch {
      boundResizeObserver = null;
    }
  };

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
    let depth = 0;
    const getStyle = window?.getComputedStyle?.bind(window);
    while (cur && cur !== card && depth < 256) {
      depth += 1;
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
      invalidateCardMetrics('pane');
      scheduleSync();
    }
  };

  // The wheel pans the Desk, so the rail is how a card scrolls there: it shows while the pointer is on its card.
  const onCardPointer = (ev) => {
    if (ev?.type === 'pointerenter') rail.dataset.cardHover = '1';
    else delete rail.dataset.cardHover;
  };

  const detachCardObserver = () => {
    if (boundCardObserver) {
      try { boundCardObserver.disconnect(); } catch {}
      boundCardObserver = null;
    }
    detachResizeObserver();
    if (boundCardPaneListenerCard) {
      try { boundCardPaneListenerCard.removeEventListener('mousedown', onBoundCardPaneInteract, true); } catch {}
      for (const type of ['pointerenter', 'pointerleave']) try { boundCardPaneListenerCard.removeEventListener(type, onCardPointer); } catch {}
      delete rail.dataset.cardHover;
      boundCardPaneListenerCard = null;
    }
    preferredPaneScroller = null;
    observedCardBoxSig = '';
  };

  const attachCardObserver = (card) => {
    detachCardObserver();
    if (!card) return;
    observedCardBoxSig = readCardBoxSig(card);
    try {
      card.addEventListener('mousedown', onBoundCardPaneInteract, true);
      boundCardPaneListenerCard = card;
      for (const type of ['pointerenter', 'pointerleave']) card.addEventListener(type, onCardPointer);
      if (card.matches?.(':hover')) rail.dataset.cardHover = '1';
    } catch {}
    if (cameraDeferEnabled) attachResizeObserver(card);
    const MO = window?.MutationObserver || globalThis.MutationObserver;
    if (typeof MO !== 'function') return;
    try {
      boundCardObserver = new MO((mutations) => {
        if (translatePositionEnabled && !hasExplicitCardBox(card)) {
          lastPrecomputedGeom = null;
        }
        if (!cardEligibleForRail(card) || (state?.activeEntityId || null) !== card.id) {
          hide();
          if ((state?.activeEntityId || null) !== card.id) scheduleSync();
          return;
        }
        if (cameraDeferEnabled) {
          const info = classifyCardMutations(mutations, card);
          if (!info.eligibilityChanged && !info.sizeChanged && !info.contentChanged) {
            if (isCameraCurrentlyMoving()) {
              deferredDuringCameraMove = true;
              return;
            }
            if (rail.dataset.visible === '1' && cachedMetricsValid && cachedMetricsCard === card) {
              return;
            }
          }
          if (info.sizeChanged) {
            invalidateCardMetrics('size');
          } else if (info.contentChanged || info.eligibilityChanged) {
            invalidateCardMetrics('content');
          }
          scheduleSync();
          return;
        }
        if (rail.dataset.visible === '1') applyPosition(card);
        scheduleSync();
      });
      const obsOpts = {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'data-egd-card-lease'],
        childList: true,
        subtree: true,
      };
      if (cameraDeferEnabled) obsOpts.characterData = true;
      boundCardObserver.observe(card, obsOpts);
    } catch {
      boundCardObserver = null;
    }
  };

  // 임시 이름: reparent rail between Layer 2 chrome slot (when ON) and Layer 1 canvas (when OFF).
  const ensureRailHost = () => {
    if (disposed) return null;
    let chromeHost = null;
    if (typeof getChromeHost === 'function') {
      try { chromeHost = getChromeHost() || null; } catch { chromeHost = null; }
    }
    if (chromeHost && chromeHost.isConnected !== false) {
      if (rail.parentNode !== chromeHost) {
        try { chromeHost.appendChild(rail); } catch {}
        if (cameraDeferEnabled) {
          cachedWorldGeom = null;
          cachedScreenAnchor = null;
          lastPrecomputedGeom = null;
        }
      }
      if (rail.dataset.chromeFixed !== '1') rail.dataset.chromeFixed = '1';
      return chromeHost;
    }
    if (rail.parentNode !== layer) {
      try { layer.appendChild(rail); } catch {}
      if (cameraDeferEnabled) {
        cachedWorldGeom = null;
        cachedScreenAnchor = null;
        lastPrecomputedGeom = null;
      }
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
    rail.removeAttribute('title');
    track.setAttribute('aria-label', DEFAULT_TRACK_ARIA_LABEL);
    track.removeAttribute?.('aria-controls');
    detachScrollerListener();
  };

  const onNativeScrollerScroll = () => {
    if (dragging) return;
    if (!boundCard || !boundScroller) return;
    const sh = boundScroller.scrollHeight || 0;
    const ch = boundScroller.clientHeight || 0;
    const maxScroll = Math.max(0, sh - ch);
    cachedMetricsCard = boundCard;
    cachedMetricsValid = true;
    applyMetricsToDom({
      scrollTop: boundScroller.scrollTop || 0,
      scrollHeight: sh,
      clientHeight: ch,
      maxScroll,
      scrollable: maxScroll > SCROLL_OVERFLOW_EPSILON,
    }, { skipTrackDomRead: cameraDeferEnabled && isCameraCurrentlyMoving() });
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
    if (posCache.height !== heightPx) {
      posCache.height = heightPx;
      rail.style.height = heightPx;
      const hNum = parseFloat(heightPx);
      const compact = Number.isFinite(hNum) && hNum > 0 && hNum < 92;
      if (posCache.compact !== compact) {
        posCache.compact = compact;
        if (compact) rail.dataset.compact = '1';
        else if ('compact' in rail.dataset) delete rail.dataset.compact;
      }
    }
    if (posCache.zIndex !== zStr) { posCache.zIndex = zStr; rail.style.zIndex = zStr; }
    if (posCache.counterScale !== counterScaleStr) {
      posCache.counterScale = counterScaleStr;
      rail.style.setProperty('--egd-rail-counter-scale', counterScaleStr);
    }
  }

  function applyPosition(card, precomputedScreenGeom = undefined, { fromApply = false, allowDomMeasure = false } = {}) {
    const chromeHost = ensureRailHost();
    const movingNow = cameraDeferEnabled ? isCameraCurrentlyMoving() : false;
    const deferReadNow = cameraDeferEnabled
      && (fromApply || (!allowDomMeasure && (movingNow || cameraSettlePending) && !immediateRemeasureNeeded));
    if (chromeHost && typeof computeChromeGeometry === 'function') {
      const hasPrecomputedSlot = precomputedScreenGeom !== undefined;
      let screenGeom = null;
      if (precomputedScreenGeom && precomputedScreenGeom.cardId === card?.id) {
        screenGeom = precomputedScreenGeom;
        savePrecomputedGeom(card, screenGeom);
        if (cameraDeferEnabled) {
          saveScreenAnchor(card, screenGeom, !deferReadNow);
          if (movingNow) deferredDuringCameraMove = true;
        }
      } else if (hasPrecomputedSlot) {
        if (translatePositionEnabled) lastPrecomputedGeom = null;
        if (deferReadNow) {
          screenGeom = projectCachedScreenGeom(card);
          if (screenGeom) {
            if (movingNow) deferredDuringCameraMove = true;
          } else {
            scheduleSync();
            return false;
          }
        } else {
          // 임시 이름 (Lane R4LOWFIX, R4-L7): Phase 2 쓰기 패스(onSyncGeometry)에서 미리 계산한 레일 기하가 없거나
          // 다른 카드의 값이면 쓰기 직후 레이아웃 읽기(강제 리플로우)를 하지 않고 다음 읽기 프레임으로 미룬다.
          scheduleSync();
          return false;
        }
      } else {
        if (deferReadNow) {
          screenGeom = projectCachedScreenGeom(card);
          if (screenGeom && movingNow) deferredDuringCameraMove = true;
        }
        if (!screenGeom) {
          // 임시 이름 (Lane PERFXLATE): syncNow·관찰자 경로는 직전 Phase 1(syncGeometry) 계산 좌표를 우선 재사용해 반복 getBoundingClientRect 를 피한다.
          screenGeom = reusePrecomputedGeom(card);
          // 임시 이름 (Lane M6 / PERFRAIL): 정착 syncNow 가 cachedScreenAnchor 를 비운 직후 재사용에 적중해도 실제 DOM 기준 앵커를 다시 채운다.
          if (screenGeom && cameraDeferEnabled && !deferReadNow) {
            saveScreenAnchor(card, screenGeom, true);
          }
        }
        if (!screenGeom) {
          screenGeom = computeChromeGeometry(card);
          if (screenGeom) {
            savePrecomputedGeom(card, screenGeom);
            if (cameraDeferEnabled) saveScreenAnchor(card, screenGeom, !deferReadNow);
          }
        }
      }
      if (!screenGeom || !Number.isFinite(Number(screenGeom.left)) || !Number.isFinite(Number(screenGeom.top)) || !Number.isFinite(Number(screenGeom.height)) || !(Number(screenGeom.height) > 0)) {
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
    let geom = null;
    if (deferReadNow && canReuseCachedWorldGeom(card)) {
      geom = cachedWorldGeom;
      if (movingNow) deferredDuringCameraMove = true;
    } else if (deferReadNow) {
      const explicitBox = readExplicitCardWorldBox(card);
      if (explicitBox) {
        geom = {
          left: Math.round(explicitBox.left + explicitBox.width + RAIL_OFFSET_X),
          top: Math.round(explicitBox.top + RAIL_TOP_INSET),
          height: Math.max(80, Math.round(explicitBox.height - RAIL_TOP_INSET - RAIL_BOTTOM_INSET)),
          zIndex: explicitBox.zIndex,
        };
        if (movingNow) deferredDuringCameraMove = true;
      }
    }
    if (!geom) {
      geom = computeRailWorldGeometry(card);
      if (cameraDeferEnabled && geom && card?.id) {
        cachedWorldGeom = {
          ...geom,
          card,
          cardId: card.id,
          boxSig: readCardBoxSig(card),
        };
      }
    }
    if (!geom) {
      hide();
      return false;
    }
    const rawStateZoom = Number(state?.zoom || state?.zoomTarget || 1);
    const zoom = Math.max(0.25, Number.isFinite(rawStateZoom) && rawStateZoom > 0 ? rawStateZoom : 1);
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

  function applyThumbFromLastMetrics({ skipTrackDomRead = false } = {}) {
    const railH = parseFloat(rail.style.height) || 200;
    const compact = rail.dataset?.compact === '1' || railH < 92;
    let trackH = 0;
    if (!skipTrackDomRead) {
      const measured = track.clientHeight || 0;
      if (measured > 0) {
        trackH = measured;
        if (!compact && railH > measured) {
          lastTrackOverhead = Math.max(0, Math.min(120, railH - measured));
        }
      }
    }
    if (!(trackH > 0)) {
      const overhead = compact ? 10 : lastTrackOverhead;
      trackH = Math.max(compact ? 12 : 60, railH - overhead);
    }
    const computed = computeRailThumbMetrics({
      scrollTop: lastMetrics.scrollTop,
      scrollHeight: lastMetrics.scrollHeight,
      clientHeight: lastMetrics.clientHeight,
      trackHeight: trackH,
      minThumbPx: compact ? 12 : RAIL_MIN_THUMB_PX,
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

  function applyMetricsToDom(metrics, { skipTrackDomRead = false, allowDomMeasure = false } = {}) {
    lastMetrics = metrics || { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
    if (!boundCard || !lastMetrics.scrollable) {
      rail.dataset.visible = '0';
      syncRailHidden();
      return;
    }
    if (!applyPosition(boundCard, undefined, { allowDomMeasure })) return;
    rail.dataset.cardId = boundCard.id || '';
    syncTrackAccessibility(boundCard, boundScroller);
    rail.dataset.visible = '1';
    syncRailHidden();
    applyThumbFromLastMetrics({ skipTrackDomRead });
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
    if (typeof isRailSuperseded === 'function' && isRailSuperseded()) return false;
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
      cachedMetricsCard = null;
      cachedMetricsValid = false;
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
      detachCardObserver();
      hide();
      stopBrowserPoll();
      return;
    }
    const cardChanged = boundCard !== card;
    if (cardChanged) {
      detachScrollerListener();
      boundCard = card;
      cachedMetricsCard = null;
      cachedMetricsValid = false;
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
      immediateRemeasureNeeded = true;
      attachCardObserver(card);
    }
    const movingNow = cameraDeferEnabled ? isCameraCurrentlyMoving() : false;
    if (
      cameraDeferEnabled
      && movingNow
      && !immediateRemeasureNeeded
      && cachedMetricsValid
      && cachedMetricsCard === card
      && !cardChanged
    ) {
      deferredDuringCameraMove = true;
      if (lastMetrics.scrollable) {
        if (applyPosition(card)) {
          rail.dataset.cardId = card.id || '';
          rail.dataset.visible = '1';
          syncRailHidden();
          applyThumbFromLastMetrics({ skipTrackDomRead: true });
        }
      }
      return;
    }
    const allowDomMeasure = cameraDeferEnabled && (!movingNow || immediateRemeasureNeeded || cardChanged);
    immediateRemeasureNeeded = false;
    if (cameraDeferEnabled && !movingNow) {
      clearCameraSettleTimer();
      cameraSettlePending = false;
      deferredDuringCameraMove = false;
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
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
      cachedMetricsCard = card;
      cachedMetricsValid = true;
      applyMetricsToDom(metrics, { skipTrackDomRead: cameraDeferEnabled && movingNow, allowDomMeasure });
      return;
    }
    stopBrowserPoll();
    const scroller = findPrimaryScrollableElement(card, window?.getComputedStyle?.bind(window), preferredPaneScroller);
    if (!scroller) {
      detachScrollerListener();
      cachedMetricsCard = card;
      cachedMetricsValid = true;
      lastMetrics = { scrollTop: 0, scrollHeight: 0, clientHeight: 0, maxScroll: 0, scrollable: false };
      hide();
      return;
    }
    if (boundScroller !== scroller) {
      detachScrollerListener();
      boundScroller = scroller;
      try { scroller.addEventListener('scroll', onNativeScrollerScroll, { passive: true }); } catch {}
      observeScrollerResize(scroller);
    }
    const sh = scroller.scrollHeight || 0;
    const ch = scroller.clientHeight || 0;
    const maxScroll = Math.max(0, sh - ch);
    cachedMetricsCard = card;
    cachedMetricsValid = true;
    applyMetricsToDom({
      scrollTop: scroller.scrollTop || 0,
      scrollHeight: sh,
      clientHeight: ch,
      maxScroll,
      scrollable: maxScroll > SCROLL_OVERFLOW_EPSILON,
    }, { skipTrackDomRead: cameraDeferEnabled && movingNow, allowDomMeasure });
  }

  function scheduleSync() {
    if (disposed) return;
    if (boundCard && (state?.activeEntityId || null) !== boundCard.id) {
      hide();
    }
    if (rafId) return;
    if (typeof window?.requestAnimationFrame === 'function') {
      rafUsesSystemTimer = false;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncNow();
      });
    } else {
      rafUsesSystemTimer = true;
      rafId = setSystemTimeout(() => {
        rafId = 0;
        rafUsesSystemTimer = false;
        syncNow();
      }, 0);
    }
  }

  function startBrowserPoll() {
    if (pollTimer || typeof window?.setInterval !== 'function') return;
    pollTimer = window.setInterval(() => {
      if (dragging || !boundCard || !isBrowserCard(boundCard)) return;
      if (cameraDeferEnabled && isCameraCurrentlyMoving() && !immediateRemeasureNeeded) {
        deferredDuringCameraMove = true;
        return;
      }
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
    if (disposed) return;
    rail.dataset.wheelActive = '1';
    if (wheelActiveTimer) {
      if (wheelTimerUsesSystem) {
        try { cancelSystemTimeoutHandle(wheelActiveTimer); } catch {}
      } else if (typeof window?.clearTimeout === 'function') {
        try { window.clearTimeout(wheelActiveTimer); } catch {}
      }
      wheelActiveTimer = 0;
      wheelTimerUsesSystem = false;
    }
    const useWin = typeof window?.setTimeout === 'function';
    wheelTimerUsesSystem = !useWin;
    const setT = useWin ? window.setTimeout.bind(window) : setSystemTimeout;
    wheelActiveTimer = setT(() => {
      wheelActiveTimer = 0;
      wheelTimerUsesSystem = false;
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
    if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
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
      lookObserver = new MO(() => {
        invalidateCardMetrics('look');
        syncRailHidden();
        scheduleSync();
      });
      lookObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    } catch {
      lookObserver = null;
    }
  }

  const onCameraSettled = () => {
    if (!cameraDeferEnabled || disposed) return;
    const hadMove = wasCameraMoving || deferredDuringCameraMove;
    if (!hadMove) return;
    if (typeof isCameraMoving === 'function') {
      let stillMoving = false;
      try { stillMoving = isCameraMoving() === true; } catch { stillMoving = false; }
      if (stillMoving) {
        // 휠 세션이나 rAF 활주가 아직 남아 있으면 완전 정착 뒤 1회만 다시 잰다.
        clearCameraSettleTimer();
        const useWin = typeof window?.setTimeout === 'function';
        settleTimerUsesSystem = !useWin;
        const setT = useWin ? window.setTimeout.bind(window) : setSystemTimeout;
        cameraSettleTimer = setT(() => {
          cameraSettleTimer = 0;
          settleTimerUsesSystem = false;
          onCameraSettled();
        }, 160);
        return;
      }
    }
    clearCameraSettleTimer();
    wasCameraMoving = false;
    deferredDuringCameraMove = false;
    cameraSettlePending = true;
    scheduleSync();
  };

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
    isCameraDeferEnabled: () => cameraDeferEnabled, // 임시 이름 (Lane PERFRAIL)
    setCameraDeferEnabled: (next) => { // 임시 이름 (Lane PERFRAIL)
      const target = next === true;
      if (target === cameraDeferEnabled) return cameraDeferEnabled;
      cameraDeferEnabled = target;
      clearCameraSettleTimer();
      wasCameraMoving = false;
      deferredDuringCameraMove = false;
      cameraSettlePending = false;
      immediateRemeasureNeeded = false;
      cachedMetricsCard = null;
      cachedMetricsValid = false;
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
      if (!disposed && boundCard) {
        attachCardObserver(boundCard);
        if (rail.dataset.visible === '1') scheduleSync();
      } else {
        detachResizeObserver();
      }
      return cameraDeferEnabled;
    },
    onCameraSettled, // 임시 이름 (Lane PERFRAIL)
    invalidateMetrics: (reason = 'external') => { // 임시 이름 (Lane PERFRAIL)
      invalidateCardMetrics(reason);
      if (!disposed && boundCard) scheduleSync();
    },
    syncGeometry: (precomputedScreenGeom) => {
      if (disposed) return;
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
      if (boundCard && (state?.activeEntityId || null) !== boundCard.id) {
        hide();
        scheduleSync();
        return;
      }
      if (boundCard && rail.dataset.visible === '1') {
        const prevHeight = rail.style.height;
        const ok = applyPosition(boundCard, precomputedScreenGeom, { fromApply: true });
        // A thumb left at its old length sticks out of a rail the zoom has shortened.
        if (ok && lastMetrics.scrollable && rail.style.height !== prevHeight) {
          applyThumbFromLastMetrics({ skipTrackDomRead: true });
        }
      }
    },
    hide,
    detachCard: (card) => {
      if (!card || boundCard !== card) return false;
      hide();
      stopBrowserPoll();
      detachCardObserver();
      detachScrollerListener();
      boundCard = null;
      cachedMetricsCard = null;
      cachedMetricsValid = false;
      cachedWorldGeom = null;
      cachedScreenAnchor = null;
      lastPrecomputedGeom = null;
      return true;
    },
    dispose: () => {
      disposed = true;
      dragging = false;
      pendingBrowserWheelDelta = 0;
      boundCard = null;
      clearCameraSettleTimer();
      lastPrecomputedGeom = null; // 임시 이름 (Lane PERFXLATE)
      cachedWorldGeom = null; // 임시 이름 (Lane PERFRAIL)
      cachedScreenAnchor = null; // 임시 이름 (Lane PERFRAIL)
      cachedMetricsCard = null; // 임시 이름 (Lane PERFRAIL)
      cachedMetricsValid = false; // 임시 이름 (Lane PERFRAIL)
      if (rafId) {
        if (rafUsesSystemTimer) {
          try { cancelSystemTimeoutHandle(rafId); } catch {}
        } else if (typeof window?.cancelAnimationFrame === 'function') {
          try { window.cancelAnimationFrame(rafId); } catch {}
        }
        rafId = 0;
        rafUsesSystemTimer = false;
      }
      if (wheelActiveTimer) {
        if (wheelTimerUsesSystem) {
          try { cancelSystemTimeoutHandle(wheelActiveTimer); } catch {}
        } else if (typeof window?.clearTimeout === 'function') {
          try { window.clearTimeout(wheelActiveTimer); } catch {}
        }
        wheelActiveTimer = 0;
        wheelTimerUsesSystem = false;
      }
      stopBrowserPoll();
      detachCardObserver();
      detachScrollerListener();
      try { lookObserver?.disconnect(); } catch {}
      lookObserver = null;
      try { rail.remove(); } catch {}
    },
  };
}
