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

function parseFinitePx(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * 임시 이름: 단일 카드 집중 보기(mode 'focus')와 초록 점 크게 보기(mode 'maximized')가
 * 1x 크기 변경 대신 카메라 전용 줌·팬을 써야 하는지 판별한다.
 * 첫 실행 브라우저 집중 화면(initialBrowserFocus)과 2분할 보기(hasSplit)는 제외한다.
 */
export function shouldUseCameraOnlyFocus({
  mode = null,
  initialBrowserFocus = false,
  hasSplit = false,
} = {}) {
  return (mode === 'focus' || mode === 'maximized')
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
 * safeRect 의 위쪽에서 크롬 바 높이(+화면 맨 위 여유 간격)만큼 여백을 뺀 사각형을 돌려준다.
 */
export function applyChromeBarTopClearance(safeRect, {
  chromeBarHeight = 0,
  topGap = CAMERA_FOCUS_CHROME_TOP_GAP_PX,
} = {}) {
  const left = parseFinitePx(safeRect?.left, 0);
  const top = parseFinitePx(safeRect?.top, 0);
  const width = Math.max(1, parseFinitePx(safeRect?.width, 1280));
  const height = Math.max(1, parseFinitePx(safeRect?.height, 720));
  const barH = Math.max(0, parseFinitePx(chromeBarHeight, 0));
  if (barH <= 0) {
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  const gap = Math.max(0, parseFinitePx(topGap, CAMERA_FOCUS_CHROME_TOP_GAP_PX));
  const extraGap = top < gap ? (gap - top) : 0;
  const inset = Math.min(Math.max(0, height - 1), barH + extraGap);
  const nextTop = top + inset;
  const nextHeight = Math.max(1, height - inset);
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
 * fitSurfaceCamera(world, safe, maxZoom)와 동일한 수학적 모델.
 * options.chromeBarHeight > 0 이면 크롬 바 높이만큼 위 여백을 먼저 확보한다.
 */
export function computeCameraFocusPose(worldRect, safeRect, maxZoom = 4, options = null) {
  const x = parseFinitePx(worldRect?.x, 0);
  const y = parseFinitePx(worldRect?.y, 0);
  const width = Math.max(1, parseFinitePx(worldRect?.width, 1));
  const height = Math.max(1, parseFinitePx(worldRect?.height, 1));
  const effectiveSafe = options && parseFinitePx(options.chromeBarHeight, 0) > 0
    ? applyChromeBarTopClearance(safeRect, options)
    : safeRect;
  const safeLeft = parseFinitePx(effectiveSafe?.left, 0);
  const safeTop = parseFinitePx(effectiveSafe?.top, 0);
  const safeWidth = Math.max(1, parseFinitePx(effectiveSafe?.width, 1280));
  const safeHeight = Math.max(1, parseFinitePx(effectiveSafe?.height, 720));
  const cap = Number.isFinite(maxZoom) && maxZoom > 0 ? maxZoom : 4;
  const zoom = Math.min(cap, safeWidth / width, safeHeight / height);
  return {
    pan: {
      x: safeLeft + (safeWidth - width * zoom) / 2 - x * zoom,
      y: safeTop + (safeHeight - height * zoom) / 2 - y * zoom,
    },
    zoom,
  };
}

/**
 * 임시 이름: 집중 보기에서 Cmd- 또는 중간 정지 후 이어지는 줌아웃 목표 카메라를 계산한다.
 * 이전 카메라로 한 번에 튀지 않고 현재 배율에서 화면 중심 기준으로 부드럽게 한 단계 줄인다.
 */
export function computeZoomOutStepCamera({
  currentCamera,
  focusZoom = 1,
  viewport,
  stepFactor = CAMERA_FOCUS_ZOOM_OUT_STEP,
  maxRatio = CAMERA_FOCUS_REVEAL_SETTLE_RATIO,
  minZoom = 0.01,
  settleOnly = false,
} = {}) {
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
  const ratio = nextZoom / curZoom;
  return {
    pan: {
      x: cx - (cx - curPanX) * ratio,
      y: cy - (cy - curPanY) * ratio,
    },
    zoom: nextZoom,
  };
}

/**
 * 임시 이름: Esc 또는 종료 버튼으로 집중 보기를 나갈 때 돌아갈 이전 카메라를 결정한다.
 * 첫 실행 브라우저 화면이 아니고 previousCamera가 유효하면 그 카메라로 그대로 복귀한다.
 */
export function computeZoomExitTargetCamera({
  isInitial = false,
  previousCamera = null,
  fallbackCamera = null,
} = {}) {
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
  if (!card?.style || !rect) return false;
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
  if (!card || !fullscreen?._splitPrimaryResized) return false;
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
export function syncCameraFocusClasses({
  document: doc = null,
  card = null,
  active = false,
  splitActive = false,
  FocusStage = null,
} = {}) {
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
