// EGDeskCameraFocus (임시 이름): Lane P2 camera-only Focus View & Maximize framing.
// Keeps card world coordinates and dimensions immutable; enters, zooms out, and exits
// purely via canvas camera pan & zoom while surrounding canvas cards remain visible.
// Pure module: no global DOM lookups, no timers, no global state.

// 임시 이름: 카메라 전용 집중 보기 루트 클래스 및 상수
export const CAMERA_FOCUS_ACTIVE_CLASS = 'egd-camera-focus-active';
export const CAMERA_FOCUS_TRANSITION_MS = 220;
export const CAMERA_FOCUS_ZOOM_OUT_STEP = 1.25;
export const CAMERA_FOCUS_REVEAL_SETTLE_RATIO = 0.85;
// 임시 이름: 카드 크롬 레이어(높이 32px)가 집중 보기에서 카드 내용을 덮지 않도록 확보하는 위 여백 상수
export const CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX = 32;
export const CAMERA_FOCUS_CHROME_TOP_GAP_PX = 4;
// 임시 이름 (Lane P2F): 카메라 줌 집중 보기 되돌림 플래그와 브리지 capability. 기본 켜짐, =off/0/false/no/disabled 로 끄면 P2 이전의 1배 집중 화면으로 돌아간다(화면 전용).
export const CAMERA_FOCUS_ZOOM_FLAG = 'EGDESK_CAMERA_FOCUS_ZOOM';
export const CAMERA_FOCUS_ZOOM_CAPABILITY = 'cameraFocusZoom';
// 임시 이름 (Lane P2F): 집중 보기·크게 보기에서 카메라가 카드에 맞추며 확대하는 배율의 위쪽 상한(상수는 이 한 곳).
// 작은 카드가 이 값보다 크게 확대되지 않는다. 큰 카드가 화면에 맞도록 1배보다 작게 줄어드는 아래쪽 맞춤은 막지 않는다.
// 기본값 2의 근거(격리 Firefox 1280x720 실측, 기본 글자 12px): 240x160 카드는 상한 4에서 48px 글자로 화면의 75%x89%를 채우고 아래 알약과 겹치며,
// 상한 2에서는 24px·38%x44%, 상한 1.5에서는 18px·28%x33%. 320x420 이상의 보통 카드는 1280x720 에서 맞춤 배율이 1.63 이하라 상한 2는 닿지 않는다.
export const CAMERA_FOCUS_ZOOM_CAP = 2;

// 임시 이름 (Lane P2F): 브리지가 아직 알리지 않았으면 켜짐(기본값). 알린 뒤에는 capability 키가 있을 때만 켜짐(끄면 키가 빠진다).
export function isCameraFocusZoomCapEnabled(bridgeState) {
  if (!bridgeState || typeof bridgeState !== 'object' || !bridgeState.capabilities || typeof bridgeState.capabilities !== 'object') {
    return true;
  }
  return bridgeState.capabilities[CAMERA_FOCUS_ZOOM_CAPABILITY] === true;
}

function parseFinitePx(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

/**
 * 임시 이름: 단일 카드 집중 보기(mode 'focus')와 초록 점 크게 보기(mode 'maximized')가
 * 1x 크기 변경 대신 카메라 전용 줌·팬을 써야 하는지 판별한다.
 * 첫 실행 브라우저 집중 화면(initialBrowserFocus)과 2분할 보기(hasSplit)는 제외한다.
 * 임시 이름 (Lane P2F): enabled === false(되돌림 플래그 꺼짐)이면 어느 경우든 1배 집중 화면을 쓴다.
 * 제품 경로(focusStageSyncFrame)가 단일 카드 분기를 고를 때 이 함수를 실제로 부른다.
 */
export function shouldUseCameraOnlyFocus(options = {}) {
  const {
    mode = null,
    initialBrowserFocus = false,
    hasSplit = false,
    enabled = true,
  } = options && typeof options === 'object' ? options : {};
  return enabled !== false
    && (mode === 'focus' || mode === 'maximized')
    && initialBrowserFocus !== true
    && hasSplit !== true;
}

/**
 * 임시 이름: getCardRect() 결과({ left, top, width, height })를 순수 월드 사각형으로 해석한다.
 */
export function extractWorldRectFromCardRect(rect) {
  const x = parseFinitePx(rect?.left ?? rect?.x, 0);
  const y = parseFinitePx(rect?.top ?? rect?.y, 0);
  const width = Math.max(1, parseFinitePx(rect?.width, 1));
  const height = Math.max(1, parseFinitePx(rect?.height, 1));
  return { x, y, width, height };
}

/**
 * 임시 이름: 크롬 레이어가 켜진 집중 보기·최대화에서 크롬 바가 카드 내용을 덮지 않도록
 * safeRect 의 위쪽에서 크롬 바 높이(+화면 맨 위 여유 간격)만큼 여백을 빼고,
 * bottomClearance > 0 이면 아래 집중 보기 알약(종료 버튼 포함)이 카드 하단을 덮지 않도록
 * 아래쪽 여백도 함께 뺀 사각형을 돌려준다.
 */
export function applyChromeBarTopClearance(safeRect, options = {}) {
  const {
    chromeBarHeight = 0,
    topGap = CAMERA_FOCUS_CHROME_TOP_GAP_PX,
    bottomClearance = 0,
  } = options && typeof options === 'object' ? options : {};
  const left = parseFinitePx(safeRect?.left, 0);
  const top = parseFinitePx(safeRect?.top, 0);
  const width = Math.max(1, parseFinitePx(safeRect?.width, 1280));
  const height = Math.max(1, parseFinitePx(safeRect?.height, 720));
  const barH = Math.max(0, parseFinitePx(chromeBarHeight, 0));
  const bottomH = Math.max(0, parseFinitePx(bottomClearance, 0));
  if (barH <= 0 && bottomH <= 0) {
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  const gap = Math.max(0, parseFinitePx(topGap, CAMERA_FOCUS_CHROME_TOP_GAP_PX));
  const extraGap = barH > 0 && top < gap ? (gap - top) : 0;
  const topInset = barH > 0 ? Math.min(Math.max(0, height - 1), barH + extraGap) : 0;
  const nextTop = top + topInset;
  const remainingHeight = Math.max(1, height - topInset);
  const bottomInset = bottomH > 0 ? Math.min(Math.max(0, remainingHeight - 1), bottomH) : 0;
  const nextHeight = Math.max(1, remainingHeight - bottomInset);
  return {
    left,
    top: nextTop,
    width,
    height: nextHeight,
    right: left + width,
    bottom: nextTop + nextHeight,
  };
}

/**
 * 임시 이름: 카드의 월드 좌표·크기를 바꾸지 않고 safeRect 안에 맞추는 카메라 포즈를 계산한다.
 * fitSurfaceCamera(world, safe, maxZoom)와 같은 수학적 모델이며, 임시 이름 (Lane P2F) CAMERA_FOCUS_ZOOM_CAP 이 위쪽 상한을
 * 한 번 더 건다(zoom = min(maxZoom, CAMERA_FOCUS_ZOOM_CAP, 가로 맞춤, 세로 맞춤)). 큰 카드의 1배 미만 맞춤은 그대로다.
 * options.chromeBarHeight > 0 또는 options.bottomClearance > 0 이면 위·아래 여백을 먼저 확보한다.
 */
export function computeCameraFocusPose(worldRect, safeRect, maxZoom = 4, options = null) {
  const x = parseFinitePx(worldRect?.x, 0);
  const y = parseFinitePx(worldRect?.y, 0);
  const width = Math.max(1, parseFinitePx(worldRect?.width, 1));
  const height = Math.max(1, parseFinitePx(worldRect?.height, 1));
  const effectiveSafe = options && (
    parseFinitePx(options.chromeBarHeight, 0) > 0
    || parseFinitePx(options.bottomClearance, 0) > 0
  )
    ? applyChromeBarTopClearance(safeRect, options)
    : safeRect;
  const safeLeft = parseFinitePx(effectiveSafe?.left, 0);
  const safeTop = parseFinitePx(effectiveSafe?.top, 0);
  const safeWidth = Math.max(1, parseFinitePx(effectiveSafe?.width, 1280));
  const safeHeight = Math.max(1, parseFinitePx(effectiveSafe?.height, 720));
  const hardCap = Number.isFinite(maxZoom) && maxZoom > 0 ? maxZoom : 4;
  const cap = Math.min(hardCap, CAMERA_FOCUS_ZOOM_CAP);
  const rawZoom = Math.min(cap, safeWidth / width, safeHeight / height);
  const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : Math.min(cap, 1);
  const panX = safeLeft + (safeWidth - width * zoom) / 2 - x * zoom;
  const panY = safeTop + (safeHeight - height * zoom) / 2 - y * zoom;
  return {
    pan: {
      x: Number.isFinite(panX) ? panX : 0,
      y: Number.isFinite(panY) ? panY : 0,
    },
    zoom,
  };
}

/**
 * 임시 이름: 집중 보기에서 Cmd- 또는 중간 정지 후 이어지는 줌아웃 목표 카메라를 계산한다.
 * 이전 카메라로 한 번에 튀지 않고 현재 배율에서 화면 중심 기준으로 부드럽게 한 단계 줄인다.
 */
export function computeZoomOutStepCamera(options = {}) {
  const {
    currentCamera,
    focusZoom = 1,
    viewport,
    stepFactor = CAMERA_FOCUS_ZOOM_OUT_STEP,
    maxRatio = CAMERA_FOCUS_REVEAL_SETTLE_RATIO,
    minZoom = 0.01,
    settleOnly = false,
  } = options && typeof options === 'object' ? options : {};
  const safeMin = Number.isFinite(minZoom) && minZoom > 0 ? minZoom : 0.01;
  const safeFocus = Number.isFinite(focusZoom) && focusZoom > 0 ? focusZoom : 1;
  const curZoom = Math.max(safeMin, Number.isFinite(currentCamera?.zoom) && currentCamera.zoom > 0
    ? currentCamera.zoom
    : safeFocus);
  const step = Number.isFinite(stepFactor) && stepFactor > 1 ? stepFactor : CAMERA_FOCUS_ZOOM_OUT_STEP;
  const ratioCap = Number.isFinite(maxRatio) && maxRatio > 0 && maxRatio < 1
    ? maxRatio
    : CAMERA_FOCUS_REVEAL_SETTLE_RATIO;
  const thresholdTarget = safeFocus * ratioCap;
  const nextZoom = settleOnly
    ? Math.max(safeMin, Math.min(curZoom, thresholdTarget))
    : Math.max(safeMin, Math.min(curZoom / step, thresholdTarget < curZoom ? thresholdTarget : curZoom / step));
  const vw = Math.max(1, parseFinitePx(viewport?.width, 1280));
  const vh = Math.max(1, parseFinitePx(viewport?.height, 720));
  const cx = vw / 2;
  const cy = vh / 2;
  const curPanX = parseFinitePx(currentCamera?.pan?.x, 0);
  const curPanY = parseFinitePx(currentCamera?.pan?.y, 0);
  const rawRatio = nextZoom / curZoom;
  const ratio = Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : 1;
  const panX = cx - (cx - curPanX) * ratio;
  const panY = cy - (cy - curPanY) * ratio;
  return {
    pan: {
      x: Number.isFinite(panX) ? panX : curPanX,
      y: Number.isFinite(panY) ? panY : curPanY,
    },
    zoom: Number.isFinite(nextZoom) && nextZoom > 0 ? nextZoom : safeMin,
  };
}

/**
 * 임시 이름: Esc 또는 종료 버튼으로 집중 보기를 나갈 때 돌아갈 이전 카메라를 결정한다.
 * 첫 실행 브라우저 화면이 아니고 previousCamera가 유효하면 그 카메라로 그대로 복귀한다.
 */
export function computeZoomExitTargetCamera(options = {}) {
  const {
    isInitial = false,
    previousCamera = null,
    fallbackCamera = null,
  } = options && typeof options === 'object' ? options : {};
  if (!isInitial && previousCamera && Number.isFinite(previousCamera.zoom) && previousCamera.zoom > 0) {
    return {
      pan: {
        x: parseFinitePx(previousCamera.pan?.x, 0),
        y: parseFinitePx(previousCamera.pan?.y, 0),
      },
      zoom: previousCamera.zoom,
    };
  }
  return fallbackCamera;
}

/**
 * 임시 이름: 실제로 바뀐 스타일 속성만 복원한다.
 * 카메라 전용 집중 보기에서는 left/top/width/height가 변하지 않으므로 DOM 크기 쓰기가 0회가 된다.
 */
export function applyCardRectIfChanged(card, rect) {
  if (!card?.style || !rect || typeof rect !== 'object') return false;
  let changed = false;
  for (const key of ['left', 'top', 'width', 'height', 'zIndex']) {
    if (key in rect && card.style[key] !== rect[key]) {
      card.style[key] = rect[key];
      changed = true;
    }
  }
  return changed;
}

/**
 * 임시 이름: 2분할 보기에서 단일 카드 카메라 집중 보기로 돌아올 때만 primary 카드의
 * 임시 분할 크기를 원래 사각형으로 복원한다.
 */
export function restoreSplitPrimaryIfNeeded(card, fullscreen, applyRectFn = applyCardRectIfChanged) {
  if (!card || !fullscreen || typeof fullscreen !== 'object' || !fullscreen._splitPrimaryResized) return false;
  if (fullscreen.rect && typeof applyRectFn === 'function') {
    applyRectFn(card, fullscreen.rect);
  }
  if (card.style) {
    if ('_savedMaxWidth' in fullscreen) card.style.maxWidth = fullscreen._savedMaxWidth;
    if ('_savedMaxHeight' in fullscreen) card.style.maxHeight = fullscreen._savedMaxHeight;
  }
  fullscreen._splitPrimaryResized = false;
  return true;
}

/**
 * 임시 이름: 카메라 전용 집중 보기와 2분할 보기 루트/카드 클래스를 동기화한다.
 */
export function syncCameraFocusClasses(options = {}) {
  const {
    document: doc = null,
    card = null,
    active = false,
    splitActive = false,
    FocusStage = null,
  } = options && typeof options === 'object' ? options : {};
  const rootClasses = doc?.documentElement?.classList;
  const stageCls = FocusStage?.FOCUS_STAGE_CLASS || 'egd-card-focus-stage';
  const framedCls = FocusStage?.FOCUS_FRAMED_CLASS || 'egd-card-focus-framed';
  if (!active) {
    rootClasses?.remove?.(CAMERA_FOCUS_ACTIVE_CLASS);
    rootClasses?.remove?.(stageCls);
    card?.classList?.remove?.(framedCls);
    return;
  }
  const cameraOnly = splitActive !== true;
  rootClasses?.toggle?.(CAMERA_FOCUS_ACTIVE_CLASS, cameraOnly);
  rootClasses?.toggle?.(stageCls, splitActive === true);
  card?.classList?.toggle?.(framedCls, splitActive === true);
}
