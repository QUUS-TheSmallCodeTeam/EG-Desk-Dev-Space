// EGDeskEdgePan: pure StarCraft-style viewport edge panning velocity math and
// lightweight rAF loop helper for card dragging across the 2D infinite canvas.
// Pure ES module: cross-realm safe, no DOM global assumptions.

import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

export const EDGE_PAN_DEFAULT_MARGIN_PX = 48;
export const EDGE_PAN_DEFAULT_MIN_SPEED_PX = 4;
export const EDGE_PAN_DEFAULT_MAX_SPEED_PX = 18;
export const EDGE_PAN_REFERENCE_FRAME_MS = 1000 / 60;
export const EDGE_PAN_MAX_FRAME_DELTA_MS = 50;
export const EDGE_PAN_MIN_ZOOM = 0.05;

function cleanZero(value) {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'symbol') return NaN;
  if (typeof value === 'string' && value.trim() === '') return NaN;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

function resolveSnapZoneKind(snapZoneActive) {
  if (snapZoneActive === true) return 'any';
  if (snapZoneActive === 'focus' || snapZoneActive === 'side-dock') return snapZoneActive;
  if (snapZoneActive && typeof snapZoneActive === 'object') {
    if (snapZoneActive.zone === 'focus' || snapZoneActive.zone === 'side-dock') {
      return snapZoneActive.zone;
    }
  }
  return null;
}

function edgeSpeedForDepth(depth, marginPx, minSpeedPx, maxSpeedPx) {
  if (depth <= 0 || marginPx <= 0) return 0;
  const t = clamp(depth / marginPx, 0, 1);
  // Smooth ease-in blend: gentle precision near outer edge, brisk glide at border.
  const eased = 0.35 * t + 0.65 * t * t;
  return minSpeedPx + (maxSpeedPx - minSpeedPx) * eased;
}

function zeroVelocity(yieldedToSnap = false) {
  return {
    dxPan: 0,
    dyPan: 0,
    dxWorld: 0,
    dyWorld: 0,
    active: false,
    yieldedToSnap,
    edges: { left: false, right: false, top: false, bottom: false },
  };
}

/**
 * Computes per-frame viewport pan delta (screen px) and matching world-space
 * dragged-card offset (-dxPan / zoom, -dyPan / zoom) so the dragged card stays
 * locked under the cursor during StarCraft-style edge panning.
 *
 * Canvas transform convention:
 *   screen = pan + world * zoom
 * Dragging near the right edge pans the camera left (dxPan < 0) to reveal +worldX,
 * so the dragged card moves +dxWorld = -dxPan / zoom to stay under the pointer.
 */
export function computeEdgePanVelocity(opts = {}) {
  const {
    clientX,
    clientY,
    viewportWidth,
    viewportHeight,
    zoom = 1,
    snapZoneActive = null,
    edgeMarginPx = EDGE_PAN_DEFAULT_MARGIN_PX,
    minSpeedPx = EDGE_PAN_DEFAULT_MIN_SPEED_PX,
    maxSpeedPx = EDGE_PAN_DEFAULT_MAX_SPEED_PX,
    frameDeltaMs = EDGE_PAN_REFERENCE_FRAME_MS,
    maxFrameDeltaMs = EDGE_PAN_MAX_FRAME_DELTA_MS,
  } = opts && typeof opts === 'object' ? opts : {};
  const snapKind = resolveSnapZoneKind(snapZoneActive);
  if (snapKind !== null) {
    return zeroVelocity(true);
  }

  const x = toFiniteNumber(clientX);
  const y = toFiniteNumber(clientY);
  const vw = toFiniteNumber(viewportWidth);
  const vh = toFiniteNumber(viewportHeight);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vw) || !Number.isFinite(vh)) {
    return zeroVelocity(false);
  }
  if (vw <= 0 || vh <= 0) return zeroVelocity(false);

  const rawMargin = toFiniteNumber(edgeMarginPx);
  const margin = Math.min(
    Number.isFinite(rawMargin) && rawMargin > 0 ? rawMargin : EDGE_PAN_DEFAULT_MARGIN_PX,
    Math.min(vw, vh) * 0.45,
  );
  const parsedMin = toFiniteNumber(minSpeedPx);
  const parsedMax = toFiniteNumber(maxSpeedPx);
  const parsedZoom = toFiniteNumber(zoom);
  const parsedMaxDt = toFiniteNumber(maxFrameDeltaMs);
  const parsedDt = toFiniteNumber(frameDeltaMs);
  const rawMin = Number.isFinite(parsedMin) ? Math.max(0, parsedMin) : EDGE_PAN_DEFAULT_MIN_SPEED_PX;
  const rawMax = Number.isFinite(parsedMax) ? Math.max(rawMin, parsedMax) : Math.max(rawMin, EDGE_PAN_DEFAULT_MAX_SPEED_PX);
  const safeZoom = Number.isFinite(parsedZoom) && parsedZoom > 0
    ? Math.max(EDGE_PAN_MIN_ZOOM, parsedZoom)
    : 1;

  const maxDt = Number.isFinite(parsedMaxDt) && parsedMaxDt > 0
    ? parsedMaxDt
    : EDGE_PAN_MAX_FRAME_DELTA_MS;
  const rawDt = Number.isFinite(parsedDt) ? parsedDt : EDGE_PAN_REFERENCE_FRAME_MS;
  const clampedDt = clamp(rawDt, 0, maxDt);
  if (clampedDt <= 0) return zeroVelocity(false);

  const frameScale = clampedDt / EDGE_PAN_REFERENCE_FRAME_MS;
  const maxStepPx = rawMax * (maxDt / EDGE_PAN_REFERENCE_FRAME_MS);

  const leftDepth = margin - x;
  const rightDepth = x - (vw - margin);
  const topDepth = margin - y;
  const bottomDepth = y - (vh - margin);

  let rawDx = 0;
  let rawDy = 0;
  const edges = { left: false, right: false, top: false, bottom: false };

  if (leftDepth > 0 && leftDepth >= rightDepth) {
    rawDx = edgeSpeedForDepth(leftDepth, margin, rawMin, rawMax);
    edges.left = true;
  } else if (rightDepth > 0) {
    rawDx = -edgeSpeedForDepth(rightDepth, margin, rawMin, rawMax);
    edges.right = true;
  }

  if (topDepth > 0 && topDepth >= bottomDepth) {
    rawDy = edgeSpeedForDepth(topDepth, margin, rawMin, rawMax);
    edges.top = true;
  } else if (bottomDepth > 0) {
    rawDy = -edgeSpeedForDepth(bottomDepth, margin, rawMin, rawMax);
    edges.bottom = true;
  }

  const rawScaledDx = rawDx * frameScale;
  const rawScaledDy = rawDy * frameScale;
  const safeMaxStep = Number.isFinite(maxStepPx) ? maxStepPx : EDGE_PAN_DEFAULT_MAX_SPEED_PX * (EDGE_PAN_MAX_FRAME_DELTA_MS / EDGE_PAN_REFERENCE_FRAME_MS);
  const clampedDx = Number.isFinite(rawScaledDx) ? clamp(rawScaledDx, -safeMaxStep, safeMaxStep) : 0;
  const clampedDy = Number.isFinite(rawScaledDy) ? clamp(rawScaledDy, -safeMaxStep, safeMaxStep) : 0;
  const dxPan = cleanZero(clampedDx);
  const dyPan = cleanZero(clampedDy);
  const rawDxWorld = dxPan === 0 ? 0 : -dxPan / safeZoom;
  const rawDyWorld = dyPan === 0 ? 0 : -dyPan / safeZoom;
  const dxWorld = Number.isFinite(rawDxWorld) ? cleanZero(rawDxWorld) : 0;
  const dyWorld = Number.isFinite(rawDyWorld) ? cleanZero(rawDyWorld) : 0;
  const safeDxPan = Number.isFinite(rawDxWorld) ? dxPan : 0;
  const safeDyPan = Number.isFinite(rawDyWorld) ? dyPan : 0;
  const active = safeDxPan !== 0 || safeDyPan !== 0;

  return {
    dxPan: safeDxPan,
    dyPan: safeDyPan,
    dxWorld,
    dyWorld,
    active,
    yieldedToSnap: false,
    edges,
  };
}

/**
 * Lightweight requestAnimationFrame controller for driving edge panning during a
 * single card move gesture. Accepts injectable timers for deterministic unit tests.
 */
export function createEdgePanLoop(opts = {}) {
  const {
    getState,
    onStep,
    requestFrame = fn => (typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame(fn)
      : setSystemTimeout(() => fn(Date.now()), 16)),
    cancelFrame = id => (typeof globalThis.cancelAnimationFrame === 'function'
      ? globalThis.cancelAnimationFrame(id)
      : clearSystemTimeout(id)),
    now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
  } = opts && typeof opts === 'object' ? opts : {};
  let rafId = null;
  let running = false;
  let lastTs = null;
  let generation = 0;

  const stop = () => {
    generation += 1;
    running = false;
    lastTs = null;
    if (rafId !== null) {
      const id = rafId;
      rafId = null;
      try { cancelFrame(id); } catch {}
    }
  };

  const scheduleNext = (expectedGen) => {
    let firedSync = false;
    const wrapped = (ts) => {
      firedSync = true;
      return tick(ts);
    };
    let nextId;
    try {
      nextId = requestFrame(wrapped);
    } catch (err) {
      if (generation === expectedGen) stop();
      throw err;
    }
    if (!firedSync && running && generation === expectedGen && rafId === null && nextId !== undefined && nextId !== null) {
      rafId = nextId;
    }
  };

  const tick = ts => {
    if (!running) return null;
    const tickGen = generation;
    rafId = null;

    let velocity;
    try {
      const rawNow = Number.isFinite(ts) ? ts : now();
      const currentTs = Number.isFinite(rawNow) ? rawNow : null;
      const frameDeltaMs = (lastTs === null || currentTs === null)
        ? EDGE_PAN_REFERENCE_FRAME_MS
        : Math.max(0, currentTs - lastTs);
      if (currentTs !== null) lastTs = currentTs;

      const input = typeof getState === 'function' ? getState() : null;
      if (!input || typeof input !== 'object') {
        stop();
        return null;
      }

      velocity = computeEdgePanVelocity({ ...input, frameDeltaMs });
      if (velocity.active && typeof onStep === 'function') {
        onStep(velocity);
      }
    } catch (err) {
      if (generation === tickGen) stop();
      throw err;
    }

    if (running && generation === tickGen && rafId === null) {
      scheduleNext(tickGen);
    }
    return velocity;
  };

  const start = () => {
    if (running) return;
    generation += 1;
    const startGen = generation;
    running = true;
    lastTs = null;
    scheduleNext(startGen);
  };

  return {
    start,
    stop,
    tick,
    isRunning: () => running,
  };
}
