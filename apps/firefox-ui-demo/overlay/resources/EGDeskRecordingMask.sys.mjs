// Lane P6a (임시 이름: EGDeskRecordingMask): window-side mask producer for
// egdesk-windows screen recording (ScreenCaptureKit). Reuses cardCoverBoxes
// (which uses EGDeskScreenshotMask.sys.mjs normalizeMaskReport &
// maskRegionInViewport) and converts window CSS coordinates into display points
// (accounting for Retina DPR, display origin, and SCDisplay bounds) before
// sending them to the bridge -> egdesk-screen-recorder stdin.
//
// Fail-safe rule (same principle as 'window' mode): if a Browser card cannot
// answer screenshotMask, is private/auth/zoomed, or mismatches viewport size,
// that card is covered whole. If mask collection or coordinate mapping itself
// fails, a cover-all fallback box (whole window or full display) is sent so no
// sensitive frame is left uncovered.

import { cardCoverBoxes, maskKey, SCREEN_RECORDING } from './EGDeskScreenRecorder.sys.mjs';
// Round 20261215 P6S-a / R2-L2: this module is read in Firefox's system scope (importESModule without { global: 'current' }), which has
// no setTimeout/clearTimeout; the defaults below use the shared system timer instead of bare globals that would throw there.
import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

// 임시 이름 (Lane P6a)
export const RECORDING_MASK_DEFAULTS = Object.freeze({
  defaultFps: 5,
  minPollMs: 100,
  maxPollMs: 1000,
  maskQueryMs: SCREEN_RECORDING.maskQueryMs,
  scaleTolerance: 0.05,
  fallbackSizePt: 32768,
  maxBoxes: 200,
});

const finite = v => typeof v === 'number' && Number.isFinite(v);
const positive = v => finite(v) && v > 0;
const nonNeg = v => finite(v) && v >= 0;

function wholeBoxCss(rect, kind) {
  return {
    x: Math.floor(rect.left),
    y: Math.floor(rect.top),
    width: Math.ceil(rect.width) + 1,
    height: Math.ceil(rect.height) + 1,
    kind,
  };
}

/**
 * Full-display fail-safe cover box in display points.
 * egdesk-screen-recorder clamps mask boxes to CVPixelBuffer bounds, so a large
 * fallback covers the entire captured display even if display bounds are unknown.
 */
export function fullDisplayFallbackBox(displayInfo = null, windowMetrics = null) {
  const width = positive(displayInfo?.width)
    ? Math.ceil(displayInfo.width)
    : positive(windowMetrics?.screen?.width)
      ? Math.ceil(windowMetrics.screen.width)
      : RECORDING_MASK_DEFAULTS.fallbackSizePt;
  const height = positive(displayInfo?.height)
    ? Math.ceil(displayInfo.height)
    : positive(windowMetrics?.screen?.height)
      ? Math.ceil(windowMetrics.screen.height)
      : RECORDING_MASK_DEFAULTS.fallbackSizePt;
  return { x: 0, y: 0, width, height };
}

/**
 * Computes the CSS-pixel -> display-point transform for the Desk window.
 *
 * macOS ScreenCaptureKit captures a display in display points (SCDisplay.width
 * x SCDisplay.height) scaled by --scale. In Firefox on macOS:
 * - mozInnerScreenX/Y give the viewport top-left in CSS screen coordinates.
 * - screen.left/top give the current display's origin in CSS screen coordinates.
 * - On standard 1x/2x Retina displays, display.width / screen.width === 1;
 *   if Gecko reports backing pixels or custom chrome zoom, display.width / screen.width
 *   adjusts automatically. A non-uniform X/Y scale mismatch fails closed.
 */
export function computeDisplayTransform(windowMetrics, displayInfo = null) {
  if (!windowMetrics || typeof windowMetrics !== 'object') {
    return { ok: false, reason: 'missing-window-metrics' };
  }
  const { innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio, screen } = windowMetrics;
  if (!positive(innerWidth) || !positive(innerHeight)) {
    return { ok: false, reason: 'invalid-window-size' };
  }
  const dpr = positive(devicePixelRatio) ? devicePixelRatio : null;
  if (dpr === null) {
    return { ok: false, reason: 'invalid-dpr' };
  }

  let originX = null;
  let originY = null;
  if (finite(windowMetrics.mozInnerScreenX) && finite(windowMetrics.mozInnerScreenY)) {
    originX = windowMetrics.mozInnerScreenX;
    originY = windowMetrics.mozInnerScreenY;
  } else if (finite(windowMetrics.screenX) && finite(windowMetrics.screenY)) {
    const padX = positive(outerWidth) && outerWidth >= innerWidth ? Math.round((outerWidth - innerWidth) / 2) : 0;
    const padY = positive(outerHeight) && outerHeight >= innerHeight ? (outerHeight - innerHeight) : 0;
    originX = windowMetrics.screenX + padX;
    originY = windowMetrics.screenY + padY;
  } else {
    return { ok: false, reason: 'invalid-window-origin' };
  }

  const screenLeft = finite(screen?.left) ? screen.left : 0;
  const screenTop = finite(screen?.top) ? screen.top : 0;
  const sw = screen?.width;
  const sh = screen?.height;

  let displayWidth;
  let displayHeight;
  let sx;
  let sy;

  if (displayInfo && typeof displayInfo === 'object') {
    if (!positive(displayInfo.width) || !positive(displayInfo.height)) {
      return { ok: false, reason: 'invalid-display-info' };
    }
    if (!positive(sw) || !positive(sh)) {
      return { ok: false, reason: 'invalid-screen-size' };
    }
    displayWidth = displayInfo.width;
    displayHeight = displayInfo.height;
    const rx = displayWidth / sw;
    const ry = displayHeight / sh;
    if (!positive(rx) || !positive(ry) || Math.abs(rx - ry) > RECORDING_MASK_DEFAULTS.scaleTolerance) {
      return { ok: false, reason: 'display-scale-mismatch' };
    }
    sx = rx;
    sy = ry;
  } else {
    if (!positive(sw) || !positive(sh)) {
      return { ok: false, reason: 'invalid-screen-size' };
    }
    displayWidth = sw;
    displayHeight = sh;
    sx = 1;
    sy = 1;
  }

  // Outward safety padding in display points (accounts for subpixel layout & Retina scaling).
  const padPt = Math.max(1, Math.ceil(Math.max(sx, sy)));

  // Compute the window's own display box for whole-window fail-safe fallback.
  const winCssLeft = finite(windowMetrics.screenX) ? windowMetrics.screenX : originX;
  const winCssTop = finite(windowMetrics.screenY) ? windowMetrics.screenY : originY;
  const winCssW = positive(outerWidth) ? outerWidth : innerWidth;
  const winCssH = positive(outerHeight) ? outerHeight : innerHeight;
  const wx0 = Math.max(0, Math.floor((winCssLeft - screenLeft) * sx) - padPt);
  const wy0 = Math.max(0, Math.floor((winCssTop - screenTop) * sy) - padPt);
  const wx1 = Math.min(Math.ceil(displayWidth), Math.ceil(((winCssLeft - screenLeft) + winCssW) * sx) + padPt);
  const wy1 = Math.min(Math.ceil(displayHeight), Math.ceil(((winCssTop - screenTop) + winCssH) * sy) + padPt);
  const windowBox = wx1 > wx0 && wy1 > wy0
    ? { x: wx0, y: wy0, width: wx1 - wx0, height: wy1 - wy0 }
    : fullDisplayFallbackBox(displayInfo, windowMetrics);

  return {
    ok: true,
    originX,
    originY,
    screenLeft,
    screenTop,
    innerWidth,
    innerHeight,
    displayWidth,
    displayHeight,
    sx,
    sy,
    dpr,
    padPt,
    windowBox,
  };
}

/**
 * Converts window-viewport CSS boxes [{x, y, width, height}] into display-point
 * boxes for egdesk-screen-recorder stdin.
 *
 * Fail-safe: any invalid transform or malformed box returns { ok: false,
 * fallback: true, reason, boxes: [coverAllBox] }.
 */
export function cssBoxesToDisplayBoxes(cssBoxes, windowMetrics, displayInfo = null) {
  const geo = computeDisplayTransform(windowMetrics, displayInfo);
  if (!geo.ok) {
    return {
      ok: false,
      fallback: true,
      reason: geo.reason,
      boxes: [fullDisplayFallbackBox(displayInfo, windowMetrics)],
    };
  }
  if (!Array.isArray(cssBoxes)) {
    return {
      ok: false,
      fallback: true,
      reason: 'invalid-box-list',
      boxes: [geo.windowBox],
    };
  }
  const out = [];
  for (const box of cssBoxes) {
    if (!box || typeof box !== 'object' || !finite(box.x) || !finite(box.y) || !nonNeg(box.width) || !nonNeg(box.height)) {
      return {
        ok: false,
        fallback: true,
        reason: 'invalid-box',
        boxes: [geo.windowBox],
      };
    }
    // Clip to visible window viewport first.
    const vx0 = Math.max(0, box.x);
    const vy0 = Math.max(0, box.y);
    const vx1 = Math.min(geo.innerWidth, box.x + box.width);
    const vy1 = Math.min(geo.innerHeight, box.y + box.height);
    if (vx1 <= vx0 || vy1 <= vy0) continue;

    const dx0 = ((geo.originX - geo.screenLeft) + vx0) * geo.sx;
    const dy0 = ((geo.originY - geo.screenTop) + vy0) * geo.sy;
    const dx1 = ((geo.originX - geo.screenLeft) + vx1) * geo.sx;
    const dy1 = ((geo.originY - geo.screenTop) + vy1) * geo.sy;

    const x0 = Math.max(0, Math.floor(dx0) - geo.padPt);
    const y0 = Math.max(0, Math.floor(dy0) - geo.padPt);
    const x1 = Math.min(Math.ceil(geo.displayWidth), Math.ceil(dx1) + geo.padPt);
    const y1 = Math.min(Math.ceil(geo.displayHeight), Math.ceil(dy1) + geo.padPt);
    if (x1 > x0 && y1 > y0) {
      out.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    }
    if (out.length >= RECORDING_MASK_DEFAULTS.maxBoxes) {
      // Too many individual boxes: cover the whole window fail-safely so nothing is dropped past the cap.
      return {
        ok: false,
        fallback: true,
        reason: 'box-limit-exceeded',
        boxes: [geo.windowBox],
      };
    }
  }
  return { ok: true, fallback: false, reason: null, boxes: out, windowBox: geo.windowBox };
}

function withTimeout(promise, ms, setTimer, clearTimer) {
  return new Promise((resolve, reject) => {
    const timer = setTimer(() => reject(new Error('mask-query-timeout')), ms);
    Promise.resolve(promise).then(
      v => { clearTimer(timer); resolve(v); },
      e => { clearTimer(timer); reject(e); },
    );
  });
}

/**
 * Collects window-viewport CSS mask boxes for all visible Browser cards (via
 * existing screenshotMask actor query + cardCoverBoxes) and sensitive chrome fields.
 */
export async function collectWindowMaskBoxes({
  frames,
  chromeCovers,
  setTimer = setSystemTimeout,
  clearTimer = clearSystemTimeout,
  maskQueryMs = RECORDING_MASK_DEFAULTS.maskQueryMs,
} = {}) {
  const frameList = typeof frames === 'function' ? frames() : [];
  if (!Array.isArray(frameList)) throw new Error('frames-unavailable');
  const answers = await Promise.all(frameList.map(async frame => {
    if (frame?.cover || typeof frame?.query !== 'function') return cardCoverBoxes(frame, null);
    let answer = null;
    try {
      answer = await withTimeout(frame.query(), maskQueryMs, setTimer, clearTimer);
    } catch {}
    return cardCoverBoxes(frame, answer);
  }));
  const boxes = [];
  for (const answer of answers) {
    if (answer.reason === 'no-rect') throw new Error('frame-rect-unavailable');
    boxes.push(...answer.boxes);
  }
  const chromeList = typeof chromeCovers === 'function' ? chromeCovers() : [];
  if (!Array.isArray(chromeList)) throw new Error('chrome-covers-unavailable');
  for (const rect of chromeList) {
    if (!rect || typeof rect !== 'object' || !finite(rect.left) || !finite(rect.top) || !nonNeg(rect.width) || !nonNeg(rect.height)) {
      throw new Error('invalid-chrome-cover');
    }
    if (rect.width > 0 && rect.height > 0) {
      boxes.push(wholeBoxCss(rect, 'chrome-field'));
    }
  }
  const wholeCards = answers.filter(a => a.whole).length;
  return { boxes, wholeCards };
}

export function displayBoxesKey(boxes, fallback = false) {
  const list = Array.isArray(boxes) ? boxes : [];
  return `${fallback ? 'F:' : 'N:'}${maskKey(list.map(b => ({ ...b, kind: '' })))}`;
}

/**
 * Reads standard Gecko window geometry metrics for coordinate conversion.
 */
export function readWindowMetrics(win) {
  if (!win) return null;
  return {
    screenX: win.screenX,
    screenY: win.screenY,
    mozInnerScreenX: win.mozInnerScreenX,
    mozInnerScreenY: win.mozInnerScreenY,
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    outerWidth: win.outerWidth,
    outerHeight: win.outerHeight,
    devicePixelRatio: win.devicePixelRatio,
    screen: win.screen ? {
      left: win.screen.left,
      top: win.screen.top,
      width: win.screen.width,
      height: win.screen.height,
    } : null,
  };
}

/**
 * createRecordingMaskProducer(deps) -> { start, stop, collectInitialMask, active, status }
 * Temporary name (임시 이름, Lane P6a).
 */
export function createRecordingMaskProducer(deps = {}) {
  const win = deps.window;
  const setTimer = deps.setTimeout || (typeof win?.setTimeout === 'function' ? win.setTimeout.bind(win) : setSystemTimeout);
  const clearTimer = deps.clearTimeout || (typeof win?.clearTimeout === 'function' ? win.clearTimeout.bind(win) : clearSystemTimeout);
  const getMetrics = deps.windowMetrics || (() => readWindowMetrics(win));
  const maskQueryMs = positive(deps.maskQueryMs) ? deps.maskQueryMs : RECORDING_MASK_DEFAULTS.maskQueryMs;

  let session = null;

  async function computeNow(displayInfo = null) {
    let metrics = null;
    try {
      metrics = getMetrics();
    } catch {
      return { ok: false, fallback: true, reason: 'metrics-failed', boxes: [fullDisplayFallbackBox(displayInfo, null)] };
    }
    let collected;
    try {
      collected = await collectWindowMaskBoxes({
        frames: deps.frames,
        chromeCovers: deps.chromeCovers,
        setTimer,
        clearTimer,
        maskQueryMs,
      });
    } catch {
      const geo = computeDisplayTransform(metrics, displayInfo);
      return {
        ok: false,
        fallback: true,
        reason: 'mask-collection-failed',
        boxes: [geo.ok ? geo.windowBox : fullDisplayFallbackBox(displayInfo, metrics)],
      };
    }
    return cssBoxesToDisplayBoxes(collected.boxes, metrics, displayInfo);
  }

  async function collectInitialMask(displayInfo = null) {
    const res = await computeNow(displayInfo);
    return {
      boxes: res.boxes,
      fallback: res.fallback === true,
      reason: res.reason ?? null,
    };
  }

  async function tick(s) {
    if (s !== session || !s.running) return;
    if (s.busy) return;
    if (s.timer != null) {
      clearTimer(s.timer);
      s.timer = null;
    }
    s.busy = true;
    try {
      const res = await computeNow(s.display);
      if (s !== session || !s.running) return;
      // Union with previous tick's boxes on non-fallback transitions so a moving
      // sensitive field never shows uncovered for a frame. If the union exceeds maxBoxes,
      // fail closed to a whole-window cover rather than truncating boxes.
      let boxesToSend = res.boxes;
      let effectiveFallback = res.fallback === true;
      let effectiveReason = res.reason || 'mask-failed';
      let unionApplied = false;
      if (!effectiveFallback && s.prevBoxes.length > 0) {
        const curKey = displayBoxesKey(res.boxes, false);
        const prevKey = displayBoxesKey(s.prevBoxes, false);
        if (curKey !== prevKey) {
          if (res.boxes.length + s.prevBoxes.length > RECORDING_MASK_DEFAULTS.maxBoxes) {
            boxesToSend = [res.windowBox || fullDisplayFallbackBox(s.display, null)];
            effectiveFallback = true;
            effectiveReason = 'box-limit-exceeded';
          } else {
            boxesToSend = res.boxes.concat(s.prevBoxes);
          }
          unionApplied = true;
        }
      }
      const nextKey = displayBoxesKey(boxesToSend, effectiveFallback);
      const shouldSend = !s.sentOnce || nextKey !== s.lastSentKey || effectiveFallback !== s.lastFallback;
      s.prevBoxes = res.fallback ? [] : res.boxes;
      if (shouldSend) {
        const payload = {
          id: s.id,
          state: 'mask',
          boxes: boxesToSend,
          ...(effectiveFallback ? { fallback: true, reason: effectiveReason } : {}),
        };
        try {
          await deps.report?.(payload);
          s.sentOnce = true;
          s.lastSentKey = nextKey;
          s.lastFallback = effectiveFallback;
          s.reportsSent += 1;
          if (effectiveFallback) s.fallbackCount += 1;
        } catch {}
      }
      if (unionApplied) {
        // Schedule a quick settle tick so stale previous boxes clear once the move completes.
        s.needsSettle = true;
      } else {
        s.needsSettle = false;
      }
    } finally {
      s.busy = false;
      if (s === session && s.running) {
        if (s.timer != null) clearTimer(s.timer);
        s.timer = setTimer(() => { s.timer = null; return tick(s); }, s.pollMs);
      }
    }
  }

  function start({ id, display = null, fps = RECORDING_MASK_DEFAULTS.defaultFps } = {}) {
    if (!id || typeof id !== 'string') return false;
    stop();
    const rate = positive(fps) ? fps : RECORDING_MASK_DEFAULTS.defaultFps;
    const pollMs = Math.max(
      RECORDING_MASK_DEFAULTS.minPollMs,
      Math.min(RECORDING_MASK_DEFAULTS.maxPollMs, Math.round(1000 / rate)),
    );
    const s = {
      id,
      display,
      pollMs,
      running: true,
      busy: false,
      sentOnce: false,
      lastSentKey: null,
      lastFallback: false,
      prevBoxes: [],
      needsSettle: false,
      reportsSent: 0,
      fallbackCount: 0,
      timer: null,
      onResize: null,
    };
    session = s;
    if (win && typeof win.addEventListener === 'function') {
      s.onResize = () => { if (s === session && s.running && !s.busy) void tick(s); };
      try { win.addEventListener('resize', s.onResize); } catch {}
    }
    // Kick off immediately so the first verified mask reaches stdin right away.
    s.timer = setTimer(() => { s.timer = null; return tick(s); }, 0);
    return true;
  }

  function stop() {
    if (!session) return false;
    const s = session;
    s.running = false;
    if (s.timer != null) {
      clearTimer(s.timer);
      s.timer = null;
    }
    if (s.onResize && win && typeof win.removeEventListener === 'function') {
      try { win.removeEventListener('resize', s.onResize); } catch {}
    }
    session = null;
    return true;
  }

  const active = () => Boolean(session && session.running);
  const status = () => (session ? {
    id: session.id,
    running: session.running,
    reportsSent: session.reportsSent,
    fallbackCount: session.fallbackCount,
    lastFallback: session.lastFallback,
  } : null);

  return { start, stop, collectInitialMask, active, status };
}
