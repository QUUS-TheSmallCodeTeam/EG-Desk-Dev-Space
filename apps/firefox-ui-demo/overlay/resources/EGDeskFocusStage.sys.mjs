// EGDeskFocusStage: crisp native 1x Focus Mode framing & smooth ease-out camera
// transitions (honoring prefers-reduced-motion: reduce), preserving original canvas
// card coordinates immutably and sharing remaining viewport width with Side-Dock.

export const FOCUS_STAGE_CLASS = 'egd-card-focus-stage';
export const FOCUS_FRAMED_CLASS = 'egd-card-focus-framed';
export const FOCUS_TRANSITION_CLASS = 'egd-focus-transitioning';
export const FOCUS_TRANSITION_MS = 220;

export const FOCUS_STAGE_TEXT = Object.freeze({
  exitLabel: '집중 보기 종료',
  exitTitle: '집중 보기 종료 (Esc)',
  sideDockToggleLabel: '사이드 패널',
  sideDockToggleTitle: '사이드 고정 패널 열기/접기 (⌘⇧\\)',
});

/**
 * True for user-triggered Focus Mode (`mode === 'focus'`) and green-dot Maximize
 * (`mode === 'maximized'`), excluding the first-run initial Browser screen (whose
 * camera fit contract is pinned).
 */
export function shouldUseCrispFocusStage({ mode = null, initialBrowserFocus = false } = {}) {
  return (mode === 'focus' || mode === 'maximized') && initialBrowserFocus !== true;
}

export function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/** Monotonic cubic ease-out: crisp deceleration, zero bounce or overshoot. */
export function easeOutCubic(t) {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

/**
 * Computes native 1x viewport framing for a focused canvas card at world origin (x, y).
 * Keeps card world origin fixed, temporarily matches card visual width/height to the
 * available safe rect (0px gutters, 1.0x crisp header/dots/text), and aligns the camera
 * so screen top-left lands exactly on (safe.left, safe.top).
 */
export function computeCrispFocusFrame(worldOrigin, safeRect) {
  const x = Number.isFinite(worldOrigin?.x) ? worldOrigin.x : 0;
  const y = Number.isFinite(worldOrigin?.y) ? worldOrigin.y : 0;
  const left = Number.isFinite(safeRect?.left) ? safeRect.left : 0;
  const top = Number.isFinite(safeRect?.top) ? safeRect.top : 0;
  const width = Math.max(320, Math.round(Number.isFinite(safeRect?.width) ? safeRect.width : 1280));
  const height = Math.max(240, Math.round(Number.isFinite(safeRect?.height) ? safeRect.height : 720));
  return {
    x,
    y,
    width,
    height,
    camera: {
      pan: { x: left - x, y: top - y },
      zoom: 1,
    },
  };
}

/**
 * Exponential zoom + screen-space linear pan camera interpolation (zero drift).
 */
export function interpolateFocusCamera(fromCamera, toCamera, t) {
  const u = easeOutCubic(t);
  const fromZoom = Math.max(0.001, Number(fromCamera?.zoom) || 1);
  const toZoom = Math.max(0.001, Number(toCamera?.zoom) || 1);
  const zoom = fromZoom * Math.pow(toZoom / fromZoom, u);
  const s = Math.abs(toZoom - fromZoom) > 1e-6
    ? (zoom - fromZoom) / (toZoom - fromZoom)
    : u;
  const fromX = Number(fromCamera?.pan?.x) || 0;
  const fromY = Number(fromCamera?.pan?.y) || 0;
  const toX = Number(toCamera?.pan?.x) || 0;
  const toY = Number(toCamera?.pan?.y) || 0;
  return {
    pan: {
      x: fromX + (toX - fromX) * s,
      y: fromY + (toY - fromY) * s,
    },
    zoom,
  };
}

/**
 * Bounded rAF camera glide controller for entering/exiting Focus Mode.
 * Cancels immediately if superseded or stopped; jumps in 0ms under reduced motion.
 */
export function createFocusAnimator({
  window: win = globalThis,
  document: doc = globalThis.document,
  prefersReducedMotion = () => false,
  applyCamera = () => {},
  durationMs = FOCUS_TRANSITION_MS,
} = {}) {
  let rafId = 0;
  let active = false;

  const cancel = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(rafId); } catch {}
    }
    rafId = 0;
    if (active) {
      active = false;
      doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
    }
  };

  const animate = (fromCamera, toCamera, { onComplete = null, immediate = false } = {}) => {
    cancel();
    const reduced = immediate === true || prefersReducedMotion() === true;
    const samePose = fromCamera
      && Math.abs((Number(fromCamera.zoom) || 1) - (Number(toCamera?.zoom) || 1)) < 0.001
      && Math.abs((Number(fromCamera.pan?.x) || 0) - (Number(toCamera?.pan?.x) || 0)) < 0.5
      && Math.abs((Number(fromCamera.pan?.y) || 0) - (Number(toCamera?.pan?.y) || 0)) < 0.5;
    if (reduced || samePose || !fromCamera || typeof win?.requestAnimationFrame !== 'function') {
      applyCamera(toCamera);
      try { onComplete?.(); } catch {}
      return false;
    }

    const startTime = typeof win?.performance?.now === 'function' ? win.performance.now() : Date.now();
    const total = Math.max(16, Number(durationMs) || FOCUS_TRANSITION_MS);
    active = true;
    doc?.documentElement?.classList?.add?.(FOCUS_TRANSITION_CLASS);

    const step = (now) => {
      rafId = 0;
      if (!active) return;
      const elapsed = Math.max(0, (Number.isFinite(now) ? now : Date.now()) - startTime);
      const t = clamp01(elapsed / total);
      applyCamera(t >= 1 ? toCamera : interpolateFocusCamera(fromCamera, toCamera, t));
      if (t >= 1) {
        active = false;
        doc?.documentElement?.classList?.remove?.(FOCUS_TRANSITION_CLASS);
        try { onComplete?.(); } catch {}
        return;
      }
      rafId = win.requestAnimationFrame(step);
    };

    rafId = win.requestAnimationFrame(step);
    return true;
  };

  return {
    animate,
    cancel,
    isActive: () => active,
  };
}
