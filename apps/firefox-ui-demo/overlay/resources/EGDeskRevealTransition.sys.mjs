// W1 (flag EGDESK_DESK_REVEAL_TRANSITION, bridge capability deskRevealTransition, default off):
// Continuous zoom-out reveal from focused Browser to Desk. Corners, elevation and
// surrounding cards derive 1:1 from reveal progress (0..1); 4-sided chrome fades in
// over 150ms once zoom settles at or below 88% of focus scale. Esc / Cmd- runs a
// 280ms decelerating zoom-out with zero bounce; prefers-reduced-motion switches
// immediately with a brief static outline mark on the revealed card.
// Pure module: no DOM lookups, no timers, no global state.

export const DESK_REVEAL_FLAG = 'EGDESK_DESK_REVEAL_TRANSITION';
export const DESK_REVEAL_CAPABILITY = 'deskRevealTransition';
export const DESK_REVEAL_CLASS = 'egd-desk-reveal-transition';
export const DESK_REVEALING_CLASS = 'egd-desk-revealing';
export const DESK_CHROME_ENTER_FROM_CLASS = 'egd-desk-chrome-enter-from';
export const DESK_CHROME_ENTERING_CLASS = 'egd-desk-chrome-entering';
export const DESK_REDUCED_OUTLINE_CLASS = 'egd-reveal-reduced-ring';

export const CHROME_REVEAL_RATIO = 0.88;
export const REVEAL_RETURN_RATIO = 0.99;
export const REVEAL_TARGET_MAX_RATIO = 0.85;
export const REVEAL_DURATION_MS = 280;
export const REVEAL_RETURN_DURATION_MS = 200;
export const CHROME_FADE_MS = 150;
export const REVEAL_SETTLE_MS = 90;
export const REDUCED_OUTLINE_MS = 650;

export const DESK_REVEAL_TEXT = Object.freeze({
  entryButtonTitle: '책상 보기 (Esc · ⌘-)',
});

/** True only for an explicit bridge capability true. */
export function deskRevealEnabled(bridgeState) {
  return bridgeState?.capabilities?.[DESK_REVEAL_CAPABILITY] === true;
}

/** Toggles the root flag class without touching an untouched root when off. */
export function applyDeskRevealClass(rootEl, on) {
  const next = on === true;
  try {
    if (next) rootEl?.classList?.add(DESK_REVEAL_CLASS);
    else if (rootEl?.classList?.contains(DESK_REVEAL_CLASS)) rootEl.classList.remove(DESK_REVEAL_CLASS);
  } catch {}
  return next;
}

export function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/** Monotonic decelerating curve (cubic ease-out): zero bounce, zero overshoot. */
export function easeOutDecel(t) {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

/**
 * Reveal progress in [0, 1] derived 1:1 from zoom / focusZoom:
 * 0 at 100% focus scale, 1 at or below CHROME_REVEAL_RATIO (88%).
 */
export function revealProgress(zoom, focusZoom, threshold = CHROME_REVEAL_RATIO) {
  if (!Number.isFinite(zoom) || !Number.isFinite(focusZoom) || zoom <= 0 || focusZoom <= 0) return 0;
  const span = 1 - threshold;
  if (!(span > 0)) return zoom < focusZoom ? 1 : 0;
  return clamp01((1 - zoom / focusZoom) / span);
}

/** Surrounding cards reach full opacity early in the pull-back (p >= 0.35), with zero peek at p = 0. */
export function surroundOpacity(progress) {
  return clamp01(clamp01(progress) / 0.35);
}

/** CSS custom properties derived 1:1 from reveal progress. */
export function revealStyleVars(progress, { designOn = false, zoom = 1 } = {}) {
  const p = clamp01(progress);
  const s = surroundOpacity(p);
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const k = designOn ? Math.min(Math.max(1, 1 / z), 3) : 1;
  return {
    '--egd-reveal-progress': p.toFixed(4),
    '--egd-reveal-surround': s.toFixed(4),
    '--egd-reveal-edge-pct': `${Math.round(p * 100)}%`,
    '--egd-reveal-shadow-pct': `${Math.round(p * 24)}%`,
    '--egd-reveal-radius': designOn ? `${18 * k}px` : '9px',
    '--egd-reveal-header-radius': designOn ? `${17 * k}px` : '8px',
  };
}

function finiteNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveZoom(value, fallback = 1) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.max(0.001, n) : fallback;
}

/**
 * Straight-line screen-space interpolation between two camera poses using
 * exponential scale + cubic deceleration. Zero drift, zero bounce.
 */
export function interpolateRevealCamera(fromCamera, toCamera, t) {
  const u = easeOutDecel(t);
  const fromZoom = positiveZoom(fromCamera?.zoom, 1);
  const toZoom = positiveZoom(toCamera?.zoom, 1);
  const zoom = fromZoom * Math.pow(toZoom / fromZoom, u);
  const s = Math.abs(toZoom - fromZoom) > 1e-6
    ? (zoom - fromZoom) / (toZoom - fromZoom)
    : u;
  const fromX = finiteNum(fromCamera?.pan?.x, 0);
  const fromY = finiteNum(fromCamera?.pan?.y, 0);
  const toX = finiteNum(toCamera?.pan?.x, 0);
  const toY = finiteNum(toCamera?.pan?.y, 0);
  return {
    pan: { x: fromX + (toX - fromX) * s, y: fromY + (toY - fromY) * s },
    zoom,
  };
}

/**
 * Computes the Desk safe viewport rect even while 4-sided chrome is display:none
 * during focus mode, falling back to canonical Desk chrome insets.
 */
export function computeDeskSafeRect({ viewport, railRect, dockRect, bagRect, margin = 24, cardBarRow = 0 } = {}) {
  const m = Number.isFinite(margin) && margin >= 0 ? margin : 24;
  const rawVw = finiteNum(viewport?.width, 0);
  const rawVh = finiteNum(viewport?.height, 0);
  const vw = Math.max(320, rawVw > 0 ? rawVw : 1280);
  const vh = Math.max(240, rawVh > 0 ? rawVh : 776);
  const hasRail = Number.isFinite(railRect?.height) && railRect.height > 0 && Number.isFinite(railRect?.bottom);
  const hasDock = Number.isFinite(dockRect?.height) && dockRect.height > 0 && Number.isFinite(dockRect?.top);
  const hasBag = Number.isFinite(bagRect?.width) && bagRect.width > 0 && Number.isFinite(bagRect?.right);
  const belowRail = Math.max(m, finiteNum(cardBarRow, 0));
  let top = hasRail ? Math.max(m, railRect.bottom + belowRail) : 52 + belowRail;
  let bottom = hasDock ? Math.min(vh - m, dockRect.top - m) : vh - 58 - m;
  let left = hasBag ? Math.max(m, bagRect.right + m) : 123 + m;
  let right = Math.max(left + 1, vw - m);
  if (right <= left + 40) {
    left = m;
    right = Math.max(left + 1, vw - m);
  }
  if (bottom <= top + 40) {
    top = m;
    bottom = Math.max(top + 1, vh - m);
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Resolves the programmatic reveal target camera (for Esc / enterLocalDesk).
 * Ensures the card always zooms out past the 88% chrome reveal threshold unless
 * returning to an explicit non-initial previousCamera already in Desk range.
 */
export function computeRevealTargetCamera({
  focusCamera, deskFitCamera, preferredCamera = null, viewport, maxRatio = REVEAL_TARGET_MAX_RATIO,
} = {}) {
  const focusZoom = positiveZoom(focusCamera?.zoom, 1);
  if (preferredCamera && Number.isFinite(preferredCamera.zoom) && preferredCamera.zoom > 0
      && preferredCamera.zoom <= focusZoom * CHROME_REVEAL_RATIO) {
    return {
      pan: { x: finiteNum(preferredCamera.pan?.x, 0), y: finiteNum(preferredCamera.pan?.y, 0) },
      zoom: preferredCamera.zoom,
    };
  }
  const base = deskFitCamera && Number.isFinite(deskFitCamera.zoom) && deskFitCamera.zoom > 0
    ? { pan: { x: finiteNum(deskFitCamera.pan?.x, 0), y: finiteNum(deskFitCamera.pan?.y, 0) }, zoom: deskFitCamera.zoom }
    : { pan: { x: finiteNum(focusCamera?.pan?.x, 0), y: finiteNum(focusCamera?.pan?.y, 0) }, zoom: focusZoom };
  const safeRatio = Number.isFinite(maxRatio) && maxRatio > 0 && maxRatio < 1 ? maxRatio : REVEAL_TARGET_MAX_RATIO;
  const capZoom = focusZoom * safeRatio;
  if (base.zoom <= capZoom) return base;
  const rawVw = finiteNum(viewport?.width, 0);
  const rawVh = finiteNum(viewport?.height, 0);
  const cx = (rawVw > 0 ? rawVw : 1280) / 2;
  const cy = (rawVh > 0 ? rawVh : 776) / 2;
  const ratio = capZoom / base.zoom;
  return {
    pan: { x: cx - (cx - base.pan.x) * ratio, y: cy - (cy - base.pan.y) * ratio },
    zoom: capZoom,
  };
}

/** True when Esc should run the decelerating Desk reveal from focus mode. */
export function canEscapeTriggerReveal({
  key, composing = false, defaultPrevented = false, repeat = false,
  topKind = null, zone = 'chrome', isUrlFieldEmpty = false,
  initialBrowserFocus = false, focusMode = false, revealing = false,
} = {}) {
  if (key !== 'Escape' || composing || defaultPrevented || repeat) return false;
  if (topKind != null && topKind !== 'focus') return false;
  if (!initialBrowserFocus && !focusMode && !revealing) return false;
  if (zone === 'field' && !isUrlFieldEmpty) return false;
  return true;
}
