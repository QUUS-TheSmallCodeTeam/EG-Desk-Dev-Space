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
  return Boolean(card.querySelector?.('.egd-chat-card-header, .egd-card-header') || cl?.contains?.('egd-board-missing'));
}

// 임시 이름 (Lane P1FE): 정적 import 없이 P1F-d 가림 속성 이름·기본 여유만 선언(계산 함수는 옵션·공유 컨텍스트로 주입).
export const CARD_CHROME_OCCLUDED_ATTR = 'data-chrome-occluded';
export const CARD_CHROME_OCCLUSION_OUTSET_PX = 16;

// 임시 이름: container IDs, class names, testids, and screen-fixed constants.
export const CARD_CHROME_OVERLAYS_ID = 'egd-card-chrome-overlays';
export const CARD_CHROME_RINGS_ID = 'egd-card-chrome-rings';
export const CARD_CHROME_RAIL_SLOT_ID = 'egd-card-chrome-rail-slot';
export const CARD_CHROME_QUICKBAR_ID = 'egd-card-chrome-quickbar';

// 임시 이름 (Lane QBAR, Option B): default-off flag/capability to hide quickbar at zoom >= 1x.
export const CARD_CHROME_QUICKBAR_HIDE_AT_1X_FLAG = 'EGDESK_QUICKBAR_HIDE_AT_1X';
export const CARD_CHROME_QUICKBAR_HIDE_AT_1X_CAPABILITY = 'quickbarHideAtZoomOne';
export const CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD = 1;
// 임시 이름 (Lane PERFXLATE, 기본 꺼짐): 오버레이(선택 링·빠른 작업 막대) translate3d 이동 및 레일 기하 캐시 재사용.
export const CARD_CHROME_TRANSLATE_FLAG = 'EGDESK_CARD_CHROME_TRANSLATE';
export const CARD_CHROME_TRANSLATE_CAPABILITY = 'cardChromeTranslate';
// 임시 이름 (Lane PERFOCC, 기본 꺼짐): 순수 팬 중 overlayOccluders 재조립과 오버레이 가림 재계산을 건너뛰고 이전 결과를 재사용한다.
export const CARD_CHROME_OCCLUSION_CACHE_FLAG = 'EGDESK_CARD_CHROME_OCCLUSION_CACHE';
export const CARD_CHROME_OCCLUSION_CACHE_CAPABILITY = 'cardChromeOcclusionCache';
const OVERLAY_OCCLUSION_PURE_PAN_EPS = 1e-3;

// 임시 이름 (Lane QBARN2, P7 재감사 N-2 선택지): 기본 꺼짐 플래그/능력 — 크롬 바가 full·compact 로 보이는 카드(0.4x 포함)에서 빠른 작업 막대를 숨기고, outline/marker/narrow/tight·크롬 없는 카드에서만 표시.
export const CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_FLAG = 'EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR';
export const CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_CAPABILITY = 'quickbarHideWhenChromeBar';
// 임시 이름 (Lane QBARN2): EGDeskCardChromeLayer.sys.mjs(26~29행)와 동일한 폭 경계(단독 import 호환을 위해 정적 import 없이 선언).
export const CARD_CHROME_QUICKBAR_NARROW_WIDTH_PX = 120;
export const CARD_CHROME_QUICKBAR_TIGHT_WIDTH_PX = 150;
export const CARD_CHROME_QUICKBAR_COMPACT_WIDTH_PX = 260;
export const CARD_CHROME_QUICKBAR_MIN_ACTION_BAR_HEIGHT_PX = 20;
export const CARD_CHROME_QUICKBAR_HIDE_DENSITIES = Object.freeze(['full', 'compact']);

export const CARD_CHROME_RING_BORDER_PX = 2;
export const CARD_CHROME_RAIL_WIDTH_PX = 18;
// 임시 이름 (Lane P1FE): 호버·드래그 시 넓어지는 스크롤 레일 폭(22px)까지 가림 영역에 포함한다.
export const CARD_CHROME_RAIL_HOVER_WIDTH_PX = 22;
export const CARD_CHROME_RAIL_OFFSET_X_PX = 8;
export const CARD_CHROME_RAIL_MIN_HEIGHT_PX = 80;
export const CARD_CHROME_BAR_HEIGHT_PX = 32;
export const CARD_CHROME_QUICKBAR_HEIGHT_PX = 36;
export const CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX = 212;
// 임시 이름 (Lane OVERLAYOCC): 사이드 패널 단추가 숨겨진 2단추(jointManaged 등) 빠른 작업 막대 기본 폭 추정치.
export const CARD_CHROME_QUICKBAR_COMPACT_FALLBACK_WIDTH_PX = 132;
// 임시 이름 (Lane CHROMESMALL, P1FE-r3): 첫 표시 미실측 1프레임의 가림 영역 보수적 여유 폭(px).
// 실측 전(quickbar.hidden true->false 또는 단추 구성 최초 전환) 1프레임에 한해 실제 폭이 기본 추정(212px/132px)을
// 넘더라도 오른쪽 끝 클릭 탈취와 왼쪽 가림 시 우측 비가림 단추 잘림을 막고, 다음 프레임 1회 실측 후 정확한 폭으로 수렴한다.
export const CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX = 160;
export const CARD_CHROME_QUICKBAR_GAP_PX = 8;
export const CARD_CHROME_TOPBAR_SAFE_Y_PX = 56;
export const CARD_CHROME_BOTTOM_SAFE_MARGIN_PX = 12;
export const CARD_CHROME_OFFSCREEN_MARGIN_PX = 64;
// 임시 이름(승인 대기): W5-05 — 카드가 뷰포트 밖으로 대부분 벗어나면 빠른 작업 막대를 숨기기 위한 최소 가시 교차 기준(px).
export const CARD_CHROME_QUICKBAR_MIN_VISIBLE_WIDTH_PX = 48;
export const CARD_CHROME_QUICKBAR_MIN_VISIBLE_HEIGHT_PX = 24;

// 임시 이름 (Lane R6CACHE): #egd-dock 의 위치·크기·표시에 영향을 주는 :root class 목록.
// 무관한 루트 class(예: 드래그 활성·물리 플래그 등) 토글로 불필요한 Dock 재측정이 생기지 않도록 영향 범위만 추린다.
const DOCK_AFFECTING_ROOT_CLASSES = Object.freeze([
  'egd-design-virtual',
  'egd-side-dock-open',
  'egd-side-dock-collapsed',
  'egd-side-dock-left',
  'egd-initial-browser-focus',
  'egd-browser-fullscreen-active',
  'egd-card-focus-active',
  'egd-desk-chrome-enter-from',
  'egd-desk-chrome-entering',
  'egd-progressive-disclosure',
]);

// 임시 이름 (Lane R6CACHE): Dock 사각형 캐시 무효화 서명(레이아웃 읽기 0).
// class·hidden 외에 브리핑 모드(data-egd-chrome-mode="briefing" scale: 0.9 / :hover·:focus-within 복귀),
// Dock 기하에 영향을 주는 루트 class(사이드 독·단계적 공개 등), 루트 사이드 독 폭 CSS 변수, Dock 인라인 스타일·자식 구성 변화를 반영한다.
export function computeDockGeometrySignature(dockNode, doc) {
  if (!dockNode) return 'none';
  const hidden = Boolean(dockNode.hidden || dockNode.classList?.contains?.('egd-hud-hidden'));
  if (hidden) return 'hidden';
  const s = dockNode.style || {};
  const root = doc?.documentElement || null;
  let rootMask = 0;
  const rootCl = root?.classList;
  if (rootCl && typeof rootCl.contains === 'function') {
    for (let i = 0; i < DOCK_AFFECTING_ROOT_CLASSES.length; i += 1) {
      if (rootCl.contains(DOCK_AFFECTING_ROOT_CLASSES[i])) rootMask |= (1 << i);
    }
  }
  const readRootAttr = (attr, dsKey) => {
    if (!root) return '';
    const v = typeof root.getAttribute === 'function' ? root.getAttribute(attr) : null;
    if (v != null) return String(v);
    const dv = root.dataset?.[dsKey];
    return dv != null ? String(dv) : '';
  };
  const chromeMode = readRootAttr('data-egd-chrome-mode', 'egdChromeMode');
  const pdMode = readRootAttr('data-egd-pd', 'egdPd');
  const pdWs = readRootAttr('data-egd-pd-workspace', 'egdPdWorkspace');
  const pdManip = readRootAttr('data-egd-pd-manipulation', 'egdPdManipulation');
  const rootStyle = root?.style || null;
  const readRootVar = (name) => {
    if (!rootStyle) return '';
    if (typeof rootStyle.getPropertyValue === 'function') return String(rootStyle.getPropertyValue(name) || '');
    return String(rootStyle[name] || '');
  };
  const sideDockVars = `${readRootVar('--egd-side-dock-width')}|${readRootVar('--egd-side-dock-left-offset')}|${readRootVar('--egd-side-dock-right-offset')}`;
  let briefingExpanded = '';
  if (chromeMode === 'briefing' && typeof dockNode.matches === 'function') {
    try {
      briefingExpanded = dockNode.matches(':hover, :focus-within') ? '1' : '0';
    } catch {}
  }
  let childSig = '';
  const kids = dockNode.children;
  if (kids && kids.length > 0) {
    let visibleDirect = 0;
    let visibleNested = 0;
    for (let i = 0; i < kids.length; i += 1) {
      const ch = kids[i];
      if (!ch || ch.hidden || ch.style?.display === 'none') continue;
      visibleDirect += 1;
      const grand = ch.children;
      if (grand && grand.length > 0) {
        for (let j = 0; j < grand.length; j += 1) {
          const g = grand[j];
          if (g && !g.hidden && g.style?.display !== 'none') visibleNested += 1;
        }
      }
    }
    childSig = `${kids.length}:${visibleDirect}:${visibleNested}`;
  }
  const styleSig = `${s.left || ''}|${s.right || ''}|${s.top || ''}|${s.bottom || ''}|${s.width || ''}|${s.height || ''}|${s.transform || ''}|${s.scale || ''}|${s.display || ''}`;
  return `${String(dockNode.className || '')}|${styleSig}|${childSig}|${rootMask}|${chromeMode}|${briefingExpanded}|${pdMode}:${pdWs}:${pdManip}|${sideDockVars}`;
}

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
    label: '사이드 패널',
    ariaLabel: '사이드 패널에 고정',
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

function isFiniteRectBox(rect, minSize = 0) {
  if (!rect || typeof rect !== 'object') return false;
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return false;
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return false;
  if (!(rect.width > minSize) || !(rect.height > minSize)) return false;
  if (rect.right !== undefined && !Number.isFinite(rect.right)) return false;
  if (rect.bottom !== undefined && !Number.isFinite(rect.bottom)) return false;
  return true;
}

// 임시 이름 (Lane QBAR, Option B): default-off capability predicate (strictly true).
export function isQuickbarHideAtZoomOneCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_QUICKBAR_HIDE_AT_1X_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFXLATE): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeTranslateCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_TRANSLATE_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFOCC): 오버레이 가림 캐시 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeOcclusionCacheCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_OCCLUSION_CACHE_CAPABILITY] === true;
}

function overlayOcclusionRound(value) {
  return Math.round(value * 10) / 10;
}

// 임시 이름 (Lane PERFOCC): EGDeskCardChromeLayer.buildChromeOcclusionClipPath 와 동일한 evenodd clip-path 직렬화(미주입 시 대체용).
function buildFallbackOverlayClipPath(region, holes) {
  if (!region || !Array.isArray(holes) || holes.length === 0) return '';
  const rl = overlayOcclusionRound(region.left);
  const rt = overlayOcclusionRound(region.top);
  const rr = overlayOcclusionRound(region.right);
  const rb = overlayOcclusionRound(region.bottom);
  const origin = `${rl}px ${rt}px`;
  const pts = new Array(5 + holes.length * 6);
  pts[0] = origin;
  pts[1] = `${rr}px ${rt}px`;
  pts[2] = `${rr}px ${rb}px`;
  pts[3] = `${rl}px ${rb}px`;
  pts[4] = origin;
  let idx = 5;
  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i];
    const hl = overlayOcclusionRound(h.left);
    const ht = overlayOcclusionRound(h.top);
    const hr = overlayOcclusionRound(h.right);
    const hb = overlayOcclusionRound(h.bottom);
    const hOrigin = `${hl}px ${ht}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = `${hr}px ${ht}px`;
    pts[idx++] = `${hr}px ${hb}px`;
    pts[idx++] = `${hl}px ${hb}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = origin;
  }
  return `polygon(evenodd, ${pts.join(', ')})`;
}

// 임시 이름 (Lane PERFOCC): 뷰포트 기준(origin {0,0}) 스크롤 레일 자리의 가림 결과를 순수 팬 이동량만큼 평행 이동한다.
function translateViewportOriginOcclusion(occ0, dx, dy, buildClipPath) {
  if (!occ0 || !occ0.occluded || !occ0.region || !Array.isArray(occ0.holes) || occ0.holes.length === 0) {
    return occ0 || { region: null, holes: [], clipPath: '', occluded: false };
  }
  if (dx === 0 && dy === 0) return occ0;
  const r0 = occ0.region;
  const region = {
    left: r0.left + dx,
    top: r0.top + dy,
    right: r0.right + dx,
    bottom: r0.bottom + dy,
  };
  const holes = new Array(occ0.holes.length);
  for (let i = 0; i < occ0.holes.length; i += 1) {
    const h = occ0.holes[i];
    holes[i] = {
      left: h.left + dx,
      top: h.top + dy,
      right: h.right + dx,
      bottom: h.bottom + dy,
    };
  }
  const formatter = typeof buildClipPath === 'function' ? buildClipPath : buildFallbackOverlayClipPath;
  return { region, holes, clipPath: formatter(region, holes), occluded: true };
}

// 임시 이름 (Lane PERFXLATE): 화면 좌표(px)를 translate3d 문자열로 직렬화한다.
// 임시 이름 (Lane XLATESNAP): dpr 가 유한한 양수이면 x, y 를 장치 픽셀 격자에 맞춰(Math.round(v * dpr) / dpr) 직렬화한다.
// dpr 를 생략하거나 유한한 양수가 아니면 값을 그대로 쓴다(기존 직렬화와 같다).
export function formatOverlayTranslate3d(x, y, dpr = null) {
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  if (!(Number.isFinite(dpr) && dpr > 0)) return `translate3d(${nx}px, ${ny}px, 0)`;
  return `translate3d(${Math.round(nx * dpr) / dpr}px, ${Math.round(ny * dpr) / dpr}px, 0)`;
}

// 임시 이름 (Lane XLATESNAP): 창의 devicePixelRatio. 유한한 양수가 아니면 null(맞추지 않음). Layer 모듈의 readCardChromeDevicePixelRatio 와 같은 값(이 모듈은 Layer 를 import 하지 않는다).
function readOverlayDevicePixelRatio(win) {
  const dpr = Number(win?.devicePixelRatio);
  return Number.isFinite(dpr) && dpr > 0 ? dpr : null;
}

// 임시 이름 (Lane PERFXLATE): 레이아웃 읽기 없이 레일 대상 카드의 인라인 기하·클래스·시맨틱 단계 서명을 만든다.
function readRailCardGeometrySignature(card) {
  if (!card) return '';
  const s = card.style || {};
  const sem = String(card.dataset?.egdSemanticLevel || card.getAttribute?.('data-egd-semantic-level') || '');
  return `${s.left || ''}|${s.top || ''}|${s.width || ''}|${s.height || ''}|${s.maxWidth || ''}|${s.maxHeight || ''}|${s.minWidth || ''}|${s.minHeight || ''}|${s.zIndex || ''}|${s.transform || ''}|${s.display || ''}|${card.hidden ? '1' : '0'}|${card.className || ''}|${sem}`;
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

// 임시 이름 (Lane QBARN2, P7 재감사 N-2 선택지): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isQuickbarHideWhenChromeBarCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_CAPABILITY] === true;
}

// 임시 이름 (Lane QBARN2): 화면 너비 기준 크롬 바 밀도 단계 계산(EGDeskCardChromeLayer.computeChromeLayoutState 와 동일).
export function resolveQuickbarChromeBarDensity(screenRect, {
  narrowThreshold = CARD_CHROME_QUICKBAR_NARROW_WIDTH_PX,
  tightThreshold = CARD_CHROME_QUICKBAR_TIGHT_WIDTH_PX,
  compactThreshold = CARD_CHROME_QUICKBAR_COMPACT_WIDTH_PX,
} = {}) {
  const width = parseNum(screenRect?.width, 0);
  const height = parseNum(screenRect?.height, 0);
  if (!(width > 0) || !(height > 0)) return 'narrow';
  if (width < narrowThreshold) return 'narrow';
  if (width < tightThreshold) return 'tight';
  if (width < compactThreshold) return 'compact';
  return 'full';
}

// 임시 이름 (Lane QBARN2, P7 재감사 N-2): 크롬 바가 정상 표시(full·compact, 단추 노출 높이 >= 20px)되는 카드에서는 빠른 작업 막대를 숨기고,
// outline/marker(hasChromeBar=false)·narrow·tight·크롬 없는 카드·6px 손잡이 띠(rail)에서는 유지한다.
export function shouldHideQuickbarForChromeBar({
  enabled = false,
  hasChromeBar = false,
  screenRect = null,
  density = null,
  barHeight = CARD_CHROME_BAR_HEIGHT_PX,
} = {}) {
  if (enabled !== true) return false;
  if (hasChromeBar !== true) return false;
  const effectiveBarH = parseNum(barHeight, CARD_CHROME_BAR_HEIGHT_PX);
  if (!(effectiveBarH >= CARD_CHROME_QUICKBAR_MIN_ACTION_BAR_HEIGHT_PX)) return false;
  const resolvedDensity = typeof density === 'string' && density
    ? density
    : resolveQuickbarChromeBarDensity(screenRect);
  return resolvedDensity === 'full' || resolvedDensity === 'compact';
}

function readViewportRect(viewport, win) {
  if (viewport && typeof viewport.getBoundingClientRect === 'function') {
    try {
      const r = viewport.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top)) {
        const w = Number.isFinite(r.width) && r.width > 0 ? r.width : (Number.isFinite(win?.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280);
        const h = Number.isFinite(r.height) && r.height > 0 ? r.height : (Number.isFinite(win?.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 720);
        return {
          left: r.left,
          top: r.top,
          width: w,
          height: h,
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
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) {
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
        if (pr && Number.isFinite(pr.left) && Number.isFinite(pr.top) && Number.isFinite(pr.width) && Number.isFinite(pr.height) && pr.width > 0 && pr.height > 0) {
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
  sideBySide = false,
  layerId = 'egd-canvas-layer',
} = {}) {
  if (!card || card.isConnected === false || !card.id || card.hidden) return null;
  const cl = card.classList;
  if (!cl?.contains?.('egd-canvas-card')) return null;
  if (cl.contains('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return null;
  if (cl.contains('egd-card-collapsed') || cl.contains('egd-card-minimized')) return null;
  // One card that fills the screen has nothing to be told from; of two side by side the chosen one is told.
  if (!sideBySide && (cl.contains('egd-card-fullscreen') || (fullscreenCardId && card.id === fullscreenCardId))) return null;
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
  if (!isFiniteRectBox(rect, 4)) return null;

  const vpH = parseNum(viewportRect?.height, 0);
  const maxCardHeight = Math.max(1, Math.floor(rect.height + 1e-6));
  const effectiveMinHeight = Math.min(minHeight, maxCardHeight);
  let top = Math.round(rect.top);
  let height = Math.min(Math.round(rect.height), maxCardHeight);

  if (vpH > 0) {
    const safeBottom = Math.max(topSafeY + effectiveMinHeight, vpH - bottomSafeMargin);
    const visTop = Math.max(topSafeY, rect.top);
    const visBottom = Math.min(safeBottom, rect.bottom);
    const visHeight = visBottom - visTop;
    if ((rect.top < topSafeY || rect.bottom > safeBottom) && visHeight >= effectiveMinHeight) {
      top = Math.round(visTop);
      height = Math.min(Math.round(visHeight), maxCardHeight);
    }
  }

  if (height < effectiveMinHeight) {
    top = Math.round(rect.top + (rect.height - effectiveMinHeight) / 2);
    height = effectiveMinHeight;
  }

  const cardZ = parseInt(card.style?.zIndex, 10);
  const zIndex = Math.max(40050, (Number.isFinite(cardZ) ? cardZ : 40000) + 2);
  // 임시 이름 (Lane RAILRESIZE, D4): 소수점 오른변(예: .4px)에서 반올림이 왼쪽으로 0.4px 당겨져
  // 동쪽 크기 조절 손잡이(8px) 끝자락과 겹치지 않도록 올림(부동소수 오차 보정 1e-6 포함)한다.
  return {
    left: Math.ceil(rect.right + offsetX - 1e-6),
    top,
    height,
    width: CARD_CHROME_RAIL_WIDTH_PX,
    zIndex,
  };
}

// 임시 이름(승인 대기): W5-05 — 활성 카드의 뷰포트 내 가시 교차 영역이 최소 기준 미만이면 빠른 작업 막대를 숨긴다.
export function isCardVisibleEnoughForQuickbar(screenRect, viewportWidth, viewportHeight, {
  minVisibleWidth = CARD_CHROME_QUICKBAR_MIN_VISIBLE_WIDTH_PX,
  minVisibleHeight = CARD_CHROME_QUICKBAR_MIN_VISIBLE_HEIGHT_PX,
} = {}) {
  if (!isFiniteRectBox(screenRect, 0)) return false;
  const vpW = parseNum(viewportWidth, 0);
  const vpH = parseNum(viewportHeight, 0);
  if (!(vpW > 0) || !(vpH > 0)) return false;
  const right = Number.isFinite(screenRect.right) ? screenRect.right : screenRect.left + screenRect.width;
  const bottom = Number.isFinite(screenRect.bottom) ? screenRect.bottom : screenRect.top + screenRect.height;
  const visW = Math.min(vpW, right) - Math.max(0, screenRect.left);
  const visH = Math.min(vpH, bottom) - Math.max(0, screenRect.top);
  const reqW = Math.min(minVisibleWidth, screenRect.width);
  const reqH = Math.min(minVisibleHeight, screenRect.height);
  return visW >= reqW && visH >= reqH;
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
  topNoticeRect = null,
  onsiteRects = [],
  fixedRects = [],
  reserveOnsite = false,
  zoom = 1,
  contentBoxes = [],
  nameBoxes = [],
  neighborBoxes = null,
  allowHideOnNeighborCollision = false,
} = {}) {
  if (!isFiniteRectBox(cardRect, 0)) return null;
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

  const overlapsBox = (box, x, y, pad = 4) => {
    if (!box || !(box.width > 0 && box.height > 0)) return false;
    return x < box.right + pad
      && x + w > box.left - pad
      && y < box.bottom + pad
      && y + h > box.top - pad;
  };
  // Reserve the status slot before a run so its arrival never moves a button under the pointer.
  const statusBoxes = reserveOnsite ? [...onsiteRects, {
    left: cardRect.left, right: Math.min(cardRect.right, cardRect.left + 300 * zoom),
    top: cardRect.top - CARD_CHROME_BAR_HEIGHT_PX - 6 - Math.ceil(30 * zoom),
    bottom: cardRect.top - CARD_CHROME_BAR_HEIGHT_PX - 6, width: cardRect.width, height: 30 * zoom,
  }] : onsiteRects;
  const avoid = [...fixedRects, ...statusBoxes];
  const obstacles = dockRect ? [dockRect, ...avoid] : avoid;
  const blocked = (x, y) => obstacles.some(box => overlapsBox(box, x, y));
  const hasNeighbors = Array.isArray(neighborBoxes) && neighborBoxes.length > 0;
  const overlapsNeighbor = (x, y) => {
    if (!hasNeighbors) return false;
    for (let i = 0; i < neighborBoxes.length; i += 1) {
      if (overlapsBox(neighborBoxes[i], x, y, 2)) return true;
    }
    return false;
  };
  // Content is a preference, not a reason to lose the only usable controls.
  let fallback = null;
  const preferFree = (left, top, placement) => {
    if (![...contentBoxes, ...nameBoxes].some(box => overlapsBox(box, left, top, 0))) return true;
    fallback ||= { left, top, placement };
    return false;
  };
  let blockedByNeighbor = false;

  const anchorTop = hasChromeBar ? (cardRect.top - chromeBarHeight) : cardRect.top;
  const activeChromeBarBox = (hasChromeBar && chromeBarHeight > 0)
    ? {
      left: cardRect.left,
      top: cardRect.top - chromeBarHeight,
      right: cardRect.right,
      bottom: cardRect.top,
      width: cardRect.width,
      height: chromeBarHeight,
    }
    : null;
  const aboveY = Math.round(anchorTop - gap - h);
  // A board's name shares the row above its cards: slide past it while the bar still fits over the card.
  const name = nameBoxes.find(box => overlapsBox(box, centeredLeft, aboveY, 0));
  const pastName = name ? clampX(Math.ceil(name.right + 8)) : centeredLeft;
  const aboveLeft = pastName + w <= cardRect.right ? pastName : centeredLeft;
  if (aboveY >= topSafeY && aboveY + h <= safeBottom
    && !blocked(aboveLeft, aboveY)
    && !overlapsBox(topNoticeRect, aboveLeft, aboveY, 4)) {
    if (!overlapsNeighbor(aboveLeft, aboveY) && preferFree(aboveLeft, aboveY, 'above')) {
      return { left: aboveLeft, top: aboveY, placement: 'above' };
    }
    blockedByNeighbor = true;
  }

  const belowY = Math.round(cardRect.bottom + gap);
  if (belowY >= topSafeY && belowY + h <= safeBottom) {
    if (!blocked(centeredLeft, belowY)) {
      if (!overlapsNeighbor(centeredLeft, belowY) && preferFree(centeredLeft, belowY, 'below')) {
        return { left: centeredLeft, top: belowY, placement: 'below' };
      }
      blockedByNeighbor = true;
    }
    if (dockRect) {
      const leftOfDock = clampX(dockRect.left - w - 8);
      if (!blocked(leftOfDock, belowY) && leftOfDock + w > visLeft) {
        if (!overlapsNeighbor(leftOfDock, belowY) && preferFree(leftOfDock, belowY, 'below')) {
          return { left: leftOfDock, top: belowY, placement: 'below' };
        }
        blockedByNeighbor = true;
      }
      const rightOfDock = clampX(dockRect.right + 8);
      if (!blocked(rightOfDock, belowY) && rightOfDock < visRight) {
        if (!overlapsNeighbor(rightOfDock, belowY) && preferFree(rightOfDock, belowY, 'below')) {
          return { left: rightOfDock, top: belowY, placement: 'below' };
        }
        blockedByNeighbor = true;
      }
    }
  }

  // A narrow window fills the row under the card with the dock and the zoom controls: sit just above them instead.
  if (fixedRects.length && belowY >= topSafeY) {
    const row = obstacles.filter(box => overlapsBox(box, centeredLeft, belowY));
    const top = Math.min(...row.map(box => Math.floor(box.top - 4 - h)));
    if (row.length && top >= Math.max(topSafeY, cardRect.bottom - 2 * h) && !blocked(centeredLeft, top) && !overlapsNeighbor(centeredLeft, top)) {
      return { left: centeredLeft, top, placement: 'below' };
    }
  }

  let pinnedY = Math.round(Math.max(topSafeY, Math.min(safeBottom - h, topSafeY)));
  if (overlapsBox(topNoticeRect, centeredLeft, pinnedY, 4)) {
    const belowNoticeY = Math.round(Math.min(safeBottom - h, Math.ceil(topNoticeRect.bottom + 6)));
    if (belowNoticeY >= pinnedY && !blocked(centeredLeft, belowNoticeY)) {
      pinnedY = belowNoticeY;
    }
  }
  if (allowHideOnNeighborCollision && blockedByNeighbor
    && (overlapsNeighbor(centeredLeft, pinnedY) || overlapsBox(cardRect, centeredLeft, pinnedY, 0) || overlapsBox(activeChromeBarBox, centeredLeft, pinnedY, 0))) {
    return fallback;
  }
  if (overlapsBox(activeChromeBarBox, centeredLeft, pinnedY, 0)) {
    const belowOwnBarY = Math.round(Math.min(safeBottom - h, Math.ceil(activeChromeBarBox.bottom + gap)));
    if (belowOwnBarY >= pinnedY && !blocked(centeredLeft, belowOwnBarY) && !overlapsBox(activeChromeBarBox, centeredLeft, belowOwnBarY, 0)) {
      pinnedY = belowOwnBarY;
    } else {
      return fallback;
    }
  }
  for (let i = 0; i < avoid.length; i += 1) {
    const hit = avoid.find(box => overlapsBox(box, centeredLeft, pinnedY));
    if (!hit) break;
    pinnedY = Math.ceil(hit.bottom + 4);
    if (pinnedY + h > safeBottom || overlapsBox(dockRect, centeredLeft, pinnedY)
      || overlapsBox(topNoticeRect, centeredLeft, pinnedY) || overlapsBox(activeChromeBarBox, centeredLeft, pinnedY, 0)
      || overlapsNeighbor(centeredLeft, pinnedY)) return fallback;
  }
  if (fallback && (overlapsNeighbor(centeredLeft, pinnedY) || overlapsBox(cardRect, centeredLeft, pinnedY, 0)
    || !preferFree(centeredLeft, pinnedY, 'pinned-top'))) return fallback;
  return { left: centeredLeft, top: pinnedY, placement: 'pinned-top' };
}

// 임시 이름 (Lane CHROMESMALL, P1FE-r3): 빠른 작업 막대 가림 계산 폭 결정.
// 실측이 끝난 프레임(widthMeasured=true)은 실측 폭을 그대로 반환하고, 최초 미실측 1프레임만 보수적 여유 폭을 더해
// 기본 추정 폭(212px/132px)보다 긴 문구·글꼴에서도 첫 프레임 클릭 탈취·우측 단추 잘림을 방지한다.
export function resolveQuickbarOcclusionWidth(measuredBarW, {
  widthMeasured = true,
  unmeasuredPad = CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX,
} = {}) {
  const baseW = Math.max(40, parseNum(measuredBarW, CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX));
  if (widthMeasured) return baseW;
  return baseW + Math.max(0, parseNum(unmeasuredPad, CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX));
}

// 순수 산술로 앞 카드의 실제 렌더 크롬 바 사각형을 계산한다(추가 레이아웃 읽기 0).
// - 일반 좁은 카드(< 120px, barH=32, barMinW=32, 2차 바 미표시): width:auto; min-width:32px; margin-bottom:2px 손잡이 알약.
// - 저배율 6px 띠(N3OPT-D rail: barH=6, barMinW=28): 가운데 정렬, 폭 max(28, min(48, cardW * 0.56)).
// - 그 외(일반 >= 120px, 저배율 콤팩트 min-width:104px, 2차 바 표시): left=r.left, width=max(cardW, barMinW).
function resolveFrontChromeBarRect(r, barH, barMinW, clampedBounds) {
  let barLeft = r.left;
  let barW = Math.max(r.width, barMinW);
  let barTop = clampedBounds ? clampedBounds.top : (r.top - barH);
  let barBottom = clampedBounds ? clampedBounds.bottom : r.top;
  if (barH === CARD_CHROME_BAR_HEIGHT_PX
    && barMinW === CARD_CHROME_BAR_HEIGHT_PX
    && r.width < CARD_CHROME_QUICKBAR_NARROW_WIDTH_PX) {
    barW = CARD_CHROME_BAR_HEIGHT_PX;
    if (!clampedBounds) {
      barTop = r.top - barH - 2;
      barBottom = r.top - 2;
    }
  } else if (barH === 6 && barMinW === 28) {
    barW = Math.max(28, Math.min(48, r.width * 0.56));
    barLeft = r.left + (r.width - barW) / 2;
  }
  return {
    left: barLeft,
    top: barTop,
    width: barW,
    height: barBottom - barTop,
    right: barLeft + barW,
    bottom: barBottom,
  };
}

// 임시 이름 (Lane P1FE): 주입된 P1F-d computeChromeOcclusion 을 재사용해 오버레이 요소(선택 링·빠른 작업 막대·스크롤 레일 자리)의 가림 구멍과 clip-path 를 계산한다.
// computeOcclusion 이 없으면(단독 실행 등) 잘라 내기를 생략하고 빈 결과를 반환한다.
// origin 을 생략하면 elementRect 왼쪽 위(요소 자체 좌표), #egd-card-chrome-rail-slot 처럼 뷰포트 전체 자리면 { left: 0, top: 0 } 을 넘긴다.
export function computeOverlayElementOcclusion(target, elementRect, occluders, {
  outset = 0,
  origin = null,
  computeOcclusion = null,
} = {}) {
  if (typeof computeOcclusion !== 'function' || !isFiniteRectBox(elementRect, 0)) {
    return { region: null, holes: [], clipPath: '', occluded: false };
  }
  const pad = Math.max(0, parseNum(outset, 0));
  const originLeft = origin ? parseNum(origin.left, elementRect.left) : elementRect.left;
  const originTop = origin ? parseNum(origin.top, elementRect.top) : elementRect.top;
  const relLeft = elementRect.left - originLeft;
  const relTop = elementRect.top - originTop;
  const region = {
    left: relLeft - pad,
    top: relTop - pad,
    right: relLeft + elementRect.width + pad,
    bottom: relTop + elementRect.height + pad,
  };
  return computeOcclusion(
    {
      card: target?.card,
      screenRect: elementRect,
      z: target?.z,
      order: target?.order,
    },
    occluders,
    {
      outset: pad,
      region,
      origin: { left: originLeft, top: originTop },
    },
  );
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
  occlusionHelpers = null, // 임시 이름 (Lane P1FE): { computeChromeOcclusion, collectChromeOccluders, outset, attr } 정적 import 없이 주입
  initialEnabled = true,
  initialHideQuickbarAtZoomOne = false, // 임시 이름 (Lane QBAR, Option B): default off
  initialHideQuickbarWhenChromeBar = false, // 임시 이름 (Lane QBARN2, Option N-2): default off
  initialTranslatePosition = false, // 임시 이름 (Lane PERFXLATE): default off
  initialOcclusionCache = false, // 임시 이름 (Lane PERFOCC): default off
  // 임시 이름 (Lane LOOKOFFCHROME): 룩 켜짐 판정. 룩 꺼짐 + 크롬 유지 플래그 켬일 때 선택 링은 유지하고 빠른 작업 막대는 숨긴다. null 이면 룩 게이트 없음(단독 시험용).
  isLookOn = null,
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

  const quickbarLookAllowed = () => {
    if (typeof isLookOn !== 'function') return true;
    try { return isLookOn() === true; } catch { return false; }
  };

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
    quickbar.addEventListener('pointerdown', (ev) => { if (!enabled || !quickbarLookAllowed()) return; ev.stopPropagation?.(); });
    quickbar.addEventListener('mousedown', (ev) => { if (!enabled || !quickbarLookAllowed()) return; ev.stopPropagation?.(); });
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
      btn.addEventListener('mousedown', (ev) => { if (!enabled || !quickbarLookAllowed()) return; ev.stopPropagation?.(); });
      btn.addEventListener('pointerdown', (ev) => { if (!enabled || !quickbarLookAllowed()) return; ev.stopPropagation?.(); });
      btn.addEventListener('click', (ev) => {
        if (!enabled || !quickbarLookAllowed() || !quickbarCardId) return;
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
  let hideQuickbarWhenChromeBar = initialHideQuickbarWhenChromeBar === true; // 임시 이름 (Lane QBARN2)
  let translatePositionEnabled = initialTranslatePosition === true; // 임시 이름 (Lane PERFXLATE): default off
  let occlusionCacheEnabled = initialOcclusionCache === true; // 임시 이름 (Lane PERFOCC): default off
  let prevOverlayOccCache = null; // 임시 이름 (Lane PERFOCC): 순수 팬 중 overlayOccluders 및 가림 결과 재사용 캐시
  const overlayOccStats = { // 임시 이름 (Lane PERFOCC): 시험·측정용 읽기 전용 카운터
    overlayOccludersBuildCount: 0,
    overlayOccludersItemTotal: 0,
    overlayComputeCalls: 0,
    overlayReuseHits: 0,
    overlayComputeMs: 0,
  };
  const resetOcclusionCacheStats = () => {
    overlayOccStats.overlayOccludersBuildCount = 0;
    overlayOccStats.overlayOccludersItemTotal = 0;
    overlayOccStats.overlayComputeCalls = 0;
    overlayOccStats.overlayReuseHits = 0;
    overlayOccStats.overlayComputeMs = 0;
  };
  const clearOverlayOccCache = () => { prevOverlayOccCache = null; }; // 임시 이름 (Lane PERFOCC)
  let lastRailGeometrySnapshot = null; // 임시 이름 (Lane PERFXLATE): Phase 1 계산 레일 기하 재사용 캐시
  let destroyed = false;
  let rafId = 0;
  let frameCoordinator = null; // 임시 이름: Lane PERF single-rAF coordinator (EGDeskCardChromeLayer)
  const rings = new Map(); // cardId -> { el, cache }
  const cardObservers = new Map(); // cardId -> { card, observer }
  const quickbarCache = {};
  const railSlotCache = {}; // 임시 이름 (Lane P1FE): 스크롤 레일 자리 가림 clip-path·z-index 캐시
  let dockRectCache = null; // 임시 이름 (Lane SAMEFRAME): cached dock rect for zero-read camera frames
  let topNoticeRectCache = null; // 임시 이름(승인 대기): W5-05 cached top-notice rect for zero-read camera frames
  let fixedRectsCache = null; // the zoom and design controls: they hold still while the camera moves
  let quickbarSizeCache = null; // 임시 이름 (Lane SAMEFRAME): cached quickbar dimensions for zero-read camera frames
  // 임시 이름 (Lane OVERLAYOCC): 단추 구성(2단추/3단추)별 마지막 실측 크기 캐시 및 레이아웃별 최초 실측 후속 rAF 1회 제한
  const lastQuickbarSizeByLayout = { '2': null, '3': null };
  const quickbarMeasureAttempted = new Set();
  const clearQuickbarSizeCaches = () => {
    quickbarSizeCache = null;
    lastQuickbarSizeByLayout['2'] = null;
    lastQuickbarSizeByLayout['3'] = null;
    quickbarMeasureAttempted.clear();
  };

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

  const clearRailSlotOcclusion = (attrName = occlusionHelpers?.attr || CARD_CHROME_OCCLUDED_ATTR) => {
    if (railSlotCache.clipPath) {
      railSlotCache.clipPath = '';
      railSlot.style.clipPath = '';
    }
    if (railSlotCache.occluded !== undefined && railSlotCache.occluded !== '0') {
      railSlotCache.occluded = '0';
      railSlot.setAttribute(attrName, '0');
    }
    if (railSlotCache.zIndex) {
      railSlotCache.zIndex = '';
      railSlot.style.zIndex = '';
    }
  };

  const hideQuickbar = (attrName = occlusionHelpers?.attr || CARD_CHROME_OCCLUDED_ATTR) => {
    quickbarCardId = null;
    delete quickbarCache.cardId;
    quickbarSizeCache = null;
    if (!quickbar.hidden) quickbar.hidden = true;
    if (quickbar.getAttribute?.('aria-hidden') !== 'true') quickbar.setAttribute('aria-hidden', 'true');
    if (quickbar.hasAttribute?.('data-card-id')) quickbar.removeAttribute('data-card-id');
    delete quickbar.dataset.cardId;
    if (quickbarCache.clipPath) {
      quickbarCache.clipPath = '';
      quickbar.style.clipPath = '';
    }
    if (quickbarCache.occluded !== undefined && quickbarCache.occluded !== '0') {
      quickbarCache.occluded = '0';
      quickbar.setAttribute(attrName, '0');
    }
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
        observer = new MutationObserverCtor(() => {
          clearOverlayOccCache();
          if (occlusionCacheEnabled && frameCoordinator?.isEnabled?.() && typeof frameCoordinator.scheduleDirtyCardSync === 'function') {
            cancelLocalRaf();
            frameCoordinator.scheduleDirtyCardSync();
          } else {
            scheduleSync();
          }
        });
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

  const readElementViewportRect = (node, vpRect) => {
    if (!node || node.hidden || node.classList?.contains?.('egd-hud-hidden')) return null;
    if (typeof node.getBoundingClientRect !== 'function') return null;
    try {
      const r = node.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) {
        const left = r.left - vpRect.left;
        const top = r.top - vpRect.top;
        return {
          left,
          top,
          right: left + r.width,
          bottom: top + r.height,
          width: r.width,
          height: r.height,
        };
      }
    } catch {}
    return null;
  };

  // A tag or a board name rides on the canvas: measured while the camera rests, then carried along without touching layout.
  const ridingRects = new WeakMap();
  const readRidingRects = (nodes, vpRect, { pan, zoom }, moving) => {
    const rects = [];
    for (const node of nodes || []) {
      const at = moving ? ridingRects.get(node) : null;
      const rect = at
        ? { left: at.x * zoom + pan.x, top: at.y * zoom + pan.y, right: at.r * zoom + pan.x, bottom: at.b * zoom + pan.y }
        : readElementViewportRect(node, vpRect);
      if (!rect) { ridingRects.delete(node); continue; }
      if (!at) ridingRects.set(node, { x: (rect.left - pan.x) / zoom, y: (rect.top - pan.y) / zoom, r: (rect.right - pan.x) / zoom, b: (rect.bottom - pan.y) / zoom });
      rects.push({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top });
    }
    return rects;
  };
  const readDockRect = (vpRect) => readElementViewportRect(doc.getElementById?.('egd-dock'), vpRect);

  // Phase 1 (READ-ONLY): reads viewport, card rects (reusing shared Layer 2 measurements & occluders when available),
  // dock rect, quickbar size, and precomputes scroll-rail geometry, quickbar placement, and P1FE occlusion holes before ANY DOM write occurs.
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
    const sharedChromeBarCards = shared?.chromeBarCards || null;
    const sharedChromeBarHeights = shared?.chromeBarHeights || null; // 임시 이름 (Lane N3OPT-D + P1FE): 카드별 실효 바 높이(꺼짐 시 null -> 32px)
    const sharedChromeBarMinWidths = shared?.chromeBarMinWidths || null; // 임시 이름 (Lane GRIP50, R4-L8): 카드별 실효 바 최소 폭(꺼짐 시 null -> barH)
    const sharedChromeBarClampedBounds = shared?.chromeBarClampedBounds || null; // 임시 이름 (Lane TOPCLAMP): 상단 고정된 바의 화면 y 범위(꺼짐 시 null)
    // Round 20261215 Main merge: P7FIX eligibility (eligibleCardIds, marker/outline excluded) wins, then P1FE shared set, then the standalone check.
    const hasBarForCard = (card) => (shared?.eligibleCardIds
      ? shared.eligibleCardIds.has(card.id)
      : (sharedChromeBarCards ? sharedChromeBarCards.has(card) : checkCardHasVisibleChromeBar(card)));
    // With the one bar at the top edge of the screen no card carries a bar of its own, so the ground above a front card hides nothing behind it.
    const barsOnCards = doc.documentElement?.getAttribute?.('data-egd-edge-context-bar') !== '1';
    const barHeightForCard = (card) => {
      if (card?.id && typeof sharedChromeBarHeights?.get === 'function') {
        const h = sharedChromeBarHeights.get(card.id);
        if (Number.isFinite(h) && h >= 0) return h;
      }
      return barsOnCards ? CARD_CHROME_BAR_HEIGHT_PX : 0;
    };
    const barMinWidthForCard = (card, barH) => {
      if (card?.id && typeof sharedChromeBarMinWidths?.get === 'function') {
        const w = sharedChromeBarMinWidths.get(card.id);
        if (Number.isFinite(w) && w >= 0) return w;
      }
      return barH;
    };

    const ringItems = [];
    let activeQuickbarTarget = null;
    for (const card of directCards) {
      const ringState = computeSelectionRingState(card, { activeEntityId, fullscreenCardId, sideBySide: Boolean(state?.cardFullscreen?.split?.cardId), layerId });
      if (!ringState) continue;
      const screenRect = (sharedRects && sharedRects.get(card.id)) || computeOverlayCardScreenRect(card, vpRect, camera);
      if (!screenRect || !isVisibleInViewport(screenRect, vpW, vpH)) continue;
      const zVal = parseInt(card.style?.zIndex, 10);
      const zIndex = Number.isFinite(zVal) ? zVal : 1;
      const hasChromeBar = hasBarForCard(card);
      ringItems.push({ card, ringState, screenRect, zIndex, hasChromeBar, occlusion: null });
      if (ringState === 'active' && card.id !== fullscreenCardId) {
        activeQuickbarTarget = { card, screenRect, zIndex, hasChromeBar };
      }
    }

    const blocked = isQuickbarBlockedGlobally();
    const quickbarHiddenByZoom = shouldHideQuickbarAtZoom(camera.zoom, { enabled: hideQuickbarAtZoomOne });
    // 임시 이름 (Lane QBARN2): 크롬 바가 full·compact 로 보이는 활성 카드에서는 빠른 작업 막대를 숨긴다(추가 레이아웃 읽기 0).
    const quickbarHiddenByChromeBar = Boolean(
      activeQuickbarTarget && shouldHideQuickbarForChromeBar({
        enabled: hideQuickbarWhenChromeBar,
        hasChromeBar: activeQuickbarTarget.hasChromeBar,
        screenRect: activeQuickbarTarget.screenRect,
        barHeight: barHeightForCard(activeQuickbarTarget.card),
      }),
    );
    const activeIsFullscreen = Boolean(
      activeQuickbarTarget && typeof isCardFullscreen === 'function' && isCardFullscreen(activeQuickbarTarget.card),
    );
    const activeVisibleForQuickbar = Boolean(
      activeQuickbarTarget && isCardVisibleEnoughForQuickbar(activeQuickbarTarget.screenRect, vpW, vpH),
    );
    // 임시 이름(승인 대기): Wave 6 — 활성 카드와 겹치지 않는 이웃 카드·크롬 바 충돌 사각형을 모은다.
    // 극저배율(<= 0.35x)에서는 이웃 카드+크롬 바 전체와 겹치지 않게 피하거나 숨기고,
    // 일반/확대 배율(> 0.35x)에서는 활성 카드 아래/동층(z <= activeZ) 이웃 카드의 크롬 바를 가리지 않도록 피하거나 숨긴다(앞 카드 P1FE 가림 유지).
    const neighborBoxes = [];
    const contentBoxes = [];
    if (activeQuickbarTarget && activeVisibleForQuickbar && directCards.length > 1) {
      const tr = activeQuickbarTarget.screenRect;
      const activeZ = activeQuickbarTarget.zIndex;
      const extremeLowZoom = camera.zoom <= 0.35;
      for (const other of directCards) {
        if (!other || other === activeQuickbarTarget.card || other.hidden) continue;
        if (other.classList?.contains?.('egd-side-dock-card') || other.dataset?.sideDockPinned === 'true') continue;
        const r = (sharedRects && sharedRects.get(other.id)) || computeOverlayCardScreenRect(other, vpRect, camera);
        if (!r || !(r.width > 0 && r.height > 0) || !isVisibleInViewport(r, vpW, vpH)) continue;
        const overlapsTarget = r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top;
        if (overlapsTarget) continue;
        if (!extremeLowZoom && barHeightForCard(activeQuickbarTarget.card) === CARD_CHROME_BAR_HEIGHT_PX && (parseInt(other.style?.zIndex, 10) || 1) <= activeZ) contentBoxes.push(r);
        if (extremeLowZoom) {
          let left = r.left;
          let top = r.top;
          let right = r.right;
          let bottom = r.bottom;
          if (hasBarForCard(other)) {
            const barH = barHeightForCard(other);
            const clamped = typeof sharedChromeBarClampedBounds?.get === 'function'
              ? sharedChromeBarClampedBounds.get(other.id) || null
              : null;
            const barRect = resolveFrontChromeBarRect(r, barH, barMinWidthForCard(other, barH), clamped);
            left = Math.min(left, barRect.left);
            top = Math.min(top, barRect.top);
            right = Math.max(right, barRect.right);
            bottom = Math.max(bottom, barRect.bottom);
          }
          neighborBoxes.push({ left, top, right, bottom, width: right - left, height: bottom - top });
        } else if (hasBarForCard(other)) {
          const otherZVal = parseInt(other.style?.zIndex, 10);
          const otherZ = Number.isFinite(otherZVal) ? otherZVal : 1;
          if (otherZ > activeZ) continue;
          const barH = barHeightForCard(other);
          const clamped = typeof sharedChromeBarClampedBounds?.get === 'function'
            ? sharedChromeBarClampedBounds.get(other.id) || null
            : null;
          const barRect = resolveFrontChromeBarRect(r, barH, barMinWidthForCard(other, barH), clamped);
          if (barRect.width > 0 && barRect.height > 0) {
            neighborBoxes.push(barRect);
          }
        }
      }
    }
    // The top-center bar holds the selected card's actions; nothing floats over the card then.
    const quickbarHiddenByEdgeBar = !barsOnCards;
    const showQuickbar = Boolean(
      activeQuickbarTarget && activeVisibleForQuickbar && quickbarLookAllowed() && !blocked && !quickbarHiddenByZoom && !quickbarHiddenByChromeBar && !quickbarHiddenByEdgeBar && !activeIsFullscreen,
    );
    const fastCamera = Boolean(shared?.fastCamera); // 임시 이름 (Lane SAMEFRAME)
    const vpKey = `${vpRect.left}|${vpRect.top}|${vpW}|${vpH}`;
    let dockRect = null;
    let topNoticeRect = null;
    if (showQuickbar) {
      const dockNode = doc.getElementById?.('egd-dock') || null;
      const dockSig = computeDockGeometrySignature(dockNode, doc); // 임시 이름 (Lane R6CACHE)
      if (fastCamera && dockRectCache
        && dockRectCache.node === dockNode
        && dockRectCache.sig === dockSig
        && dockRectCache.vpKey === vpKey) {
        dockRect = dockRectCache.rect;
      } else {
        dockRect = readDockRect(vpRect);
        dockRectCache = { node: dockNode, sig: dockSig, vpKey, rect: dockRect };
      }
      const noticeNode = doc.getElementById?.('egd-first-entry-notice') || null;
      if (noticeNode && !noticeNode.hidden && !noticeNode.classList?.contains?.('egd-hud-hidden')) {
        const noticeSig = computeDockGeometrySignature(noticeNode, doc);
        if (fastCamera && topNoticeRectCache
          && topNoticeRectCache.node === noticeNode
          && topNoticeRectCache.sig === noticeSig
          && topNoticeRectCache.vpKey === vpKey) {
          topNoticeRect = topNoticeRectCache.rect;
        } else {
          topNoticeRect = readElementViewportRect(noticeNode, vpRect);
          topNoticeRectCache = { node: noticeNode, sig: noticeSig, vpKey, rect: topNoticeRect };
        }
      } else {
        topNoticeRectCache = null;
      }
    }
    const quickbarCanSideDock = Boolean(
      showQuickbar && activeQuickbarTarget && !activeQuickbarTarget.card.dataset?.jointManaged && typeof pinToSideDock === 'function',
    );
    const quickbarLayoutKey = quickbarCanSideDock ? '3' : '2';
    const sideDockBtn = quickbarButtons.get('side-dock') || null;
    const sideDockMatchesDom = !sideDockBtn || sideDockBtn.hidden === !quickbarCanSideDock;
    const fallbackBarW = quickbarCanSideDock ? CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX : CARD_CHROME_QUICKBAR_COMPACT_FALLBACK_WIDTH_PX;
    const cachedLayoutSize = lastQuickbarSizeByLayout[quickbarLayoutKey] || null;
    let measuredBarW = cachedLayoutSize?.w || fallbackBarW;
    let measuredBarH = cachedLayoutSize?.h || CARD_CHROME_QUICKBAR_HEIGHT_PX;
    let quickbarWidthMeasured = Boolean(cachedLayoutSize?.measured);
    let needsQuickbarMeasure = false;
    if (showQuickbar && !quickbar.hidden && sideDockMatchesDom && typeof quickbar.getBoundingClientRect === 'function') {
      if (fastCamera && quickbarSizeCache && quickbarSizeCache.wasVisible && quickbarSizeCache.layoutKey === quickbarLayoutKey) {
        measuredBarW = quickbarSizeCache.w;
        measuredBarH = quickbarSizeCache.h;
        quickbarWidthMeasured = Boolean(quickbarSizeCache.measured);
      } else {
        try {
          const qb = quickbar.getBoundingClientRect();
          const hasMeasuredW = Boolean(qb && qb.width >= 60);
          if (hasMeasuredW) measuredBarW = qb.width;
          if (qb && qb.height >= 24) measuredBarH = qb.height;
          quickbarWidthMeasured = hasMeasuredW;
          quickbarSizeCache = { w: measuredBarW, h: measuredBarH, measured: hasMeasuredW, wasVisible: true, layoutKey: quickbarLayoutKey };
          lastQuickbarSizeByLayout[quickbarLayoutKey] = { w: measuredBarW, h: measuredBarH, measured: hasMeasuredW };
          quickbarMeasureAttempted.delete(quickbarLayoutKey);
        } catch {}
      }
    } else if (showQuickbar) {
      if (cachedLayoutSize) {
        quickbarSizeCache = { w: cachedLayoutSize.w, h: cachedLayoutSize.h, measured: Boolean(cachedLayoutSize.measured), wasVisible: true, layoutKey: quickbarLayoutKey };
      } else {
        quickbarSizeCache = null;
        if (!fastCamera && !quickbarMeasureAttempted.has(quickbarLayoutKey) && typeof quickbar.getBoundingClientRect === 'function') {
          needsQuickbarMeasure = true;
        }
      }
    } else {
      quickbarSizeCache = null;
    }

    const clampedActiveBar = showQuickbar && activeQuickbarTarget && typeof sharedChromeBarClampedBounds?.get === 'function'
      ? sharedChromeBarClampedBounds.get(activeQuickbarTarget.card.id) || null
      : null;
    const quickbarTopSafeY = clampedActiveBar
      ? Math.max(CARD_CHROME_TOPBAR_SAFE_Y_PX, Math.ceil(clampedActiveBar.bottom) + CARD_CHROME_QUICKBAR_GAP_PX)
      : CARD_CHROME_TOPBAR_SAFE_Y_PX;
    const onsiteEnabled = showQuickbar && doc.documentElement?.classList?.contains?.('egd-agent-onsite-presence');
    if (showQuickbar && !(fastCamera && fixedRectsCache?.vpKey === vpKey)) {
      fixedRectsCache = { vpKey, rects: ['egd-zoom-indicator', 'egd-canvas-design-bar'].map(id => readElementViewportRect(doc.getElementById?.(id), vpRect)).filter(Boolean) };
    }
    const onsiteRects = onsiteEnabled
      ? readRidingRects(layer.querySelectorAll?.(':scope > .egd-canvas-card > .egd-agent-onsite'), vpRect, camera, fastCamera) : [];
    const nameBoxes = showQuickbar && camera.zoom > 0.35
      ? readRidingRects(layer.querySelectorAll?.(':scope > .egd-board-region .egd-board-region-name'), vpRect, camera, fastCamera) : [];
    const quickbarPlacement = showQuickbar
      ? computeQuickbarPlacement(activeQuickbarTarget.screenRect, {
        viewportWidth: vpW,
        viewportHeight: vpH,
        hasChromeBar: activeQuickbarTarget.hasChromeBar,
        chromeBarHeight: barHeightForCard(activeQuickbarTarget.card),
        barWidth: measuredBarW,
        barHeight: measuredBarH,
        topSafeY: quickbarTopSafeY,
        dockRect,
        topNoticeRect,
        onsiteRects,
        fixedRects: fixedRectsCache?.rects,
        reserveOnsite: onsiteEnabled && activeQuickbarTarget.hasChromeBar
          && activeQuickbarTarget.card.classList?.contains?.('egd-chat-card'),
        zoom: camera.zoom,
        contentBoxes,
        nameBoxes,
        neighborBoxes,
        allowHideOnNeighborCollision: Boolean(
          camera.zoom <= 0.35 || (activeQuickbarTarget.hasChromeBar && barHeightForCard(activeQuickbarTarget.card) >= 20),
        ),
      })
      : null;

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
    if (translatePositionEnabled && railGeometry && railCard) {
      lastRailGeometrySnapshot = {
        card: railCard,
        cardId: railCard.id,
        geom: railGeometry,
        cameraKey: `${camera.pan.x}|${camera.pan.y}|${camera.zoom}`,
        layerTransform: String(layer.style?.transform || ''),
        winW: win?.innerWidth || 0,
        winH: win?.innerHeight || 0,
        cardSig: readRailCardGeometrySignature(railCard),
      };
    } else if (!railGeometry) {
      lastRailGeometrySnapshot = null;
    }

    // 임시 이름 (Lane P1FE + PERF): Phase 1 READ 에서만 가림 구멍을 계산한다(공유 occluders/stackByCard 재사용, 미주입 시 생략).
    const occCompute = shared?.computeChromeOcclusion || occlusionHelpers?.computeChromeOcclusion || null;
    const occCollect = shared?.collectChromeOccluders || occlusionHelpers?.collectChromeOccluders || null;
    const occOutset = Number.isFinite(shared?.occlusionOutset)
      ? shared.occlusionOutset
      : (Number.isFinite(occlusionHelpers?.outset) ? occlusionHelpers.outset : CARD_CHROME_OCCLUSION_OUTSET_PX);
    const occAttr = shared?.occludedAttr || occlusionHelpers?.attr || CARD_CHROME_OCCLUDED_ATTR;
    const occlusionEnabled = typeof occCompute === 'function';
    let railOcclusion = null;
    let quickbarOcclusion = null;

    if (occlusionEnabled) {
      let baseOccluders = null;
      let stackByCard = null;
      // Round 20261215 Main: duck-typed (no class check) — the map may come from another global (egdesk-cross-realm-checks)
      if (Array.isArray(shared?.occluders) && typeof shared?.stackByCard?.get === 'function') {
        baseOccluders = shared.occluders;
        stackByCard = shared.stackByCard;
      } else if (typeof occCollect === 'function') {
        const collected = occCollect(directCards, vpRect, camera, win);
        baseOccluders = collected?.occluders || [];
        stackByCard = collected?.stackByCard || new Map();
      }
      if (baseOccluders && stackByCard) {
        // 앞 카드 본문뿐 아니라 앞 카드의 화면 고정 크롬 바(위 32px)도 뒤 카드 오버레이를 가린다(순수 산술, 추가 레이아웃 읽기 0).
        const clipPathBuilder = typeof shared?.buildChromeOcclusionClipPath === 'function'
          ? shared.buildChromeOcclusionClipPath
          : buildFallbackOverlayClipPath;
        const fullscreenState = state?.cardFullscreen || null;
        const currentFullscreenKey = occlusionCacheEnabled
          ? `${fullscreenCardId || ''}|${fullscreenState?.mode || ''}|${fullscreenState?.split ? '1' : '0'}|${fullscreenState?.secondaryCardId || ''}`
          : '';
        const currentBoardKey = occlusionCacheEnabled
          ? `${state?.boards?.activeProjectionId || ''}|${state?.boardSelectionRevision || 0}|${state?.activeBoardId || state?.boardId || ''}`
          : '';
        const currentLookOn = occlusionCacheEnabled ? quickbarLookAllowed() : true;
        // 임시 이름 (Lane R10L3 (가)): 장치 픽셀 비율도 캐시 키에 넣는다(꺼짐 경로는 읽지 않음).
        const currentDpr = occlusionCacheEnabled ? (win?.devicePixelRatio || 1) : 1;
        const hasCoordinatedEpoch = Boolean(shared && typeof shared.occCacheEpoch === 'number');

        let canReuseOverlayOcc = false;
        let totalDx = 0;
        let totalDy = 0;
        if (occlusionCacheEnabled && prevOverlayOccCache
          && prevOverlayOccCache.zoom === camera.zoom
          && prevOverlayOccCache.vpLeft === vpRect.left
          && prevOverlayOccCache.vpTop === vpRect.top
          && prevOverlayOccCache.vpW === vpW
          && prevOverlayOccCache.vpH === vpH
          && prevOverlayOccCache.fullscreenKey === currentFullscreenKey
          && prevOverlayOccCache.boardKey === currentBoardKey
          && prevOverlayOccCache.lookOn === currentLookOn
          && prevOverlayOccCache.dpr === currentDpr // 임시 이름 (Lane R10L3 (가))
          && prevOverlayOccCache.occOutset === occOutset
          && prevOverlayOccCache.baseCount === baseOccluders.length) {
          let geomOk = false;
          if (hasCoordinatedEpoch) {
            if (shared.occPurePan === true && prevOverlayOccCache.epoch === shared.occCacheEpoch) {
              totalDx = parseNum(shared.occEpochPanDx, 0);
              totalDy = parseNum(shared.occEpochPanDy, 0);
              geomOk = true;
            }
          } else if (prevOverlayOccCache.epoch === null) {
            geomOk = true;
            let panFound = false;
            const prevCards = prevOverlayOccCache.baseCards;
            const prevZs = prevOverlayOccCache.baseZs;
            const prevOrders = prevOverlayOccCache.baseOrders;
            const prevRects = prevOverlayOccCache.baseRects0;
            for (let i = 0; i < baseOccluders.length; i += 1) {
              const rec = baseOccluders[i];
              const r = rec?.screenRect;
              if (!rec || !r || prevCards[i] !== rec.card || prevZs[i] !== rec.z || prevOrders[i] !== rec.order) {
                geomOk = false;
                break;
              }
              const k = i * 4;
              if (Math.abs(r.width - prevRects[k + 2]) > OVERLAY_OCCLUSION_PURE_PAN_EPS
                || Math.abs(r.height - prevRects[k + 3]) > OVERLAY_OCCLUSION_PURE_PAN_EPS) {
                geomOk = false;
                break;
              }
              const dx = r.left - prevRects[k];
              const dy = r.top - prevRects[k + 1];
              if (!panFound) {
                totalDx = dx;
                totalDy = dy;
                panFound = true;
              } else if (Math.abs(dx - totalDx) > OVERLAY_OCCLUSION_PURE_PAN_EPS
                || Math.abs(dy - totalDy) > OVERLAY_OCCLUSION_PURE_PAN_EPS) {
                geomOk = false;
                break;
              }
            }
          }
          if (geomOk) {
            let barOk = true;
            const pBarHas = prevOverlayOccCache.barHas;
            const pBarH = prevOverlayOccCache.barH;
            const pBarW = prevOverlayOccCache.barW;
            const pBarLeftRel = prevOverlayOccCache.barLeftRel;
            const pBarTopRel = prevOverlayOccCache.barTopRel;
            for (let i = 0; i < baseOccluders.length; i += 1) {
              const rec = baseOccluders[i];
              const c = rec.card;
              const r = rec.screenRect;
              const hasBar = Boolean(
                c && hasBarForCard(c)
                && !c.classList?.contains?.('egd-card-collapsed')
                && !c.classList?.contains?.('egd-side-dock-card')
                && c.dataset?.sideDockPinned !== 'true',
              );
              const barH = hasBar ? barHeightForCard(c) : 0;
              const activeBar = hasBar && barH > 0 ? 1 : 0;
              if (pBarHas[i] !== activeBar) { barOk = false; break; }
              if (activeBar) {
                const clampedBounds = c?.id && typeof sharedChromeBarClampedBounds?.get === 'function'
                  ? sharedChromeBarClampedBounds.get(c.id) || null
                  : null;
                const barRect = resolveFrontChromeBarRect(r, barH, barMinWidthForCard(c, barH), clampedBounds);
                const barLeftRel = barRect.left - r.left;
                const barTopRel = barRect.top - r.top;
                if (pBarH[i] !== barRect.height
                  || Math.abs(pBarW[i] - barRect.width) > OVERLAY_OCCLUSION_PURE_PAN_EPS
                  || Math.abs(pBarLeftRel[i] - barLeftRel) > OVERLAY_OCCLUSION_PURE_PAN_EPS
                  || Math.abs(pBarTopRel[i] - barTopRel) > OVERLAY_OCCLUSION_PURE_PAN_EPS) {
                  barOk = false;
                  break;
                }
              }
            }
            if (barOk) canReuseOverlayOcc = true;
          }
        }

        if (occlusionCacheEnabled && !canReuseOverlayOcc) {
          const baseCount = baseOccluders.length;
          const barHas = new Uint8Array(baseCount);
          const barH = new Float64Array(baseCount);
          const barW = new Float64Array(baseCount);
          const barLeftRel = new Float64Array(baseCount);
          const barTopRel = new Float64Array(baseCount);
          const baseCards = hasCoordinatedEpoch ? null : new Array(baseCount);
          const baseZs = hasCoordinatedEpoch ? null : new Array(baseCount);
          const baseOrders = hasCoordinatedEpoch ? null : new Array(baseCount);
          const baseRects0 = hasCoordinatedEpoch ? null : new Float64Array(baseCount * 4);
          for (let i = 0; i < baseCount; i += 1) {
            const rec = baseOccluders[i];
            const c = rec.card;
            const r = rec.screenRect;
            if (!hasCoordinatedEpoch) {
              baseCards[i] = c;
              baseZs[i] = rec.z;
              baseOrders[i] = rec.order;
              baseRects0[i * 4] = r.left;
              baseRects0[i * 4 + 1] = r.top;
              baseRects0[i * 4 + 2] = r.width;
              baseRects0[i * 4 + 3] = r.height;
            }
            const hasBar = Boolean(
              c && hasBarForCard(c)
              && !c.classList?.contains?.('egd-card-collapsed')
              && !c.classList?.contains?.('egd-side-dock-card')
              && c.dataset?.sideDockPinned !== 'true',
            );
            const bh = hasBar ? barHeightForCard(c) : 0;
            if (hasBar && bh > 0) {
              const clampedBounds = c?.id && typeof sharedChromeBarClampedBounds?.get === 'function'
                ? sharedChromeBarClampedBounds.get(c.id) || null
                : null;
              const barRect = resolveFrontChromeBarRect(r, bh, barMinWidthForCard(c, bh), clampedBounds);
              barHas[i] = 1;
              barH[i] = barRect.height;
              barW[i] = barRect.width;
              barLeftRel[i] = barRect.left - r.left;
              barTopRel[i] = barRect.top - r.top;
            }
          }
          totalDx = hasCoordinatedEpoch ? parseNum(shared.occEpochPanDx, 0) : 0;
          totalDy = hasCoordinatedEpoch ? parseNum(shared.occEpochPanDy, 0) : 0;
          prevOverlayOccCache = {
            epoch: hasCoordinatedEpoch ? shared.occCacheEpoch : null,
            zoom: camera.zoom,
            vpLeft: vpRect.left,
            vpTop: vpRect.top,
            vpW,
            vpH,
            fullscreenKey: currentFullscreenKey,
            boardKey: currentBoardKey,
            lookOn: currentLookOn,
            dpr: currentDpr, // 임시 이름 (Lane R10L3 (가))
            occOutset,
            baseCount,
            barHas,
            barH,
            barW,
            barLeftRel,
            barTopRel,
            baseCards,
            baseZs,
            baseOrders,
            baseRects0,
            ringOccByCard: new Map(),
            railEntry: null,
            qbEntry: null,
          };
        }

        const readNow = typeof win?.performance?.now === 'function'
          ? () => win.performance.now()
          : (typeof globalThis.performance?.now === 'function' ? () => globalThis.performance.now() : null);
        let overlayOccluders = null;
        const ensureOverlayOccluders = () => {
          if (overlayOccluders) return overlayOccluders;
          const t0 = readNow ? readNow() : 0;
          overlayOccluders = [];
          for (const rec of baseOccluders) {
            overlayOccluders.push(rec);
            const c = rec.card;
            if (c && hasBarForCard(c)
              && !c.classList?.contains?.('egd-card-collapsed')
              && !c.classList?.contains?.('egd-side-dock-card')
              && c.dataset?.sideDockPinned !== 'true') {
              const r = rec.screenRect;
              const barH = barHeightForCard(c);
              if (barH > 0) {
                const clampedBounds = c?.id && typeof sharedChromeBarClampedBounds?.get === 'function'
                  ? sharedChromeBarClampedBounds.get(c.id) || null
                  : null;
                const barRect = resolveFrontChromeBarRect(r, barH, barMinWidthForCard(c, barH), clampedBounds);
                overlayOccluders.push({
                  card: c,
                  z: rec.z,
                  order: rec.order,
                  screenRect: barRect,
                });
              }
            }
          }
          overlayOccStats.overlayOccludersBuildCount += 1;
          overlayOccStats.overlayOccludersItemTotal += overlayOccluders.length;
          if (readNow) overlayOccStats.overlayComputeMs += (readNow() - t0);
          return overlayOccluders;
        };

        const runOverlayOcclusion = (stack, rect, opts) => {
          const occList = ensureOverlayOccluders();
          const t0 = readNow ? readNow() : 0;
          overlayOccStats.overlayComputeCalls += 1;
          const res = computeOverlayElementOcclusion(stack, rect, occList, opts);
          if (readNow) overlayOccStats.overlayComputeMs += (readNow() - t0);
          return res;
        };

        if (!occlusionCacheEnabled) {
          ensureOverlayOccluders();
        }

        for (const item of ringItems) {
          const ringStack = stackByCard.get(item.card);
          if (!ringStack) {
            item.occlusion = { clipPath: '', occluded: false };
            continue;
          }
          const r = item.screenRect;
          let reused = false;
          if (occlusionCacheEnabled && canReuseOverlayOcc && prevOverlayOccCache) {
            const cached = prevOverlayOccCache.ringOccByCard.get(item.card);
            if (cached
              && cached.z === ringStack.z
              && cached.order === ringStack.order
              && Math.abs(r.width - cached.w) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
              && Math.abs(r.height - cached.h) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
              && Math.abs((r.left - cached.l0) - totalDx) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
              && Math.abs((r.top - cached.t0) - totalDy) <= OVERLAY_OCCLUSION_PURE_PAN_EPS) {
              item.occlusion = cached.occ;
              overlayOccStats.overlayReuseHits += 1;
              reused = true;
            }
          }
          if (!reused) {
            item.occlusion = runOverlayOcclusion(ringStack, r, {
              outset: 0,
              computeOcclusion: occCompute,
            });
            if (occlusionCacheEnabled && prevOverlayOccCache) {
              prevOverlayOccCache.ringOccByCard.set(item.card, {
                occ: item.occlusion,
                z: ringStack.z,
                order: ringStack.order,
                l0: r.left - totalDx,
                t0: r.top - totalDy,
                w: r.width,
                h: r.height,
              });
            }
          }
        }

        const railCardFullscreen = Boolean(
          railCard && typeof isCardFullscreen === 'function' && isCardFullscreen(railCard),
        );
        const railStack = railCard && !railCardFullscreen ? stackByCard.get(railCard) : null;
        if (railGeometry && railStack) {
          const railW = Math.max(railGeometry.width, CARD_CHROME_RAIL_HOVER_WIDTH_PX);
          const railRect = {
            left: railGeometry.left,
            top: railGeometry.top,
            width: railW,
            height: railGeometry.height,
            right: railGeometry.left + railW,
            bottom: railGeometry.top + railGeometry.height,
          };
          let reused = false;
          if (occlusionCacheEnabled && canReuseOverlayOcc && prevOverlayOccCache?.railEntry) {
            const cached = prevOverlayOccCache.railEntry;
            // computeScrollRailScreenGeometry 는 left/top 을 정수 px(Math.ceil/Math.round)로 맞추므로
            // 소수점 팬 중에는 카드 이동량과 최대 1px 이내 반올림 차이만 난다(뷰포트 클램핑 시 높이·위치가 달라져 무효화됨).
            if (cached.card === railCard
              && cached.z === railStack.z
              && cached.order === railStack.order
              && cached.outset === occOutset
              && Math.abs(railRect.width - cached.w) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
              && Math.abs(railRect.height - cached.h) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
              && Math.abs((railRect.left - cached.l0) - totalDx) <= 1.05
              && Math.abs((railRect.top - cached.t0) - totalDy) <= 1.05) {
              const regShiftX = railRect.left - cached.lAtCompute;
              const regShiftY = railRect.top - cached.tAtCompute;
              railOcclusion = cached.occ.occluded
                ? translateViewportOriginOcclusion(cached.occ, regShiftX, regShiftY, clipPathBuilder)
                : cached.occ;
              overlayOccStats.overlayReuseHits += 1;
              reused = true;
            }
          }
          if (!reused) {
            railOcclusion = runOverlayOcclusion(railStack, railRect, {
              outset: occOutset,
              origin: { left: 0, top: 0 },
              computeOcclusion: occCompute,
            });
            if (occlusionCacheEnabled && prevOverlayOccCache) {
              prevOverlayOccCache.railEntry = {
                card: railCard,
                z: railStack.z,
                order: railStack.order,
                outset: occOutset,
                l0: railRect.left - totalDx,
                t0: railRect.top - totalDy,
                lAtCompute: railRect.left,
                tAtCompute: railRect.top,
                w: railRect.width,
                h: railRect.height,
                occ: railOcclusion,
              };
            }
          }
        }

        if (quickbarPlacement && activeQuickbarTarget) {
          const qbStack = stackByCard.get(activeQuickbarTarget.card);
          const qbOccW = resolveQuickbarOcclusionWidth(measuredBarW, { widthMeasured: quickbarWidthMeasured });
          const qbRect = {
            left: quickbarPlacement.left,
            top: quickbarPlacement.top,
            width: qbOccW,
            height: measuredBarH,
            right: quickbarPlacement.left + qbOccW,
            bottom: quickbarPlacement.top + measuredBarH,
          };
          if (!qbStack) {
            quickbarOcclusion = { clipPath: '', occluded: false };
          } else {
            let reused = false;
            if (occlusionCacheEnabled && canReuseOverlayOcc && prevOverlayOccCache?.qbEntry) {
              const cached = prevOverlayOccCache.qbEntry;
              // computeQuickbarPlacement 는 left/top 을 정수 px(Math.round)로 맞추므로 자유 이동 중에는 1px 이내 반올림 차이만 난다.
              // 뷰포트 끝·독에 부딪혀 고정(클램핑)되거나 placement('above'/'below'/'pinned-top')가 바뀌면 즉시 무효화해 재계산한다.
              if (cached.card === activeQuickbarTarget.card
                && cached.z === qbStack.z
                && cached.order === qbStack.order
                && cached.outset === occOutset
                && cached.placement === quickbarPlacement.placement
                && Math.abs(qbRect.width - cached.w) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
                && Math.abs(qbRect.height - cached.h) <= OVERLAY_OCCLUSION_PURE_PAN_EPS
                && Math.abs((qbRect.left - cached.l0) - totalDx) <= 1.05
                && Math.abs((qbRect.top - cached.t0) - totalDy) <= 1.05) {
                quickbarOcclusion = cached.occ;
                overlayOccStats.overlayReuseHits += 1;
                reused = true;
              }
            }
            if (!reused) {
              quickbarOcclusion = runOverlayOcclusion(qbStack, qbRect, {
                outset: occOutset,
                computeOcclusion: occCompute,
              });
              if (occlusionCacheEnabled && prevOverlayOccCache) {
                prevOverlayOccCache.qbEntry = {
                  card: activeQuickbarTarget.card,
                  z: qbStack.z,
                  order: qbStack.order,
                  outset: occOutset,
                  placement: quickbarPlacement.placement,
                  l0: qbRect.left - totalDx,
                  t0: qbRect.top - totalDy,
                  w: qbRect.width,
                  h: qbRect.height,
                  occ: quickbarOcclusion,
                };
              }
            }
          }
        }
      }
    }

    return {
      disabled: false,
      ringItems,
      activeQuickbarTarget,
      quickbarHiddenByZoom,
      quickbarHiddenByChromeBar,
      quickbarPlacement,
      quickbarCanSideDock,
      quickbarLayoutKey,
      needsQuickbarMeasure,
      railGeometry,
      occlusionEnabled,
      occAttr,
      railOcclusion,
      quickbarOcclusion,
    };
  };

  // Phase 2 (WRITE-ONLY): applies dirty-checked ring, rail-slot occlusion, quickbar, and precomputed rail geometry.
  // Zero layout reads (no getBoundingClientRect / getComputedStyle / querySelector) inside this pass.
  const writeWithContext = (snap) => {
    if (destroyed || !snap || snap.destroyed) return;
    if (snap.disabled || !enabled) {
      if (rings.size > 0) clearRings();
      clearRailSlotOcclusion();
      hideQuickbar();
      if (!host.hidden) host.hidden = true;
      if (!ringsHost.hidden) ringsHost.hidden = true;
      if (!railSlot.hidden) railSlot.hidden = true;
      return;
    }
    if (host.hidden) host.hidden = false;
    if (ringsHost.hidden) ringsHost.hidden = false;
    if (railSlot.hidden) railSlot.hidden = false;

    const {
      ringItems,
      activeQuickbarTarget,
      quickbarHiddenByZoom,
      quickbarHiddenByChromeBar,
      quickbarPlacement,
      quickbarCanSideDock,
      quickbarLayoutKey,
      needsQuickbarMeasure,
      railGeometry,
      occlusionEnabled,
      occAttr,
      railOcclusion,
      quickbarOcclusion,
    } = snap;
    // 임시 이름 (Lane XLATESNAP): 플래그 켜짐에서만 이 창의 devicePixelRatio 를 읽어 링·빠른 작업 막대 translate 값을 장치 픽셀 격자에 맞춘다.
    const translateSnapDpr = translatePositionEnabled ? readOverlayDevicePixelRatio(win) : null;

    // WRITE selection rings (dirty-checked).
    const seenRingIds = new Set();
    for (const item of ringItems) {
      const { card, ringState, screenRect, zIndex, hasChromeBar, occlusion } = item;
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

      const leftNum = Math.round(screenRect.left * 10) / 10;
      const topNum = Math.round(screenRect.top * 10) / 10;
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
      if (translatePositionEnabled) {
        const ringTransform = formatOverlayTranslate3d(leftNum, topNum, translateSnapDpr);
        if (rec.cache.left !== '0px') { rec.cache.left = '0px'; rec.el.style.left = '0px'; }
        if (rec.cache.top !== '0px') { rec.cache.top = '0px'; rec.el.style.top = '0px'; }
        if (rec.cache.transform !== ringTransform) { rec.cache.transform = ringTransform; rec.el.style.transform = ringTransform; }
      } else {
        const leftPx = `${leftNum}px`;
        const topPx = `${topNum}px`;
        if (rec.cache.transform) { rec.cache.transform = ''; rec.el.style.transform = ''; }
        if (rec.cache.left !== leftPx) { rec.cache.left = leftPx; rec.el.style.left = leftPx; }
        if (rec.cache.top !== topPx) { rec.cache.top = topPx; rec.el.style.top = topPx; }
      }
      if (rec.cache.width !== widthPx) { rec.cache.width = widthPx; rec.el.style.width = widthPx; }
      if (rec.cache.height !== heightPx) { rec.cache.height = heightPx; rec.el.style.height = heightPx; }
      if (rec.cache.zIndex !== zStr) { rec.cache.zIndex = zStr; rec.el.style.zIndex = zStr; }

      if (occlusionEnabled) {
        const ringClip = occlusion?.clipPath || '';
        if (rec.cache.clipPath !== ringClip) {
          rec.cache.clipPath = ringClip;
          rec.el.style.clipPath = ringClip;
        }
        const ringOccludedAttr = occlusion?.occluded ? '1' : '0';
        if (rec.cache.occluded !== ringOccludedAttr) {
          rec.cache.occluded = ringOccludedAttr;
          rec.el.setAttribute(occAttr, ringOccludedAttr);
        }
      }
    }

    for (const [id, rec] of rings) {
      if (seenRingIds.has(id)) continue;
      try { rec.el.remove(); } catch {}
      rings.delete(id);
    }

    // WRITE scroll rail slot occlusion (runs even when quickbar is hidden by zoom/global block).
    if (occlusionEnabled) {
      if (railOcclusion && railGeometry) {
        const railClip = railOcclusion.clipPath || '';
        if (railSlotCache.clipPath !== railClip) {
          railSlotCache.clipPath = railClip;
          railSlot.style.clipPath = railClip;
        }
        const railOccludedAttr = railOcclusion.occluded ? '1' : '0';
        if (railSlotCache.occluded !== railOccludedAttr) {
          railSlotCache.occluded = railOccludedAttr;
          railSlot.setAttribute(occAttr, railOccludedAttr);
        }
        // clip-path creates a stacking context on #egd-card-chrome-rail-slot; match the rail's z-index so lower cards' bars never cover the rail.
        const railZ = railOcclusion.occluded ? String(railGeometry.zIndex) : '';
        if (railSlotCache.zIndex !== railZ) {
          railSlotCache.zIndex = railZ;
          railSlot.style.zIndex = railZ;
        }
      } else {
        if (railSlotCache.clipPath) {
          railSlotCache.clipPath = '';
          railSlot.style.clipPath = '';
        }
        if (railSlotCache.occluded !== '0') {
          railSlotCache.occluded = '0';
          railSlot.setAttribute(occAttr, '0');
        }
        if (railSlotCache.zIndex) {
          railSlotCache.zIndex = '';
          railSlot.style.zIndex = '';
        }
      }
    }

    // WRITE quick-action bar for active visible card.
    if (!activeQuickbarTarget || !quickbarPlacement) {
      if (quickbarHiddenByZoom || quickbarHiddenByChromeBar) delete quickbarCache.cardId;
      hideQuickbar(occAttr);
      try { onSyncGeometry?.(railGeometry); } catch {}
      return;
    }

    const { card: activeCard, zIndex: activeZ } = activeQuickbarTarget;
    const canSideDock = quickbarCanSideDock !== undefined
      ? Boolean(quickbarCanSideDock)
      : (!activeCard.dataset?.jointManaged && typeof pinToSideDock === 'function');
    const sideDockBtn = quickbarButtons.get('side-dock');
    if (sideDockBtn && sideDockBtn.hidden !== !canSideDock) {
      sideDockBtn.hidden = !canSideDock;
    }

    quickbarCardId = activeCard.id;
    const qbZ = String(Math.max(activeZ + 4, 40060));
    if (quickbar.hidden) quickbar.hidden = false;
    if (quickbar.getAttribute?.('aria-hidden') !== 'false') quickbar.setAttribute('aria-hidden', 'false');
    if (quickbarCache.cardId !== activeCard.id) {
      quickbarCache.cardId = activeCard.id;
      quickbar.dataset.cardId = activeCard.id;
      quickbar.setAttribute('data-card-id', activeCard.id);
    }
    if (quickbarCache.placement !== quickbarPlacement.placement) {
      quickbarCache.placement = quickbarPlacement.placement;
      quickbar.dataset.placement = quickbarPlacement.placement;
      quickbar.setAttribute('data-placement', quickbarPlacement.placement);
    }
    if (translatePositionEnabled) {
      const qbTransform = formatOverlayTranslate3d(quickbarPlacement.left, quickbarPlacement.top, translateSnapDpr);
      if (quickbarCache.left !== '0px') { quickbarCache.left = '0px'; quickbar.style.left = '0px'; }
      if (quickbarCache.top !== '0px') { quickbarCache.top = '0px'; quickbar.style.top = '0px'; }
      if (quickbarCache.transform !== qbTransform) { quickbarCache.transform = qbTransform; quickbar.style.transform = qbTransform; }
    } else {
      const qbLeft = `${quickbarPlacement.left}px`;
      const qbTop = `${quickbarPlacement.top}px`;
      if (quickbarCache.transform) { quickbarCache.transform = ''; quickbar.style.transform = ''; }
      if (quickbarCache.left !== qbLeft) { quickbarCache.left = qbLeft; quickbar.style.left = qbLeft; }
      if (quickbarCache.top !== qbTop) { quickbarCache.top = qbTop; quickbar.style.top = qbTop; }
    }
    if (quickbarCache.zIndex !== qbZ) { quickbarCache.zIndex = qbZ; quickbar.style.zIndex = qbZ; }
    if (occlusionEnabled) {
      const qbClip = quickbarOcclusion?.clipPath || '';
      if (quickbarCache.clipPath !== qbClip) {
        quickbarCache.clipPath = qbClip;
        quickbar.style.clipPath = qbClip;
      }
      const qbOccludedAttr = quickbarOcclusion?.occluded ? '1' : '0';
      if (quickbarCache.occluded !== qbOccludedAttr) {
        quickbarCache.occluded = qbOccludedAttr;
        quickbar.setAttribute(occAttr, qbOccludedAttr);
      }
    }
    try { onSyncGeometry?.(railGeometry); } catch {}
    // 임시 이름 (Lane OVERLAYOCC): 처음 보이는 단추 구성(2단추/3단추)은 실제 폭을 1회 실측해 가림 clip-path·배치를 정확히 맞춘다.
    if (needsQuickbarMeasure && typeof win?.requestAnimationFrame === 'function') {
      quickbarMeasureAttempted.add(quickbarLayoutKey);
      scheduleSync();
    }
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
  let layerObserverCoordinated = false; // 임시 이름 (Lane R4LOWFIX, R4-L6)
  const connectLayerObserver = () => {
    const coordinated = Boolean(frameCoordinator);
    if (destroyed || typeof MutationObserverCtor !== 'function') return;
    if (layerObserverActive && layerObserverCoordinated === coordinated) return;
    if (layerObserverActive) {
      try { layerObserver?.disconnect(); } catch {}
      layerObserverActive = false;
      layerObserverCoordinated = false;
    }
    try {
      layerObserver ||= new MutationObserverCtor((mutations) => {
        const styleOnly = Array.isArray(mutations) && mutations.length > 0
          && mutations.every(m => m && m.type === 'attributes' && m.attributeName === 'style');
        if (styleOnly && frameCoordinator?.isCameraSynced?.()) return; // 임시 이름 (Lane SAMEFRAME)
        scheduleSync(styleOnly);
      });
      // 임시 이름 (Lane R4LOWFIX, R4-L6): 조정자(EGDeskCardChromeLayer)가 이미 layer 의 childList·style 을 관찰할 때는
      // 오버레이 전용 속성(연결 모드)만 관찰해 중복 콜백을 없앤다.
      const observeOpts = coordinated
        ? { attributes: true, attributeFilter: ['data-desk-connect-mode', 'data-desk-connecting'] }
        : { childList: true, attributes: true, attributeFilter: ['style', 'data-desk-connect-mode', 'data-desk-connecting'] };
      layerObserver.observe(layer, observeOpts);
      layerObserverActive = true;
      layerObserverCoordinated = coordinated;
    } catch {
      layerObserver = null;
      layerObserverActive = false;
      layerObserverCoordinated = false;
    }
  };
  const disconnectLayerObserver = () => {
    if (!layerObserverActive) return;
    try { layerObserver?.disconnect(); } catch {}
    layerObserverActive = false;
    layerObserverCoordinated = false;
  };

  const onResize = () => {
    dockRectCache = null;
    lastRailGeometrySnapshot = null; // 임시 이름 (Lane PERFXLATE)
    clearOverlayOccCache(); // 임시 이름 (Lane PERFOCC)
    clearQuickbarSizeCaches();
    scheduleSync();
  };
  win?.addEventListener?.('resize', onResize);
  // 임시 이름 (Lane XLATESNAP): translate 켜짐에서 창의 devicePixelRatio 가 바뀌면(모니터 이동·OS 배율·확대) 링·빠른 작업 막대 위치를 새 격자에 다시 맞춘다.
  // matchMedia 의 해상도(dppx) 변화를 구독한다. 구독은 translate 켜짐이고 창이 matchMedia 를 가질 때만 만든다(꺼짐에서는 아무것도 달지 않는다).
  let dprWatchQuery = null;
  let dprWatchHandler = null;
  const disconnectDprWatch = () => {
    if (dprWatchQuery && dprWatchHandler) {
      try { dprWatchQuery.removeEventListener?.('change', dprWatchHandler); } catch {}
    }
    dprWatchQuery = null;
    dprWatchHandler = null;
  };
  const connectDprWatch = () => {
    disconnectDprWatch();
    if (destroyed || !translatePositionEnabled || typeof win?.matchMedia !== 'function') return;
    const dpr = readOverlayDevicePixelRatio(win);
    if (dpr === null) return;
    try {
      const query = win.matchMedia(`(resolution: ${dpr}dppx)`);
      if (!query || typeof query.addEventListener !== 'function') return;
      const handler = () => {
        connectDprWatch();
        onResize();
      };
      query.addEventListener('change', handler);
      dprWatchQuery = query;
      dprWatchHandler = handler;
    } catch {}
  };
  connectDprWatch();

  const setEnabled = (next) => {
    if (destroyed) return false;
    const target = Boolean(next);
    if (target === enabled) return enabled;
    enabled = target;
    if (!enabled) {
      cancelLocalRaf();
      disconnectLayerObserver();
      dockRectCache = null;
      lastRailGeometrySnapshot = null; // 임시 이름 (Lane PERFXLATE)
      clearOverlayOccCache(); // 임시 이름 (Lane PERFOCC)
      clearQuickbarSizeCaches();
      clearRings();
      clearCardObservers();
      clearRailSlotOcclusion();
      hideQuickbar();
      host.hidden = true;
      ringsHost.hidden = true;
      railSlot.hidden = true;
      try { onRailHostChange?.(null); } catch {}
    } else {
      host.hidden = false;
      ringsHost.hidden = false;
      railSlot.hidden = false;
      clearOverlayOccCache(); // 임시 이름 (Lane PERFOCC)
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
    dockRectCache = null;
    topNoticeRectCache = null;
    lastRailGeometrySnapshot = null; // 임시 이름 (Lane PERFXLATE)
    clearOverlayOccCache(); // 임시 이름 (Lane PERFOCC)
    clearQuickbarSizeCaches();
    cancelLocalRaf();
    disconnectLayerObserver();
    layerObserver = null;
    clearRings();
    clearCardObservers();
    hideQuickbar();
    win?.removeEventListener?.('resize', onResize);
    disconnectDprWatch(); // 임시 이름 (Lane XLATESNAP)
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

  // 임시 이름 (Lane QBARN2): P7 재감사 N-2 기준(full·compact 크롬 바 표시 시 숨김) 런타임 전환.
  const setHideQuickbarWhenChromeBar = (next) => {
    const target = next === true;
    if (target === hideQuickbarWhenChromeBar) return hideQuickbarWhenChromeBar;
    hideQuickbarWhenChromeBar = target;
    if (enabled && !destroyed) scheduleSync();
    return hideQuickbarWhenChromeBar;
  };

  // 임시 이름 (Lane PERFXLATE): translate3d 위치 갱신 및 레일 기하 캐시 재사용 동적 전환(기본 꺼짐).
  const setTranslatePositionEnabled = (next) => {
    const target = next === true;
    if (target === translatePositionEnabled) return translatePositionEnabled;
    translatePositionEnabled = target;
    connectDprWatch(); // 임시 이름 (Lane XLATESNAP)
    if (!translatePositionEnabled) lastRailGeometrySnapshot = null;
    if (enabled && !destroyed) scheduleSync();
    return translatePositionEnabled;
  };

  // 임시 이름 (Lane PERFOCC): 오버레이 순수 팬 가림 캐시 동적 전환(기본 꺼짐).
  const setOcclusionCacheEnabled = (next) => {
    const target = next === true;
    if (target === occlusionCacheEnabled) return occlusionCacheEnabled;
    occlusionCacheEnabled = target;
    clearOverlayOccCache();
    if (enabled && !destroyed) scheduleSync();
    return occlusionCacheEnabled;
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
    isHideQuickbarWhenChromeBar: () => hideQuickbarWhenChromeBar, // 임시 이름 (Lane QBARN2)
    setHideQuickbarWhenChromeBar, // 임시 이름 (Lane QBARN2)
    isTranslatePositionEnabled: () => translatePositionEnabled, // 임시 이름 (Lane PERFXLATE)
    setTranslatePositionEnabled, // 임시 이름 (Lane PERFXLATE)
    isOcclusionCacheEnabled: () => occlusionCacheEnabled, // 임시 이름 (Lane PERFOCC)
    setOcclusionCacheEnabled, // 임시 이름 (Lane PERFOCC)
    getOcclusionCacheStats: () => ({ ...overlayOccStats }), // 임시 이름 (Lane PERFOCC)
    resetOcclusionCacheStats, // 임시 이름 (Lane PERFOCC)
    setFrameCoordinator: (coordinator) => { // 임시 이름: Lane PERF single-rAF coordinator
      frameCoordinator = coordinator || null;
      clearOverlayOccCache(); // 임시 이름 (Lane PERFOCC)
      if (frameCoordinator) cancelLocalRaf();
      if (enabled && !destroyed) connectLayerObserver();
    },
    readWithContext, // 임시 이름: Lane PERF read phase hook
    writeWithContext, // 임시 이름: Lane PERF write phase hook
    getRailHost: () => (enabled && !destroyed ? railSlot : null),
    computeRailGeometry: (card) => {
      if (!enabled || destroyed || !card) return null;
      const cam = readCamera();
      if (translatePositionEnabled && lastRailGeometrySnapshot) {
        const snap = lastRailGeometrySnapshot;
        const camKey = `${cam.pan.x}|${cam.pan.y}|${cam.zoom}`;
        const layerTf = String(layer.style?.transform || '');
        const curWinW = win?.innerWidth || 0;
        const curWinH = win?.innerHeight || 0;
        if (snap.card === card
          && snap.cardId === card.id
          && snap.cameraKey === camKey
          && snap.layerTransform === layerTf
          && snap.winW === curWinW
          && snap.winH === curWinH
          && snap.cardSig === readRailCardGeometrySignature(card)) {
          return snap.geom;
        }
      }
      const geom = computeScrollRailScreenGeometry(card, readViewportRect(viewport, win), cam);
      if (translatePositionEnabled && geom) {
        lastRailGeometrySnapshot = {
          card,
          cardId: card.id,
          geom: { ...geom, cardId: card.id },
          cameraKey: `${cam.pan.x}|${cam.pan.y}|${cam.zoom}`,
          layerTransform: String(layer.style?.transform || ''),
          winW: win?.innerWidth || 0,
          winH: win?.innerHeight || 0,
          cardSig: readRailCardGeometrySignature(card),
        };
      }
      return geom;
    },
    getRingForCard: (cardId) => rings.get(cardId)?.el || null,
    getRingCount: () => rings.size,
    scheduleSync: () => scheduleSync(false),
    syncNow: flushSync,
    destroy,
  };
}
