// EGDeskPreziTour: pure Prezi-style multi-level spatial zoom choreography,
// hierarchy path model (Desk -> Board -> Entity Frame -> Card -> Detail),
// and smooth cubic Bezier SVG connector geometry for spatial links.
// Pure ES module: cross-realm safe (no built-in instanceof checks, no DOM globals
// required for pure math helpers).

export const PREZI_DEFAULT_MIN_ZOOM = 0.22;
export const PREZI_DEFAULT_MAX_ZOOM = 2.0;
export const PREZI_DEFAULT_MIN_DURATION_MS = 280;
export const PREZI_DEFAULT_MAX_DURATION_MS = 780;
export const PREZI_DEFAULT_DURATION_MS = 520;
export const PREZI_PHASE_OUT_END = 0.32;
export const PREZI_PHASE_PAN_END = 0.68;

export const PREZI_HIERARCHY_LEVELS = Object.freeze([
  'desk',
  'board',
  'entity-frame',
  'card',
  'detail',
]);

export const PREZI_HIERARCHY_LABELS = Object.freeze({
  desk: '책상',
  board: '보드',
  'entity-frame': '엔티티 프레임',
  card: '카드',
  detail: '세부 영역',
});

export const PREZI_LEVEL_ZOOM_BANDS = Object.freeze({
  desk: Object.freeze({ min: 0.15, max: 0.35, ideal: 0.28 }),
  board: Object.freeze({ min: 0.35, max: 0.58, ideal: 0.46 }),
  'entity-frame': Object.freeze({ min: 0.58, max: 0.84, ideal: 0.72 }),
  card: Object.freeze({ min: 0.84, max: 1.35, ideal: 1.0 }),
  detail: Object.freeze({ min: 1.35, max: 2.2, ideal: 1.55 }),
});

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

/**
 * Standard easeInOutCubic easing curve (t in [0, 1] -> [0, 1]).
 * Strictly monotonic with smooth acceleration and deceleration (zero overshoot).
 */
export function easeInOutCubic(t) {
  if (!isFiniteNum(t) || t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5
    ? 4 * t * t * t
    : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function normalizePreziViewport(viewport) {
  const left = isFiniteNum(viewport?.left) ? viewport.left : 0;
  const top = isFiniteNum(viewport?.top) ? viewport.top : 0;
  const width = isFiniteNum(viewport?.width) && viewport.width > 0 ? viewport.width : 1440;
  const height = isFiniteNum(viewport?.height) && viewport.height > 0 ? viewport.height : 900;
  return {
    left,
    top,
    width,
    height,
    centerX: left + width / 2,
    centerY: top + height / 2,
  };
}

const PREZI_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const PREZI_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const PREZI_SECRET_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b|\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{16,})\b|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|secret)\s*[:=]\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const PREZI_KO_SECRET_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|비밀\s*키|보안\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function safePreziStr(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined || typeof v === 'symbol') return '';
  try { return String(v); } catch { return ''; }
}

function sanitizePreziLabel(raw) {
  let out = safePreziStr(raw)
    .replace(PREZI_UNSAFE_CTRL_RE, ' ')
    .replace(PREZI_LONE_SURROGATE_RE, '')
    .replace(PREZI_SECRET_RE, '[REDACTED]');
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(PREZI_KO_SECRET_RE, '$1$2 [REDACTED]');
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(PREZI_KO_SECRET_RE, '$1$2 [REDACTED]');
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function normalizePreziCamera(camera, opts) {
  if (!camera || typeof camera !== 'object') return null;
  const { minZoom = PREZI_DEFAULT_MIN_ZOOM, maxZoom = PREZI_DEFAULT_MAX_ZOOM } = opts && typeof opts === 'object' ? opts : {};
  const safeMinZoom = isFiniteNum(minZoom) && minZoom > 0 ? minZoom : PREZI_DEFAULT_MIN_ZOOM;
  const safeMaxZoom = isFiniteNum(maxZoom) && maxZoom >= safeMinZoom ? maxZoom : Math.max(safeMinZoom, PREZI_DEFAULT_MAX_ZOOM);
  const panX = isFiniteNum(camera.pan?.x) ? camera.pan.x : (isFiniteNum(camera.x) ? camera.x : null);
  const panY = isFiniteNum(camera.pan?.y) ? camera.pan.y : (isFiniteNum(camera.y) ? camera.y : null);
  const rawZoom = isFiniteNum(camera.zoom) && camera.zoom > 0 ? camera.zoom : null;
  if (panX === null || panY === null || rawZoom === null) return null;
  const zoom = clamp(rawZoom, safeMinZoom, safeMaxZoom);
  return {
    pan: { x: panX, y: panY },
    zoom,
  };
}

export function cameraToWorldCenter(camera, viewport) {
  const vp = normalizePreziViewport(viewport);
  const cam = normalizePreziCamera(camera, { minZoom: 0.01, maxZoom: 100 });
  if (!cam) return { x: 0, y: 0 };
  return {
    x: (vp.centerX - cam.pan.x) / cam.zoom,
    y: (vp.centerY - cam.pan.y) / cam.zoom,
  };
}

export function worldCenterToCamera(worldCenter, zoom, viewport) {
  const vp = normalizePreziViewport(viewport);
  const safeZoom = isFiniteNum(zoom) && zoom > 0 ? zoom : 1;
  const wx = isFiniteNum(worldCenter?.x) ? worldCenter.x : 0;
  const wy = isFiniteNum(worldCenter?.y) ? worldCenter.y : 0;
  return {
    pan: {
      x: vp.centerX - wx * safeZoom,
      y: vp.centerY - wy * safeZoom,
    },
    zoom: safeZoom,
  };
}

function normalizeRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const x = isFiniteNum(rect.x) ? rect.x : (isFiniteNum(rect.left) ? rect.left : null);
  const y = isFiniteNum(rect.y) ? rect.y : (isFiniteNum(rect.top) ? rect.top : null);
  const width = isFiniteNum(rect.width) ? rect.width : null;
  const height = isFiniteNum(rect.height) ? rect.height : null;
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0 || !isFiniteNum(x + width) || !isFiniteNum(y + height)) {
    return null;
  }
  return { x, y, width, height };
}

/**
 * Computes a target camera pose that frames a world-space rect cleanly within viewport.
 */
export function computeRectFramingCamera(rect, viewport, opts) {
  const {
    paddingPx = 48,
    minZoom = PREZI_DEFAULT_MIN_ZOOM,
    maxZoom = 1.25,
    preferredZoom = null,
  } = opts && typeof opts === 'object' ? opts : {};
  const r = normalizeRect(rect);
  if (!r) return null;
  const vp = normalizePreziViewport(viewport);
  const safeMinZoom = isFiniteNum(minZoom) && minZoom > 0 ? minZoom : PREZI_DEFAULT_MIN_ZOOM;
  const safeMaxZoom = isFiniteNum(maxZoom) && maxZoom >= safeMinZoom ? maxZoom : Math.max(safeMinZoom, 1.25);
  const pad = Math.max(0, isFiniteNum(paddingPx) ? paddingPx : 48);
  const availW = Math.max(80, vp.width - pad * 2);
  const availH = Math.max(80, vp.height - pad * 2);
  const fitZoom = Math.min(availW / r.width, availH / r.height);
  if (!isFiniteNum(fitZoom) || fitZoom <= 0) return null;
  const targetZoom = isFiniteNum(preferredZoom) && preferredZoom > 0
    ? clamp(Math.min(preferredZoom, fitZoom), safeMinZoom, safeMaxZoom)
    : clamp(fitZoom, safeMinZoom, safeMaxZoom);
  const center = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  if (!isFiniteNum(center.x) || !isFiniteNum(center.y)) return null;
  const cam = worldCenterToCamera(center, targetZoom, vp);
  const panX = round2(cam.pan.x);
  const panY = round2(cam.pan.y);
  const zoom = round3(cam.zoom);
  if (!isFiniteNum(panX) || !isFiniteNum(panY) || !isFiniteNum(zoom) || zoom <= 0) return null;
  return {
    pan: { x: panX, y: panY },
    zoom,
  };
}

/**
 * Pure 3-phase Prezi parabolic zoom arc planner:
 *   Phase 1 (zoom-out): gentle zoom-out from start altitude toward overview apex
 *   Phase 2 (pan):      curved lateral pan across the overview altitude
 *   Phase 3 (zoom-in):  smooth zoom-in descending into the target Entity Frame / Card / Sub-region
 *
 * Under `reducedMotion: true`, collapses deterministically to an instant cut (`durationMs: 0`).
 */
export function planPreziCameraArc(opts) {
  const {
    fromCamera,
    toCamera,
    viewport,
    reducedMotion = false,
    minZoom = PREZI_DEFAULT_MIN_ZOOM,
    maxZoom = PREZI_DEFAULT_MAX_ZOOM,
    durationMs = null,
    minDurationMs = PREZI_DEFAULT_MIN_DURATION_MS,
    maxDurationMs = PREZI_DEFAULT_MAX_DURATION_MS,
    apexZoomOverride = null,
    curveArcRatio = 0.08,
  } = opts && typeof opts === 'object' ? opts : {};
  const safeMinZoom = isFiniteNum(minZoom) && minZoom > 0 ? minZoom : PREZI_DEFAULT_MIN_ZOOM;
  const safeMaxZoom = isFiniteNum(maxZoom) && maxZoom > safeMinZoom ? maxZoom : Math.max(safeMinZoom, PREZI_DEFAULT_MAX_ZOOM);
  const vp = normalizePreziViewport(viewport);
  const to = normalizePreziCamera(toCamera, { minZoom: safeMinZoom, maxZoom: safeMaxZoom });
  if (!to) return null;
  const from = normalizePreziCamera(fromCamera, { minZoom: safeMinZoom, maxZoom: safeMaxZoom }) || {
    pan: { x: to.pan.x, y: to.pan.y },
    zoom: to.zoom,
  };

  const fromWorld = cameraToWorldCenter(from, vp);
  const toWorld = cameraToWorldCenter(to, vp);
  if (!isFiniteNum(fromWorld.x) || !isFiniteNum(fromWorld.y) || !isFiniteNum(toWorld.x) || !isFiniteNum(toWorld.y)) {
    return null;
  }
  const dx = toWorld.x - fromWorld.x;
  const dy = toWorld.y - fromWorld.y;
  const rawDistance = Math.hypot(dx, dy);
  const overflowed = !isFiniteNum(dx) || !isFiniteNum(dy) || !isFiniteNum(rawDistance);
  const worldDistance = overflowed ? 0 : rawDistance;
  const zoomDelta = Math.abs(Math.log(to.zoom / from.zoom));

  const minEndZoom = Math.min(from.zoom, to.zoom);
  const spanScale = Math.min(vp.width, vp.height);
  const distanceSpanRatio = !overflowed && worldDistance > 0
    ? (worldDistance * minEndZoom) / Math.max(240, spanScale)
    : 0;

  // Parabolic overview dip: deeper when crossing a wide span of the Desk/Board,
  // negligible when making small local adjustments or pure in-place zooms.
  let computedApexZoom = minEndZoom;
  if (distanceSpanRatio > 0.25) {
    const overviewFitZoom = Math.min(
      vp.width / Math.max(vp.width, worldDistance * 1.45),
      vp.height / Math.max(vp.height, worldDistance * 1.45),
    );
    const dipStrength = clamp((distanceSpanRatio - 0.25) / 1.6, 0, 1);
    const targetDip = Math.min(minEndZoom * (1 - 0.42 * dipStrength), Math.max(safeMinZoom, overviewFitZoom));
    computedApexZoom = clamp(Math.min(minEndZoom, targetDip), safeMinZoom, minEndZoom);
  }
  if (isFiniteNum(apexZoomOverride) && apexZoomOverride > 0) {
    computedApexZoom = clamp(Math.min(minEndZoom, apexZoomOverride), safeMinZoom, minEndZoom);
  }

  // Gentle perpendicular arc offset so lateral pans curve organically rather than
  // feeling like rigid mechanical axis slides.
  const safeArcRatio = clamp(isFiniteNum(curveArcRatio) ? curveArcRatio : 0.08, 0, 0.25);
  const curveMagnitude = !overflowed && distanceSpanRatio > 0.25
    ? Math.min(worldDistance * safeArcRatio, 180 / Math.max(0.25, computedApexZoom))
    : 0;
  // Perpendicular unit vector biased slightly upward (-y in screen coordinates)
  let perpX = 0;
  let perpY = 0;
  if (!overflowed && worldDistance > 1 && curveMagnitude > 0) {
    const ux = dx / worldDistance;
    const uy = dy / worldDistance;
    // Choose the perpendicular direction that arches gently upward on screen
    const candA = { x: -uy, y: ux };
    const candB = { x: uy, y: -ux };
    const chosen = candA.y <= candB.y ? candA : candB;
    perpX = chosen.x * curveMagnitude;
    perpY = chosen.y * curveMagnitude;
  }

  const midX = (fromWorld.x + toWorld.x) / 2 + perpX;
  const midY = (fromWorld.y + toWorld.y) / 2 + perpY;
  const controlWorld = (!overflowed && isFiniteNum(midX) && isFiniteNum(midY))
    ? { x: midX, y: midY }
    : { x: toWorld.x, y: toWorld.y };

  const isReduced = reducedMotion === true || overflowed;
  const isTrivial = worldDistance < 1 && zoomDelta < 0.002;

  let resolvedDurationMs = 0;
  if (!isReduced && !isTrivial) {
    if (isFiniteNum(durationMs) && durationMs >= 0) {
      resolvedDurationMs = Math.round(durationMs);
    } else {
      const lo = isFiniteNum(minDurationMs) && minDurationMs >= 0 ? minDurationMs : PREZI_DEFAULT_MIN_DURATION_MS;
      const hi = isFiniteNum(maxDurationMs) && maxDurationMs >= lo ? maxDurationMs : PREZI_DEFAULT_MAX_DURATION_MS;
      const complexity = clamp(distanceSpanRatio * 0.45 + zoomDelta * 0.55, 0, 1);
      resolvedDurationMs = Math.round(lerp(lo, hi, complexity));
    }
  }

  const phases = isReduced
    ? Object.freeze([Object.freeze({ name: 'instant', start: 0, end: 1 })])
    : Object.freeze([
        Object.freeze({ name: 'zoom-out', start: 0, end: PREZI_PHASE_OUT_END }),
        Object.freeze({ name: 'pan', start: PREZI_PHASE_OUT_END, end: PREZI_PHASE_PAN_END }),
        Object.freeze({ name: 'zoom-in', start: PREZI_PHASE_PAN_END, end: 1 }),
      ]);

  const arc = {
    fromCamera: { pan: { x: from.pan.x, y: from.pan.y }, zoom: from.zoom },
    toCamera: { pan: { x: to.pan.x, y: to.pan.y }, zoom: to.zoom },
    viewport: vp,
    fromWorld,
    controlWorld,
    toWorld,
    apexZoom: round3(computedApexZoom),
    worldDistance: round2(worldDistance),
    reducedMotion: isReduced,
    durationMs: resolvedDurationMs,
    phases,
    keyframes: [],
  };

  const samplePoints = isReduced ? [0, 1] : [0, 0.25, 0.5, 0.75, 1];
  arc.keyframes = samplePoints.map(t => samplePreziArc(arc, t));
  return arc;
}

/**
 * Evaluates a planned Prezi camera arc at normalized time `t` in [0, 1] using
 * easeInOutCubic easing across its 3 trajectory phases (zoom-out -> pan -> zoom-in),
 * or returns the immediate target pose when `arc.reducedMotion` is true.
 */
export function samplePreziArc(arc, t) {
  if (!arc || typeof arc !== 'object') return null;
  const toCam = arc.toCamera;
  if (!toCam || !isFiniteNum(toCam.pan?.x) || !isFiniteNum(toCam.pan?.y) || !isFiniteNum(toCam.zoom) || toCam.zoom <= 0) {
    return null;
  }
  const toWorld = isFiniteNum(arc.toWorld?.x) && isFiniteNum(arc.toWorld?.y)
    ? arc.toWorld
    : cameraToWorldCenter(toCam, arc.viewport);
  const clampedT = clamp(isFiniteNum(t) ? t : 0, 0, 1);

  if (arc.reducedMotion === true || arc.durationMs === 0) {
    return {
      pan: { x: toCam.pan.x, y: toCam.pan.y },
      zoom: toCam.zoom,
      t: clampedT,
      easedT: 1,
      phase: 'instant',
      worldCenter: { x: toWorld.x, y: toWorld.y },
    };
  }

  const fromCam = arc.fromCamera;
  if (!fromCam || !isFiniteNum(fromCam.pan?.x) || !isFiniteNum(fromCam.pan?.y) || !isFiniteNum(fromCam.zoom) || fromCam.zoom <= 0) {
    return null;
  }
  const fromWorld = isFiniteNum(arc.fromWorld?.x) && isFiniteNum(arc.fromWorld?.y)
    ? arc.fromWorld
    : cameraToWorldCenter(fromCam, arc.viewport);
  const controlWorld = isFiniteNum(arc.controlWorld?.x) && isFiniteNum(arc.controlWorld?.y)
    ? arc.controlWorld
    : { x: (fromWorld.x + toWorld.x) / 2, y: (fromWorld.y + toWorld.y) / 2 };
  if (!isFiniteNum(fromWorld.x) || !isFiniteNum(fromWorld.y) || !isFiniteNum(toWorld.x) || !isFiniteNum(toWorld.y)) {
    return null;
  }

  if (clampedT <= 0) {
    return {
      pan: { x: fromCam.pan.x, y: fromCam.pan.y },
      zoom: fromCam.zoom,
      t: 0,
      easedT: 0,
      phase: 'zoom-out',
      worldCenter: { x: fromWorld.x, y: fromWorld.y },
    };
  }

  if (clampedT >= 1) {
    return {
      pan: { x: toCam.pan.x, y: toCam.pan.y },
      zoom: toCam.zoom,
      t: 1,
      easedT: 1,
      phase: 'zoom-in',
      worldCenter: { x: toWorld.x, y: toWorld.y },
    };
  }

  const eased = easeInOutCubic(clampedT);
  const phase = clampedT < PREZI_PHASE_OUT_END
    ? 'zoom-out'
    : (clampedT < PREZI_PHASE_PAN_END ? 'pan' : 'zoom-in');

  // Quadratic Bezier curve in world space for the camera focal point
  const inv = 1 - eased;
  const wx = inv * inv * fromWorld.x + 2 * inv * eased * controlWorld.x + eased * eased * toWorld.x;
  const wy = inv * inv * fromWorld.y + 2 * inv * eased * controlWorld.y + eased * eased * toWorld.y;
  if (!isFiniteNum(wx) || !isFiniteNum(wy)) return null;

  // Parabolic zoom interpolation in log-zoom space so optical magnification
  // speed feels uniform to the eye across zoom orders of magnitude.
  const logFrom = Math.log(fromCam.zoom);
  const safeApex = isFiniteNum(arc.apexZoom) && arc.apexZoom > 0 ? arc.apexZoom : Math.min(fromCam.zoom, toCam.zoom);
  const logApex = Math.log(Math.max(0.05, safeApex));
  const logTo = Math.log(toCam.zoom);

  let logZoom;
  if (clampedT < PREZI_PHASE_OUT_END) {
    const localT = easeInOutCubic(clampedT / PREZI_PHASE_OUT_END);
    logZoom = lerp(logFrom, logApex, localT);
  } else if (clampedT < PREZI_PHASE_PAN_END) {
    const localT = (clampedT - PREZI_PHASE_OUT_END) / (PREZI_PHASE_PAN_END - PREZI_PHASE_OUT_END);
    // Hold smoothly near apex while subtly transitioning bias toward destination zoom
    const apexDip = Math.sin(localT * Math.PI);
    const baseline = lerp(logFrom, logTo, eased);
    logZoom = lerp(baseline, logApex, 0.72 + 0.28 * apexDip);
  } else {
    const localT = easeInOutCubic((clampedT - PREZI_PHASE_PAN_END) / (1 - PREZI_PHASE_PAN_END));
    const entryLog = lerp(lerp(logFrom, logTo, easeInOutCubic(PREZI_PHASE_PAN_END)), logApex, 0.72);
    logZoom = lerp(entryLog, logTo, localT);
  }

  const zoom = Math.exp(logZoom);
  if (!isFiniteNum(zoom) || zoom <= 0) return null;
  const cam = worldCenterToCamera({ x: wx, y: wy }, zoom, arc.viewport);
  const px = round2(cam.pan.x);
  const py = round2(cam.pan.y);
  const pz = round3(cam.zoom);
  if (!isFiniteNum(px) || !isFiniteNum(py) || !isFiniteNum(pz) || pz <= 0) return null;

  return {
    pan: { x: px, y: py },
    zoom: pz,
    t: clampedT,
    easedT: round3(eased),
    phase,
    worldCenter: { x: round2(wx), y: round2(wy) },
  };
}

/**
 * Lightweight cancelable RAF player for a planned Prezi camera arc.
 */
export function createPreziArcPlayer(opts) {
  const {
    setCamera,
    requestAnimationFrame: raf = globalThis.requestAnimationFrame,
    cancelAnimationFrame: caf = globalThis.cancelAnimationFrame,
    now = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now()),
  } = opts && typeof opts === 'object' ? opts : {};
  let frameId = null;
  let activeArc = null;
  let running = false;
  let playGen = 0;

  const cancel = () => {
    playGen += 1;
    if (frameId !== null && typeof caf === 'function') {
      try { caf(frameId); } catch {}
    }
    frameId = null;
    activeArc = null;
    running = false;
  };

  const play = (arc, playOpts) => {
    const { onFrame = null, onComplete = null } = playOpts && typeof playOpts === 'object' ? playOpts : {};
    cancel();
    if (!arc) return false;
    const myGen = ++playGen;
    activeArc = arc;

    if (arc.reducedMotion === true || !isFiniteNum(arc.durationMs) || arc.durationMs <= 0 || typeof raf !== 'function') {
      const endSample = samplePreziArc(arc, 1);
      if (endSample && typeof setCamera === 'function') {
        setCamera({ pan: endSample.pan, zoom: endSample.zoom }, { immediate: true, phase: endSample.phase });
      }
      if (playGen !== myGen || activeArc !== arc) return true;
      if (typeof onFrame === 'function') onFrame(endSample);
      if (playGen !== myGen || activeArc !== arc) return true;
      activeArc = null;
      running = false;
      if (typeof onComplete === 'function') onComplete(endSample);
      return true;
    }

    const clock = typeof now === 'function'
      ? now
      : () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
    const initClock = clock();
    let startTime = null;
    const maxSameClockDrift = Math.max(arc.durationMs * 2, 1000);
    running = true;

    const tick = timestamp => {
      if (!running || playGen !== myGen || activeArc !== arc) return;
      const hasRafTs = isFiniteNum(timestamp);
      const ts = hasRafTs ? timestamp : clock();
      let t = 1;
      if (isFiniteNum(ts)) {
        if (startTime === null) {
          if (hasRafTs) {
            startTime = (isFiniteNum(initClock) && ts >= initClock && (ts - initClock) <= maxSameClockDrift)
              ? initClock
              : ts;
          } else {
            startTime = isFiniteNum(initClock) ? initClock : ts;
          }
        }
        const elapsed = isFiniteNum(startTime) ? Math.max(0, ts - startTime) : arc.durationMs;
        t = isFiniteNum(elapsed) && isFiniteNum(arc.durationMs) && arc.durationMs > 0
          ? clamp(elapsed / arc.durationMs, 0, 1)
          : 1;
      }
      const sample = samplePreziArc(arc, t);
      if (!sample) {
        cancel();
        return;
      }
      if (typeof setCamera === 'function') {
        try {
          setCamera({ pan: sample.pan, zoom: sample.zoom }, { immediate: t >= 1, phase: sample.phase, t });
        } catch {
          cancel();
          return;
        }
      }
      if (!running || playGen !== myGen || activeArc !== arc) return;
      if (typeof onFrame === 'function') {
        try { onFrame(sample); } catch { cancel(); return; }
      }
      if (!running || playGen !== myGen || activeArc !== arc) return;
      if (t >= 1) {
        frameId = null;
        activeArc = null;
        running = false;
        if (typeof onComplete === 'function') onComplete(sample);
        return;
      }
      if (!running || playGen !== myGen || activeArc !== arc) return;
      frameId = raf(tick);
    };

    frameId = raf(tick);
    return true;
  };

  return {
    play,
    cancel,
    isRunning: () => running,
    getActiveArc: () => activeArc,
  };
}

// ---- Multi-Level Spatial Hierarchy Model (Desk -> Board -> Entity Frame -> Card -> Detail) ----

export function hierarchyLevelIndex(level) {
  return PREZI_HIERARCHY_LEVELS.indexOf(level);
}

export function resolveHierarchyLevelForZoom(zoom) {
  const z = isFiniteNum(zoom) && zoom > 0 ? zoom : 1;
  if (z < PREZI_LEVEL_ZOOM_BANDS.desk.max) return 'desk';
  if (z < PREZI_LEVEL_ZOOM_BANDS.board.max) return 'board';
  if (z < PREZI_LEVEL_ZOOM_BANDS['entity-frame'].max) return 'entity-frame';
  if (z < PREZI_LEVEL_ZOOM_BANDS.card.max) return 'card';
  return 'detail';
}

export function createHierarchyNode(opts) {
  const {
    id,
    level = 'card',
    label = '',
    rect = null,
    parentId = null,
    meta = null,
  } = opts && typeof opts === 'object' ? opts : {};
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId) return null;
  const resolvedLevel = PREZI_HIERARCHY_LEVELS.includes(level) ? level : 'card';
  const cleanLabel = sanitizePreziLabel(label) || PREZI_HIERARCHY_LABELS[resolvedLevel];
  return {
    id: cleanId,
    level: resolvedLevel,
    depth: hierarchyLevelIndex(resolvedLevel),
    label: cleanLabel,
    rect: normalizeRect(rect),
    parentId: typeof parentId === 'string' && parentId.trim() ? parentId.trim() : null,
    meta: meta && typeof meta === 'object' ? { ...meta } : null,
  };
}

/**
 * Resolves the ordered ancestor-to-target spatial hierarchy path
 * (Desk -> Board -> Entity Frame -> Card -> Detail) for `targetId`.
 * Guards against cycles and enforces monotonic hierarchy depth.
 */
export function buildHierarchyPath(nodes, targetId) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map();
  for (const raw of list) {
    const node = raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id.trim() && isFiniteNum(raw.depth)
      ? raw
      : createHierarchyNode(raw);
    if (node) byId.set(node.id, node);
  }
  const cleanTarget = typeof targetId === 'string' ? targetId.trim() : '';
  if (!cleanTarget || !byId.has(cleanTarget)) return [];

  const chain = [];
  const seen = new Set();
  let cur = byId.get(cleanTarget);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    if (!cur.parentId || !byId.has(cur.parentId)) break;
    const parent = byId.get(cur.parentId);
    if (parent.depth >= cur.depth) break;
    cur = parent;
  }
  chain.reverse();
  return chain;
}

export function stepHierarchyUp(path) {
  if (!Array.isArray(path) || path.length <= 1) return Array.isArray(path) ? [...path] : [];
  return path.slice(0, path.length - 1);
}

export function stepHierarchyDown(path, childNode) {
  const base = Array.isArray(path) ? [...path] : [];
  const child = childNode && typeof childNode.depth === 'number' ? childNode : createHierarchyNode(childNode);
  if (!child) return base;
  const tail = base[base.length - 1];
  if (tail && child.depth <= tail.depth) return base;
  return [...base, child];
}

export function findHierarchyCommonAncestor(fromPath, toPath) {
  if (!Array.isArray(fromPath) || !Array.isArray(toPath)) return null;
  let lca = null;
  const len = Math.min(fromPath.length, toPath.length);
  for (let i = 0; i < len; i++) {
    if (fromPath[i]?.id && fromPath[i].id === toPath[i]?.id) {
      lca = fromPath[i];
    } else {
      break;
    }
  }
  return lca;
}

/**
 * Plans a hierarchy-aware Prezi camera transition between two spatial paths.
 * Uses the lowest common ancestor (LCA) level's ideal zoom to guide the overview
 * apex so cross-frame / cross-board hops naturally rise to their shared container.
 */
export function planHierarchyTransition(opts) {
  const {
    fromPath = [],
    toPath = [],
    fromCamera,
    toCamera = null,
    viewport,
    reducedMotion = false,
    paddingPx = 56,
  } = opts && typeof opts === 'object' ? opts : {};
  const safeFromPath = Array.isArray(fromPath) ? fromPath.filter(n => n && typeof n === 'object') : [];
  const safeToPath = Array.isArray(toPath) ? toPath.filter(n => n && typeof n === 'object') : [];
  const targetNode = safeToPath.length ? safeToPath[safeToPath.length - 1] : null;
  const targetBand = targetNode && Object.hasOwn(PREZI_LEVEL_ZOOM_BANDS, targetNode.level)
    ? PREZI_LEVEL_ZOOM_BANDS[targetNode.level]
    : null;
  const resolvedToCamera = normalizePreziCamera(toCamera)
    || (targetNode?.rect ? computeRectFramingCamera(targetNode.rect, viewport, {
      paddingPx,
      maxZoom: targetBand?.max || 1.25,
      preferredZoom: targetBand?.ideal || 1.0,
    }) : null);
  if (!resolvedToCamera) return null;

  const lca = findHierarchyCommonAncestor(safeFromPath, safeToPath);
  const fromTail = safeFromPath.length ? safeFromPath[safeFromPath.length - 1] : null;
  const crossesSiblings = Boolean(fromTail && targetNode && fromTail.id !== targetNode.id);
  let apexZoomOverride = null;
  if (crossesSiblings && lca && lca.id !== targetNode.id && lca.id !== fromTail.id) {
    const lcaBand = Object.hasOwn(PREZI_LEVEL_ZOOM_BANDS, lca.level) ? PREZI_LEVEL_ZOOM_BANDS[lca.level] : null;
    apexZoomOverride = lcaBand?.ideal || null;
  }

  const arc = planPreziCameraArc({
    fromCamera,
    toCamera: resolvedToCamera,
    viewport,
    reducedMotion,
    apexZoomOverride,
  });

  return {
    lca,
    fromNode: fromTail,
    toNode: targetNode,
    path: [...safeToPath],
    breadcrumb: safeToPath.map(n => safePreziStr(n.label)).filter(Boolean).join(' › '),
    arc,
  };
}

// ---- Smooth Bezier SVG Hierarchy Connector Curve Geometry ----

function rectContainsRect(outer, inner) {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

/**
 * Computes smooth cubic Bezier SVG path geometry linking a parent container
 * (`parentRect`) to a child entity (`childRect`), handling horizontal, vertical,
 * and nested parent-to-child spatial layouts cleanly without kinks or zero-length paths.
 */
export function computeHierarchyConnectorPath(parentRect, childRect, opts) {
  const {
    curvature = 0.42,
    nestedHeaderOffsetPx = 28,
  } = opts && typeof opts === 'object' ? opts : {};
  const p = normalizeRect(parentRect);
  const c = normalizeRect(childRect);
  if (!p || !c) return null;

  const safeCurvature = clamp(isFiniteNum(curvature) ? curvature : 0.42, 0.15, 0.85);
  const safeHeaderOffset = isFiniteNum(nestedHeaderOffsetPx) && nestedHeaderOffsetPx >= 0 ? nestedHeaderOffsetPx : 28;
  const nested = rectContainsRect(p, c);

  let start;
  let end;
  let cp1;
  let cp2;
  let orientation;

  if (nested) {
    orientation = 'nested';
    const headerY = p.y + Math.min(Math.max(12, safeHeaderOffset), p.height * 0.25);
    start = { x: round2(p.x + 18), y: round2(headerY) };
    end = { x: round2(c.x + Math.min(24, c.width * 0.25)), y: round2(c.y) };
    const dy = end.y - start.y;
    const dx = end.x - start.x;
    const leadY = Math.max(18, Math.abs(dy) * safeCurvature);
    const leadX = Math.max(12, Math.abs(dx) * 0.35);
    cp1 = { x: round2(start.x), y: round2(start.y + (dy >= 0 ? leadY : -leadY)) };
    cp2 = { x: round2(end.x - (dx >= 0 ? leadX : -leadX)), y: round2(end.y - (dy >= 0 ? leadY * 0.45 : -leadY * 0.45)) };
  } else {
    const pCx = p.x + p.width / 2;
    const pCy = p.y + p.height / 2;
    const cCx = c.x + c.width / 2;
    const cCy = c.y + c.height / 2;
    const dx = cCx - pCx;
    const dy = cCy - pCy;

    if (Math.abs(dx) >= Math.abs(dy)) {
      orientation = 'horizontal';
      const rightwards = dx >= 0;
      start = { x: round2(rightwards ? p.x + p.width : p.x), y: round2(pCy) };
      end = { x: round2(rightwards ? c.x : c.x + c.width), y: round2(cCy) };
      const span = Math.max(32, Math.abs(end.x - start.x));
      const handle = span * safeCurvature;
      const dir = rightwards ? 1 : -1;
      cp1 = { x: round2(start.x + dir * handle), y: round2(start.y) };
      cp2 = { x: round2(end.x - dir * handle), y: round2(end.y) };
    } else {
      orientation = 'vertical';
      const downwards = dy >= 0;
      start = { x: round2(pCx), y: round2(downwards ? p.y + p.height : p.y) };
      end = { x: round2(cCx), y: round2(downwards ? c.y : c.y + c.height) };
      const span = Math.max(32, Math.abs(end.y - start.y));
      const handle = span * safeCurvature;
      const dir = downwards ? 1 : -1;
      cp1 = { x: round2(start.x), y: round2(start.y + dir * handle) };
      cp2 = { x: round2(end.x), y: round2(end.y - dir * handle) };
    }
  }

  // Exact cubic Bezier midpoint at t = 0.5
  const midpoint = {
    x: round2(0.125 * start.x + 0.375 * cp1.x + 0.375 * cp2.x + 0.125 * end.x),
    y: round2(0.125 * start.y + 0.375 * cp1.y + 0.375 * cp2.y + 0.125 * end.y),
  };

  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  const poly = Math.hypot(cp1.x - start.x, cp1.y - start.y)
    + Math.hypot(cp2.x - cp1.x, cp2.y - cp1.y)
    + Math.hypot(end.x - cp2.x, end.y - cp2.y);
  const length = round2((chord + poly) / 2);

  const xs = [start.x, cp1.x, cp2.x, end.x];
  const ys = [start.y, cp1.y, cp2.y, end.y];
  if (!xs.every(isFiniteNum) || !ys.every(isFiniteNum) || !isFiniteNum(midpoint.x) || !isFiniteNum(midpoint.y) || !isFiniteNum(length)) {
    return null;
  }
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const d = `M ${start.x} ${start.y} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${end.x} ${end.y}`;

  return {
    d,
    start,
    end,
    cp1,
    cp2,
    midpoint,
    orientation,
    length,
    bounds: {
      x: round2(minX),
      y: round2(minY),
      width: round2(Math.max(1, maxX - minX)),
      height: round2(Math.max(1, maxY - minY)),
    },
  };
}
