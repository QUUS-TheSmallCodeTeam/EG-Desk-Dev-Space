/**
 * EGDeskCanvasConnectors.sys.mjs
 *
 * 1st-class Desk Canvas Magnetic Port Connectors (Phase 1 of Briefing-as-Principle
 * & Unified Canvas Design Tools).
 *
 * Connects any Canvas Card or Entity Frame to any other Canvas Card or Entity Frame
 * using corridor-aware cubic Bezier curves, concise deliverable label pills, and
 * semantic status pulses (idle | active | done | blocked).
 *
 * Pure cross-realm ES module: zero `innerHTML`, zero Gecko-only globals required.
 */

export const CANVAS_CONNECTOR_STORAGE_VERSION = 1;
export const CANVAS_CONNECTOR_MAX_COUNT = 128;
export const CANVAS_CONNECTOR_LABEL_MAX_LEN = 32;
export const CANVAS_CONNECTOR_STATES = Object.freeze(['idle', 'active', 'done', 'blocked', 'cancelled']);
export const CANVAS_CONNECTOR_DIRECTIONS = Object.freeze(['forward', 'bidirectional']);
export const CANVAS_CONNECTOR_KINDS = Object.freeze(['causal', 'deliverable', 'reference', 'flow']);
const CONNECTOR_KIND_LABELS = Object.freeze({ causal: '인과', deliverable: '전달', reference: '참조', flow: '흐름' });
export const CANVAS_CONNECTOR_SIDES = Object.freeze(['left', 'right', 'top', 'bottom']);
export const CANVAS_CONNECTOR_STATE_LABELS = Object.freeze({
  idle: '대기',
  active: '진행 중',
  done: '완료',
  blocked: '막힘',
  cancelled: '취소됨',
});

const QUIET_CONNECTOR_TEXT = '라벨 입력';
const QUIET_CONNECTOR_ATTR = 'data-connector-quiet';
const FAR_CONNECTOR_ATTR = 'data-connector-far';
const SVG_NS = 'http://www.w3.org/2000/svg';

// 임시 이름 (Lane P7CHROME-D, EGDESK_CARD_CHROME_PILL, default off): with the card chrome layer on, the pill body already keeps one
// screen size (EGD-DESIGN-V9-SCREENLABELS). Two pill parts still followed the zoom: a pill placed below its line (24 canvas px drop)
// and the label edit field opened from a pill. This flag marks them so the CSS block EGD-DESIGN-V9-CHROMEPILL holds them in screen px.
// Read only from root attributes: with the flag off no attribute is written and the base output stays byte for byte.
export const CONNECTOR_PILL_SCREEN_FLAG = 'EGDESK_CARD_CHROME_PILL';
export const CONNECTOR_PILL_SCREEN_CAPABILITY = 'cardChromePill';
export const CONNECTOR_PILL_SCREEN_ROOT_ATTR = 'data-egd-card-chrome-pill';
export const CONNECTOR_PILL_PLACEMENT_ATTR = 'data-connector-placement';

export function isConnectorPillScreenCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CONNECTOR_PILL_SCREEN_CAPABILITY] === true;
}

// The marks follow this flag's root attribute only; the CSS block adds the card chrome layer attribute and the look class,
// so the order in which the three root states arrive does not matter.
export function connectorPillScreenFlagOn(root) {
  if (!root || typeof root.getAttribute !== 'function') return false;
  return root.getAttribute(CONNECTOR_PILL_SCREEN_ROOT_ATTR) === '1';
}

// Writes or removes the root attribute; returns true only when it changed, so the caller redraws the pills once.
export function syncConnectorPillScreenAttr(doc, on) {
  const root = doc?.documentElement;
  if (!root || typeof root.getAttribute !== 'function') return false;
  const had = root.getAttribute(CONNECTOR_PILL_SCREEN_ROOT_ATTR) === '1';
  if (Boolean(on) === had) return false;
  try {
    if (on) root.setAttribute(CONNECTOR_PILL_SCREEN_ROOT_ATTR, '1');
    else root.removeAttribute(CONNECTOR_PILL_SCREEN_ROOT_ATTR);
  } catch {
    return false;
  }
  return true;
}

// 임시 이름 (Lane P7CHROME-E, EGDESK_CHROME_LAYER_PILL, default off) HEAD BEGIN
// With the card chrome layer on, the connector label pills still sit in Layer 1 (#egd-canvas-layer), under every chrome bar of
// Layer 2 (#egd-card-chrome-layer): where a bar crosses a pill (at 40% a vertical pill under the next card's bar) the bar takes the click.
// This flag moves the pills' container (.egd-canvas-connectors-labels) and the label edit field opened from a pill into a host this
// module mounts inside Layer 2, the way EGDeskCardChromeOverlays mounts #egd-card-chrome-overlays there. The host copies the canvas
// camera transform, so the pills keep their canvas positions, their CSS and their screen geometry; the lines stay in Layer 1.
// With the flag off nothing is mounted and the output is the base's.
export const CHROME_LAYER_PILL_FLAG = 'EGDESK_CHROME_LAYER_PILL';
export const CHROME_LAYER_PILL_CAPABILITY = 'chromeLayerPill';
export const CHROME_LAYER_PILL_ROOT_ATTR = 'data-egd-chrome-layer-pill';
export const CHROME_LAYER_PILL_HOST_ID = 'egd-card-chrome-pill-host';
// Same values as EGDeskCardChromeLayer CARD_CHROME_LAYER_ID / CARD_CHROME_LAYER_ROOT_ATTR / CARD_CHROME_LAYER_LOOK_CLASS (no import: data-URL harnesses load this module alone).
export const CHROME_LAYER_PILL_LAYER2_ID = 'egd-card-chrome-layer';
export const CHROME_LAYER_PILL_LAYER2_ROOT_ATTR = 'data-egd-card-chrome-layer';
export const CHROME_LAYER_PILL_LOOK_CLASS = 'egd-design-virtual';

export function isChromeLayerPillCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CHROME_LAYER_PILL_CAPABILITY] === true;
}

// Writes or removes this flag's root attribute; true only when it changed, so the caller redraws once.
export function syncChromeLayerPillAttr(doc, on) {
  const root = doc?.documentElement;
  if (!root || typeof root.getAttribute !== 'function') return false;
  const had = root.getAttribute(CHROME_LAYER_PILL_ROOT_ATTR) === '1';
  if (Boolean(on) === had) return false;
  try {
    if (on) root.setAttribute(CHROME_LAYER_PILL_ROOT_ATTR, '1');
    else root.removeAttribute(CHROME_LAYER_PILL_ROOT_ATTR);
  } catch {
    return false;
  }
  return true;
}

// Layer 2 to put the pills in, or null: only while this flag, the card chrome layer and the look are on and Layer 2 is shown.
export function resolveChromeLayerPillLayer2(doc) {
  const root = doc?.documentElement;
  if (!root || typeof root.getAttribute !== 'function') return null;
  if (root.getAttribute(CHROME_LAYER_PILL_ROOT_ATTR) !== '1') return null;
  if (root.getAttribute(CHROME_LAYER_PILL_LAYER2_ROOT_ATTR) !== '1') return null;
  if (!root.classList?.contains?.(CHROME_LAYER_PILL_LOOK_CLASS)) return null;
  const layer2 = doc.getElementById?.(CHROME_LAYER_PILL_LAYER2_ID) || null;
  if (!layer2 || layer2.hidden || layer2.isConnected === false) return null;
  return layer2;
}
// 임시 이름 (Lane P7CHROME-E) HEAD END

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function round1(value) {
  return Math.round(finiteOr(value, 0) * 10) / 10;
}

export function normalizeConnectorRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const x = finiteOr(rect.x ?? rect.left, NaN);
  const y = finiteOr(rect.y ?? rect.top, NaN);
  const width = finiteOr(rect.width ?? rect.w, NaN);
  const height = finiteOr(rect.height ?? rect.h, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  return {
    x: round1(x),
    y: round1(y),
    width: Math.max(40, round1(width)),
    height: Math.max(32, round1(height)),
  };
}

export function sanitizeConnectorLabel(raw) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= CANVAS_CONNECTOR_LABEL_MAX_LEN) return collapsed;
  let cut = collapsed.slice(0, CANVAS_CONNECTOR_LABEL_MAX_LEN - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

export function normalizeConnectorEndpoint(raw, fallbackKind = 'card') {
  const safeFallback = fallbackKind === 'frame' ? 'frame' : 'card';
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    const kind = trimmed.startsWith('card:')
      ? 'card'
      : (trimmed.startsWith('ef-') || trimmed.startsWith('frame:') ? 'frame' : safeFallback);
    const id = trimmed.replace(/^(card|frame):/, '').trim();
    if (!id) return null;
    return { kind, id, side: null };
  }
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const kind = raw.kind === 'frame' || raw.kind === 'card'
    ? raw.kind
    : (raw.type === 'frame' || raw.type === 'card' ? raw.type : safeFallback);
  const side = CANVAS_CONNECTOR_SIDES.includes(raw.side) ? raw.side : null;
  return { kind, id, side };
}

export function endpointKey(ep) {
  if (!ep || !ep.id) return '';
  return `${ep.kind === 'frame' ? 'frame' : 'card'}:${ep.id}`;
}

export function normalizeCanvasConnector(raw, { now = Date.now(), fallbackId = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const from = normalizeConnectorEndpoint(raw.from ?? raw.fromId, raw.fromKind || 'card');
  const to = normalizeConnectorEndpoint(raw.to ?? raw.toId, raw.toKind || 'card');
  if (!from || !to) return null;
  if (endpointKey(from) === endpointKey(to)) return null;

  const idRaw = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : (fallbackId || `conn-${from.kind}-${from.id}-${to.kind}-${to.id}`);
  const state = CANVAS_CONNECTOR_STATES.includes(raw.state) ? raw.state : 'idle';
  const direction = CANVAS_CONNECTOR_DIRECTIONS.includes(raw.direction) ? raw.direction : 'forward';
  const kind = CANVAS_CONNECTOR_KINDS.includes(raw.kind) ? raw.kind : 'causal';
  const label = sanitizeConnectorLabel(raw.label || '');
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;

  return {
    id: idRaw,
    from,
    to,
    label,
    state,
    direction,
    kind,
    createdAt,
    updatedAt,
  };
}

/**
 * Semantic gate for agent-created connectors (`desk_connect`):
 * forbids decorative unlabeled arrows with no causal/deliverable/reference meaning.
 */
export function validateAgentConnectorSpec(raw) {
  const normalized = normalizeCanvasConnector(raw);
  if (!normalized) {
    return { ok: false, reason: 'invalid-endpoints', error: '서로 다른 두 카드 또는 프레임 ID가 필요합니다.' };
  }
  const hasLabel = normalized.label.length > 0;
  if (!hasLabel) {
    return {
      ok: false,
      reason: 'decorative-arrow-blocked',
      error: '의미 없는 빈 화살표는 생성할 수 없습니다. 1~3단어 전달물·인과 라벨(label)을 지정하세요.',
    };
  }
  const words = normalized.label.split(/\s+/).filter(Boolean);
  if (words.length > 6) {
    return {
      ok: false,
      reason: 'label-too-verbose',
      error: '커넥터 라벨은 간결한 1~3단어 전달물 명칭을 사용하세요.',
    };
  }
  return { ok: true, connector: normalized };
}

function sideAnchor(rect, side) {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  if (side === 'left') return { x: rect.x, y: cy, dx: -1, dy: 0 };
  if (side === 'right') return { x: rect.x + rect.width, y: cy, dx: 1, dy: 0 };
  if (side === 'top') return { x: cx, y: rect.y, dx: 0, dy: -1 };
  return { x: cx, y: rect.y + rect.height, dx: 0, dy: 1 };
}

function rectsOverlapPositive(r1, r2, pad = 0) {
  if (!r1 || !r2) return false;
  return (
    r1.x < r2.x + r2.width + pad
    && r1.x + r1.width > r2.x - pad
    && r1.y < r2.y + r2.height + pad
    && r1.y + r1.height > r2.y - pad
  );
}

function pointInsideBox(x, y, r, pad = 0) {
  return (
    x > r.x - pad
    && x < r.x + r.width + pad
    && y > r.y - pad
    && y < r.y + r.height + pad
  );
}

function segmentIntersectsBox(x1, y1, x2, y2, r, pad = 0) {
  const minX = r.x - pad;
  const maxX = r.x + r.width + pad;
  const minY = r.y - pad;
  const maxY = r.y + r.height + pad;
  if (maxX <= minX || maxY <= minY) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  if (!clip(-dx, x1 - minX)) return false;
  if (!clip(dx, maxX - x1)) return false;
  if (!clip(-dy, y1 - minY)) return false;
  if (!clip(dy, maxY - y1)) return false;
  return t0 <= t1;
}

function sampleCubicPointsRange(p1, c1x, c1y, c2x, c2y, p2, steps = 28, tStart = 0.08, tEnd = 0.92) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = tStart + ((tEnd - tStart) * i) / steps;
    const u = 1 - t;
    const u2 = u * u;
    const u3 = u2 * u;
    const t2 = t * t;
    const t3 = t2 * t;
    pts.push({
      x: round1(u3 * p1.x + 3 * u2 * t * c1x + 3 * u * t2 * c2x + t3 * p2.x),
      y: round1(u3 * p1.y + 3 * u2 * t * c1y + 3 * u * t2 * c2y + t3 * p2.y),
    });
  }
  return pts;
}

function cubicIntersectsObstacles(p1, c1x, c1y, c2x, c2y, p2, obstacles) {
  if (!obstacles.length) return false;
  const samples = sampleCubicPointsRange(p1, c1x, c1y, c2x, c2y, p2, 32, 0.01, 0.99);
  for (let i = 0; i < samples.length; i += 1) {
    const pt = samples[i];
    for (let o = 0; o < obstacles.length; o += 1) {
      if (pointInsideBox(pt.x, pt.y, obstacles[o], 0)) return true;
      if (i > 0 && segmentIntersectsBox(samples[i - 1].x, samples[i - 1].y, pt.x, pt.y, obstacles[o], 0)) {
        return true;
      }
    }
  }
  return false;
}

function simplifyOrthogonalPolyline(rawPts) {
  const dedup = [];
  for (let i = 0; i < rawPts.length; i += 1) {
    const pt = rawPts[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const prev = dedup[dedup.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.5) continue;
    dedup.push({ x: round1(pt.x), y: round1(pt.y) });
  }
  if (dedup.length <= 2) return dedup;
  const out = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i += 1) {
    const a = out[out.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
    const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
    if (sameX || sameY) {
      const sameDir = sameX
        ? ((b.y - a.y) * (c.y - b.y) >= 0)
        : ((b.x - a.x) * (c.x - b.x) >= 0);
      if (sameDir) continue;
    }
    out.push(b);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

function buildRoundedOrthogonalSvgPath(pts, maxRadius = 16) {
  if (pts.length < 2) {
    const p = pts[0] || { x: 0, y: 0 };
    return { d: `M ${round1(p.x)} ${round1(p.y)}`, pathPoints: [{ x: round1(p.x), y: round1(p.y) }] };
  }
  const cmds = [`M ${round1(pts[0].x)} ${round1(pts[0].y)}`];
  const pathPoints = [{ x: round1(pts[0].x), y: round1(pts[0].y) }];
  const pushSampledLine = (x1, y1, x2, y2) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const segs = Math.max(1, Math.min(10, Math.ceil(len / 48)));
    for (let s = 1; s <= segs; s += 1) {
      const t = s / segs;
      pathPoints.push({ x: round1(x1 + (x2 - x1) * t), y: round1(y1 + (y2 - y1) * t) });
    }
  };
  let curX = pts[0].x;
  let curY = pts[0].y;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const vInX = cur.x - prev.x;
    const vInY = cur.y - prev.y;
    const vOutX = next.x - cur.x;
    const vOutY = next.y - cur.y;
    const lenIn = Math.hypot(vInX, vInY);
    const lenOut = Math.hypot(vOutX, vOutY);
    const r = Math.min(maxRadius, lenIn * 0.45, lenOut * 0.45);
    if (r >= 1 && lenIn > 0 && lenOut > 0) {
      const bx = cur.x - (vInX / lenIn) * r;
      const by = cur.y - (vInY / lenIn) * r;
      const ax = cur.x + (vOutX / lenOut) * r;
      const ay = cur.y + (vOutY / lenOut) * r;
      cmds.push(`L ${round1(bx)} ${round1(by)}`);
      pushSampledLine(curX, curY, bx, by);
      cmds.push(`Q ${round1(cur.x)} ${round1(cur.y)}, ${round1(ax)} ${round1(ay)}`);
      for (let q = 1; q <= 4; q += 1) {
        const t = q / 4;
        const u = 1 - t;
        pathPoints.push({
          x: round1(u * u * bx + 2 * u * t * cur.x + t * t * ax),
          y: round1(u * u * by + 2 * u * t * cur.y + t * t * ay),
        });
      }
      curX = ax;
      curY = ay;
    } else {
      cmds.push(`L ${round1(cur.x)} ${round1(cur.y)}`);
      pushSampledLine(curX, curY, cur.x, cur.y);
      curX = cur.x;
      curY = cur.y;
    }
  }
  const last = pts[pts.length - 1];
  cmds.push(`L ${round1(last.x)} ${round1(last.y)}`);
  pushSampledLine(curX, curY, last.x, last.y);
  return { d: cmds.join(' '), pathPoints };
}

function routeDetourAroundObstacles(a, b, p1, p2, obstacles, margin = 24) {
  const M = Math.max(24, finiteOr(margin, 24));
  const endpoints = [a, b];

  const stubPoint = (pt, dirX, dirY) => {
    let dist = M;
    // If an obstacle closely faces this port, shorten the stub so it never pierces the obstacle
    // (staying >= M clear when space allows, or taking the corridor midpoint when gap < M + 8).
    for (let i = 0; i < obstacles.length; i += 1) {
      const r = obstacles[i];
      let gap = Infinity;
      if (dirX > 0 && pt.y >= r.y - M && pt.y <= r.y + r.height + M && r.x > pt.x) {
        gap = r.x - pt.x;
      } else if (dirX < 0 && pt.y >= r.y - M && pt.y <= r.y + r.height + M && r.x + r.width < pt.x) {
        gap = pt.x - (r.x + r.width);
      } else if (dirY > 0 && pt.x >= r.x - M && pt.x <= r.x + r.width + M && r.y > pt.y) {
        gap = r.y - pt.y;
      } else if (dirY < 0 && pt.x >= r.x - M && pt.x <= r.x + r.width + M && r.y + r.height < pt.y) {
        gap = pt.y - (r.y + r.height);
      }
      if (Number.isFinite(gap) && gap > 0) {
        const avail = gap - M;
        const safeDist = avail >= 8 ? avail : Math.max(4, gap * 0.5);
        if (safeDist < dist) dist = safeDist;
      }
    }
    return { x: round1(pt.x + dirX * dist), y: round1(pt.y + dirY * dist) };
  };

  const s1 = stubPoint(p1, p1.dx, p1.dy);
  const s2 = stubPoint(p2, p2.dx, p2.dy);

  let uMinX = Math.min(a.x, b.x);
  let uMaxX = Math.max(a.x + a.width, b.x + b.width);
  let uMinY = Math.min(a.y, b.y);
  let uMaxY = Math.max(a.y + a.height, b.y + b.height);
  const xsSet = new Set([s1.x, s2.x, round1(a.x - M), round1(a.x + a.width + M), round1(b.x - M), round1(b.x + b.width + M)]);
  const ysSet = new Set([s1.y, s2.y, round1(a.y - M), round1(a.y + a.height + M), round1(b.y - M), round1(b.y + b.height + M)]);
  for (let i = 0; i < obstacles.length; i += 1) {
    const r = obstacles[i];
    uMinX = Math.min(uMinX, r.x);
    uMaxX = Math.max(uMaxX, r.x + r.width);
    uMinY = Math.min(uMinY, r.y);
    uMaxY = Math.max(uMaxY, r.y + r.height);
    xsSet.add(round1(r.x - M));
    xsSet.add(round1(r.x + r.width + M));
    ysSet.add(round1(r.y - M));
    ysSet.add(round1(r.y + r.height + M));
  }
  const outerMinX = round1(uMinX - M);
  const outerMaxX = round1(uMaxX + M);
  const outerMinY = round1(uMinY - M);
  const outerMaxY = round1(uMaxY + M);
  xsSet.add(outerMinX);
  xsSet.add(outerMaxX);
  ysSet.add(outerMinY);
  ysSet.add(outerMaxY);

  const midRefX = (p1.x + p2.x) * 0.5;
  const midRefY = (p1.y + p2.y) * 0.5;
  const buildTracks = (trackSet, midRef, pinnedA, pinnedB, maxCount) => {
    const pinned = [];
    if (Number.isFinite(pinnedA)) pinned.push(pinnedA);
    if (Number.isFinite(pinnedB) && pinnedB !== pinnedA) pinned.push(pinnedB);
    const rest = Array.from(trackSet)
      .filter((val) => !pinned.includes(val))
      .sort((u, v) => Math.abs(u - midRef) - Math.abs(v - midRef));
    return [...pinned, ...rest.slice(0, Math.max(0, maxCount - pinned.length))];
  };
  const xs = buildTracks(xsSet, midRefX, outerMinX, outerMaxX, 14);
  const ys = buildTracks(ysSet, midRefY, outerMinY, outerMaxY, 14);

  const candidates = [
    [p1, s1, { x: s2.x, y: s1.y }, s2, p2],
    [p1, s1, { x: s1.x, y: s2.y }, s2, p2],
  ];
  for (let i = 0; i < ys.length; i += 1) {
    const ay = ys[i];
    candidates.push([p1, s1, { x: s1.x, y: ay }, { x: s2.x, y: ay }, s2, p2]);
  }
  for (let i = 0; i < xs.length; i += 1) {
    const ax = xs[i];
    candidates.push([p1, s1, { x: ax, y: s1.y }, { x: ax, y: s2.y }, s2, p2]);
  }
  const limX = Math.min(xs.length, 8);
  const limY = Math.min(ys.length, 8);
  for (let ix = 0; ix < limX; ix += 1) {
    const ax = xs[ix];
    for (let iy = 0; iy < limY; iy += 1) {
      const ay = ys[iy];
      candidates.push([p1, s1, { x: s1.x, y: ay }, { x: ax, y: ay }, { x: ax, y: s2.y }, s2, p2]);
      candidates.push([p1, s1, { x: ax, y: s1.y }, { x: ax, y: ay }, { x: s2.x, y: ay }, s2, p2]);
    }
  }

  const evalCandidate = (rawPts, obsPad) => {
    const pts = simplifyOrthogonalPolyline(rawPts);
    if (pts.length < 2) return null;
    let totalLen = 0;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const pA = pts[i];
      const pB = pts[i + 1];
      const segLen = Math.hypot(pB.x - pA.x, pB.y - pA.y);
      totalLen += segLen;
      for (let o = 0; o < obstacles.length; o += 1) {
        if (segmentIntersectsBox(pA.x, pA.y, pB.x, pB.y, obstacles[o], obsPad)) {
          return null;
        }
      }
      // Check endpoint interiors on every segment except the tiny entry/exit boundary contact
      const isFirst = i === 0;
      const isLast = i === pts.length - 2;
      for (let e = 0; e < endpoints.length; e += 1) {
        const er = endpoints[e];
        if (isFirst && e === 0) {
          // Ensure first segment exits outward rather than cutting back through source rect
          if ((pB.x - pA.x) * p1.dx + (pB.y - pA.y) * p1.dy < -0.5) return null;
          continue;
        }
        if (isLast && e === 1) {
          // Ensure last segment enters from outward normal rather than cutting through target rect
          if ((pA.x - pB.x) * p2.dx + (pA.y - pB.y) * p2.dy < -0.5) return null;
          continue;
        }
        if (segmentIntersectsBox(pA.x, pA.y, pB.x, pB.y, er, -0.5)) return null;
      }
    }
    const bends = Math.max(0, pts.length - 2);
    return { pts, score: totalLen + bends * 32 };
  };

  let best = null;
  for (const obsPad of [M - 0.5, 1, 0.1]) {
    for (let i = 0; i < candidates.length; i += 1) {
      const res = evalCandidate(candidates[i], obsPad);
      if (res && (!best || res.score < best.score)) best = res;
    }
    if (best) break;
  }
  if (!best) return null;

  const pts = best.pts;
  const { d, pathPoints } = buildRoundedOrthogonalSvgPath(pts, 16);

  // Anchor label pill on the longest clear straight segment of the detoured path (0px detachment).
  let bestSeg = null;
  let bestSegScore = -Infinity;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const pA = pts[i];
    const pB = pts[i + 1];
    const len = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    if (len < 1) continue;
    const mx = (pA.x + pB.x) * 0.5;
    const my = (pA.y + pB.y) * 0.5;
    const isInterior = i > 0 && i < pts.length - 2;
    const hitsObs = obstacles.some(r => pointInsideBox(mx, my, r, M * 0.5));
    const hitsEnd = endpoints.some(r => pointInsideBox(mx, my, r, 6));
    const segScore = len + (isInterior ? 200 : 0) - (hitsObs ? 5000 : 0) - (hitsEnd ? 2000 : 0);
    if (segScore > bestSegScore) {
      bestSegScore = segScore;
      bestSeg = { mx, my };
    }
  }
  const pillX = round1(bestSeg ? bestSeg.mx : (p1.x + p2.x) * 0.5);
  const pillY = round1(bestSeg ? bestSeg.my : (p1.y + p2.y) * 0.5);

  const lastPrev = pts[pts.length - 2];
  const lastPt = pts[pts.length - 1];
  const firstPt = pts[0];
  const firstNext = pts[1];
  const endAngleDeg = round1(Math.atan2(lastPt.y - lastPrev.y, lastPt.x - lastPrev.x) * (180 / Math.PI));
  const startAngleDeg = round1(Math.atan2(firstPt.y - firstNext.y, firstPt.x - firstNext.x) * (180 / Math.PI));

  return {
    d,
    pathPoints,
    pillX,
    pillY,
    endAngleDeg,
    startAngleDeg,
  };
}

/**
 * Compute corridor-aware cubic Bezier path (or obstacle-avoiding rounded-orthogonal
 * aisle detour when `options.obstacleRects` intersect the direct curve) between any two bounding rects.
 * Supports explicit port sides, explicit spread anchors, or automatic separation-corridor selection.
 */
export function computeCanvasConnectorPath(fromRect, toRect, options = null) {
  const a = normalizeConnectorRect(fromRect) || { x: 0, y: 0, width: 240, height: 120 };
  const b = normalizeConnectorRect(toRect) || { x: 320, y: 0, width: 240, height: 120 };

  const aCx = a.x + a.width / 2;
  const aCy = a.y + a.height / 2;
  const bCx = b.x + b.width / 2;
  const bCy = b.y + b.height / 2;
  const dx = bCx - aCx;
  const dy = bCy - aCy;

  const forcedFromSide = CANVAS_CONNECTOR_SIDES.includes(options?.fromSide) ? options.fromSide : null;
  const forcedToSide = CANVAS_CONNECTOR_SIDES.includes(options?.toSide) ? options.toSide : null;

  const gapH = b.x >= a.x + a.width
    ? b.x - (a.x + a.width)
    : a.x >= b.x + b.width
      ? a.x - (b.x + b.width)
      : -Math.min(a.x + a.width, b.x + b.width) + Math.max(a.x, b.x);
  const gapV = b.y >= a.y + a.height
    ? b.y - (a.y + a.height)
    : a.y >= b.y + b.height
      ? a.y - (b.y + b.height)
      : -Math.min(a.y + a.height, b.y + b.height) + Math.max(a.y, b.y);

  let fromSide = forcedFromSide;
  let toSide = forcedToSide;

  if (!fromSide || !toSide) {
    let axis;
    if (forcedFromSide === 'left' || forcedFromSide === 'right' || forcedToSide === 'left' || forcedToSide === 'right') {
      axis = 'horizontal';
    } else if (forcedFromSide === 'top' || forcedFromSide === 'bottom' || forcedToSide === 'top' || forcedToSide === 'bottom') {
      axis = 'vertical';
    } else if (gapH > 0 && gapV <= 0) {
      axis = 'horizontal';
    } else if (gapV > 0 && gapH <= 0) {
      axis = 'vertical';
    } else if (gapH > 0 && gapV > 0) {
      axis = (Math.abs(dx) >= Math.abs(dy) && gapH >= Math.min(gapV, 32))
        ? 'horizontal'
        : (gapV >= gapH ? 'vertical' : 'horizontal');
    } else {
      axis = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
    }

    if (axis === 'horizontal') {
      if (!fromSide) fromSide = dx >= 0 ? 'right' : 'left';
      const fromPt = sideAnchor(a, fromSide);
      if (!toSide) toSide = bCx >= fromPt.x ? 'left' : 'right';
    } else {
      if (!fromSide) fromSide = dy >= 0 ? 'bottom' : 'top';
      const fromPt = sideAnchor(a, fromSide);
      if (!toSide) toSide = bCy >= fromPt.y ? 'top' : 'bottom';
    }
  }

  const baseP1 = sideAnchor(a, fromSide);
  const baseP2 = sideAnchor(b, toSide);
  const p1 = (options?.fromAnchor && Number.isFinite(options.fromAnchor.x) && Number.isFinite(options.fromAnchor.y))
    ? { x: round1(options.fromAnchor.x), y: round1(options.fromAnchor.y), dx: baseP1.dx, dy: baseP1.dy }
    : baseP1;
  const p2 = (options?.toAnchor && Number.isFinite(options.toAnchor.x) && Number.isFinite(options.toAnchor.y))
    ? { x: round1(options.toAnchor.x), y: round1(options.toAnchor.y), dx: baseP2.dx, dy: baseP2.dy }
    : baseP2;

  const span = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const isVertical = fromSide === 'top' || fromSide === 'bottom';
  const primaryDist = isVertical ? Math.abs(p2.y - p1.y) : Math.abs(p2.x - p1.x);
  const corridorOpen = isVertical ? gapV > 0 : gapH > 0;
  // Cap control arm by primary corridor distance when separated so Bezier never overshoots into an inverted S-hook loop.
  const ctrl = corridorOpen
    ? Math.max(10, Math.min(120, primaryDist * 0.46))
    : Math.max(24, Math.min(140, span * 0.4));

  const c1x = p1.x + p1.dx * ctrl;
  const c1y = p1.y + p1.dy * ctrl;
  const c2x = p2.x + p2.dx * ctrl;
  const c2y = p2.y + p2.dy * ctrl;

  const isDiagonal = Math.abs(dx) > 40 && Math.abs(dy) > 40;
  const axis = (fromSide === 'left' || fromSide === 'right') ? 'horizontal' : 'vertical';

  // Obstacle-aware aisle detour routing when obstacleRects are supplied and direct Bezier intersects an intervening obstacle.
  if (Array.isArray(options?.obstacleRects) && options.obstacleRects.length > 0) {
    const defaultTopChrome = Number.isFinite(options?.obstacleTopChromePx) && options.obstacleTopChromePx > 0
      ? options.obstacleTopChromePx
      : (Number.isFinite(options?.chromeTopHeight) && options.chromeTopHeight > 0 ? options.chromeTopHeight : 0);
    const validObstacles = [];
    for (let i = 0; i < options.obstacleRects.length; i += 1) {
      const rawObs = options.obstacleRects[i];
      const r = readRawTargetRect(rawObs);
      if (!r) continue;
      // Exclude obstacles physically overlapping either endpoint (e.g. a foreground modal covering an endpoint).
      if (rectsOverlapPositive(r, a, 0) || rectsOverlapPositive(r, b, 0)) continue;
      if (pointInsideBox(p1.x, p1.y, r, 0) || pointInsideBox(p2.x, p2.y, r, 0)) continue;
      const obsChrome = Number.isFinite(rawObs?.chromeTopPx)
        ? rawObs.chromeTopPx
        : (Number.isFinite(rawObs?.topChromeHeight)
          ? rawObs.topChromeHeight
          : (Number.isFinite(rawObs?.chromeTopHeight)
            ? rawObs.chromeTopHeight
            : (rawObs?.chromeless === true ? 0 : defaultTopChrome)));
      const topChrome = Number.isFinite(obsChrome) && obsChrome > 0 ? obsChrome : 0;
      if (topChrome > 0) {
        let effectiveTopChrome = topChrome;
        for (const ep of [p1, p2]) {
          if (ep.x >= r.x && ep.x <= r.x + r.width && ep.y < r.y && ep.y > r.y - effectiveTopChrome - 8) {
            effectiveTopChrome = Math.max(0, Math.min(effectiveTopChrome, (r.y - ep.y) - 8));
          }
        }
        if (effectiveTopChrome > 0) {
          const expanded = { x: r.x, y: r.y - effectiveTopChrome, width: r.width, height: r.height + effectiveTopChrome };
          if (!pointInsideBox(p1.x, p1.y, expanded, 0) && !pointInsideBox(p2.x, p2.y, expanded, 0)) {
            validObstacles.push(expanded);
            continue;
          }
        }
      }
      validObstacles.push(r);
    }
    if (validObstacles.length > 0 && cubicIntersectsObstacles(p1, c1x, c1y, c2x, c2y, p2, validObstacles)) {
      const detour = routeDetourAroundObstacles(a, b, p1, p2, validObstacles, options?.obstacleMargin ?? 24);
      if (detour) {
        return {
          d: detour.d,
          from: { x: round1(p1.x), y: round1(p1.y), side: fromSide },
          to: { x: round1(p2.x), y: round1(p2.y), side: toSide },
          midpoint: { x: detour.pillX, y: detour.pillY },
          pillX: detour.pillX,
          pillY: detour.pillY,
          pathPoints: detour.pathPoints,
          detoured: true,
          angleDeg: detour.endAngleDeg,
          startAngleDeg: detour.startAngleDeg,
          axis,
          orientation: isDiagonal ? 'diagonal' : axis,
        };
      }
    }
  }

  const midX = 0.125 * p1.x + 0.375 * c1x + 0.375 * c2x + 0.125 * p2.x;
  const midY = 0.125 * p1.y + 0.375 * c1y + 0.375 * c2y + 0.125 * p2.y;

  const endAngleDeg = round1(Math.atan2(p2.y - c2y, p2.x - c2x) * (180 / Math.PI));
  const startAngleDeg = round1(Math.atan2(p1.y - c1y, p1.x - c1x) * (180 / Math.PI));

  return {
    d: `M ${round1(p1.x)} ${round1(p1.y)} C ${round1(c1x)} ${round1(c1y)}, ${round1(c2x)} ${round1(c2y)}, ${round1(p2.x)} ${round1(p2.y)}`,
    from: { x: round1(p1.x), y: round1(p1.y), side: fromSide },
    to: { x: round1(p2.x), y: round1(p2.y), side: toSide },
    midpoint: { x: round1(midX), y: round1(midY) },
    angleDeg: endAngleDeg,
    startAngleDeg,
    axis,
    orientation: isDiagonal ? 'diagonal' : axis,
  };
}

/**
 * Distribute hub fan-out / fan-in anchor ports evenly along the middle 60% of a shared edge,
 * sorted by each peer card's orthogonal center coordinate so stems never pile on one midpoint pixel.
 */
export function distributeHubPortAnchors(entries = []) {
  if (!Array.isArray(entries) || entries.length < 2) return null;
  const sideBuckets = new Map();
  const addEnd = (entry, role, ep, side, rect, peerEp, peerRect) => {
    if (!ep || !side || !rect || !peerRect) return;
    const ek = endpointKey(ep);
    const pk = endpointKey(peerEp);
    if (!ek || !pk) return;
    const key = `${ek}|${side}`;
    let list = sideBuckets.get(key);
    if (!list) {
      list = [];
      sideBuckets.set(key, list);
    }
    list.push({ entry, role, side, rect, peerRect, peerKey: pk, id: String(entry.item?.id || '') });
  };

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry?.item || !entry?.geom || !entry?.fromRect || !entry?.toRect) continue;
    addEnd(entry, 'from', entry.item.from, entry.geom.from.side, entry.fromRect, entry.item.to, entry.toRect);
    addEnd(entry, 'to', entry.item.to, entry.geom.to.side, entry.toRect, entry.item.from, entry.fromRect);
  }

  const overrides = new Map();
  for (const bucket of sideBuckets.values()) {
    if (bucket.length < 2) continue;
    // Only hub-spread when a side connects to >= 2 distinct peer targets/sources at distinct rects
    // (collapsed-frame co-anchor pairs sharing identical proxy & target rects keep parallel co-anchor fan-out).
    const distinctPeers = new Set(bucket.map(b => b.peerKey));
    const distinctPeerRects = new Set(bucket.map(b => `${b.peerRect.x},${b.peerRect.y},${b.peerRect.width},${b.peerRect.height}`));
    if (distinctPeers.size < 2 || distinctPeerRects.size < 2) continue;
    const side = bucket[0].side;
    const isVerticalEdge = side === 'left' || side === 'right';
    bucket.sort((u, v) => {
      const uPeerOrtho = isVerticalEdge
        ? (u.peerRect.y + u.peerRect.height * 0.5)
        : (u.peerRect.x + u.peerRect.width * 0.5);
      const vPeerOrtho = isVerticalEdge
        ? (v.peerRect.y + v.peerRect.height * 0.5)
        : (v.peerRect.x + v.peerRect.width * 0.5);
      if (Math.abs(uPeerOrtho - vPeerOrtho) > 0.5) return uPeerOrtho - vPeerOrtho;
      const uPeerMain = isVerticalEdge
        ? (u.peerRect.x + u.peerRect.width * 0.5)
        : (u.peerRect.y + u.peerRect.height * 0.5);
      const vPeerMain = isVerticalEdge
        ? (v.peerRect.x + v.peerRect.width * 0.5)
        : (v.peerRect.y + v.peerRect.height * 0.5);
      if (Math.abs(uPeerMain - vPeerMain) > 0.5) return uPeerMain - vPeerMain;
      return u.id < v.id ? -1 : (u.id > v.id ? 1 : 0);
    });
    const count = bucket.length;
    for (let idx = 0; idx < count; idx += 1) {
      const b = bucket[idx];
      const frac = 0.2 + (0.6 * idx) / (count - 1);
      const anchor = isVerticalEdge
        ? {
            x: round1(side === 'left' ? b.rect.x : b.rect.x + b.rect.width),
            y: round1(b.rect.y + b.rect.height * frac),
          }
        : {
            x: round1(b.rect.x + b.rect.width * frac),
            y: round1(side === 'top' ? b.rect.y : b.rect.y + b.rect.height),
          };
      let rec = overrides.get(b.entry);
      if (!rec) {
        rec = {};
        overrides.set(b.entry, rec);
      }
      if (b.role === 'from') rec.fromAnchor = anchor;
      else rec.toAnchor = anchor;
    }
  }
  return overrides;
}

/**
 * Compute an open rubber-band Bezier from a source anchor point to a live cursor point.
 */
export function computeRubberBandPath(fromPoint, toPoint, fromSide = 'right') {
  const x1 = finiteOr(fromPoint?.x, 0);
  const y1 = finiteOr(fromPoint?.y, 0);
  const x2 = finiteOr(toPoint?.x, x1 + 60);
  const y2 = finiteOr(toPoint?.y, y1);
  const dirX = fromSide === 'left' ? -1 : fromSide === 'right' ? 1 : 0;
  const dirY = fromSide === 'top' ? -1 : fromSide === 'bottom' ? 1 : 0;
  const span = Math.hypot(x2 - x1, y2 - y1);
  const ctrl = Math.max(24, Math.min(140, span * 0.4));
  const c1x = x1 + dirX * ctrl;
  const c1y = y1 + dirY * ctrl;
  const c2x = x2 - dirX * ctrl * 0.5;
  const c2y = y2 - dirY * ctrl * 0.5;
  return `M ${round1(x1)} ${round1(y1)} C ${round1(c1x)} ${round1(c1y)}, ${round1(c2x)} ${round1(c2y)}, ${round1(x2)} ${round1(y2)}`;
}

/**
 * Prevent overlapping midpoint label pills by nudging colliding pills cleanly along Y.
 */
export function layoutConnectorLabelPills(entries = []) {
  const placed = [];
  const out = new Map();
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    if (!entry?.id || !entry?.label || !entry?.midpoint) continue;
    if (!Number.isFinite(entry.midpoint.x) || !Number.isFinite(entry.midpoint.y)) continue;
    let labelStr = '';
    try {
      labelStr = typeof entry.label === 'string' ? entry.label : String(entry.label);
    } catch {
      continue;
    }
    if (!labelStr.trim()) continue;
    const estWidth = connectorNameWidth(labelStr);
    const estHeight = 36;
    let x = round1(entry.midpoint.x);
    let y = round1(entry.midpoint.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const maxAttempts = Math.min(CANVAS_CONNECTOR_MAX_COUNT * 2, Math.max(8, placed.length * 2 + 2));
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const collides = placed.some(box => (
        Math.abs(box.x - x) < (box.w + estWidth) * 0.5 + 8 &&
        Math.abs(box.y - y) < (box.h + estHeight) * 0.5 + 8
      ));
      if (!collides) break;
      const step = Math.ceil((attempt + 1) / 2) * 48;
      // Push colliding later pills downward first so top-to-bottom source order stays preserved even under 0.42x macro-fold counter-scaling.
      const nextY = round1(entry.midpoint.y + (attempt % 2 === 0 ? step : -step));
      if (!Number.isFinite(nextY)) break;
      y = nextY;
    }
    placed.push({ x, y, w: estWidth, h: estHeight });
    out.set(entry.id, { x, y });
  }
  return out;
}

// 임시 이름 (Lane P7FIX, N-5): 연결선 알약 배치 계산 — 수평 좁은 통로만 tight 승강 허용.
// 수직 연결선(bottom<->top)은 중점에 유지하고, tight 승강이 카드 본문(저배율 25% 확장 범위 포함)과
// 겹치면 겹치지 않는 쪽(아래 또는 중점)으로 옮긴다.
export function resolveConnectorPillPlacement(geom, rawPillPos, {
  label = '',
  cardRects = [],
  tightLiftPx = 24,
  lowZoomMin = 0.25,
  zoom = 1,
  screenBelow = false, // 임시 이름 (Lane P7CHROME-D): true only while EGDESK_CARD_CHROME_PILL keeps the below drop at 24 screen px
  worldFixed = false,
} = {}) {
  const base = {
    x: finiteOr(rawPillPos?.x, finiteOr(geom?.midpoint?.x, 0)),
    y: finiteOr(rawPillPos?.y, finiteOr(geom?.midpoint?.y, 0)),
  };
  tightLiftPx = Number.isFinite(tightLiftPx) && tightLiftPx >= 0 ? tightLiftPx : 24;
  if (worldFixed) screenBelow = false;
  const zoomScale = worldFixed ? 1 : (Number.isFinite(zoom) && zoom > 1 ? zoom : 1);
  const spanDx = Math.abs((geom?.to?.x ?? 0) - (geom?.from?.x ?? 0));
  const spanDy = Math.abs((geom?.to?.y ?? 0) - (geom?.from?.y ?? 0));
  const spanDist = Math.hypot(spanDx, spanDy);
  const screenSpanDx = spanDx * zoomScale;
  const screenSpanDist = spanDist * zoomScale;
  const fromSide = geom?.from?.side || '';
  const toSide = geom?.to?.side || '';
  const isHorizEndpoints = (fromSide === 'left' || fromSide === 'right')
    && (toSide === 'left' || toSide === 'right');
  const isHorizAxis = geom?.axis === 'horizontal' && (isHorizEndpoints || (!fromSide && !toSide));
  const isTightHoriz = isHorizAxis && spanDx >= spanDy && spanDx < 175 && spanDy < 140 && spanDist < 210;

  let maxWidthPx = 0;
  if (isHorizAxis && spanDx >= spanDy && screenSpanDist > 0 && screenSpanDist < 260) {
    const fitPx = isTightHoriz
      ? Math.max(64, Math.min(160, Math.floor((screenSpanDx - 14) / 1.05)))
      : Math.max(80, Math.min(180, Math.floor((screenSpanDist - 38) / 1.38)));
    if (fitPx > 0) maxWidthPx = fitPx;
  }

  if (!isTightHoriz) {
    return {
      x: round1(base.x),
      y: round1(base.y),
      tight: false,
      placement: 'center',
      maxWidthPx,
    };
  }

  const labelText = String(label || '');
  const estW = connectorNameWidth(labelText, maxWidthPx);
  const estH = 24;
  const minZoom = Number.isFinite(lowZoomMin) && lowZoomMin > 0 && lowZoomMin <= 1 ? lowZoomMin : 0.25;
  const maxLiftWorld = tightLiftPx / minZoom;
  const rects = Array.isArray(cardRects)
    ? cardRects.map(normalizeConnectorRect).filter(Boolean)
    : [];

  const overlapAreaAt = (cx, cy, halfW, halfH) => {
    const left = cx - halfW;
    const right = cx + halfW;
    const top = cy - halfH;
    const bottom = cy + halfH;
    let total = 0;
    for (const r of rects) {
      const ow = Math.max(0, Math.min(right, r.x + r.width) - Math.max(left, r.x));
      const oh = Math.max(0, Math.min(bottom, r.y + r.height) - Math.max(top, r.y));
      total += ow * oh;
    }
    return total;
  };

  const halfW = estW / 2;
  const halfH = estH / 2;
  const above1xOverlap = overlapAreaAt(base.x, base.y - tightLiftPx, halfW, halfH);
  const aboveLowZoomOverlap = worldFixed ? above1xOverlap : overlapAreaAt(base.x, base.y - maxLiftWorld, halfW, halfH);
  const aboveOverlap = Math.max(above1xOverlap, aboveLowZoomOverlap);
  const centerOverlap = overlapAreaAt(base.x, base.y, halfW, halfH);
  const belowOverlap = overlapAreaAt(base.x, base.y + tightLiftPx, halfW, halfH);
  if (screenBelow) { // 임시 이름 (Lane P7CHROME-D): the drop is 24 / zoom canvas px, so the below spot is checked at 1x and at the lowest zoom, as the lift is
    const belowScreenOverlap = Math.max(belowOverlap, overlapAreaAt(base.x, base.y + maxLiftWorld, halfW, halfH)); // 임시 이름 (Lane P7CHROME-D)
    const screenPlacement = aboveOverlap <= centerOverlap && aboveOverlap <= belowScreenOverlap ? 'above' : (belowScreenOverlap <= centerOverlap ? 'below' : 'center'); // 임시 이름 (Lane P7CHROME-D)
    const screenY = screenPlacement === 'above' ? base.y - tightLiftPx : (screenPlacement === 'below' ? base.y + tightLiftPx : base.y); // 임시 이름 (Lane P7CHROME-D)
    return { x: round1(base.x), y: round1(screenY), tight: screenPlacement === 'above', placement: screenPlacement, maxWidthPx }; // 임시 이름 (Lane P7CHROME-D)
  } // 임시 이름 (Lane P7CHROME-D)

  if (aboveOverlap <= centerOverlap && aboveOverlap <= belowOverlap) {
    return {
      x: round1(base.x),
      y: round1(base.y - tightLiftPx),
      tight: true,
      placement: 'above',
      maxWidthPx,
    };
  }
  if (belowOverlap <= centerOverlap) {
    return {
      x: round1(base.x),
      y: round1(base.y + tightLiftPx),
      tight: false,
      placement: 'below',
      maxWidthPx,
    };
  }
  return {
    x: round1(base.x),
    y: round1(base.y),
    tight: false,
    placement: 'center',
    maxWidthPx,
  };
}

// 임시 이름(승인 대기): P1-1 / Wave 2 P1-3 connector pill occlusion helpers — hides connector pills
// covered by any visible non-endpoint non-minimized card (since connector SVG paths render behind all
// cards at z-index 4) so pills neither bleed visually onto a 3rd card nor steal clicks, while
// preserving connect-mode, inline-editing, endpoint exclusions, and unoccluded pills.
export const CANVAS_CONNECTOR_OCCLUDED_ATTR = 'data-connector-occluded';

function readRawTargetRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const x = finiteOr(rect.x ?? rect.left, NaN);
  const y = finiteOr(rect.y ?? rect.top, NaN);
  const width = finiteOr(rect.width ?? rect.w, NaN);
  const height = finiteOr(rect.height ?? rect.h, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (!(width > 0 && height > 0)) return null;
  return { x, y, width, height };
}

function isOccluderCardExcluded(target) {
  if (!target || target.kind !== 'card') return true;
  if (target.hidden === true || target.collapsed === true || target.minimized === true) return true;
  const el = target.element;
  if (el) {
    if (el.hidden === true || el.isConnected === false) return true;
    if (el.dataset?.closeState) return true;
    const cl = el.classList;
    if (cl?.contains?.('egd-card-collapsed') || cl?.contains?.('egd-side-dock-card')) return true;
    if (el.dataset?.sideDockPinned === 'true') return true;
  }
  return false;
}

export function computeConnectorPillWorldBox(pillPlacement, {
  label = '',
  zoom = 1,
  screenLabels = false,
  screenBelow = false,
  worldFixed = false,
  tightLiftPx = 24,
} = {}) {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const baseX = finiteOr(pillPlacement?.x, 0);
  let baseY = finiteOr(pillPlacement?.y, 0);
  const tight = Boolean(pillPlacement?.tight);
  const below = pillPlacement?.placement === 'below';
  if (!worldFixed && screenLabels && safeZoom !== 1) {
    if (tight) baseY += tightLiftPx - tightLiftPx / safeZoom;
    else if (below && screenBelow) baseY += tightLiftPx / safeZoom - tightLiftPx;
  }
  const labelText = String(label || '');
  const maxW = finiteOr(pillPlacement?.maxWidthPx, 0);
  const screenW = connectorNameWidth(labelText, maxW);
  const screenH = 24;
  const cssScale = worldFixed
    ? 1
    : screenLabels
      ? 1 / safeZoom
      : Math.max(1, Math.min(tight ? 1.12 : 1.32, 1 / safeZoom));
  return {
    x: round1(baseX),
    y: round1(baseY),
    halfWidth: round1((screenW * cssScale) / 2),
    halfHeight: round1((screenH * cssScale) / 2),
  };
}

function measurePillRectOverlap(pillBox, rect, pad = 0) {
  if (!pillBox || !rect) return { ow: 0, oh: 0, area: 0, centerInside: false, pillRatio: 0, rectRatio: 0 };
  const cx = pillBox.x;
  const cy = pillBox.y;
  const hw = Number.isFinite(pillBox.halfWidth) && pillBox.halfWidth > 0 ? pillBox.halfWidth : 0;
  const hh = Number.isFinite(pillBox.halfHeight) && pillBox.halfHeight > 0 ? pillBox.halfHeight : 0;
  const pillArea = hw > 0 && hh > 0 ? (2 * hw) * (2 * hh) : 0;
  const rl = rect.x - pad;
  const rt = rect.y - pad;
  const rr = rect.x + rect.width + pad;
  const rb = rect.y + rect.height + pad;
  const centerInside = cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height;
  const ow = Math.max(0, Math.min(cx + hw, rr) - Math.max(cx - hw, rl));
  const oh = Math.max(0, Math.min(cy + hh, rb) - Math.max(cy - hh, rt));
  const area = ow * oh;
  const rectArea = rect.width * rect.height;
  return {
    ow,
    oh,
    area,
    centerInside,
    pillRatio: pillArea > 0 ? area / pillArea : 0,
    rectRatio: rectArea > 0 ? area / rectArea : 0,
  };
}

function pillHitsObstacleRect(pillBox, rect, safeZoom = 1) {
  const m = measurePillRectOverlap(pillBox, rect, 0);
  if (m.centerInside) return true;
  if (m.pillRatio >= 0.08) return true;
  const minOverlapWorld = 4 / (safeZoom > 0 ? safeZoom : 1);
  if (m.ow >= minOverlapWorld && m.oh >= minOverlapWorld && (m.ow >= rect.width * 0.5 || m.oh >= rect.height * 0.5)) {
    return true;
  }
  return false;
}

export function parseCubicBezierFromPath(d) {
  if (typeof d !== 'string') return null;
  const match = /^M\s*([-+]?(?:\d+\.?\d*|\.\d+))\s+([-+]?(?:\d+\.?\d*|\.\d+))\s+C\s*([-+]?(?:\d+\.?\d*|\.\d+))\s+([-+]?(?:\d+\.?\d*|\.\d+))\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+))\s+([-+]?(?:\d+\.?\d*|\.\d+))\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+))\s+([-+]?(?:\d+\.?\d*|\.\d+))$/.exec(d.trim());
  if (!match) return null;
  const nums = match.slice(1).map(Number);
  if (nums.some(n => !Number.isFinite(n))) return null;
  return {
    p1x: nums[0], p1y: nums[1],
    c1x: nums[2], c1y: nums[3],
    c2x: nums[4], c2y: nums[5],
    p2x: nums[6], p2y: nums[7],
  };
}

export function evalCubicBezier(bez, t) {
  const u = 1 - t;
  const u2 = u * u;
  const u3 = u2 * u;
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: u3 * bez.p1x + 3 * u2 * t * bez.c1x + 3 * u * t2 * bez.c2x + t3 * bez.p2x,
    y: u3 * bez.p1y + 3 * u2 * t * bez.c1y + 3 * u * t2 * bez.c2y + t3 * bez.p2y,
  };
}

function connectorLinePoints(geom) {
  const bez = parseCubicBezierFromPath(geom?.d);
  return bez
    ? Array.from({ length: 99 }, (_, i) => evalCubicBezier(bez, (i + 1) / 100))
    : (Array.isArray(geom?.pathPoints) ? geom.pathPoints : []);
}

const isPointBehindCard = (p, rects) => rects.some(r => p.x > r.x + 1 && p.x < r.x + r.width - 1 && p.y > r.y + 1 && p.y < r.y + r.height - 1);

// Share of a connector line (0..1) that runs behind the cards it joins.
function lineShareBehindCards(geom, rects) {
  const points = connectorLinePoints(geom);
  if (points.length === 0) return 0;
  return points.filter(p => isPointBehindCard(p, rects)).length / points.length;
}

// An unnamed idle link has nothing to say: the line alone tells that the two are joined.
export function isQuietConnector(item) {
  return Boolean(item) && !item.label && item.state === 'idle';
}

// The handle of a quiet line sits halfway along its longest stretch that no card covers.
export function quietConnectorHandlePlacement(geom, cardRects = []) {
  const points = connectorLinePoints(geom);
  let best = [];
  let run = [];
  for (const p of points) {
    run = isPointBehindCard(p, cardRects) ? [] : [...run, p];
    if (run.length > best.length) best = run;
  }
  if (best.length === 0) best = points.length > 0 ? points : [geom.midpoint];
  const lengths = [0];
  for (let i = 1; i < best.length; i += 1) lengths.push(lengths[i - 1] + Math.hypot(best[i].x - best[i - 1].x, best[i].y - best[i - 1].y));
  const half = lengths[lengths.length - 1] / 2;
  const i = Math.max(1, lengths.findIndex(v => v >= half));
  const a = best[i - 1];
  const b = best[i] || a;
  const t = lengths[i] > lengths[i - 1] ? (half - lengths[i - 1]) / (lengths[i] - lengths[i - 1]) : 0;
  return { x: round1(a.x + (b.x - a.x) * t), y: round1(a.y + (b.y - a.y) * t), tight: false, placement: 'center', maxWidthPx: 0 };
}

function distanceToLine(x, y, points) {
  let best = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[i + 1] || a;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - a.x - t * dx, y - a.y - t * dy));
  }
  return best;
}

// 임시 이름(승인 대기): CFM-04/05 — 커넥터 알약이 자기 끝점 카드 본문 또는 Layer-2 크롬 바·최소화 타일·스크롤 레일과 겹치면
// 곡선 B(t) 위의 가장 가까운 빈 지점으로 옮겨 본문/크롬 침범을 방지한다. 겹치지 않으면 원래 배치를 0px 오차로 유지한다.
export function resolveConnectorPillClearOfObstacles(pillPlacement, geom, {
  fromRect = null,
  toRect = null,
  cardRects = [],
  obstacleRects = [],
  bridgeObstacleRects = null,
  label = '',
  zoom = 1,
  screenLabels = false,
  screenBelow = false,
  worldFixed = false,
  tightLiftPx = 24,
  allowOuterEscape = true,
  outerSide = null,
  safeTopWorldY = null,
  safeLeftWorldX = null,
} = {}) {
  if (!pillPlacement || !geom?.d) return pillPlacement;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const endpoints = [];
  const normFrom = readRawTargetRect(fromRect);
  const normTo = readRawTargetRect(toRect);
  if (normFrom) endpoints.push(normFrom);
  if (normTo) endpoints.push(normTo);
  const obstacles = Array.isArray(obstacleRects) ? obstacleRects.map(readRawTargetRect).filter(Boolean) : [];
  if (endpoints.length === 0 && obstacles.length === 0) return pillPlacement;

  const boxOf = (placement) => computeConnectorPillWorldBox(placement, {
    label,
    zoom: safeZoom,
    screenLabels,
    screenBelow,
    worldFixed,
    tightLiftPx,
  });

  const initialBox = boxOf(pillPlacement);
  const invadesEndpoints = (box) => endpoints.some((r) => {
    const m = measurePillRectOverlap(box, r, 0);
    return m.centerInside || m.pillRatio >= 0.45;
  });
  const hitsObstacles = (box) => obstacles.some(r => pillHitsObstacleRect(box, r, safeZoom));

  const fromSide = geom?.from?.side || '';
  const toSide = geom?.to?.side || '';
  const facingHoriz = (fromSide === 'right' && toSide === 'left') || (fromSide === 'left' && toSide === 'right');
  const facingVert = (fromSide === 'bottom' && toSide === 'top') || (fromSide === 'top' && toSide === 'bottom');
  const sameSideCorridor = Boolean(fromSide && fromSide === toSide);
  const portSpan = geom?.from && geom?.to
    ? Math.hypot((geom.to.x || 0) - (geom.from.x || 0), (geom.to.y || 0) - (geom.from.y || 0))
    : Infinity;
  const axisGap = endpoints.length === 2
    ? (facingHoriz
      ? Math.max(0, Math.max(normTo.x - (normFrom.x + normFrom.width), normFrom.x - (normTo.x + normTo.width)))
      : facingVert
        ? Math.max(0, Math.max(normTo.y - (normFrom.y + normFrom.height), normFrom.y - (normTo.y + normTo.height)))
        : portSpan)
    : Infinity;
  const pillTooWideForCorridor = endpoints.length === 2 && (
    (facingHoriz && axisGap < initialBox.halfWidth * 2 + 4 / safeZoom)
    || (facingVert && axisGap < initialBox.halfHeight * 2 + 4 / safeZoom)
  );
  const hasCompactEndpoint = endpoints.length === 2 && (
    normFrom.height <= 96 || normTo.height <= 96
    || normFrom.width <= 96 || normTo.width <= 96
    || Math.min(normFrom.height, normTo.height) < Math.max(normFrom.height, normTo.height) * 0.65
  );
  const isNarrowGap = endpoints.length === 2
    && (facingHoriz || facingVert || sameSideCorridor)
    && (portSpan < 64 || (pillTooWideForCorridor && (hasCompactEndpoint || safeZoom >= 0.45)));
  const endpointOverlapArea = (box) => endpoints.reduce((sum, r) => sum + measurePillRectOverlap(box, r, 0).area, 0);
  // A pill filling a vertical seam conceals both ends, even without touching either card.
  const coveredSeam = facingVert && isNarrowGap && axisGap < initialBox.halfHeight * 2 + 8 / safeZoom;
  const narrowEndpointHit = isNarrowGap && endpointOverlapArea(initialBox) > 0;
  const enforceSafeTop = Number.isFinite(safeTopWorldY);
  const corridorHasVisibleFloor = !enforceSafeTop
    || Math.max(...endpoints.map(r => r.y + r.height), initialBox.y) >= safeTopWorldY;
  const clipsTopHud = (box) => enforceSafeTop && corridorHasVisibleFloor && (box.y - box.halfHeight) < safeTopWorldY;
  const enforceSafeLeft = Number.isFinite(safeLeftWorldX);
  const corridorHasVisibleRight = !enforceSafeLeft
    || Math.max(...endpoints.map(r => r.x + r.width), initialBox.x) >= safeLeftWorldX;
  const clipsLeftHud = (box) => enforceSafeLeft && corridorHasVisibleRight && (box.x - box.halfWidth) < safeLeftWorldX;

  const initialClear = !invadesEndpoints(initialBox) && !hitsObstacles(initialBox) && !narrowEndpointHit && !clipsTopHud(initialBox) && !clipsLeftHud(initialBox);
  if (initialClear && !coveredSeam) return pillPlacement;

  const bez = parseCubicBezierFromPath(geom.d);
  const detourPts = !bez && geom.detoured && Array.isArray(geom.pathPoints) && geom.pathPoints.length >= 2
    ? geom.pathPoints
    : null;
  if (!bez && !detourPts) return pillPlacement;

  const otherCards = Array.isArray(cardRects) ? cardRects.map(readRawTargetRect).filter(Boolean) : [];
  const endPad = 3 / safeZoom;
  const obsPad = 2 / safeZoom;

  const curveCandidatePoints = [];
  if (bez) {
    for (let step = 1; step <= 16; step += 1) {
      const delta = step * 0.025;
      if (0.5 + delta <= 0.901) curveCandidatePoints.push(evalCubicBezier(bez, 0.5 + delta));
      if (0.5 - delta >= 0.099) curveCandidatePoints.push(evalCubicBezier(bez, 0.5 - delta));
    }
  } else if (detourPts) {
    const startIdx = Math.max(1, Math.floor(detourPts.length * 0.1));
    const endIdx = Math.min(detourPts.length - 2, Math.ceil(detourPts.length * 0.9));
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      const pt = detourPts[idx];
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) curveCandidatePoints.push(pt);
    }
    curveCandidatePoints.sort((u, v) => (
      Math.hypot(u.x - pillPlacement.x, u.y - pillPlacement.y)
      - Math.hypot(v.x - pillPlacement.x, v.y - pillPlacement.y)
    ));
  }

  let fallbackClear = null;
  // A covered seam keeps its short direct line when neither side aisle is open.
  let seamDirect = initialClear ? pillPlacement : null;
  for (let i = 0; i < curveCandidatePoints.length; i += 1) {
    const pt = curveCandidatePoints[i];
    const cand = {
      ...pillPlacement,
      x: round1(pt.x),
      y: round1(pt.y),
      tight: false,
      placement: 'center',
    };
    const box = boxOf(cand);
    const hitsAnyCard = otherCards.some((r) => {
      const m = measurePillRectOverlap(box, r, 0);
      return m.centerInside || m.pillRatio >= 0.10;
    });
    if (hitsAnyCard) continue;
    if (invadesEndpoints(box) || hitsObstacles(box) || clipsTopHud(box) || clipsLeftHud(box)) continue;
    const paddedClean = endpoints.every(r => measurePillRectOverlap(box, r, endPad).area === 0)
      && obstacles.every(r => measurePillRectOverlap(box, r, obsPad).area === 0)
      && otherCards.every(r => measurePillRectOverlap(box, r, 0).area === 0);
    if (paddedClean) {
      if (!coveredSeam) return cand;
      seamDirect ||= cand;
    }
    if (!fallbackClear) fallbackClear = cand;
  }

  // W5-07 / W9-D7: Narrow-gap (<64px) perpendicular / outer-arc label placement fallback when B(t) has no card-free point.
  // Once placed outside the narrow corridor, widen maxWidthPx so Korean labels are not crushed to 1 syllable,
  // measure distance from the true gap midpoint with a slight preference for bottom over top-chrome-bar clutter,
  // and tag outerEscaped/outerSide so syncAll routes the SVG bridge curve cleanly through the pill center (0px detachment).
  if (allowOuterEscape && (outerSide || isNarrowGap) && (outerSide || coveredSeam || !fallbackClear || endpointOverlapArea(boxOf(fallbackClear)) > 0)) {
    const gapMidX = ((geom.from?.x ?? pillPlacement.x) + (geom.to?.x ?? pillPlacement.x)) * 0.5;
    const gapMidY = ((geom.from?.y ?? pillPlacement.y) + (geom.to?.y ?? pillPlacement.y)) * 0.5;
    const uMinX = Math.min(normFrom.x, normTo.x);
    const uMaxX = Math.max(normFrom.x + normFrom.width, normTo.x + normTo.width);
    const uMinY = Math.min(normFrom.y, normTo.y);
    const uMaxY = Math.max(normFrom.y + normFrom.height, normTo.y + normTo.height);
    const outerMaxWidthPx = Math.max(finiteOr(pillPlacement.maxWidthPx, 0), 180);
    const probeCenter = boxOf({ ...pillPlacement, x: gapMidX, y: gapMidY, tight: false, placement: 'center', maxWidthPx: outerMaxWidthPx });
    const hw = probeCenter.halfWidth;
    const hh = probeCenter.halfHeight;
    const pad = 10 / safeZoom;
    const chromeTopPad = 36 / safeZoom;
    const sideBackPenalty = facingHoriz ? (160 / safeZoom) : 0;
    const outerPoints = [
      { x: gapMidX, y: uMaxY + hh + pad, side: 'bottom', penalty: 0 },
      { x: gapMidX, y: uMaxY + hh + 3 / safeZoom, side: 'bottom', penalty: 6 / safeZoom },
      { x: gapMidX - hw - pad, y: uMaxY + hh + pad, side: 'bottom', penalty: 32 / safeZoom },
      { x: gapMidX + hw + pad, y: uMaxY + hh + pad, side: 'bottom', penalty: 32 / safeZoom },
      { x: gapMidX, y: uMinY - hh - pad, side: 'top', penalty: 24 / safeZoom },
      { x: gapMidX, y: uMinY - chromeTopPad - hh - pad, side: 'top', penalty: 36 / safeZoom },
      { x: gapMidX, y: uMinY - chromeTopPad * 2 - hh - pad, side: 'top', penalty: 56 / safeZoom },
      { x: gapMidX, y: uMinY - chromeTopPad * 2.8 - hh - pad, side: 'top', penalty: 72 / safeZoom },
      { x: uMaxX + hw + pad, y: gapMidY, side: 'right', penalty: sideBackPenalty },
      { x: uMinX - hw - pad, y: gapMidY, side: 'left', penalty: sideBackPenalty },
    ];
    // W11-08: When one endpoint is compact (collapsed Entity Frame or minimized tile) across a horizontal corridor
    // narrower than the zoom-scaled pill, prefer the clean open L-pocket directly below/above the compact endpoint
    // beside the taller endpoint's facing side (0px² overlap with both endpoints & neighbor cards).
    if (facingHoriz && axisGap >= 48) {
      const leftCard = normFrom.x <= normTo.x ? normFrom : normTo;
      const rightCard = leftCard === normFrom ? normTo : normFrom;
      const leftIsFrom = leftCard === normFrom;
      const pocketPadX = 14 / safeZoom;
      const pocketPadY = 12 / safeZoom;
      if (rightCard.height < leftCard.height * 0.65) {
        const px = leftCard.x + leftCard.width + hw + pocketPadX;
        outerPoints.unshift(
          { x: px, y: Math.max(gapMidY, rightCard.y + rightCard.height + hh + pocketPadY), side: leftIsFrom ? 'pocket-below-to' : 'pocket-below-from', penalty: 0 },
          { x: px, y: Math.min(gapMidY, rightCard.y - hh - pocketPadY), side: leftIsFrom ? 'pocket-above-to' : 'pocket-above-from', penalty: 18 / safeZoom },
        );
      } else if (leftCard.height < rightCard.height * 0.65) {
        const px = rightCard.x - hw - pocketPadX;
        outerPoints.unshift(
          { x: px, y: Math.max(gapMidY, leftCard.y + leftCard.height + hh + pocketPadY), side: leftIsFrom ? 'pocket-below-from' : 'pocket-below-to', penalty: 0 },
          { x: px, y: Math.min(gapMidY, leftCard.y - hh - pocketPadY), side: leftIsFrom ? 'pocket-above-from' : 'pocket-above-to', penalty: 18 / safeZoom },
        );
      }
    }
    let bestOuter = null, sideBridge = null;
    let bestScore = Infinity;
    for (const pt of outerPoints) {
      if (outerSide && pt.side !== outerSide) continue;
      const cand = {
        ...pillPlacement,
        x: round1(pt.x),
        y: round1(pt.y),
        tight: false,
        placement: 'center',
        maxWidthPx: outerMaxWidthPx,
        outerEscaped: true,
        outerSide: pt.side,
      };
      const box = boxOf(cand);
      const clean = !clipsTopHud(box)
        && !clipsLeftHud(box)
        && endpoints.every(r => measurePillRectOverlap(box, r, endPad).area === 0)
        && obstacles.every(r => measurePillRectOverlap(box, r, obsPad).area === 0)
        && otherCards.every(r => measurePillRectOverlap(box, r, 0).area === 0);
      if (!clean) continue;
      const score = Math.hypot(pt.x - gapMidX, pt.y - gapMidY) + pt.penalty;
      const sideSeat = coveredSeam && (pt.side === 'left' || pt.side === 'right');
      if (!sideSeat && score >= bestScore) continue;
      // A seat whose line cannot be drawn would leave the pill floating away from the connector.
      const bridge = buildNarrowGapOuterBridgeGeom(geom, cand, normFrom, normTo, bridgeObstacleRects || otherCards);
      if (bridge === geom) continue;
      const seat = { score, cand, behind: coveredSeam ? lineShareBehindCards(bridge, endpoints) : 0 };
      outerSeatCost.set(cand, seat);
      if (sideSeat && (!sideBridge || seat.behind < sideBridge.behind || (seat.behind === sideBridge.behind && score < sideBridge.score))) sideBridge = seat;
      if (score < bestScore) {
        bestScore = score;
        bestOuter = seat;
      }
    }
    if (outerSide && bestOuter) return bestOuter.cand;
    const direct = seamDirect || (fallbackClear && endpointOverlapArea(boxOf(fallbackClear)) === 0 ? fallbackClear : null);
    // The side aisle wins only when it shows at least as much of the line as the other choice.
    if (sideBridge && sideBridge.behind <= (direct ? lineShareBehindCards(geom, endpoints) : bestOuter.behind)) return sideBridge.cand;
    if (direct) return direct;
    if (bestOuter) return bestOuter.cand;
  }

  return seamDirect || fallbackClear || pillPlacement;
}

// How far round each outer seat goes and how much of its line the cards hide, for comparing two sides.
const outerSeatCost = new WeakMap();
const HELD_SIDE_MARGIN = 32;
const HELD_STRAIGHT_ROOM = 8;
const SIDE_CHANGE_MS = 190;
const NAME_UNDER_POINTER_ATTR = 'data-egd-connector-name-under-pointer';

// The outer seat a line takes at 100%, or null when it runs straight there.
// heldSide: the side it has while a card is being dragged (null: straight). It is left only when it is gone or another is clearly better.
function routeSeatAt100({ item, geom, _routingObstacles }, rawPillPos, { fromRect, toRect, cardRects, obstacleRects, targets, connectMode, editing, screenBelow, worldFixed }, heldSide) {
  const label = item.label;
  const start = resolveConnectorPillPlacement(geom, rawPillPos, { label, worldFixed, cardRects, screenBelow });
  const covered = isConnectorPillOccluded(computeConnectorPillWorldBox(start, { label, worldFixed }), item, targets, { connectMode, editing });
  const place = (allowOuterEscape, outerSide = null) => resolveConnectorPillClearOfObstacles(start, geom, {
    fromRect, toRect, cardRects, obstacleRects, bridgeObstacleRects: _routingObstacles || [], label, worldFixed, allowOuterEscape, outerSide,
  });
  const best = place(!covered);
  const seat = best?.outerEscaped ? best : null;
  if (!heldSide || seat?.outerSide === heldSide) return seat;
  const kept = place(true, heldSide);
  if (!kept?.outerEscaped || kept.outerSide !== heldSide) return seat;
  if (!seat) {
    const box = computeConnectorPillWorldBox(best, { label, worldFixed });
    const roomy = [fromRect, toRect, ...cardRects].every(rect => !rect || measurePillRectOverlap(box, rect, HELD_STRAIGHT_ROOM).area === 0);
    return roomy ? null : kept;
  }
  const now = outerSeatCost.get(kept), next = outerSeatCost.get(seat);
  if (!now || !next) return seat;
  const clearlyBetter = now.behind - next.behind > 0.1 || (next.behind <= now.behind && now.score - next.score > HELD_SIDE_MARGIN);
  return clearlyBetter ? seat : kept;
}

export function buildNarrowGapOuterBridgeGeom(geom, resolvedPlacement, fromRect, toRect, obstacleRects = null) {
  if (!geom || !resolvedPlacement?.outerEscaped) return geom;
  const normFrom = readRawTargetRect(fromRect);
  const normTo = readRawTargetRect(toRect);
  if (!normFrom || !normTo) return geom;
  const mx = finiteOr(resolvedPlacement.x, NaN);
  const my = finiteOr(resolvedPlacement.y, NaN);
  if (!Number.isFinite(mx) || !Number.isFinite(my)) return geom;
  const normObstacles = [];
  if (Array.isArray(obstacleRects) && obstacleRects.length > 0) {
    for (let i = 0; i < obstacleRects.length; i += 1) {
      const rawObs = obstacleRects[i];
      const r = readRawTargetRect(rawObs);
      if (!r) continue;
      if (rectsOverlapPositive(r, normFrom, 0) || rectsOverlapPositive(r, normTo, 0)) continue;
      const chromeTop = Number.isFinite(rawObs?.chromeTopPx) && rawObs.chromeTopPx > 0
        ? rawObs.chromeTopPx
        : (Number.isFinite(rawObs?.topChromePx) && rawObs.topChromePx > 0 ? rawObs.topChromePx : 0);
      if (chromeTop > 0) {
        const expanded = { x: r.x, y: r.y - chromeTop, width: r.width, height: r.height + chromeTop };
        if (!rectsOverlapPositive(expanded, normFrom, 0) && !rectsOverlapPositive(expanded, normTo, 0)) {
          normObstacles.push(expanded);
          continue;
        }
      }
      normObstacles.push(r);
    }
  }
  const side = resolvedPlacement.outerSide || 'bottom';
  if (side === 'bottom' || side === 'top') {
    const fromCx = normFrom.x + normFrom.width * 0.5;
    const toCx = normTo.x + normTo.width * 0.5;
    const fromInset = Math.min(36, Math.max(16, normFrom.width * 0.12));
    const toInset = Math.min(36, Math.max(16, normTo.width * 0.12));
    const x0 = fromCx <= toCx ? (normFrom.x + normFrom.width - fromInset) : (normFrom.x + fromInset);
    const x3 = fromCx <= toCx ? (normTo.x + toInset) : (normTo.x + normTo.width - toInset);
    const y0 = side === 'bottom' ? (normFrom.y + normFrom.height) : normFrom.y;
    const y3 = side === 'bottom' ? (normTo.y + normTo.height) : normTo.y;
    const shiftX = (mx - (x0 + x3) * 0.5) / 0.75;
    const c1x = x0 + shiftX;
    const c2x = x3 + shiftX;
    const cy = (my - 0.125 * (y0 + y3)) / 0.75;
    if (normObstacles.length > 0 && cubicIntersectsObstacles({ x: x0, y: y0 }, c1x, cy, c2x, cy, { x: x3, y: y3 }, normObstacles)) {
      return geom;
    }
    return {
      ...geom,
      d: `M ${round1(x0)} ${round1(y0)} C ${round1(c1x)} ${round1(cy)}, ${round1(c2x)} ${round1(cy)}, ${round1(x3)} ${round1(y3)}`,
      from: { ...geom.from, side, x: round1(x0), y: round1(y0) },
      to: { ...geom.to, side, x: round1(x3), y: round1(y3) },
      midpoint: { x: round1(mx), y: round1(my) },
      angleDeg: round1(Math.atan2(y3 - cy, x3 - c2x) * (180 / Math.PI)),
      startAngleDeg: round1(Math.atan2(y0 - cy, x0 - c1x) * (180 / Math.PI)),
    };
  }
  if (side === 'right' || side === 'left') {
    const fromCy = normFrom.y + normFrom.height * 0.5;
    const toCy = normTo.y + normTo.height * 0.5;
    const fromInset = Math.min(36, Math.max(16, normFrom.height * 0.12));
    const toInset = Math.min(36, Math.max(16, normTo.height * 0.12));
    // On overlapping cards the nearest corner can be hidden behind the other endpoint.
    const exposedY = (r, other, inset, above) => above
      ? Math.max(r.y + inset, Math.min(r.y + r.height, other.y) - inset)
      : Math.min(r.y + r.height - inset, Math.max(r.y, other.y + other.height) + inset);
    const fromAbove = fromCy <= toCy;
    const x0 = side === 'right' ? (normFrom.x + normFrom.width) : normFrom.x;
    const x3 = side === 'right' ? (normTo.x + normTo.width) : normTo.x;
    const cx = (mx - 0.125 * (x0 + x3)) / 0.75;
    // Use the attachment that hides less of the line and is not blocked by a neighbor.
    const attachments = [
      [exposedY(normFrom, normTo, fromInset, fromAbove), exposedY(normTo, normFrom, toInset, fromCy > toCy)],
      [fromAbove ? normFrom.y + normFrom.height - fromInset : normFrom.y + fromInset, fromAbove ? normTo.y + toInset : normTo.y + normTo.height - toInset],
    ];
    let best = null, bestBehind = Infinity;
    for (const [y0, y3] of attachments) {
      const shiftY = (my - (y0 + y3) * 0.5) / 0.75;
      const c1y = y0 + shiftY;
      const c2y = y3 + shiftY;
      if (normObstacles.length > 0 && cubicIntersectsObstacles({ x: x0, y: y0 }, cx, c1y, cx, c2y, { x: x3, y: y3 }, normObstacles)) continue;
      const bridge = {
        ...geom,
        d: `M ${round1(x0)} ${round1(y0)} C ${round1(cx)} ${round1(c1y)}, ${round1(cx)} ${round1(c2y)}, ${round1(x3)} ${round1(y3)}`,
        from: { ...geom.from, side, x: round1(x0), y: round1(y0) },
        to: { ...geom.to, side, x: round1(x3), y: round1(y3) },
        midpoint: { x: round1(mx), y: round1(my) },
        angleDeg: round1(Math.atan2(y3 - c2y, x3 - cx) * (180 / Math.PI)),
        startAngleDeg: round1(Math.atan2(y0 - c1y, x0 - cx) * (180 / Math.PI)),
      };
      const behind = lineShareBehindCards(bridge, [normFrom, normTo]);
      if (behind < bestBehind) {
        best = bridge;
        bestBehind = behind;
      }
    }
    return best || geom;
  }
  if (side === 'pocket-below-to' || side === 'pocket-above-to') {
    const isBelow = side === 'pocket-below-to';
    const fromCx = normFrom.x + normFrom.width * 0.5;
    const toCx = normTo.x + normTo.width * 0.5;
    const fromSide = fromCx <= toCx ? 'right' : 'left';
    const toSide = isBelow ? 'bottom' : 'top';
    const fromPadY = Math.min(24, Math.max(8, normFrom.height * 0.12));
    const toPadX = Math.min(28, Math.max(12, normTo.width * 0.16));
    const x0 = fromSide === 'right' ? (normFrom.x + normFrom.width) : normFrom.x;
    const y0 = Math.min(normFrom.y + normFrom.height - fromPadY, Math.max(normFrom.y + fromPadY, my));
    const x3 = normTo.width <= 140
      ? (normTo.x + normTo.width * 0.5)
      : Math.min(normTo.x + normTo.width - toPadX, Math.max(normTo.x + toPadX, mx));
    const y3 = isBelow ? (normTo.y + normTo.height) : normTo.y;
    const c1x = (mx - 0.125 * x0 - 0.5 * x3) / 0.375;
    const c2y = (my - 0.5 * y0 - 0.125 * y3) / 0.375;
    if (normObstacles.length > 0 && cubicIntersectsObstacles({ x: x0, y: y0 }, c1x, y0, x3, c2y, { x: x3, y: y3 }, normObstacles)) {
      return geom;
    }
    return {
      ...geom,
      d: `M ${round1(x0)} ${round1(y0)} C ${round1(c1x)} ${round1(y0)}, ${round1(x3)} ${round1(c2y)}, ${round1(x3)} ${round1(y3)}`,
      from: { ...geom.from, side: fromSide, x: round1(x0), y: round1(y0) },
      to: { ...geom.to, side: toSide, x: round1(x3), y: round1(y3) },
      midpoint: { x: round1(mx), y: round1(my) },
      angleDeg: round1(Math.atan2(y3 - c2y, 0) * (180 / Math.PI)),
      startAngleDeg: round1(Math.atan2(0, x0 - c1x) * (180 / Math.PI)),
    };
  }
  if (side === 'pocket-below-from' || side === 'pocket-above-from') {
    const isBelow = side === 'pocket-below-from';
    const fromCx = normFrom.x + normFrom.width * 0.5;
    const toCx = normTo.x + normTo.width * 0.5;
    const fromSide = isBelow ? 'bottom' : 'top';
    const toSide = fromCx <= toCx ? 'left' : 'right';
    const fromPadX = Math.min(28, Math.max(12, normFrom.width * 0.16));
    const toPadY = Math.min(24, Math.max(8, normTo.height * 0.12));
    const x0 = normFrom.width <= 140
      ? (normFrom.x + normFrom.width * 0.5)
      : Math.min(normFrom.x + normFrom.width - fromPadX, Math.max(normFrom.x + fromPadX, mx));
    const y0 = isBelow ? (normFrom.y + normFrom.height) : normFrom.y;
    const x3 = toSide === 'left' ? normTo.x : (normTo.x + normTo.width);
    const y3 = Math.min(normTo.y + normTo.height - toPadY, Math.max(normTo.y + toPadY, my));
    const c1y = (my - 0.125 * y0 - 0.5 * y3) / 0.375;
    const c2x = (mx - 0.5 * x0 - 0.125 * x3) / 0.375;
    if (normObstacles.length > 0 && cubicIntersectsObstacles({ x: x0, y: y0 }, x0, c1y, c2x, y3, { x: x3, y: y3 }, normObstacles)) {
      return geom;
    }
    return {
      ...geom,
      d: `M ${round1(x0)} ${round1(y0)} C ${round1(x0)} ${round1(c1y)}, ${round1(c2x)} ${round1(y3)}, ${round1(x3)} ${round1(y3)}`,
      from: { ...geom.from, side: fromSide, x: round1(x0), y: round1(y0) },
      to: { ...geom.to, side: toSide, x: round1(x3), y: round1(y3) },
      midpoint: { x: round1(mx), y: round1(my) },
      angleDeg: round1(Math.atan2(0, x3 - c2x) * (180 / Math.PI)),
      startAngleDeg: round1(Math.atan2(y0 - c1y, 0) * (180 / Math.PI)),
    };
  }
  return geom;
}

export function isConnectorPillOccluded(pillBox, connector, targets = [], {
  connectMode = false,
  editing = false,
  minAreaRatio = 0.5,
  includeEndpoints = false,
  extraObstacleRects = null,
  zoom = 1,
} = {}) {
  if (connectMode || editing) return false;
  if (!pillBox || !Number.isFinite(pillBox.x) || !Number.isFinite(pillBox.y)) return false;
  if (!connector?.from || !connector?.to) return false;

  const fromKey = endpointKey(connector.from);
  const toKey = endpointKey(connector.to);
  const cx = pillBox.x;
  const cy = pillBox.y;
  const hw = Number.isFinite(pillBox.halfWidth) && pillBox.halfWidth > 0 ? pillBox.halfWidth : 0;
  const hh = Number.isFinite(pillBox.halfHeight) && pillBox.halfHeight > 0 ? pillBox.halfHeight : 0;
  const pillArea = hw > 0 && hh > 0 ? (2 * hw) * (2 * hh) : 0;
  const threshold = Number.isFinite(minAreaRatio) && minAreaRatio > 0 && minAreaRatio <= 1 ? minAreaRatio : 0.5;

  if (Array.isArray(targets) && targets.length > 0) {
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      if (isOccluderCardExcluded(t)) continue;
      const tk = endpointKey(t);
      if (!includeEndpoints && (tk === fromKey || tk === toKey)) continue;
      const r = readRawTargetRect(t.rect);
      if (!r) continue;
      if (cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height) {
        return true;
      }
      if (pillArea > 0) {
        const ow = Math.max(0, Math.min(cx + hw, r.x + r.width) - Math.max(cx - hw, r.x));
        const oh = Math.max(0, Math.min(cy + hh, r.y + r.height) - Math.max(cy - hh, r.y));
        if ((ow * oh) / pillArea >= threshold) return true;
      }
    }
  }
  if (Array.isArray(extraObstacleRects) && extraObstacleRects.length > 0) {
    const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    for (let i = 0; i < extraObstacleRects.length; i += 1) {
      const r = readRawTargetRect(extraObstacleRects[i]);
      if (!r) continue;
      if (pillHitsObstacleRect(pillBox, r, safeZoom)) return true;
    }
  }
  return false;
}

// 임시 이름(승인 대기): W15-07 — post-pass inter-pill collision de-conflictor for low-zoom (0.25x..0.45x)
// shared corridors so sibling connector pills never stack on top of each other (0 px² pill-to-pill overlap).
export function deconflictConnectorPillPlacements(entries = [], {
  zoom = 1,
  screenLabels = false,
  screenBelow = false,
  worldFixed = false,
  cardRects = [],
  obstacleRects = [],
  safeTopWorldY = null,
  safeLeftWorldX = null,
  editingConnectorId = null,
} = {}) {
  if (!Array.isArray(entries) || entries.length < 2) return 0;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const cssScale = worldFixed ? 1 : (screenLabels ? 1 / safeZoom : Math.max(1, Math.min(1.32, 1 / safeZoom)));
  const padX = worldFixed ? 8 : 8 / safeZoom;
  const padY = worldFixed ? 6 : 6 / safeZoom;
  const normCards = Array.isArray(cardRects) ? cardRects.map(readRawTargetRect).filter(Boolean) : [];
  const normObstacles = Array.isArray(obstacleRects) ? obstacleRects.map(readRawTargetRect).filter(Boolean) : [];

  const effBoxOf = (placement, labelText) => {
    const base = computeConnectorPillWorldBox(placement, {
      label: labelText,
      zoom: safeZoom,
      screenLabels,
      screenBelow,
      worldFixed,
    });
    const labelStr = String(labelText || '');
    const estScreenW = Math.max(60, Math.min(200, labelStr.length * 12.5 + 38));
    const maxW = finiteOr(placement?.maxWidthPx, 0);
    const effScreenW = maxW > 0 ? Math.min(estScreenW, maxW) : estScreenW;
    return {
      x: base.x,
      y: base.y,
      halfWidth: Math.max(base.halfWidth, round1((effScreenW * cssScale) / 2)),
      halfHeight: Math.max(base.halfHeight, round1(14 * cssScale)),
    };
  };

  const boxesOverlap = (a, b) => (
    Math.abs(a.x - b.x) < (a.halfWidth + b.halfWidth + padX)
    && Math.abs(a.y - b.y) < (a.halfHeight + b.halfHeight + padY)
  );

  const visible = [];
  const placed = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry?.resolvedPlacement || entry.occluded) continue;
    const labelText = entry.quiet ? QUIET_CONNECTOR_TEXT : String(entry.item?.label || '');
    const box = effBoxOf(entry.resolvedPlacement, labelText);
    if (editingConnectorId && entry.item?.id === editingConnectorId) {
      placed.push(box);
      continue;
    }
    visible.push({ entry, labelText, box, id: String(entry.item?.id || i) });
  }
  if (visible.length === 0 || (visible.length + placed.length) < 2) return 0;

  // A hidden handle never pushes a name away.
  visible.sort((a, b) => Boolean(a.entry.quiet) - Boolean(b.entry.quiet) || a.box.y - b.box.y || a.box.x - b.box.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let moved = 0;
  for (let i = 0; i < visible.length; i += 1) {
    const cur = visible[i];
    if (!placed.some(prev => boxesOverlap(cur.box, prev))) {
      placed.push(cur.box);
      continue;
    }
    const stepY = Math.max(cur.box.halfHeight * 2 + padY * 1.5, 32 * cssScale);
    const offsets = [];
    for (let ring = 1; ring <= 6; ring += 1) {
      offsets.push([0, ring * stepY], [0, -ring * stepY]);
    }
    for (let ring = 1; ring <= 3; ring += 1) {
      const dx = ring * Math.max(cur.box.halfWidth * 0.85, 56 * cssScale);
      offsets.push([dx, stepY], [-dx, stepY], [dx, -stepY], [-dx, -stepY], [dx, 0], [-dx, 0]);
    }

    let bestCand = null;
    let bestBox = null;
    let bestScore = Infinity;
    for (let j = 0; j < offsets.length; j += 1) {
      const [dx, dy] = offsets[j];
      const cand = {
        ...cur.entry.resolvedPlacement,
        x: round1(cur.box.x + dx),
        y: round1(cur.box.y + dy),
        tight: false,
        placement: 'center',
      };
      const candBox = effBoxOf(cand, cur.labelText);
      if (placed.some(prev => boxesOverlap(candBox, prev))) continue;
      if (Number.isFinite(safeTopWorldY) && (candBox.y - candBox.halfHeight) < safeTopWorldY) continue;
      if (Number.isFinite(safeLeftWorldX) && (candBox.x - candBox.halfWidth) < safeLeftWorldX) continue;
      let cardPenalty = 0;
      for (let c = 0; c < normCards.length; c += 1) {
        const m = measurePillRectOverlap(candBox, normCards[c], 0);
        if (m.area > 0) cardPenalty += m.area * (m.centerInside ? 20 : 8);
      }
      for (let o = 0; o < normObstacles.length; o += 1) {
        if (pillHitsObstacleRect(candBox, normObstacles[o], safeZoom)) cardPenalty += 50000;
      }
      const score = cardPenalty + Math.hypot(dx, dy);
      if (score < bestScore) {
        bestScore = score;
        bestCand = cand;
        bestBox = candBox;
      }
    }

    if (bestCand && bestBox) {
      cur.entry.resolvedPlacement = bestCand;
      if (bestCand.outerEscaped && cur.entry.fromRect && cur.entry.toRect) {
        const bridged = buildNarrowGapOuterBridgeGeom(cur.entry.geom, bestCand, cur.entry.fromRect, cur.entry.toRect, cur.entry._routingObstacles);
        if (bridged && bridged !== cur.entry.geom) cur.entry.geom = bridged;
      }
      placed.push(bestBox);
      moved += 1;
    } else {
      placed.push(cur.box);
    }
  }
  return moved;
}

const NAME_SAMPLES = 80;
const NAME_JUMP_PX = 12;
// What a name gives up first when there is no clear place on its line, cheapest first: the middle of the line,
// then its own arrowhead, another line's arrowhead (that one speaks for somebody else), another name, and last a card,
// by how deep it goes in: between two cards closer than a name is tall it takes a little of both edges and no words.
const NAME_COST = Object.freeze({ offLine: 2000, ownHead: 4000, otherHead: 8000, name: 16000, card: 20000, cardDepth: 4000 });

// The line at even steps of its length, so that a place on it stays the same place while the line stretches.
function evenLinePoints(geom) {
  const points = geom?.from && geom?.to ? [geom.from, ...connectorLinePoints(geom), geom.to] : connectorLinePoints(geom);
  const along = [0];
  for (let i = 1; i < points.length; i += 1) along.push(along[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const whole = along[along.length - 1];
  if (!(whole > 0)) return null;
  const out = [];
  for (let n = 0, i = 1; n <= NAME_SAMPLES; n += 1) {
    const want = whole * n / NAME_SAMPLES;
    while (i < points.length - 1 && along[i] < want) i += 1;
    const part = along[i] > along[i - 1] ? (want - along[i - 1]) / (along[i] - along[i - 1]) : 0;
    out.push({ x: points[i - 1].x + (points[i].x - points[i - 1].x) * part, y: points[i - 1].y + (points[i].y - points[i - 1].y) * part });
  }
  return out;
}

// Canvas width of a name, close enough to keep clear of things without measuring the DOM on every sync.
function connectorNameNarrow(maxWidthPx) {
  return maxWidthPx > 0 && maxWidthPx < 76;
}

function connectorNameWidth(label, maxWidthPx) {
  const sides = connectorNameNarrow(maxWidthPx) ? 40 : 52;
  let width = 4;
  for (const ch of String(label || '')) width += ch === ' ' ? 3 : ch.charCodeAt(0) > 0x2e7f ? 10.5 : 6.5;
  return Math.min(sides + Math.max(24, width), maxWidthPx > 0 ? maxWidthPx : 204);
}

const boxFrom = (x, y, halfWidth, halfHeight) => ({ x, y, halfWidth, halfHeight });
const boxesMeet = (a, b, pad) => Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth + pad && Math.abs(a.y - b.y) < a.halfHeight + b.halfHeight + pad;

// Arrowheads that can be seen: a tip under another card is not covered by a name.
function connectorHeadBoxes(entries, cards) {
  const heads = [];
  const add = (entry, end, angleDeg) => {
    const rad = finiteOr(angleDeg, 0) * Math.PI / 180;
    const x = end.x - Math.cos(rad) * 4.5;
    const y = end.y - Math.sin(rad) * 4.5;
    if (!isPointBehindCard({ x, y }, cards)) heads.push({ entry, box: boxFrom(x, y, 5, 5) });
  };
  for (const entry of entries) {
    if (!entry.geom?.to) continue;
    add(entry, entry.geom.to, entry.geom.angleDeg);
    if (entry.item?.direction === 'bidirectional') add(entry, entry.geom.from, entry.geom.startAngleDeg);
  }
  return heads;
}

// Last look at the names: each stands on its own line, clear of arrowheads, cards and the names before it.
// heldSeats: where each name sat on its line while a card is being dragged; it is left only when something is in the way there.
// clearOnly: a place with anything in the way is no place at all, and is not looked at further.
export function seatConnectorNames(entries = [], { scale = 1, drawnAt = placement => placement, cards = [], signs = [], heldSeats = null, editingConnectorId = null, clearOnly = false, heads = connectorHeadBoxes(entries, cards) } = {}) {
  const seats = new Map();
  const cardBoxes = cards.map(r => boxFrom(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2));
  const signBoxes = signs.map(r => boxFrom(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2));
  const placed = [];
  let moved = 0;
  for (const entry of entries) {
    if (entry.quiet || entry.occluded || !entry.resolvedPlacement) continue;
    const placement = entry.resolvedPlacement;
    const start = { ...placement, ...drawnAt(placement) };
    const halfWidth = connectorNameWidth(entry.item.label || CANVAS_CONNECTOR_STATE_LABELS[entry.item.state], start.maxWidthPx) * scale / 2;
    const halfHeight = 12 * scale;
    const at = (x, y) => boxFrom(x, y, halfWidth, halfHeight);
    if (entry.item.id === editingConnectorId) { placed.push(at(start.x, start.y)); continue; }
    const all = evenLinePoints(entry.geom);
    if (!all) { placed.push(at(start.x, start.y)); continue; }
    const line = all.filter((_, i) => i % 2 === 0);
    const cost = (x, y) => {
      const box = at(x, y);
      const onLine = () => line.some(p => Math.abs(p.x - x) <= halfWidth + 10 && Math.abs(p.y - y) <= halfHeight + 2);
      if (clearOnly) return cardBoxes.some(card => boxesMeet(box, card, 0)) || !onLine() || signBoxes.some(sign => boxesMeet(box, sign, 2)) || heads.some(head => boxesMeet(box, head.box, 2)) ? Infinity : 0;
      let sum = 0;
      for (const head of heads) if (boxesMeet(box, head.box, 2)) sum += head.entry === entry ? NAME_COST.ownHead : NAME_COST.otherHead;
      for (const card of cardBoxes) {
        const depth = Math.min(box.halfWidth + card.halfWidth - Math.abs(box.x - card.x), box.halfHeight + card.halfHeight - Math.abs(box.y - card.y));
        // A gap narrower than the name: a sliver over both edges, not all of it over one card.
        if (depth > 3) sum += NAME_COST.card + NAME_COST.cardDepth * depth;
        else if (depth > 0.5) sum += 200 * depth * depth;
      }
      for (const name of placed) if (boxesMeet(box, name, 4)) sum += NAME_COST.name;
      for (const sign of signBoxes) if (boxesMeet(box, sign, 2)) sum += NAME_COST.name;
      // In a low gap between two cards the name stands right beside its line: on it, it would take up all of it.
      if (!onLine()) sum += NAME_COST.offLine;
      return sum;
    };
    const held = heldSeats?.get(entry.item.id);
    let from = start;
    // A name set off its line on purpose in a narrow gap stays there unless something is in the way there.
    const setOff = start.tight || start.placement === 'below';
    let best = { x: start.x, y: start.y, cost: cost(start.x, start.y) };
    if (setOff && ![...heads.map(head => head.box), ...placed, ...signBoxes, ...(scale === 1 ? cardBoxes : [])].some(box => boxesMeet(at(start.x, start.y), box, 2))) best.cost = 0;
    if (held) {
      const p = all[held.i];
      from = { x: p.x + held.dx, y: p.y + held.dy };
      const kept = cost(from.x, from.y);
      if (kept <= best.cost) best = { ...from, cost: kept };
    }
    if (best.cost > 0) {
      const around = [[0, 0], ...[0.5, 1, 2, 3].flatMap(k => [[0, halfHeight * k], [0, -halfHeight * k]]), [halfWidth - 8, 0], [8 - halfWidth, 0], [halfWidth + 8, 0], [-halfWidth - 8, 0]];
      const middle = line[line.length >> 1];
      // Two arrowheads can leave no room between them: beside either one, halfway along the gap, there may be.
      const beside = [line[0], line[line.length - 1]].flatMap(end => [1, -1].flatMap(side => [{ x: end.x + side * (halfWidth + 8), y: middle.y }, { x: middle.x, y: end.y + side * (halfHeight + 8) }]));
      // A short line can run its whole length under the name of a card: then right next to that name.
      for (const sign of signBoxes) {
        if (!line.some(p => boxesMeet(at(p.x, p.y), sign, 2))) continue;
        for (const side of [1, -1]) beside.push({ x: sign.x + side * (sign.halfWidth + halfWidth + 4), y: middle.y }, { x: middle.x, y: sign.y + side * (sign.halfHeight + halfHeight + 4) });
      }
      let score = best.cost + Math.hypot(best.x - from.x, best.y - from.y);
      for (const p of [...line, ...beside]) {
        for (const [dx, dy] of around) {
          const x = p.x + dx;
          const y = p.y + dy;
          const far = Math.hypot(x - from.x, y - from.y) + (dx || dy ? 6 : 0);
          if (far >= score) continue;
          const price = cost(x, y);
          if (price + far < score) { score = price + far; best = { x, y, cost: price }; }
        }
      }
    }
    const x = round1(best.x);
    const y = round1(best.y);
    if (Math.abs(x - start.x) > 0.1 || Math.abs(y - start.y) > 0.1) {
      entry.resolvedPlacement = { ...placement, x, y, tight: false, placement: 'center' };
      moved += 1;
    }
    placed.push(at(x, y));
    let nearest = 0;
    let gap = Infinity;
    for (let i = 0; i < all.length; i += 1) {
      const d = Math.hypot(all[i].x - x, all[i].y - y);
      if (d < gap) { gap = d; nearest = i; }
    }
    seats.set(entry.item.id, { i: nearest, dx: x - all[nearest].x, dy: y - all[nearest].y, cost: best.cost });
  }
  return { seats, moved };
}

/**
 * A line that goes around cards is in sight all along. When the middle of it is no place for its name, the name stands elsewhere
 * on it, or right beside it, clear of every card, arrowhead and shown name. With no such place it stays hidden, as does the name
 * of a line that runs behind a card.
 * boxOf: the box a placement is drawn in. hiddenAt: whether the name would be hidden there.
 */
export function openHiddenNames(entries = [], seats = new Map(), { boxOf, hiddenAt, cards = [], signs = [], ...options } = {}) {
  const hidden = entries.filter(entry => entry.occluded && !entry.quiet && entry.geom?.detoured && entry.resolvedPlacement);
  if (!hidden.length) return 0;
  const ROOM = 3; // a drawn name is a little larger than it is reckoned
  const grown = cards.map(r => ({ x: r.x - ROOM, y: r.y - ROOM, width: r.width + ROOM * 2, height: r.height + ROOM * 2 }));
  const drawn = (entry, box = boxOf(entry, entry.resolvedPlacement)) => ({ x: box.x - box.halfWidth, y: box.y - box.halfHeight, width: box.halfWidth * 2, height: box.halfHeight * 2 });
  const names = entries.filter(entry => !entry.occluded && !entry.quiet && entry.resolvedPlacement).map(entry => drawn(entry)), heads = connectorHeadBoxes(entries, cards);
  let opened = 0;
  for (const entry of hidden) {
    const trial = { ...entry, occluded: false };
    const seat = seatConnectorNames([trial], { ...options, clearOnly: true, heads, cards: grown, signs: [...signs, ...names] }).seats.get(entry.item.id);
    if (seat?.cost !== 0 || hiddenAt(entry, trial.resolvedPlacement)) continue;
    entry.resolvedPlacement = trial.resolvedPlacement;
    entry.occluded = false;
    seats.set(entry.item.id, seat);
    names.push(drawn(entry));
    opened += 1;
  }
  return opened;
}

/**
 * Pure in-memory store for 1st-class Desk Canvas Connectors.
 */
export function createCanvasConnectorStore({ now = () => Date.now() } = {}) {
  const connectors = new Map();
  let seq = 0;

  function nextId() {
    seq += 1;
    return `dconn-${Date.now().toString(36)}-${seq}`;
  }

  function findBetween(fromRaw, toRaw) {
    const from = normalizeConnectorEndpoint(fromRaw);
    const to = normalizeConnectorEndpoint(toRaw);
    if (!from || !to) return null;
    const fk = endpointKey(from);
    const tk = endpointKey(to);
    for (const item of connectors.values()) {
      if (endpointKey(item.from) === fk && endpointKey(item.to) === tk) return item;
    }
    return null;
  }

  function addConnector(spec) {
    const ts = now();
    const explicitId = typeof spec?.id === 'string' ? spec.id.trim() : '';
    const candidate = normalizeCanvasConnector(spec, { now: ts, fallbackId: explicitId || nextId() });
    if (!candidate) return { ok: false, reason: 'invalid-connector' };
    const existingSameEndpoints = findBetween(candidate.from, candidate.to);
    if (existingSameEndpoints && (!explicitId || explicitId === existingSameEndpoints.id)) {
      const updated = {
        ...existingSameEndpoints,
        from: candidate.from,
        to: candidate.to,
        label: candidate.label || existingSameEndpoints.label,
        state: CANVAS_CONNECTOR_STATES.includes(spec?.state) ? candidate.state : existingSameEndpoints.state,
        direction: CANVAS_CONNECTOR_DIRECTIONS.includes(spec?.direction) ? candidate.direction : existingSameEndpoints.direction,
        kind: CANVAS_CONNECTOR_KINDS.includes(spec?.kind) ? candidate.kind : existingSameEndpoints.kind,
        updatedAt: ts,
      };
      connectors.set(updated.id, updated);
      return { ok: true, connector: updated, updated: true };
    }
    if (!connectors.has(candidate.id) && connectors.size >= CANVAS_CONNECTOR_MAX_COUNT) {
      return { ok: false, reason: 'connector-limit-reached' };
    }
    connectors.set(candidate.id, candidate);
    return { ok: true, connector: candidate, updated: false };
  }

  function updateConnector(id, patch = {}) {
    const existing = connectors.get(id);
    if (!existing) return { ok: false, reason: 'not-found' };
    const merged = normalizeCanvasConnector({
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: now(),
    }, { now: now(), fallbackId: existing.id });
    if (!merged) return { ok: false, reason: 'invalid-patch' };
    connectors.set(existing.id, merged);
    return { ok: true, connector: merged };
  }

  function removeConnector(id) {
    if (!id || !connectors.has(id)) return false;
    return connectors.delete(id);
  }

  function removeConnectorsForTarget(kind, id) {
    const key = endpointKey({ kind, id });
    if (!key) return 0;
    let removed = 0;
    for (const [cid, item] of connectors) {
      if (endpointKey(item.from) === key || endpointKey(item.to) === key) {
        connectors.delete(cid);
        removed += 1;
      }
    }
    return removed;
  }

  function getConnector(id) {
    return connectors.get(id) || null;
  }

  function listConnectors(filter = null) {
    const all = Array.from(connectors.values());
    if (!filter || typeof filter !== 'object') return all;
    return all.filter(item => {
      if (filter.state && item.state !== filter.state) return false;
      if (filter.kind && item.kind !== filter.kind) return false;
      if (filter.targetId) {
        const matchFrom = item.from.id === filter.targetId && (!filter.targetKind || item.from.kind === filter.targetKind);
        const matchTo = item.to.id === filter.targetId && (!filter.targetKind || item.to.kind === filter.targetKind);
        if (!matchFrom && !matchTo) return false;
      }
      return true;
    });
  }

  function serialize() {
    return {
      version: CANVAS_CONNECTOR_STORAGE_VERSION,
      connectors: Array.from(connectors.values()).map(item => ({
        id: item.id,
        from: { ...item.from },
        to: { ...item.to },
        label: item.label,
        state: item.state,
        direction: item.direction,
        kind: item.kind,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
    };
  }

  function hydrate(data) {
    connectors.clear();
    const list = Array.isArray(data?.connectors) ? data.connectors : (Array.isArray(data) ? data : []);
    const seenEndpoints = new Map();
    for (const raw of list) {
      const item = normalizeCanvasConnector(raw, { now: now() });
      if (!item) continue;
      const epKey = `${endpointKey(item.from)}->${endpointKey(item.to)}`;
      const existingByEp = seenEndpoints.get(epKey);
      const isReplacement = connectors.has(item.id) || (existingByEp !== undefined && connectors.has(existingByEp));
      if (!isReplacement && connectors.size >= CANVAS_CONNECTOR_MAX_COUNT) break;
      if (existingByEp !== undefined && existingByEp !== item.id) {
        connectors.delete(existingByEp);
      }
      const existingById = connectors.get(item.id);
      if (existingById) {
        const prevEpKey = `${endpointKey(existingById.from)}->${endpointKey(existingById.to)}`;
        if (prevEpKey !== epKey && seenEndpoints.get(prevEpKey) === item.id) {
          seenEndpoints.delete(prevEpKey);
        }
      }
      seenEndpoints.set(epKey, item.id);
      connectors.set(item.id, item);
    }
    return connectors.size;
  }

  function remapTargetIds(idMap, kind = 'card') {
    if (!idMap) return { remapped: 0 };
    const lookup = (id) => {
      if (typeof idMap.get === 'function') return idMap.get(id);
      if (typeof idMap === 'object' && Object.hasOwn(idMap, id)) return idMap[id];
      return undefined;
    };
    let remapped = 0;
    const toDelete = [];
    const seenEndpoints = new Set();
    for (const [cid, item] of connectors) {
      let changed = false;
      let nextFrom = item.from;
      let nextTo = item.to;
      if (item.from?.kind === kind) {
        const mapped = lookup(item.from.id);
        if (typeof mapped === 'string' && mapped.trim() && mapped.trim() !== item.from.id) {
          nextFrom = { ...item.from, id: mapped.trim() };
          changed = true;
        }
      }
      if (item.to?.kind === kind) {
        const mapped = lookup(item.to.id);
        if (typeof mapped === 'string' && mapped.trim() && mapped.trim() !== item.to.id) {
          nextTo = { ...item.to, id: mapped.trim() };
          changed = true;
        }
      }
      const fk = endpointKey(nextFrom);
      const tk = endpointKey(nextTo);
      const epKey = `${fk}->${tk}`;
      if (fk === tk || seenEndpoints.has(epKey)) {
        toDelete.push(cid);
        if (changed) remapped += 1;
        continue;
      }
      seenEndpoints.add(epKey);
      if (!changed) continue;
      connectors.set(cid, { ...item, from: nextFrom, to: nextTo, updatedAt: now() });
      remapped += 1;
    }
    for (const cid of toDelete) connectors.delete(cid);
    return { remapped };
  }

  function clear() {
    connectors.clear();
  }

  return {
    addConnector,
    updateConnector,
    removeConnector,
    removeConnectorsForTarget,
    remapTargetIds,
    getConnector,
    findBetween,
    listConnectors,
    serialize,
    hydrate,
    clear,
    size: () => connectors.size,
  };
}

function createSvgEl(doc, tag, attrs = {}) {
  const node = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    node.setAttribute(k, String(v));
  }
  return node;
}

function arrowheadPoints(tipX, tipY, angleDeg, size = 9) {
  const tx = finiteOr(tipX, 0);
  const ty = finiteOr(tipY, 0);
  const deg = finiteOr(angleDeg, 0);
  const safeSize = Math.max(1, finiteOr(size, 9));
  const rad = (deg * Math.PI) / 180;
  const backX = tx - Math.cos(rad) * safeSize;
  const backY = ty - Math.sin(rad) * safeSize;
  const wing = safeSize * 0.48;
  const lx = backX - Math.sin(rad) * wing;
  const ly = backY + Math.cos(rad) * wing;
  const rx = backX + Math.sin(rad) * wing;
  const ry = backY - Math.cos(rad) * wing;
  return `${round1(tx)},${round1(ty)} ${round1(lx)},${round1(ly)} ${round1(rx)},${round1(ry)}`;
}

/**
 * DOM controller mounting 1st-class connectors + magnetic `○` ports onto `#egd-canvas-layer`.
 */
export function createCanvasConnectorController({
  document: doc,
  window: win,
  canvasLayer,
  store = createCanvasConnectorStore(),
  getTargetRect = () => null,
  getTargetName = null,
  listTargets = () => [],
  getZoom = null,
  isCardMoving = null,
  isLayoutHeld = null,
  getSafeTopWorldY = null,
  getSafeLeftWorldX = null,
  getFrameNameBox = null,
  getCardNameBox = null,
  namesAreFar = null,
  clientToWorld = (x, y) => ({ x, y }),
  onChange = null,
  onLabelEdit = null,
  onNotify = null,
} = {}) {
  let layerEl = null;
  let svgEl = null;
  let labelsLayerEl = null;
  let rubberPathEl = null;
  let rubberSnapDotEl = null;
  let connectMode = false;
  let connectSource = null;
  let dragState = null;
  let disposed = false;
  let linesHeld = false; // at the last redraw
  let nameSeatById = new Map();
  let routeSideById = new Map(); // the side each line took at the last redraw, for the length of a card drag

  function ensureLayer() {
    if (!doc || !canvasLayer) return null;
    if (layerEl && layerEl.isConnected !== false) return layerEl;
    layerEl = doc.createElement('div');
    layerEl.id = 'egd-canvas-connectors-layer';
    layerEl.className = 'egd-canvas-connectors-layer';
    layerEl.setAttribute('data-testid', 'desk-connectors-layer');
    layerEl.setAttribute('aria-hidden', 'false');

    svgEl = createSvgEl(doc, 'svg', {
      class: 'egd-canvas-connectors-svg',
      'aria-hidden': 'true',
    });
    if (svgEl.style) {
      svgEl.style.position = 'absolute';
      svgEl.style.overflow = 'visible';
      svgEl.style.pointerEvents = 'none';
      svgEl.style.zIndex = '4';
    }
    rubberPathEl = createSvgEl(doc, 'path', {
      class: 'egd-desk-connector-rubber',
      d: '',
      fill: 'none',
    });
    if (rubberPathEl.style) {
      rubberPathEl.style.fill = 'none';
      rubberPathEl.style.stroke = 'var(--egd-primary)';
      rubberPathEl.style.strokeWidth = '2.25px';
      rubberPathEl.style.strokeDasharray = '6 4';
      rubberPathEl.style.strokeLinecap = 'round';
    }
    svgEl.appendChild(rubberPathEl);
    rubberSnapDotEl = createSvgEl(doc, 'circle', {
      class: 'egd-conn-rubber-dot',
      cx: '0',
      cy: '0',
      r: '0',
    });
    if (rubberSnapDotEl.style) {
      rubberSnapDotEl.style.fill = 'var(--egd-primary)';
      rubberSnapDotEl.style.stroke = 'var(--egd-surface-elevated)';
      rubberSnapDotEl.style.strokeWidth = '2px';
    }
    svgEl.appendChild(rubberSnapDotEl);

    labelsLayerEl = doc.createElement('div');
    labelsLayerEl.className = 'egd-canvas-connectors-labels';

    layerEl.appendChild(svgEl);
    layerEl.appendChild(labelsLayerEl);
    canvasLayer.appendChild(layerEl);
    return layerEl;
  }

  function clearDropTargets() {
    for (const target of listTargets() || []) {
      target?.element?.classList?.remove?.('egd-desk-connect-target');
      target?.element?.removeAttribute?.('data-connect-target');
      target?.element?.removeAttribute?.('data-connect-target-side');
    }
  }

  function setConnectSource(endpoint) {
    for (const target of listTargets() || []) {
      target?.element?.classList?.remove?.('egd-desk-connect-source');
    }
    connectSource = endpoint ? normalizeConnectorEndpoint(endpoint) : null;
    if (connectSource) {
      const match = (listTargets() || []).find(t => t.kind === connectSource.kind && t.id === connectSource.id);
      match?.element?.classList?.add?.('egd-desk-connect-source');
    }
  }

  function setConnectMode(active) {
    connectMode = Boolean(active);
    if (canvasLayer?.setAttribute) {
      if (connectMode) canvasLayer.setAttribute('data-desk-connect-mode', 'true');
      else canvasLayer.removeAttribute?.('data-desk-connect-mode');
    }
    syncPillHostConnectMode(); // 임시 이름 (Lane P7CHROME-E)
    if (!connectMode) {
      cancelPortDrag();
      setConnectSource(null);
      clearDropTargets();
    }
    for (const entry of renderedPillById.values()) applyQuietState(entry);
    syncRelated();
    syncPillOcclusion();
    return connectMode;
  }

  // `before` and `after` are the line on both sides of a press by the person; a scripted press carries neither.
  function emitChange(reason, connector = null, { before = null, after = null, event = null } = {}) {
    if (typeof onChange === 'function') {
      const change = event?.isTrusted === false ? {} : { before, after };
      try { onChange({ reason, connector, ...change, serialized: store.serialize() }); } catch {}
    }
  }

  function handleTargetClickInConnectMode(kind, id, side) {
    if (!connectMode || !id) return false;
    const clicked = normalizeConnectorEndpoint({ kind, id, side });
    if (!clicked) return false;
    if (!normalizeConnectorRect(getTargetRect(clicked.kind, clicked.id))) return false;
    if (connectSource && !normalizeConnectorRect(getTargetRect(connectSource.kind, connectSource.id))) {
      setConnectSource(null);
    }
    if (!connectSource) {
      setConnectSource(clicked);
      onNotify?.('연결할 대상 카드나 프레임을 클릭하세요 (Esc 취소)');
      return true;
    }
    if (endpointKey(connectSource) === endpointKey(clicked)) {
      setConnectSource(null);
      return true;
    }
    const before = store.findBetween(connectSource, clicked);
    const res = store.addConnector({ from: connectSource, to: clicked, kind: 'causal', state: 'idle' });
    setConnectSource(null);
    if (res.ok) {
      syncAll();
      emitChange('connect-mode-add', res.connector, { before, after: res.connector });
      onNotify?.('카드를 커넥터로 연결했습니다.');
    }
    return res.ok;
  }

  function clearTargetInteraction(kind, id) {
    const key = endpointKey({ kind, id });
    if (!key) return false;
    let cleared = false;
    if (connectSource && endpointKey(connectSource) === key) {
      setConnectSource(null);
      cleared = true;
    }
    if (dragState && endpointKey(dragState.from) === key) {
      cancelPortDrag();
      cleared = true;
    }
    return cleared;
  }

  function hitTestTargetAtWorld(worldPt, excludeEndpoint) {
    if (!worldPt || !Number.isFinite(worldPt.x) || !Number.isFinite(worldPt.y)) return null;
    const excludeKey = endpointKey(excludeEndpoint);
    const targets = listTargets() || [];
    // Prefer cards over enclosing entity frames when cursor is directly inside a card.
    const sorted = [...targets].sort((a, b) => (a.kind === 'card' ? 0 : 1) - (b.kind === 'card' ? 0 : 1));
    for (const target of sorted) {
      if (!target || endpointKey(target) === excludeKey) continue;
      const r = normalizeConnectorRect(target.rect || getTargetRect(target.kind, target.id));
      if (!r) continue;
      if (worldPt.x >= r.x - 14 && worldPt.x <= r.x + r.width + 14 && worldPt.y >= r.y - 14 && worldPt.y <= r.y + r.height + 14) {
        return { kind: target.kind, id: target.id, element: target.element, rect: r };
      }
    }
    return null;
  }

  function cancelPortDrag() {
    if (!dragState) return false;
    const prev = dragState;
    dragState = null;
    if (rubberPathEl) rubberPathEl.setAttribute('d', '');
    if (rubberSnapDotEl) rubberSnapDotEl.setAttribute('r', '0');
    if (svgEl?.style) svgEl.style.zIndex = '4';
    canvasLayer?.removeAttribute?.('data-desk-connecting');
    clearDropTargets();
    if (win?.removeEventListener) {
      win.removeEventListener('pointermove', prev.onMove, true);
      win.removeEventListener('pointerup', prev.onUp, true);
      win.removeEventListener('pointercancel', prev.onCancel, true);
      win.removeEventListener('mousemove', prev.onMove, true);
      win.removeEventListener('mouseup', prev.onUp, true);
      win.removeEventListener('keydown', prev.onKeyDown, true);
      win.removeEventListener('blur', prev.onCancel, true);
    }
    return true;
  }

  function beginPortDrag(fromEndpoint, startEvent) {
    if (disposed || !fromEndpoint?.id) return false;
    cancelPortDrag();
    ensureLayer();
    const from = normalizeConnectorEndpoint(fromEndpoint);
    if (!from) return false;
    const rect = normalizeConnectorRect(getTargetRect(from.kind, from.id));
    if (!rect) return false;
    const anchor = sideAnchor(rect, from.side || 'right');
    let hoveredTarget = null;

    canvasLayer?.setAttribute?.('data-desk-connecting', 'true');
    if (svgEl?.style) svgEl.style.zIndex = '59990';

    const ensureSvgCovers = (p1, p2) => {
      if (!svgEl) return;
      if (!p1 || !p2 || !Number.isFinite(p1.x) || !Number.isFinite(p1.y) || !Number.isFinite(p2.x) || !Number.isFinite(p2.y)) return;
      const curVb = String(svgEl.getAttribute?.('viewBox') || '').trim().split(/\s+/).map(Number);
      let vx = curVb.length === 4 && Number.isFinite(curVb[0]) ? curVb[0] : 0;
      let vy = curVb.length === 4 && Number.isFinite(curVb[1]) ? curVb[1] : 0;
      let vw = curVb.length === 4 && Number.isFinite(curVb[2]) && curVb[2] > 0 ? curVb[2] : 1600;
      let vh = curVb.length === 4 && Number.isFinite(curVb[3]) && curVb[3] > 0 ? curVb[3] : 1200;
      const pad = 160;
      const needMinX = Math.min(vx, Math.floor(Math.min(p1.x, p2.x) - pad));
      const needMinY = Math.min(vy, Math.floor(Math.min(p1.y, p2.y) - pad));
      const needMaxX = Math.max(vx + vw, Math.ceil(Math.max(p1.x, p2.x) + pad));
      const needMaxY = Math.max(vy + vh, Math.ceil(Math.max(p1.y, p2.y) + pad));
      const nextW = Math.max(1600, needMaxX - needMinX);
      const nextH = Math.max(1200, needMaxY - needMinY);
      if (curVb.length !== 4 || needMinX !== vx || needMinY !== vy || nextW !== vw || nextH !== vh) {
        svgEl.setAttribute('viewBox', `${needMinX} ${needMinY} ${nextW} ${nextH}`);
        if (svgEl.style) {
          svgEl.style.left = `${needMinX}px`;
          svgEl.style.top = `${needMinY}px`;
          svgEl.style.width = `${nextW}px`;
          svgEl.style.height = `${nextH}px`;
        }
      }
    };

    const updateHover = (clientX, clientY) => {
      const rawPt = clientToWorld(clientX, clientY);
      const worldPt = rawPt && Number.isFinite(rawPt.x) && Number.isFinite(rawPt.y) ? rawPt : anchor;
      const nextTarget = hitTestTargetAtWorld(worldPt, from);
      if (hoveredTarget?.element && hoveredTarget.element !== nextTarget?.element) {
        hoveredTarget.element.classList?.remove?.('egd-desk-connect-target');
        hoveredTarget.element.removeAttribute?.('data-connect-target');
        hoveredTarget.element.removeAttribute?.('data-connect-target-side');
      }
      hoveredTarget = nextTarget;
      let snappedSide = null;
      let endPt = worldPt;
      let pathD = computeRubberBandPath(anchor, worldPt, from.side || 'right');
      if (hoveredTarget?.rect) {
        const snapped = computeCanvasConnectorPath(rect, hoveredTarget.rect, { fromSide: from.side || 'right' });
        if (snapped) {
          pathD = snapped.d;
          endPt = snapped.to;
          snappedSide = snapped.to?.side || null;
        }
      }
      ensureSvgCovers(anchor, endPt);
      if (rubberPathEl) {
        rubberPathEl.setAttribute('d', pathD);
      }
      if (rubberSnapDotEl) {
        rubberSnapDotEl.setAttribute('cx', String(round1(endPt.x)));
        rubberSnapDotEl.setAttribute('cy', String(round1(endPt.y)));
        rubberSnapDotEl.setAttribute('r', hoveredTarget ? '5.5' : '4');
      }
      if (hoveredTarget?.element) {
        hoveredTarget.element.classList?.add?.('egd-desk-connect-target');
        hoveredTarget.element.setAttribute?.('data-connect-target', 'true');
        if (snappedSide) hoveredTarget.element.setAttribute?.('data-connect-target-side', snappedSide);
      }
    };

    const onMove = (ev) => {
      if (!dragState) return;
      ev.preventDefault?.();
      updateHover(ev.clientX, ev.clientY);
    };

    const onUp = (ev) => {
      if (!dragState) return;
      ev.preventDefault?.();
      updateHover(ev.clientX, ev.clientY);
      const target = hoveredTarget;
      cancelPortDrag();
      if (target && normalizeConnectorRect(getTargetRect(from.kind, from.id))
          && normalizeConnectorRect(getTargetRect(target.kind, target.id))) {
        const before = store.findBetween(from, { kind: target.kind, id: target.id });
        const res = store.addConnector({
          from,
          to: { kind: target.kind, id: target.id },
          kind: 'causal',
          state: 'idle',
        });
        if (res.ok) {
          syncAll();
          emitChange('port-drag-add', res.connector, { before, after: res.connector, event: ev });
        }
      }
    };

    const onKeyDown = (ev) => {
      if (!ev || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
      if (ev.key === 'Escape') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        cancelPortDrag();
      }
    };

    const onCancel = () => {
      cancelPortDrag();
    };

    dragState = { from, onMove, onUp, onKeyDown, onCancel };
    if (startEvent && typeof startEvent.clientX === 'number') {
      updateHover(startEvent.clientX, startEvent.clientY);
    }
    if (win?.addEventListener) {
      win.addEventListener('pointermove', onMove, true);
      win.addEventListener('pointerup', onUp, true);
      win.addEventListener('pointercancel', onCancel, true);
      win.addEventListener('mousemove', onMove, true);
      win.addEventListener('mouseup', onUp, true);
      win.addEventListener('keydown', onKeyDown, true);
      win.addEventListener('blur', onCancel, true);
    }
    return true;
  }

  function attachMagneticPorts(targetEl, kind, id) {
    if (!doc || !targetEl || !id) return false;
    if (targetEl._egdPortsLastNode && targetEl._egdPortsLastNode.parentNode === targetEl) return false;
    const existing = targetEl.querySelectorAll?.('.egd-desk-port');
    if (existing && existing.length >= 4) {
      targetEl._egdPortsLastNode = existing[existing.length - 1];
      return false;
    }
    const sideLabels = { left: '왼쪽', right: '오른쪽', top: '위쪽', bottom: '아래쪽' };
    let lastPort = null;
    for (const side of ['left', 'right', 'top', 'bottom']) {
      if (targetEl.querySelector?.(`[data-port-side="${side}"]`)) continue;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `egd-desk-port egd-desk-port-${side}`;
      btn.setAttribute('data-port-side', side);
      btn.setAttribute('data-port-kind', kind);
      btn.setAttribute('data-port-id', id);
      btn.setAttribute('data-no-window-drag', 'true');
      btn.setAttribute('data-testid', `desk-port-${side}`);
      btn.setAttribute('aria-label', `${sideLabels[side]} 연결 손잡이`);
      btn.setAttribute('title', '드래그하여 다른 카드·프레임과 연결');
      const liveId = () => kind === 'frame' ? (targetEl.dataset?.frameId || targetEl.id || id) : (targetEl.id || id);
      const startDrag = (ev) => {
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        beginPortDrag({ kind, id: liveId(), side }, ev);
      };
      btn.addEventListener('pointerdown', startDrag);
      btn.addEventListener('mousedown', startDrag);
      btn.addEventListener('click', ev => {
        if (ev.detail !== 0 || !connectMode) return;
        ev.stopPropagation();
        handleTargetClickInConnectMode(kind, liveId(), side);
      });
      targetEl.appendChild(btn);
      lastPort = btn;
    }
    if (lastPort) targetEl._egdPortsLastNode = lastPort;
    return true;
  }

  const safeChromeCache = {
    key: '',
    rev: 0,
    railEl: null,
    hudEl: null,
    bagEl: null,
    observer: null,
    observedEls: new Set(),
    topHudBottom: 0,
    leftHudRight: 0,
  };

  function invalidateSafeChromeCache() {
    safeChromeCache.rev += 1;
    safeChromeCache.key = '';
  }

  function syncSafeChromeObserver(els) {
    if (typeof win?.ResizeObserver !== 'function') return;
    if (!safeChromeCache.observer) {
      try {
        safeChromeCache.observer = new win.ResizeObserver(() => {
          safeChromeCache.rev += 1;
        });
      } catch {
        safeChromeCache.observer = null;
        return;
      }
    }
    const nextSet = new Set(els.filter(Boolean));
    for (const prev of Array.from(safeChromeCache.observedEls)) {
      if (!nextSet.has(prev)) {
        try { safeChromeCache.observer.unobserve?.(prev); } catch {}
        safeChromeCache.observedEls.delete(prev);
      }
    }
    for (const el of nextSet) {
      if (!safeChromeCache.observedEls.has(el)) {
        try {
          safeChromeCache.observer.observe?.(el);
          safeChromeCache.observedEls.add(el);
        } catch {}
      }
    }
  }

  function readCheapChildCount(el) {
    if (!el) return 0;
    if (typeof el.childElementCount === 'number' && Number.isFinite(el.childElementCount)) {
      return el.childElementCount;
    }
    return Array.isArray(el.children) || typeof el.children?.length === 'number' ? el.children.length : 0;
  }

  function isChromeBarOpen(el) {
    return Boolean(el && !el.hidden && !el.classList?.contains?.('egd-hud-hidden'));
  }

  function readSafeChromeInsetsCached() {
    if (!doc || typeof doc.getElementById !== 'function') {
      return { topHudBottom: 0, leftHudRight: 0 };
    }
    const vpW = finiteOr(win?.innerWidth, 0);
    const vpH = finiteOr(win?.innerHeight, 0);
    const railEl = doc.getElementById('egd-desk-rail');
    const hudEl = doc.getElementById('egd-hud');
    const bagEl = doc.getElementById('egd-preset-bag');
    syncSafeChromeObserver([railEl, hudEl, bagEl]);
    const railOpen = isChromeBarOpen(railEl);
    const hudOpen = isChromeBarOpen(hudEl);
    const bagOpen = isChromeBarOpen(bagEl);
    const railKids = railOpen ? readCheapChildCount(railEl) : 0;
    const bagKids = bagOpen ? readCheapChildCount(bagEl) : 0;
    const railCls = railOpen ? String(railEl?.className || '') : '';
    const hudCls = hudOpen ? String(hudEl?.className || '') : '';
    const bagCls = bagOpen ? String(bagEl?.className || '') : '';
    const railHeightStyle = railOpen ? String(railEl?.style?.height || '') : '';
    const bagWidthStyle = bagOpen ? String(bagEl?.style?.width || '') : '';
    const railRev = railEl?.dataset?.chromeRev || railEl?.getAttribute?.('data-chrome-rev') || '';
    const rootRev = doc?.documentElement?.dataset?.egdChromeRev || '';
    const key = `${vpW}|${vpH}|${railOpen ? 1 : 0}|${hudOpen ? 1 : 0}|${bagOpen ? 1 : 0}|${railKids}|${bagKids}|${railCls}|${hudCls}|${bagCls}|${railHeightStyle}|${bagWidthStyle}|${railRev}|${rootRev}|${safeChromeCache.rev}`;
    if (
      safeChromeCache.key === key
      && safeChromeCache.railEl === railEl
      && safeChromeCache.hudEl === hudEl
      && safeChromeCache.bagEl === bagEl
    ) {
      return {
        topHudBottom: safeChromeCache.topHudBottom,
        leftHudRight: safeChromeCache.leftHudRight,
      };
    }

    let topHudBottom = 0;
    if (railOpen && typeof railEl.getBoundingClientRect === 'function') {
      try {
        const rr = railEl.getBoundingClientRect();
        if (rr && rr.width > 0 && rr.height > 0 && rr.bottom > 0) {
          topHudBottom = Math.max(topHudBottom, Math.ceil(rr.bottom));
        }
      } catch {}
    }
    if (topHudBottom <= 0 && hudOpen && typeof hudEl.getBoundingClientRect === 'function') {
      try {
        const hr = hudEl.getBoundingClientRect();
        if (hr && hr.width > 200 && hr.height > 0 && hr.height <= 96 && hr.top <= 16 && hr.bottom > 0) {
          topHudBottom = Math.max(topHudBottom, Math.ceil(hr.bottom));
        }
      } catch {}
    }

    let leftHudRight = 0;
    if (bagOpen && typeof bagEl.getBoundingClientRect === 'function') {
      try {
        const br = bagEl.getBoundingClientRect();
        if (br && br.width > 0 && br.height > 0 && br.right > 0) {
          leftHudRight = Math.max(leftHudRight, Math.ceil(br.right));
        }
      } catch {}
    }

    safeChromeCache.key = key;
    safeChromeCache.railEl = railEl;
    safeChromeCache.hudEl = hudEl;
    safeChromeCache.bagEl = bagEl;
    safeChromeCache.topHudBottom = topHudBottom;
    safeChromeCache.leftHudRight = leftHudRight;
    return { topHudBottom, leftHudRight };
  }

  function readSafeTopWorldY() {
    if (typeof getSafeTopWorldY === 'function') {
      try {
        const injected = Number(getSafeTopWorldY());
        if (Number.isFinite(injected)) return injected;
      } catch {}
    }
    if (!doc || typeof doc.getElementById !== 'function') return null;
    const { topHudBottom } = readSafeChromeInsetsCached();
    if (topHudBottom <= 0) return null;
    const safeTopScreenY = Math.max(58, topHudBottom + 6);
    try {
      const worldPt = clientToWorld(0, safeTopScreenY);
      if (worldPt && Number.isFinite(worldPt.y)) return worldPt.y;
    } catch {}
    return safeTopScreenY;
  }

  function readSafeLeftWorldX() {
    if (typeof getSafeLeftWorldX === 'function') {
      try {
        const injected = Number(getSafeLeftWorldX());
        if (Number.isFinite(injected)) return injected;
      } catch {}
    }
    if (!doc || typeof doc.getElementById !== 'function') return null;
    const { leftHudRight } = readSafeChromeInsetsCached();
    const hasLiveViewport = leftHudRight > 0
      || (Number.isFinite(win?.innerWidth) && win.innerWidth > 0 && Number.isFinite(win?.innerHeight) && win.innerHeight > 0);
    if (!hasLiveViewport) return null;
    const safeLeftScreenX = leftHudRight > 0 ? Math.max(8, leftHudRight + 8) : 8;
    try {
      const worldPt = clientToWorld(safeLeftScreenX, 0);
      if (worldPt && Number.isFinite(worldPt.x)) return worldPt.x;
    } catch {}
    return safeLeftScreenX;
  }

  // 임시 이름 (Lane P7CHROME-E) HELPERS BEGIN: the pill host inside Layer 2 (see the module head), mounted, kept and removed only by syncPillLayer.
  let pillHostEl = null;
  let pillLayer2El = null;
  // Layer 2 is overflow: hidden, so focusing a pill button or the label field at the screen edge would scroll it and shift every bar; keep it at 0.
  const onPillLayer2Scroll = () => {
    const l2 = pillLayer2El;
    if (!l2) return;
    try {
      if (l2.scrollTop) l2.scrollTop = 0;
      if (l2.scrollLeft) l2.scrollLeft = 0;
    } catch {}
  };
  // The host takes the canvas layer's own camera transform string (same box: both fill #egd-canvas-viewport, transform-origin 0 0).
  function syncPillHostCamera() {
    if (!pillHostEl?.style || !canvasLayer?.style) return false;
    const t = String(canvasLayer.style.transform || '');
    if (pillHostEl.style.transform !== t) pillHostEl.style.transform = t;
    return true;
  }
  // Connect mode marks the canvas layer; the host carries the same mark so the pills' remove buttons show as they do in Layer 1.
  function syncPillHostConnectMode() {
    if (!pillHostEl) return;
    if (connectMode) pillHostEl.setAttribute('data-desk-connect-mode', 'true');
    else pillHostEl.removeAttribute?.('data-desk-connect-mode');
  }
  // Puts the pills' container (and an open label edit field) back into the connectors layer in the base order and removes the host.
  function unmountPillLayer() {
    if (!pillHostEl) return false;
    if (layerEl && labelsLayerEl && labelsLayerEl.parentNode === pillHostEl) layerEl.insertBefore(labelsLayerEl, svgEl?.parentNode === layerEl ? svgEl.nextSibling : null);
    if (layerEl) {
      for (const form of Array.from(pillHostEl.querySelectorAll?.('.egd-conn-inline-edit') || [])) layerEl.appendChild(form);
    }
    try { pillLayer2El?.removeEventListener?.('scroll', onPillLayer2Scroll); } catch {}
    pillHostEl.remove?.();
    pillHostEl = null;
    pillLayer2El = null;
    return true;
  }
  // Called at each redraw and from the surface's camera apply(): follows the flag, the layer and the look, and copies the camera.
  function syncPillLayer() {
    if (disposed || !doc || !labelsLayerEl) return false;
    const layer2 = resolveChromeLayerPillLayer2(doc);
    if (!layer2) {
      unmountPillLayer();
      return false;
    }
    if (!pillHostEl) {
      pillHostEl = doc.createElement('div');
      pillHostEl.id = CHROME_LAYER_PILL_HOST_ID;
      pillHostEl.className = 'egd-card-chrome-pill-host';
      pillHostEl.setAttribute('data-testid', 'card-chrome-pill-host');
    }
    if (pillLayer2El !== layer2) {
      try { pillLayer2El?.removeEventListener?.('scroll', onPillLayer2Scroll); } catch {}
      pillLayer2El = layer2;
      try { layer2.addEventListener?.('scroll', onPillLayer2Scroll); } catch {}
    }
    if (pillHostEl.parentNode !== layer2) layer2.appendChild(pillHostEl);
    for (const child of Array.from(pillHostEl.children || [])) {
      if (child !== labelsLayerEl && child?.classList?.contains?.('egd-canvas-connectors-labels')) child.remove?.(); // a container left from a rebuilt layer
    }
    if (labelsLayerEl.parentNode !== pillHostEl) pillHostEl.appendChild(labelsLayerEl);
    syncPillHostConnectMode();
    syncPillHostCamera();
    return true;
  }
  // Where the surface puts the label edit field: the host while it is mounted, otherwise null (the base place, the connectors layer).
  function pillLayerEditHost() {
    return pillHostEl && pillHostEl.parentNode ? pillHostEl : null;
  }
  // A field made in the host copies its pill's data-connector-* marks (tight lift, placement), as it would get them in the connectors layer.
  function copyPillMarksToEdit(connectorId, pillEl) {
    if (!pillHostEl || typeof pillHostEl.querySelectorAll !== 'function') return null;
    const form = Array.from(pillHostEl.querySelectorAll('.egd-conn-inline-edit') || [])
      .find(node => node?.getAttribute?.('data-connector-id') === connectorId) || null;
    if (!form) return null;
    for (const name of pillEl?.getAttributeNames?.() || []) {
      if (!name.startsWith('data-connector-') || name === 'data-connector-id' || name === 'data-connector-state') continue;
      form.setAttribute(name, pillEl.getAttribute(name));
    }
    return form;
  }
  // 임시 이름 (Lane P7CHROME-E) HELPERS END

  // 임시 이름 (Lane P7CHROME-D): the label edit field (made by the surface inside onLabelEdit, in this layer) copies where its pill sits,
  // so the flag's CSS keeps the same screen gap under a lifted, centred or dropped pill.
  function markInlineEditPlacement(connectorId, pillEl) {
    if (!layerEl || typeof layerEl.querySelectorAll !== 'function') return null;
    const form = Array.from(layerEl.querySelectorAll('.egd-conn-inline-edit') || [])
      .find(node => node?.getAttribute?.('data-connector-id') === connectorId) || null;
    if (!form) return null;
    for (const name of ['data-connector-tight', CONNECTOR_PILL_PLACEMENT_ATTR]) {
      const value = pillEl?.getAttribute?.(name);
      if (value) form.setAttribute(name, value);
    }
    return form;
  }

  function syncAll() {
    if (disposed) return 0;
    const host = ensureLayer();
    if (!host || !svgEl || !labelsLayerEl) return 0;

    // =========================================================================
    // PHASE 1: READ PHASE — batch ALL geometry & DOM reads before ANY writes!
    // =========================================================================
    const connectors = store.listConnectors();
    if (connectors.length === 0) {
      pointed = focused = current = '';
      relatedTargets.clear();
      syncRelated();
      if (renderedSvgById.size > 0 || (svgEl.children?.length || 0) > 2) {
        for (const entry of renderedSvgById.values()) entry.group.remove?.();
        renderedSvgById.clear();
        for (const child of Array.from(svgEl.children || [])) {
          if (child !== rubberPathEl && child !== rubberSnapDotEl) child.remove?.();
        }
      }
      if (renderedPillById.size > 0 || (labelsLayerEl.children?.length || 0) > 0) {
        for (const entry of renderedPillById.values()) entry.pillWrap.remove?.();
        renderedPillById.clear();
        if (typeof labelsLayerEl.replaceChildren === 'function') labelsLayerEl.replaceChildren();
        else while (labelsLayerEl.firstChild) labelsLayerEl.removeChild(labelsLayerEl.firstChild);
      }
      return 0;
    }

    const cardRects = [];
    const seenCardRectKeys = new Set();
    const pushCardRect = (r) => {
      const nr = normalizeConnectorRect(r);
      if (!nr) return;
      const key = `${nr.x},${nr.y},${nr.width},${nr.height}`;
      if (seenCardRectKeys.has(key)) return;
      seenCardRectKeys.add(key);
      cardRects.push(nr);
    };

    const liveTargets = [];
    const targetRectCache = new Map();
    const cardRectById = new Map();
    const frameRectById = new Map();
    const routingCardObstacles = [];
    const collapsedCardKeys = new Set();
    const excludedTargetKeys = new Set();
    const trulyHiddenEndpointKeys = new Set();
    const minimizedTileObstacles = [];
    if (typeof listTargets === 'function') {
      try {
        for (const t of listTargets() || []) {
          if (!t) continue;
          liveTargets.push(t);
          if (t.kind && t.id && t.rect) {
            targetRectCache.set(`${t.kind}:${t.id}`, t.rect);
          }
          const el = t.element;
          const isTrulyHiddenCard = Boolean(
            t.kind === 'card' && (
              t.hidden === true
              || el?.hidden === true
              || el?.isConnected === false
              || el?.dataset?.closeState
              || el?.classList?.contains?.('egd-side-dock-card')
              || el?.dataset?.sideDockPinned === 'true'
            ),
          );
          const isCollapsedCard = Boolean(
            t.kind === 'card' && (t.collapsed === true || t.minimized === true || el?.classList?.contains?.('egd-card-collapsed')),
          );
          if (t.kind === 'card' && t.rect) {
            const nr = normalizeConnectorRect(t.rect);
            if (nr) {
              pushCardRect(nr);
              if (t.id) cardRectById.set(t.id, nr);
              if (!isTrulyHiddenCard && isCollapsedCard) {
                minimizedTileObstacles.push(nr);
                collapsedCardKeys.add(endpointKey(t));
              } else if (!isTrulyHiddenCard && !isCollapsedCard) {
                const rawTargetChrome = Number.isFinite(t.chromeTopPx)
                  ? t.chromeTopPx
                  : (Number.isFinite(t.topChromeHeight)
                    ? t.topChromeHeight
                    : (Number.isFinite(t.chromeTopHeight) ? t.chromeTopHeight : 0));
                routingCardObstacles.push({
                  key: endpointKey(t),
                  cardId: t.id || null,
                  rect: nr,
                  chromeless: Boolean(t.chromeless || el?.classList?.contains?.('egd-card-chromeless')),
                  chromeTopPx: rawTargetChrome > 0 ? rawTargetChrome : 0,
                });
              }
            }
          } else if (t.kind === 'frame' && t.id && t.rect) {
            const nr = normalizeConnectorRect(t.rect);
            if (nr) frameRectById.set(t.id, nr);
          }
          if (t.kind === 'card' && isOccluderCardExcluded(t)) excludedTargetKeys.add(endpointKey(t));
          else if (t.kind === 'frame' && (t.hidden === true || t.element?.hidden === true || t.element?.isConnected === false)) {
            excludedTargetKeys.add(endpointKey(t));
            trulyHiddenEndpointKeys.add(endpointKey(t));
          }
          if (isTrulyHiddenCard) trulyHiddenEndpointKeys.add(endpointKey(t));
        }
      } catch {}
    }

    const resolveTargetRectCached = (kind, id) => {
      const key = `${kind}:${id}`;
      if (targetRectCache.has(key)) return targetRectCache.get(key);
      const rect = getTargetRect(kind, id);
      targetRectCache.set(key, rect);
      return rect;
    };

    const activeItems = [];
    let minX = 0;
    let minY = 0;
    let maxX = 1600;
    let maxY = 1200;

    for (const item of connectors) {
      const rawFrom = resolveTargetRectCached(item.from.kind, item.from.id);
      const rawTo = resolveTargetRectCached(item.to.kind, item.to.id);
      if (rawFrom?._collapsedProxyFrameId && rawFrom._collapsedProxyFrameId === rawTo?._collapsedProxyFrameId) {
        continue;
      }
      const fromRect = normalizeConnectorRect(rawFrom);
      const toRect = normalizeConnectorRect(rawTo);
      if (!fromRect || !toRect) continue;
      const geom = computeCanvasConnectorPath(fromRect, toRect, {
        fromSide: rawFrom?._collapsedProxyFrameId ? null : item.from.side,
        toSide: rawTo?._collapsedProxyFrameId ? null : item.to.side,
      });
      minX = Math.min(minX, fromRect.x - 120, toRect.x - 120, geom.midpoint.x - 120);
      minY = Math.min(minY, fromRect.y - 120, toRect.y - 120, geom.midpoint.y - 120);
      maxX = Math.max(maxX, fromRect.x + fromRect.width + 120, toRect.x + toRect.width + 120, geom.midpoint.x + 120);
      maxY = Math.max(maxY, fromRect.y + fromRect.height + 120, toRect.y + toRect.height + 120, geom.midpoint.y + 120);
      if (item.from.kind === 'card') pushCardRect(fromRect);
      if (item.to.kind === 'card') pushCardRect(toRect);
      activeItems.push({
        item,
        geom,
        fromRect,
        toRect,
        fromCollapsedProxy: Boolean(rawFrom?._collapsedProxyFrameId),
        toCollapsedProxy: Boolean(rawTo?._collapsedProxyFrameId),
      });
    }

    const pillScreenOn = connectorPillScreenFlagOn(doc?.documentElement); // 임시 이름 (Lane P7CHROME-D): false unless EGDESK_CARD_CHROME_PILL is on

    const editingConnectorId = findEditingConnectorId();
    const currentZoom = readCurrentZoom();
    const worldFixedOn = isWorldFixedCanvasOn();
    const screenLabelsOn = isScreenLabelsModeOn();
    const screenBelowOn = !worldFixedOn && doc?.documentElement?.getAttribute?.('data-egd-card-chrome-pill') === '1';
    const cardChromeTopById = new Map();
    const layer2Obstacles = collectLayer2ChromeObstacleRects(currentZoom, cardRectById, frameRectById, cardChromeTopById);
    const pillObstacleRects = minimizedTileObstacles.length > 0
      ? [...layer2Obstacles, ...minimizedTileObstacles]
      : layer2Obstacles;
    const safeTopWorldY = readSafeTopWorldY();
    const safeLeftWorldX = readSafeLeftWorldX();

    // =========================================================================
    // PHASE 2: COMPUTE PHASE — pure math (ZERO DOM reads or writes)
    // =========================================================================
    // Hub fan-out / fan-in port spreading (when >=2 connectors share an endpoint side to distinct peers)
    // plus obstacle-avoiding aisle detour routing around non-endpoint intervening cards.
    const hubOverrides = activeItems.length >= 2 ? distributeHubPortAnchors(activeItems) : null;
    if (hubOverrides || routingCardObstacles.length > 0) {
      for (let i = 0; i < activeItems.length; i += 1) {
        const entry = activeItems[i];
        const override = hubOverrides ? (hubOverrides.get(entry) || null) : null;
        const fromKey = endpointKey(entry.item.from);
        const toKey = endpointKey(entry.item.to);
        const hasCollapsedEndpoint = collapsedCardKeys.size > 0 && (collapsedCardKeys.has(fromKey) || collapsedCardKeys.has(toKey));
        let entryObstacles = null;
        if (!hasCollapsedEndpoint && routingCardObstacles.length > 0) {
          for (let o = 0; o < routingCardObstacles.length; o += 1) {
            const cand = routingCardObstacles[o];
            if (cand.key === fromKey || cand.key === toKey) continue;
            if (!entryObstacles) entryObstacles = [];
            const topChrome = cand.chromeless
              ? 0
              : Math.max(cand.chromeTopPx || 0, cand.cardId ? (cardChromeTopById.get(cand.cardId) || 0) : 0);
            entryObstacles.push(topChrome > 0 ? { ...cand.rect, chromeTopPx: topChrome } : cand.rect);
          }
        }
        entry._routingObstacles = entryObstacles;
        if (override || entryObstacles) {
          const recomputed = computeCanvasConnectorPath(entry.fromRect, entry.toRect, {
            fromSide: entry.geom.from.side,
            toSide: entry.geom.to.side,
            fromAnchor: override?.fromAnchor || null,
            toAnchor: override?.toAnchor || null,
            obstacleRects: entryObstacles,
          });
          entry.geom = recomputed;
          minX = Math.min(minX, recomputed.from.x - 120, recomputed.to.x - 120, recomputed.midpoint.x - 120);
          minY = Math.min(minY, recomputed.from.y - 120, recomputed.to.y - 120, recomputed.midpoint.y - 120);
          maxX = Math.max(maxX, recomputed.from.x + 120, recomputed.to.x + 120, recomputed.midpoint.x + 120);
          maxY = Math.max(maxY, recomputed.from.y + 120, recomputed.to.y + 120, recomputed.midpoint.y + 120);
          if (Array.isArray(recomputed.pathPoints)) {
            for (let p = 0; p < recomputed.pathPoints.length; p += 1) {
              const pt = recomputed.pathPoints[p];
              if (!pt) continue;
              minX = Math.min(minX, pt.x - 120);
              minY = Math.min(minY, pt.y - 120);
              maxX = Math.max(maxX, pt.x + 120);
              maxY = Math.max(maxY, pt.y + 120);
            }
          }
        }
      }
    }

    // Fan out co-anchored parallel connectors (e.g., when a Macro-Folded Entity Frame collapses multiple source cards to one proxy rect)
    // so curves and label pills stay vertically separated in exact source order without touching.
    const coAnchorGroups = new Map();
    for (const entry of activeItems) {
      const gKey = `${entry.geom.from.side}:${Math.round(entry.geom.from.x)},${Math.round(entry.geom.from.y)}->${entry.geom.to.side}:${Math.round(entry.geom.to.x)},${Math.round(entry.geom.to.y)}`;
      const list = coAnchorGroups.get(gKey) || [];
      list.push(entry);
      coAnchorGroups.set(gKey, list);
    }
    for (const group of coAnchorGroups.values()) {
      if (group.length < 2) continue;
      const count = group.length;
      const horiz = group[0].geom.axis === 'horizontal';
      const spread = horiz ? 56 : 72;
      group.forEach((entry, idx) => {
        const offset = (idx - (count - 1) / 2) * spread;
        const p1 = { x: entry.geom.from.x + (horiz ? 0 : offset * 0.5), y: entry.geom.from.y + (horiz ? offset * 0.5 : 0) };
        const p2 = { x: entry.geom.to.x + (horiz ? 0 : offset * 0.5), y: entry.geom.to.y + (horiz ? offset * 0.5 : 0) };
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const span = Math.hypot(dx, dy);
        const ctrl = Math.max(36, Math.min(180, span * 0.4));
        const dir1X = entry.geom.from.side === 'left' ? -1 : entry.geom.from.side === 'right' ? 1 : 0;
        const dir1Y = entry.geom.from.side === 'top' ? -1 : entry.geom.from.side === 'bottom' ? 1 : 0;
        const dir2X = entry.geom.to.side === 'left' ? -1 : entry.geom.to.side === 'right' ? 1 : 0;
        const dir2Y = entry.geom.to.side === 'top' ? -1 : entry.geom.to.side === 'bottom' ? 1 : 0;
        const c1x = p1.x + dir1X * ctrl;
        const c1y = p1.y + dir1Y * ctrl + (horiz ? offset * 0.45 : 0);
        const c2x = p2.x + dir2X * ctrl;
        const c2y = p2.y + dir2Y * ctrl + (horiz ? offset * 0.45 : 0);
        const midX = 0.125 * p1.x + 0.375 * c1x + 0.375 * c2x + 0.125 * p2.x;
        const midY = 0.125 * p1.y + 0.375 * c1y + 0.375 * c2y + 0.125 * p2.y;
        entry.geom = {
          ...entry.geom,
          d: `M ${round1(p1.x)} ${round1(p1.y)} C ${round1(c1x)} ${round1(c1y)}, ${round1(c2x)} ${round1(c2y)}, ${round1(p2.x)} ${round1(p2.y)}`,
          from: { ...entry.geom.from, x: round1(p1.x), y: round1(p1.y) },
          to: { ...entry.geom.to, x: round1(p2.x), y: round1(p2.y) },
          midpoint: { x: round1(midX), y: round1(midY) },
          angleDeg: round1(Math.atan2(p2.y - c2y, p2.x - c2x) * (180 / Math.PI)),
          startAngleDeg: round1(Math.atan2(p1.y - c1y, p1.x - c1x) * (180 / Math.PI)),
        };
        minX = Math.min(minX, p1.x - 120, p2.x - 120, c1x - 120, c2x - 120, midX - 120);
        minY = Math.min(minY, p1.y - 120, p2.y - 120, c1y - 120, c2y - 120, midY - 120);
        maxX = Math.max(maxX, p1.x + 120, p2.x + 120, c1x + 120, c2x + 120, midX + 120);
        maxY = Math.max(maxY, p1.y + 120, p2.y + 120, c1y + 120, c2y + 120, midY + 120);
      });
    }

    const labelLayout = layoutConnectorLabelPills(
      activeItems.map(({ item, geom }) => ({ id: item.id, label: item.label, midpoint: geom.midpoint }))
    );

    const activeIdSet = new Set();
    const heldNow = isCardMoving?.() === true || isLayoutHeld?.() === true;
    const heldSides = heldNow ? routeSideById : null;
    const showSideChange = (heldNow || linesHeld) && !motionReduced();
    linesHeld = heldNow;
    routeSideById = new Map();
    for (const entry of activeItems) {
      const { item, geom, fromRect, toRect } = entry;
      activeIdSet.add(item.id);
      entry._baseMidpoint = { x: geom.midpoint.x, y: geom.midpoint.y };
      entry.quiet = isQuietConnector(item);
      const rawPillPos = labelLayout.get(item.id) || geom.midpoint;
      const pillPlacement = resolveConnectorPillPlacement(geom, rawPillPos, {
        label: item.label,
        zoom: currentZoom,
        worldFixed: worldFixedOn,
        cardRects,
        screenBelow: pillScreenOn, // 임시 이름 (Lane P7CHROME-D)
      });
      const fromEndpointHidden = trulyHiddenEndpointKeys.has(endpointKey(item.from)) && !entry.fromCollapsedProxy;
      const toEndpointHidden = trulyHiddenEndpointKeys.has(endpointKey(item.to)) && !entry.toCollapsedProxy;
      // The way around is chosen once, at 100% and without the screen's own bars: moving the camera must not turn a line from below its cards to above them.
      const seat100 = routeSeatAt100(entry, rawPillPos, {
        fromRect: fromEndpointHidden ? null : fromRect,
        toRect: toEndpointHidden ? null : toRect,
        cardRects,
        obstacleRects: minimizedTileObstacles,
        targets: liveTargets,
        connectMode,
        editing: editingConnectorId === item.id,
        screenBelow: screenBelowOn,
        worldFixed: worldFixedOn,
      }, heldSides?.get(item.id));
      routeSideById.set(item.id, seat100?.outerSide || null);
      const settle = (allowOuterEscape, outerSide = null) => resolveConnectorPillClearOfObstacles(pillPlacement, geom, {
        fromRect: fromEndpointHidden ? null : fromRect,
        toRect: toEndpointHidden ? null : toRect,
        cardRects,
        obstacleRects: pillObstacleRects,
        bridgeObstacleRects: entry._routingObstacles || [],
        label: item.label,
        zoom: currentZoom,
        screenLabels: screenLabelsOn,
        screenBelow: screenBelowOn,
        worldFixed: worldFixedOn,
        allowOuterEscape,
        outerSide,
        safeTopWorldY,
        safeLeftWorldX,
      });
      const nameHidden = (placement, options) => !entry.quiet && isConnectorPillOccluded(computeConnectorPillWorldBox(placement, {
        label: item.label,
        zoom: currentZoom,
        screenLabels: screenLabelsOn,
        screenBelow: screenBelowOn,
        worldFixed: worldFixedOn,
      }), item, liveTargets, {
        connectMode,
        editing: editingConnectorId === item.id,
        zoom: currentZoom,
        ...options,
      });
      const byCards = { includeEndpoints: true, minAreaRatio: 0.15, extraObstacleRects: layer2Obstacles };
      let resolvedPlacement = settle(Boolean(seat100), seat100?.outerSide);
      if (seat100 && resolvedPlacement?.outerSide !== seat100.outerSide) resolvedPlacement = seat100;
      let occluded = nameHidden(resolvedPlacement, byCards);
      // Far out a name can be wider than its gap: a line that runs straight at 100% goes around there only when that is what keeps its name on the desk.
      if (occluded && !seat100 && !nameHidden(pillPlacement, { includeEndpoints: false })) {
        const around = settle(true);
        if (around?.outerEscaped && !nameHidden(around, byCards)) { resolvedPlacement = around; occluded = false; }
      }
      // A quiet line shows no pill, so the direct path stays unless a way around shows more of it.
      const joined = [fromEndpointHidden ? null : fromRect, toEndpointHidden ? null : toRect].filter(Boolean);
      const directBehind = entry.quiet ? lineShareBehindCards(geom, joined) : 1;
      if (directBehind > 0 && resolvedPlacement?.outerEscaped && !fromEndpointHidden && !toEndpointHidden) {
        const bridgedGeom = buildNarrowGapOuterBridgeGeom(geom, resolvedPlacement, fromRect, toRect, entry._routingObstacles);
        if (bridgedGeom && bridgedGeom !== geom && (!entry.quiet || lineShareBehindCards(bridgedGeom, joined) < directBehind)) {
          entry.geom = bridgedGeom;
          minX = Math.min(minX, bridgedGeom.from.x - 120, bridgedGeom.to.x - 120, bridgedGeom.midpoint.x - 120);
          minY = Math.min(minY, bridgedGeom.from.y - 120, bridgedGeom.to.y - 120, bridgedGeom.midpoint.y - 120);
          maxX = Math.max(maxX, bridgedGeom.from.x + 120, bridgedGeom.to.x + 120, bridgedGeom.midpoint.x + 120);
          maxY = Math.max(maxY, bridgedGeom.from.y + 120, bridgedGeom.to.y + 120, bridgedGeom.midpoint.y + 120);
        } else {
          resolvedPlacement.outerEscaped = false;
        }
      }
      entry.pillPlacement = pillPlacement;
      entry.resolvedPlacement = entry.quiet ? quietConnectorHandlePlacement(entry.geom, cardRects) : resolvedPlacement;
      entry.occluded = occluded;
      if (editingConnectorId && item.id === editingConnectorId) {
        const prevWrap = renderedPillById.get(item.id)?.pillWrap;
        const prevPlacement = prevWrap?._egdPillPlacement;
        const prevMid = prevWrap?._egdPillBaseMidpoint;
        if (prevPlacement && prevMid
            && Math.abs(prevMid.x - geom.midpoint.x) < 1
            && Math.abs(prevMid.y - geom.midpoint.y) < 1) {
          entry.resolvedPlacement = prevPlacement;
        }
      }
    }

    if (activeItems.length >= 2) {
      const nudgedCount = deconflictConnectorPillPlacements(activeItems, {
        zoom: currentZoom,
        screenLabels: screenLabelsOn,
        screenBelow: screenBelowOn,
        worldFixed: worldFixedOn,
        cardRects,
        obstacleRects: pillObstacleRects,
        safeTopWorldY,
        safeLeftWorldX,
        editingConnectorId,
      });
      if (nudgedCount > 0) {
        for (const entry of activeItems) {
          if (entry.geom?.midpoint) {
            minX = Math.min(minX, entry.geom.from.x - 120, entry.geom.to.x - 120, entry.geom.midpoint.x - 120);
            minY = Math.min(minY, entry.geom.from.y - 120, entry.geom.to.y - 120, entry.geom.midpoint.y - 120);
            maxX = Math.max(maxX, entry.geom.from.x + 120, entry.geom.to.x + 120, entry.geom.midpoint.x + 120);
            maxY = Math.max(maxY, entry.geom.from.y + 120, entry.geom.to.y + 120, entry.geom.midpoint.y + 120);
          }
          if (entry.resolvedPlacement) {
            const postNudgeBox = computeConnectorPillWorldBox(entry.resolvedPlacement, {
              label: entry.item.label,
              zoom: currentZoom,
              screenLabels: screenLabelsOn,
              screenBelow: screenBelowOn,
              worldFixed: worldFixedOn,
            });
            entry.occluded = !entry.quiet && isConnectorPillOccluded(postNudgeBox, entry.item, liveTargets, {
              connectMode,
              editing: editingConnectorId === entry.item.id,
              includeEndpoints: true,
              minAreaRatio: 0.15,
              extraObstacleRects: layer2Obstacles,
              zoom: currentZoom,
            });
          }
        }
      }
    }

    const nameScale = worldFixedOn ? 1 : screenLabelsOn ? 1 / currentZoom : Math.max(1, Math.min(1.32, 1 / currentZoom));
    // Names of cards and frames keep their screen size from far away; a line's name stays off them.
    const signs = [
      ...[...cardRectById].map(([id, rect]) => getCardNameBox?.(id, rect)),
      ...[...frameRectById.keys()].map(id => getFrameNameBox?.(id)),
    ].filter(Boolean);
    const seating = {
      signs,
      scale: nameScale,
      drawnAt: (placement) => {
        const { x, y } = computeConnectorPillWorldBox(placement, { zoom: currentZoom, screenLabels: screenLabelsOn, screenBelow: screenBelowOn, worldFixed: worldFixedOn });
        return { x, y };
      },
      cards: [...routingCardObstacles.map(o => o.rect), ...minimizedTileObstacles],
      heldSeats: heldNow ? nameSeatById : null,
      editingConnectorId,
    };
    nameSeatById = seatConnectorNames(activeItems, seating).seats;
    const nameBox = (entry, placement) => computeConnectorPillWorldBox(placement, { label: entry.item.label, zoom: currentZoom, screenLabels: screenLabelsOn, screenBelow: screenBelowOn, worldFixed: worldFixedOn });
    openHiddenNames(activeItems, nameSeatById, {
      ...seating,
      boxOf: nameBox,
      hiddenAt: (entry, placement) => isConnectorPillOccluded(nameBox(entry, placement), entry.item, liveTargets, { includeEndpoints: true, minAreaRatio: 0.15, extraObstacleRects: layer2Obstacles, zoom: currentZoom }),
    });

    // =========================================================================
    // PHASE 3: WRITE PHASE — update existing DOM nodes in place (ZERO reflows!)
    // =========================================================================
    syncPillLayer(); // 임시 이름 (Lane P7CHROME-E): no-op unless EGDESK_CHROME_LAYER_PILL is on

    const boxMinX = Math.floor(minX);
    const boxMinY = Math.floor(minY);
    const width = Math.max(1600, Math.ceil(maxX - minX));
    const height = Math.max(1200, Math.ceil(maxY - minY));
    const nextSvgBoxKey = `${boxMinX} ${boxMinY} ${width} ${height}`;
    if (nextSvgBoxKey !== lastSvgBoxKey) {
      lastSvgBoxKey = nextSvgBoxKey;
      svgEl.setAttribute('viewBox', nextSvgBoxKey);
      svgEl.style.left = `${boxMinX}px`;
      svgEl.style.top = `${boxMinY}px`;
      svgEl.style.width = `${width}px`;
      svgEl.style.height = `${height}px`;
    }

    // Remove only stale connector nodes (never destroy surviving connectors!)
    for (const [id, entry] of renderedSvgById) {
      if (!activeIdSet.has(id)) {
        entry.group.remove?.();
        renderedSvgById.delete(id);
      }
    }
    for (const [id, entry] of renderedPillById) {
      if (!activeIdSet.has(id)) {
        entry.pillWrap.remove?.();
        renderedPillById.delete(id);
      }
    }
    // Remove any untracked stray children left by external manipulation
    for (const child of Array.from(svgEl.children || [])) {
      if (child === rubberPathEl || child === rubberSnapDotEl) continue;
      const cid = child.getAttribute?.('data-connector-id');
      if (!cid || renderedSvgById.get(cid)?.group !== child) child.remove?.();
    }
    for (const child of Array.from(labelsLayerEl.children || [])) {
      const cid = child.getAttribute?.('data-connector-id');
      if (!cid || renderedPillById.get(cid)?.pillWrap !== child) child.remove?.();
    }

    for (const entry of activeItems) {
      const shown = showSideChange ? shownLine(entry.item.id) : null;
      const lineEntry = syncSvgConnectorGroup(entry.item, entry.geom);
      if (restsAsLine(entry.item) && lineEntry.pointsFor !== entry.geom.d) {
        const points = [entry.geom.from, ...connectorLinePoints(entry.geom), entry.geom.to];
        const xs = points.map(p => p.x);
        const ys = points.map(p => p.y);
        lineEntry.points = points;
        lineEntry.box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
        lineEntry.pointsFor = entry.geom.d;
      }
      const pillEntry = syncPillElement(entry.item, entry.resolvedPlacement, entry.occluded);
      const pillWrap = pillEntry.pillWrap;
      applyQuietState(pillEntry);
      if (shown && shown.side !== placementSide(entry.resolvedPlacement)) swingLine(shown, entry, lineEntry, pillEntry);
      else if (shown && nameJumped(shown, pillEntry, entry._baseMidpoint)) swingName(shown, lineEntry, pillEntry);
      if (lineEntry) { lineEntry.to = entry.geom.to; lineEntry.from = entry.geom.from; }
      pillWrap._egdPillBaseMidpoint = entry._baseMidpoint || { x: entry.geom.midpoint.x, y: entry.geom.midpoint.y };
      if (pillScreenOn && entry.pillPlacement.placement === 'below') pillWrap.setAttribute(CONNECTOR_PILL_PLACEMENT_ATTR, 'below'); // 임시 이름 (Lane P7CHROME-D)
      if (entry.pillPlacement.placement === 'below') pillEntry.hasPlacementAttr = true;
      if (entry.resolvedPlacement !== entry.pillPlacement && entry.resolvedPlacement.placement !== 'below') {
        if (pillEntry.hasPlacementAttr) {
          for (const attrName of pillWrap.getAttributeNames?.() || []) {
            if (attrName.endsWith('-placement')) pillWrap.removeAttribute?.(attrName);
          }
          pillEntry.hasPlacementAttr = false;
        }
      }
      if (editingConnectorId && entry.item.id === editingConnectorId) {
        const editForm = (layerEl?.querySelector?.('.egd-conn-inline-edit')
          || doc?.documentElement?.querySelector?.('.egd-conn-inline-edit')
          || null);
        if (editForm && editForm.getAttribute?.('data-connector-id') === editingConnectorId && editForm.style) {
          editForm.style.left = pillWrap.style.left || `${round1(entry.resolvedPlacement.x)}px`;
          const parsedPillTop = parseFloat(pillWrap.style.top);
          const basePillTop = Number.isFinite(parsedPillTop) ? parsedPillTop : (Number.isFinite(entry.resolvedPlacement.y) ? entry.resolvedPlacement.y : 0);
          editForm.style.top = `${Math.round(basePillTop + 18)}px`;
          if (pillWrap.getAttribute?.('data-connector-tight') === 'true') editForm.setAttribute?.('data-connector-tight', 'true');
          else editForm.removeAttribute?.('data-connector-tight');
          for (const attrName of editForm.getAttributeNames?.() || []) {
            if (attrName.endsWith('-placement')) editForm.removeAttribute?.(attrName);
          }
          for (const attrName of pillWrap.getAttributeNames?.() || []) {
            if (attrName.endsWith('-placement')) {
              const plVal = pillWrap.getAttribute?.(attrName);
              if (plVal) editForm.setAttribute?.(attrName, plVal);
            }
          }
        }
      }
    }

    if (getTargetName) {
      relatedTargets.clear();
      for (const target of liveTargets) {
        if (target.element && !target.element.hidden) relatedTargets.set(endpointKey(target), target.element);
      }
      syncRelated();
    }
    return activeItems.length;
  }

  function motionReduced() {
    if (doc?.documentElement?.getAttribute?.('data-egd-motion') === 'reduce') return true;
    try { return win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch { return false; }
  }

  const placementSide = placement => (placement?.outerEscaped ? placement.outerSide || 'around' : 'straight');

  function shownLine(id) {
    const line = renderedSvgById.get(id);
    const pill = renderedPillById.get(id);
    if (!line?.to || !pill) return null;
    const middle = pill.pillWrap._egdPillBaseMidpoint;
    const shown = { side: placementSide(pill.pillWrap._egdPillPlacement), middle, seat: [pill.left, pill.top], d: line.d, to: line.to, from: line.from, left: pill.left, top: pill.top };
    if (!line.swings?.some(motion => motion?.playState === 'running')) return shown;
    // Still on its way: it goes on from where it is seen, not from where it was going.
    const style = el => win.getComputedStyle(el);
    const seen = (el, at) => {
      const shift = /^matrix\((.+)\)$/.exec(style(el).transform)?.[1].split(',').map(Number);
      return shift ? { x: at.x + shift[4], y: at.y + shift[5] } : at;
    };
    const d = /^path\("(.+)"\)$/.exec(style(line.pathEl).d)?.[1] || line.d;
    const name = style(pill.pillWrap);
    return { ...shown, d, to: seen(line.endHead, line.to), from: line.startHead ? seen(line.startHead, line.from) : line.from, left: name.left, top: name.top };
  }

  // A line that takes another side is seen going there: a jump on letting go reads as something else having happened.
  // Only the start is given, so it lands on the place of the moment while the card is still moving.
  function swingLine(shown, entry, line, pill) {
    const timing = { duration: SIDE_CHANGE_MS, easing: 'cubic-bezier(.2, .8, .2, 1)' };
    for (const motion of line.swings || []) motion?.cancel?.();
    line.swings = [];
    const from = (el, start) => { try { line.swings.push(el?.animate?.([{ ...start, offset: 0 }], timing)); } catch {} };
    from(line.pathEl, { d: `path("${shown.d}")` });
    const head = (el, was, now) => from(el, { transform: `translate(${round1(was.x - now.x)}px, ${round1(was.y - now.y)}px)` });
    head(line.endHead, shown.to, entry.geom.to);
    if (shown.from) head(line.startHead, shown.from, entry.geom.from);
    from(pill.pillWrap, { left: shown.left, top: shown.top });
  }

  // How far the name went beyond what its line did.
  function nameJumped(shown, pill, middle) {
    if (!shown.middle || !middle) return false;
    const went = Math.hypot(parseFloat(pill.left) - parseFloat(shown.seat[0]), parseFloat(pill.top) - parseFloat(shown.seat[1]));
    return went - Math.hypot(middle.x - shown.middle.x, middle.y - shown.middle.y) > NAME_JUMP_PX;
  }

  function swingName(shown, line, pill) {
    pill.swing?.cancel?.();
    pill.swing = pill.pillWrap.animate?.([{ left: shown.left, top: shown.top, offset: 0 }], { duration: SIDE_CHANGE_MS, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    if (pill.swing) line.swings = [...(line.swings || []).filter(m => m?.playState === 'running'), pill.swing];
  }

  // The line itself takes no pointer events: presses and drags on it belong to the desk behind it.
  let hoveredQuietId = null;
  let hoveredHandleDistance = 0;

  function setHoveredQuiet(id) {
    if (hoveredQuietId === id) return;
    const previous = renderedPillById.get(hoveredQuietId);
    hoveredQuietId = id;
    if (previous) applyQuietState(previous);
    const current = renderedPillById.get(id);
    if (current) applyQuietState(current);
  }

  // An unnamed idle link, and from far away any link: its name would be too small to read.
  function restsAsLine(item) {
    return isQuietConnector(item) ? !connectMode : namesAreFar?.() === true;
  }

  function applyQuietState(entry) {
    const item = entry.currentItem;
    const far = namesAreFar?.() === true;
    if (far !== Boolean(entry.pillWrap.hasAttribute?.(FAR_CONNECTOR_ATTR))) {
      if (far) entry.pillWrap.setAttribute(FAR_CONNECTOR_ATTR, '');
      else entry.pillWrap.removeAttribute?.(FAR_CONNECTOR_ATTR);
    }
    const mark = !restsAsLine(item) ? '' : hoveredQuietId === item.id ? 'pointed' : 'true';
    if (mark === (entry.pillWrap.getAttribute?.(QUIET_CONNECTOR_ATTR) || '')) return;
    if (mark) entry.pillWrap.setAttribute(QUIET_CONNECTOR_ATTR, mark);
    else entry.pillWrap.removeAttribute?.(QUIET_CONNECTOR_ATTR);
  }

  // The resize edges of both cards lie over a name set between them. While the pointer is on the name, they step aside,
  // from the moment it is there: a name that opened under the hand reaches past them, and closed when the hand met one on its way to the cross.
  // A hand moves a little while it presses, so a press that began on the name keeps them aside until it leaves.
  let nameUnderPointer = false;
  function letNameTakePointer(ev) {
    let on = (!ev.buttons || nameUnderPointer) && Boolean(ev.target?.closest?.('.egd-desk-connector-pill'));
    if (!on && !nameUnderPointer && (ev.buttons || !ev.target?.closest?.('.egd-card-chrome-resize'))) return;
    if (!on && !ev.buttons) for (const { pillWrap } of renderedPillById.values()) {
      const box = pillWrap.getBoundingClientRect?.();
      if (!box?.width || pillWrap.getAttribute(QUIET_CONNECTOR_ATTR) === 'true') continue;
      if (ev.clientX >= box.left && ev.clientX <= box.right && ev.clientY >= box.top && ev.clientY <= box.bottom) { on = true; break; }
    }
    if (on === nameUnderPointer) return;
    nameUnderPointer = on;
    if (on) doc?.documentElement?.setAttribute?.(NAME_UNDER_POINTER_ATTR, '');
    else doc?.documentElement?.removeAttribute?.(NAME_UNDER_POINTER_ATTR);
  }

  function onPointerOverLines(ev) {
    if (!disposed) letNameTakePointer(ev);
    if (disposed || connectMode || renderedPillById.size === 0) return;
    const target = ev.target;
    const pillId = target?.closest?.('.egd-desk-connector-pill')?.getAttribute?.('data-connector-id');
    if (pillId) {
      hoveredHandleDistance = 0;
      setHoveredQuiet(pillId);
      return;
    }
    if (ev.buttons) return setHoveredQuiet(null);
    const zoom = readCurrentZoom();
    const p = clientToWorld(ev.clientX, ev.clientY);
    const viewport = canvasLayer?.parentNode;
    const onDesk = Boolean(viewport?.contains?.(target)) && !target.closest?.('.egd-canvas-card, button, input');
    let nearest = null;
    let nearestDistance = 12 / zoom;
    if (onDesk) for (const [id, pill] of renderedPillById) {
      if (!restsAsLine(pill.currentItem)) continue;
      const line = renderedSvgById.get(id);
      const reach = nearestDistance;
      if (!line?.points || p.x < line.box.left - reach || p.x > line.box.right + reach || p.y < line.box.top - reach || p.y > line.box.bottom + reach) continue;
      const distance = distanceToLine(p.x, p.y, line.points);
      if (distance <= nearestDistance) {
        nearest = id;
        nearestDistance = distance;
      }
    }
    const handle = renderedPillById.get(nearest || hoveredQuietId)?.pillWrap?._egdPillPlacement;
    const handleDistance = handle ? Math.hypot(p.x - handle.x, p.y - handle.y) : Infinity;
    if (!nearest) {
      // Cutting the corner of a bent line toward its handle keeps the handle up.
      if (hoveredQuietId && handleDistance <= hoveredHandleDistance + 6 / zoom) hoveredHandleDistance = Math.min(hoveredHandleDistance, handleDistance);
      else setHoveredQuiet(null);
      return;
    }
    hoveredHandleDistance = handleDistance;
    setHoveredQuiet(nearest);
  }

  function onPointerLeftWindow(ev) {
    if (!ev.relatedTarget) setHoveredQuiet(null);
  }

  win?.addEventListener?.('mousemove', onPointerOverLines, true);
  win?.addEventListener?.('mouseout', onPointerLeftWindow);

  const renderedSvgById = new Map();
  const renderedPillById = new Map();
  let lastSvgBoxKey = '';

  // Follow just the edges touching the pointed or focused object. The marks
  // belong to the current view, never to the saved selection or camera.
  const relatedTargets = new Map();
  let marked = new Set();
  let pointed = '', focused = '', current = '';
  let described = null;
  function relatedKey(node) {
    if (!node?.closest || !canvasLayer.parentNode?.contains?.(node)) return '';
    const link = node.closest('.egd-desk-connector-pill')?.getAttribute('data-connector-id');
    if (link) return 'link:' + link;
    const card = node.closest('.egd-card-chrome-item')?.getAttribute('data-card-id') || node.closest('.egd-canvas-card')?.id;
    if (card) return 'card:' + card;
    const frame = node.closest('.egd-entity-frame');
    return frame ? 'frame:' + (frame.dataset.frameId || frame.id) : '';
  }
  function onRelated(ev) {
    if (disposed || !renderedPillById.size) return;
    const pointer = ev.type.startsWith('pointer');
    const key = relatedKey(ev.type.endsWith('out') ? ev.relatedTarget : ev.target);
    if (pointer) pointed = key;
    else focused = key;
    const next = key || pointed || focused;
    if (current === next) return;
    current = next;
    syncRelated();
  }
  const relatedEvents = ['pointerover', 'pointerout', 'focusin', 'focusout'];
  if (getTargetName) for (const type of relatedEvents) win?.addEventListener?.(type, onRelated, true);

  function linkDescription(item, from, to) {
    const endpoints = from && to ? from + (item.direction === 'bidirectional' ? ' ↔ ' : ' → ') + to : '';
    return [item.label, CONNECTOR_KIND_LABELS[item.kind], endpoints, CANVAS_CONNECTOR_STATE_LABELS[item.state]].filter(Boolean).join(' · ');
  }

  function syncRelated() {
    if (!current && !marked.size && !described) return;
    const next = new Set();
    const descriptions = [];
    const origin = relatedTargets.get(current);
    const names = new Map();
    const name = end => {
      const key = endpointKey(end);
      if (!names.has(key)) names.set(key, getTargetName(end));
      return names.get(key);
    };
    if (current && !disposed && !connectMode && !dragState) for (const [id, pill] of renderedPillById) {
      const item = pill.currentItem;
      const a = endpointKey(item.from), b = endpointKey(item.to);
      if (current !== 'link:' + id && current !== a && current !== b) continue;
      if (!relatedTargets.has(a) || !relatedTargets.has(b) || !name(item.from) || !name(item.to)) continue;
      if (a !== current) next.add(relatedTargets.get(a));
      if (b !== current) next.add(relatedTargets.get(b));
      next.add(pill.pillWrap);
      next.add(renderedSvgById.get(id)?.group);
      if (origin) descriptions.push(linkDescription(item, name(item.from), name(item.to)));
    }
    for (const el of marked) if (!next.has(el)) el?.removeAttribute?.('data-connector-related');
    for (const el of next) if (!marked.has(el)) el?.setAttribute?.('data-connector-related', '');
    marked = next;
    const text = descriptions.join('. ');
    if (described && (described.el !== origin || described.text !== text)) {
      if (described.el.getAttribute('aria-description') === described.text) described.el.removeAttribute('aria-description');
      described = null;
    }
    if (text && !origin.hasAttribute('aria-description')) {
      origin.setAttribute('aria-description', text);
      described = { el: origin, text };
    }
  }

  const stateStrokeColor = (st) => (
    st === 'active' ? 'var(--egdv-conn-active, var(--egd-primary))'
      : st === 'done' ? 'var(--egdv-conn-done, var(--egd-success))'
        : st === 'blocked' ? 'var(--egdv-conn-blocked, var(--egd-danger))'
          : st === 'cancelled' ? 'var(--egdv-conn-cancelled, var(--egd-on-surface-variant))'
            : 'var(--egdv-conn-idle, var(--egd-primary))'
  );

  function applyPathStateStyle(pathEl, stateName, strokeColor) {
    if (!pathEl?.style) return;
    pathEl.style.fill = 'none';
    pathEl.style.stroke = strokeColor;
    const width = stateName === 'active'
      ? '2.75px'
      : (stateName === 'done' ? '2.65px' : (stateName === 'cancelled' ? '1.85px' : '2.25px'));
    pathEl.style.strokeWidth = 'var(--egdv-connector-trace-width, ' + width + ')';
    pathEl.style.strokeLinecap = 'round';
    if (stateName === 'active') pathEl.style.strokeDasharray = '8 6';
    else if (stateName === 'blocked' || stateName === 'cancelled') pathEl.style.strokeDasharray = '4 4';
    else if (pathEl.style.strokeDasharray) pathEl.style.strokeDasharray = '';
  }

  function syncSvgConnectorGroup(item, geom) {
    const strokeColor = stateStrokeColor(item.state);
    const endPoints = arrowheadPoints(geom.to.x, geom.to.y, geom.angleDeg);
    const isBidir = item.direction === 'bidirectional';
    const startPoints = isBidir ? arrowheadPoints(geom.from.x, geom.from.y, geom.startAngleDeg) : '';
    let entry = renderedSvgById.get(item.id);
    if (entry && entry.group.parentNode === svgEl) {
      if (entry.state !== item.state) {
        entry.group.setAttribute('data-connector-state', item.state);
        entry.pathEl.setAttribute('data-connector-state', item.state);
        applyPathStateStyle(entry.pathEl, item.state, strokeColor);
        entry.endHead.setAttribute('data-connector-state', item.state);
        if (entry.endHead.style) entry.endHead.style.fill = strokeColor;
        if (entry.startHead) {
          entry.startHead.setAttribute('data-connector-state', item.state);
          if (entry.startHead.style) entry.startHead.style.fill = strokeColor;
        }
        entry.state = item.state;
      }
      if (entry.kind !== item.kind) {
        entry.group.setAttribute('data-connector-kind', item.kind);
        entry.kind = item.kind;
      }
      if (entry.d !== geom.d) {
        entry.pathEl.setAttribute('d', geom.d);
        entry.d = geom.d;
      }
      if (entry.endPoints !== endPoints) {
        entry.endHead.setAttribute('points', endPoints);
        entry.endPoints = endPoints;
      }
      if (isBidir) {
        if (!entry.startHead) {
          const startHead = createSvgEl(doc, 'polygon', {
            class: 'egd-desk-connector-arrow',
            points: startPoints,
            'data-connector-state': item.state,
          });
          if (startHead.style) startHead.style.fill = strokeColor;
          entry.group.appendChild(startHead);
          entry.startHead = startHead;
          entry.startPoints = startPoints;
        } else if (entry.startPoints !== startPoints) {
          entry.startHead.setAttribute('points', startPoints);
          entry.startPoints = startPoints;
        }
      } else if (entry.startHead) {
        entry.startHead.remove?.();
        entry.startHead = null;
        entry.startPoints = '';
      }
      return entry;
    }

    if (entry) entry.group.remove?.();
    const group = createSvgEl(doc, 'g', {
      class: 'egd-desk-connector-group',
      'data-connector-id': item.id,
      'data-connector-state': item.state,
      'data-connector-kind': item.kind,
    });
    const pathEl = createSvgEl(doc, 'path', {
      class: 'egd-desk-connector-path',
      d: geom.d,
      fill: 'none',
      'data-connector-state': item.state,
    });
    applyPathStateStyle(pathEl, item.state, strokeColor);
    group.appendChild(pathEl);

    const endHead = createSvgEl(doc, 'polygon', {
      class: 'egd-desk-connector-arrow',
      points: endPoints,
      'data-connector-state': item.state,
    });
    if (endHead.style) endHead.style.fill = strokeColor;
    group.appendChild(endHead);

    let startHead = null;
    if (isBidir) {
      startHead = createSvgEl(doc, 'polygon', {
        class: 'egd-desk-connector-arrow',
        points: startPoints,
        'data-connector-state': item.state,
      });
      if (startHead.style) startHead.style.fill = strokeColor;
      group.appendChild(startHead);
    }
    svgEl.insertBefore(group, rubberPathEl);
    entry = {
      group,
      pathEl,
      endHead,
      startHead,
      state: item.state,
      kind: item.kind,
      d: geom.d,
      endPoints,
      startPoints,
    };
    renderedSvgById.set(item.id, entry);
    return entry;
  }

  // 이름은 실제로 짚을 때만 현재 화면에서 읽는다. 가려진 카드나 사라진
  // 대상의 이름을 캐시하거나 연결 자체에 저장하지 않는다.
  function describeLink(entry) {
    const item = store.getConnector(entry.currentItem.id);
    const { textBtn } = entry;
    const show = entry.hovered || doc.activeElement === textBtn;
    if (!show || !item || !getTargetName) {
      if (textBtn.getAttribute('title') !== entry.labelTitle) textBtn.setAttribute('title', entry.labelTitle);
      if (textBtn.getAttribute('aria-label')) textBtn.removeAttribute('aria-label');
      return;
    }
    const from = getTargetName(item.from);
    const to = getTargetName(item.to);
    const description = linkDescription(item, from, to);
    const title = description + ' (클릭하여 편집)';
    const aria = description + ' 편집';
    if (textBtn.getAttribute('title') !== title) textBtn.setAttribute('title', title);
    if (textBtn.getAttribute('aria-label') !== aria) textBtn.setAttribute('aria-label', aria);
  }

  function syncPillElement(item, resolvedPlacement, occluded) {
    const leftVal = `${round1(resolvedPlacement.x)}px`;
    const topVal = `${round1(resolvedPlacement.y)}px`;
    const maxWVal = resolvedPlacement.maxWidthPx > 0 ? `${resolvedPlacement.maxWidthPx}px` : '';
    const wantTight = Boolean(resolvedPlacement.tight);
    const quiet = isQuietConnector(item);
    const labelText = quiet ? QUIET_CONNECTOR_TEXT : item.label || CANVAS_CONNECTOR_STATE_LABELS[item.state] || '연결';
    const labelTitle = item.label ? `${item.label} (클릭하여 편집)` : quiet ? '' : QUIET_CONNECTOR_TEXT;
    const stateLabel = CANVAS_CONNECTOR_STATE_LABELS[item.state] || item.state;
    const placementTag = String(resolvedPlacement.placement || '');
    const cut = connectorNameWidth(labelText, Infinity) > (resolvedPlacement.maxWidthPx || 204); // no room for all of it beside its two controls
    const pillSig = `${item.state}\0${item.kind}\0${item.direction}\0${wantTight ? 1 : 0}\0${leftVal}\0${topVal}\0${maxWVal}\0${labelText}\0${labelTitle}\0${occluded ? 1 : 0}\0${placementTag}`;

    let entry = renderedPillById.get(item.id);
    if (entry && entry.pillWrap.parentNode === labelsLayerEl) {
      entry.currentItem = item;
      const { pillWrap, dotBtn, textBtn } = entry;
      pillWrap._egdPillPlacement = resolvedPlacement;
      // A rename or a change of disclosure need not move the link. Refresh only
      // the one being read, without writing unchanged attributes on each frame.
      if (entry.sig === pillSig) {
        if (getTargetName && (entry.hovered || doc.activeElement === textBtn)) describeLink(entry);
        return entry;
      }
      if (entry.state !== item.state) {
        pillWrap.setAttribute('data-connector-state', item.state);
        dotBtn.setAttribute('aria-label', `연결 상태 변경 (현재: ${stateLabel})`);
        dotBtn.setAttribute('title', `상태 전환 (${stateLabel})`);
        entry.state = item.state;
      }
      if (entry.tight !== wantTight) {
        if (wantTight) pillWrap.setAttribute('data-connector-tight', 'true');
        else pillWrap.removeAttribute?.('data-connector-tight');
        entry.tight = wantTight;
      }
      if (entry.hasPlacementAttr && placementTag !== 'below') {
        for (const attrName of pillWrap.getAttributeNames?.() || []) {
          if (attrName.endsWith('-placement')) pillWrap.removeAttribute?.(attrName);
        }
        entry.hasPlacementAttr = false;
      }
      if (entry.left !== leftVal) {
        pillWrap.style.left = leftVal;
        entry.left = leftVal;
      }
      if (entry.top !== topVal) {
        pillWrap.style.top = topVal;
        entry.top = topVal;
      }
      if (entry.maxWidth !== maxWVal) {
        pillWrap.style.maxWidth = maxWVal;
        if (connectorNameNarrow(resolvedPlacement.maxWidthPx)) pillWrap.setAttribute('data-connector-narrow', '');
        else pillWrap.removeAttribute?.('data-connector-narrow');
        entry.maxWidth = maxWVal;
      }
      if (entry.labelText !== labelText) {
        textBtn.textContent = labelText;
        entry.labelText = labelText;
      }
      if (entry.cut !== cut) {
        if (cut) pillWrap.setAttribute('data-connector-cut', '');
        else pillWrap.removeAttribute?.('data-connector-cut');
        entry.cut = cut;
      }
      if (entry.labelTitle !== labelTitle) {
        textBtn.setAttribute('title', labelTitle);
        entry.labelTitle = labelTitle;
      }
      if (getTargetName && (entry.hovered || doc.activeElement === textBtn)) describeLink(entry);
      applyPillOcclusionState(pillWrap, occluded);
      entry.occluded = Boolean(occluded);
      entry.sig = pillSig;
      return entry;
    }

    if (entry) entry.pillWrap.remove?.();
    const connectorId = item.id;
    const pillWrap = doc.createElement('div');
    pillWrap.className = 'egd-desk-connector-pill';
    pillWrap.setAttribute('data-connector-id', connectorId);
    pillWrap.setAttribute('data-connector-state', item.state);
    if (wantTight) pillWrap.setAttribute('data-connector-tight', 'true');
    if (connectorNameNarrow(resolvedPlacement.maxWidthPx)) pillWrap.setAttribute('data-connector-narrow', '');
    if (cut) pillWrap.setAttribute('data-connector-cut', '');
    pillWrap.setAttribute('data-testid', 'desk-connector-pill');
    pillWrap.setAttribute('data-no-window-drag', 'true');
    pillWrap.style.left = leftVal;
    pillWrap.style.top = topVal;
    if (maxWVal) pillWrap.style.maxWidth = maxWVal;

    const dotBtn = doc.createElement('button');
    dotBtn.type = 'button';
    dotBtn.className = 'egd-desk-connector-dot';
    dotBtn.setAttribute('data-testid', 'desk-connector-state-btn');
    dotBtn.setAttribute('aria-label', `연결 상태 변경 (현재: ${stateLabel})`);
    dotBtn.setAttribute('title', `상태 전환 (${stateLabel})`);

    const textBtn = doc.createElement('button');
    textBtn.type = 'button';
    textBtn.className = 'egd-desk-connector-label-btn';
    textBtn.textContent = labelText;
    textBtn.setAttribute('title', labelTitle);

    const removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'egd-conn-remove-btn';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', '연결 끊기');
    removeBtn.setAttribute('title', '연결 끊기');

    entry = {
      pillWrap,
      dotBtn,
      textBtn,
      removeBtn,
      currentItem: item,
      state: item.state,
      tight: wantTight,
      left: leftVal,
      top: topVal,
      maxWidth: maxWVal,
      cut,
      labelText,
      labelTitle,
      occluded: Boolean(occluded),
      hasPlacementAttr: placementTag === 'below',
      sig: pillSig,
    };

    dotBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      const liveItem = store.getConnector(connectorId) || entry.currentItem;
      if (!liveItem) return;
      const hadFocus = doc?.activeElement === dotBtn;
      const cycle = ['idle', 'active', 'done', 'blocked'];
      const curIdx = cycle.indexOf(liveItem.state);
      const nextState = cycle[(curIdx + 1) % cycle.length];
      const updated = store.updateConnector(connectorId, { state: nextState });
      if (updated?.ok) {
        syncAll();
        if (hadFocus && doc?.activeElement !== dotBtn) {
          const escId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(connectorId) : connectorId;
          const nextDot = labelsLayerEl?.querySelector?.(`.egd-desk-connector-pill[data-connector-id="${escId}"] .egd-desk-connector-dot`)
            || doc?.querySelector?.(`.egd-desk-connector-pill[data-connector-id="${escId}"] .egd-desk-connector-dot`);
          try { nextDot?.focus?.({ preventScroll: true }); } catch { try { nextDot?.focus?.(); } catch {} }
        }
        emitChange('state-cycle', updated.connector, { before: liveItem, after: updated.connector, event: ev });
      }
    });
    pillWrap.appendChild(dotBtn);

    if (getTargetName) {
      textBtn.addEventListener('mouseenter', () => { entry.hovered = true; describeLink(entry); });
      textBtn.addEventListener('mouseleave', () => { entry.hovered = false; describeLink(entry); });
      textBtn.addEventListener('focus', () => describeLink(entry));
      textBtn.addEventListener('blur', () => describeLink(entry));
    }
    textBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      const liveItem = store.getConnector(connectorId) || entry.currentItem;
      if (!liveItem) return;
      if (typeof onLabelEdit === 'function') {
        onLabelEdit(liveItem);
        if (connectorPillScreenFlagOn(doc?.documentElement)) markInlineEditPlacement(connectorId, pillWrap); // 임시 이름 (Lane P7CHROME-D)
        if (pillHostEl) copyPillMarksToEdit(connectorId, pillWrap); // 임시 이름 (Lane P7CHROME-E)
      }
    });
    pillWrap.appendChild(textBtn);

    removeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      const liveItem = store.getConnector(connectorId) || entry.currentItem;
      if (store.removeConnector(connectorId)) {
        syncAll();
        emitChange('remove', liveItem, { before: liveItem, event: ev });
      }
    });
    pillWrap.appendChild(removeBtn);

    labelsLayerEl.appendChild(pillWrap);
    pillWrap._egdPillPlacement = resolvedPlacement;
    applyPillOcclusionState(pillWrap, occluded);
    renderedPillById.set(connectorId, entry);
    return entry;
  }

  function readCurrentZoom() {
    if (typeof getZoom === 'function') {
      const z = Number(getZoom());
      if (Number.isFinite(z) && z > 0) return z;
    }
    const tr = String(canvasLayer?.style?.transform || '');
    const m = /scale\(\s*([0-9.eE+-]+)/.exec(tr);
    if (m) {
      const z = Number.parseFloat(m[1]);
      if (Number.isFinite(z) && z > 0) return z;
    }
    return 1;
  }

  function isWorldFixedCanvasOn() {
    const root = doc?.documentElement;
    if (!root) return false;
    const attr = root.getAttribute?.('data-egd-world-fixed-canvas');
    return attr === '1' || attr === 'true';
  }

  function isScreenLabelsModeOn() {
    if (isWorldFixedCanvasOn()) return false;
    const root = doc?.documentElement;
    if (!root) return false;
    return root.getAttribute?.('data-egd-card-chrome-layer') === '1'
      && Boolean(root.classList?.contains?.('egd-design-virtual'));
  }

  function findEditingConnectorId() {
    const editEl = layerEl?.querySelector?.('.egd-conn-inline-edit')
      || doc?.documentElement?.querySelector?.('.egd-conn-inline-edit')
      || null;
    return editEl?.getAttribute?.('data-connector-id') || null;
  }

  function applyPillOcclusionState(pillWrap, occluded) {
    if (!pillWrap) return;
    if (occluded) {
      if (pillWrap.getAttribute?.(CANVAS_CONNECTOR_OCCLUDED_ATTR) !== 'true') {
        pillWrap.setAttribute?.(CANVAS_CONNECTOR_OCCLUDED_ATTR, 'true');
      }
      if (pillWrap.getAttribute?.('aria-hidden') !== 'true') {
        pillWrap.setAttribute?.('aria-hidden', 'true');
      }
      if (pillWrap.hidden !== true) pillWrap.hidden = true;
    } else if (pillWrap.getAttribute?.(CANVAS_CONNECTOR_OCCLUDED_ATTR) === 'true' || pillWrap.hidden === true) {
      pillWrap.removeAttribute?.(CANVAS_CONNECTOR_OCCLUDED_ATTR);
      pillWrap.removeAttribute?.('aria-hidden');
      pillWrap.hidden = false;
    }
  }

  function collectLayer2ChromeObstacleRects(zoom = 1, cardRectById = null, frameRectById = null, cardChromeTopById = null) {
    if (doc?.documentElement?.getAttribute?.('data-egd-edge-context-bar') === '1') {
      return [];
    }
    if (!doc || !canvasLayer || typeof doc.getElementById !== 'function') {
      return [];
    }
    const l2 = doc.getElementById('egd-card-chrome-layer');
    const efLayer = doc.getElementById('egd-entity-frames-layer');
    const hasL2 = Boolean(l2 && !l2.hidden);
    const hasFrames = Boolean(efLayer && !efLayer.hidden && ((efLayer.children?.length || 0) > 0 || typeof efLayer.querySelectorAll === 'function'));
    if (!hasL2 && !hasFrames) return [];
    const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const out = [];
    let layerRect = undefined;
    const readLayerRect = () => {
      if (layerRect !== undefined) return layerRect;
      if (typeof canvasLayer.getBoundingClientRect !== 'function') { layerRect = null; return null; }
      try { layerRect = canvasLayer.getBoundingClientRect(); } catch { layerRect = null; }
      if (!layerRect || !Number.isFinite(layerRect.left) || !Number.isFinite(layerRect.top)) layerRect = null;
      return layerRect;
    };
    const readComputed = typeof win?.getComputedStyle === 'function'
      ? (el) => { try { return win.getComputedStyle(el); } catch { return null; } }
      : null;
    const pushMeasuredNode = (el) => {
      if (!el || el.hidden || typeof el.getBoundingClientRect !== 'function') return false;
      if (el.style?.display === 'none' || el.style?.visibility === 'hidden' || el.style?.opacity === '0') return false;
      const parentItem = el.closest?.('.egd-card-chrome-item');
      if (parentItem && (parentItem.hidden || parentItem.style?.display === 'none' || parentItem.style?.visibility === 'hidden')) return false;
      const lr = readLayerRect();
      if (!lr) return false;
      if (readComputed) {
        const cs = readComputed(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) === 0)) return false;
      }
      let r;
      try { r = el.getBoundingClientRect(); } catch { return false; }
      if (!r || !(r.width > 1 && r.height > 1) || !Number.isFinite(r.left) || !Number.isFinite(r.top)) return false;
      out.push({
        x: (r.left - lr.left) / safeZoom,
        y: (r.top - lr.top) / safeZoom,
        width: r.width / safeZoom,
        height: r.height / safeZoom,
      });
      return true;
    };

    if (hasL2) try {
      const children = Array.from(l2.children || []);
      let usedFastScan = false;
      if (children.length > 0) {
        usedFastScan = true;
        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];
          if (!child) continue;
          if (child.id === 'egd-card-scroll-rail') {
            if (!child.hidden && child.getAttribute?.('data-visible') === '1') pushMeasuredNode(child);
            continue;
          }
          if (!child.classList?.contains?.('egd-card-chrome-item')) {
            if (!child.hidden && typeof child.querySelectorAll === 'function') {
              for (const nested of Array.from(child.querySelectorAll('#egd-card-scroll-rail[data-visible="1"]') || [])) {
                pushMeasuredNode(nested);
              }
            }
            continue;
          }
          // Skip dim-clone duplicates without touching layout/style
          if (child.classList.contains('egd-card-chrome-item-dim')) continue;
          if (child.style?.display === 'none') continue;
          const cardId = child.getAttribute?.('data-card-id') || child.dataset?.cardId || '';
          const cardRect = cardId && cardRectById ? cardRectById.get(cardId) : null;
          const topClamped = child.getAttribute?.('data-chrome-top-clamped') === '1';
          const subbarVisible = child.getAttribute?.('data-chrome-subbar') === 'visible';
          const minMode = child.getAttribute?.('data-chrome-minimized');
          const lowZoom = child.getAttribute?.('data-chrome-low-zoom') || '';
          const isNarrow = child.getAttribute?.('data-narrow') === '1';
          const isViewportCulled = Boolean(child.hidden || child.style?.visibility === 'hidden');
          if (isViewportCulled) {
            if (!cardRect || Boolean(minMode)
                || child.getAttribute?.('data-fullscreen') === '1'
                || child.getAttribute?.('data-chrome-focus-excluded') === '1') {
              continue;
            }
            let hasVisibleBarChild = false;
            for (let j = 0; j < (child.children?.length || 0); j += 1) {
              const sub = child.children[j];
              if (sub && !sub.hidden && sub.classList?.contains?.('egd-card-chrome-bar')
                  && sub.style?.display !== 'none' && sub.style?.visibility !== 'hidden') {
                hasVisibleBarChild = true;
                break;
              }
            }
            if (!hasVisibleBarChild) continue;
            // Off-screen viewport-culled Layer-2 chrome items still reserve their card's arithmetic chrome-bar
            // footprint in world space so panning a neighbor card off-screen never causes connectors/pills to
            // jump into its chrome bar band or trigger false-positive connector_pill_collision audits.
            let barH = 32 / safeZoom;
            let barW = cardRect.width;
            let barX = cardRect.x;
            let barY = cardRect.y - barH;
            if (lowZoom === 'rail') {
              barH = 6 / safeZoom;
              const screenW = Math.max(28, Math.min(48, cardRect.width * safeZoom * 0.56));
              barW = screenW / safeZoom;
              barX = cardRect.x + (cardRect.width - barW) / 2;
              barY = cardRect.y - barH;
            } else if (lowZoom === 'compact') {
              barH = 24 / safeZoom;
              barW = Math.max(cardRect.width, 104 / safeZoom);
              barY = cardRect.y - barH;
            } else if (isNarrow) {
              barW = Math.max(cardRect.width, 32 / safeZoom);
              barY = cardRect.y - (34 / safeZoom);
            }
            out.push({ x: barX, y: barY, width: barW, height: barH });
            if (cardChromeTopById && cardId) {
              const topExtent = Math.max(0, cardRect.y - barY);
              if (topExtent > 0) {
                cardChromeTopById.set(cardId, Math.max(cardChromeTopById.get(cardId) || 0, topExtent));
              }
            }
            continue;
          }

          for (let j = 0; j < (child.children?.length || 0); j += 1) {
            const sub = child.children[j];
            if (!sub || sub.hidden) continue;
            const cl = sub.classList;
            if (!cl) continue;
            if (cl.contains('egd-card-chrome-bar')) {
              if (cardRect && !topClamped && !subbarVisible
                  && sub.style?.display !== 'none' && sub.style?.visibility !== 'hidden') {
                // Arithmetic Layer-2 bar world rect: zero getBoundingClientRect() and zero getComputedStyle()!
                let barH = 32 / safeZoom;
                let barW = cardRect.width;
                let barX = cardRect.x;
                let barY = cardRect.y - barH;
                if (lowZoom === 'rail') {
                  barH = 6 / safeZoom;
                  const screenW = Math.max(28, Math.min(48, cardRect.width * safeZoom * 0.56));
                  barW = screenW / safeZoom;
                  barX = cardRect.x + (cardRect.width - barW) / 2;
                  barY = cardRect.y - barH;
                } else if (lowZoom === 'compact') {
                  barH = 24 / safeZoom;
                  barW = Math.max(cardRect.width, 104 / safeZoom);
                  barY = cardRect.y - barH;
                } else if (isNarrow) {
                  barW = Math.max(cardRect.width, 32 / safeZoom);
                  barY = cardRect.y - (34 / safeZoom);
                }
                out.push({ x: barX, y: barY, width: barW, height: barH });
                if (cardChromeTopById && cardId) {
                  const topExtent = Math.max(0, cardRect.y - barY);
                  if (topExtent > 0) {
                    cardChromeTopById.set(cardId, Math.max(cardChromeTopById.get(cardId) || 0, topExtent));
                  }
                }
              } else {
                const beforeLen = out.length;
                if (pushMeasuredNode(sub) && cardChromeTopById && cardId && cardRect && out.length > beforeLen) {
                  const measured = out[out.length - 1];
                  const topExtent = Math.max(0, cardRect.y - measured.y);
                  if (topExtent > 0) {
                    cardChromeTopById.set(cardId, Math.max(cardChromeTopById.get(cardId) || 0, topExtent));
                  }
                }
                if (topClamped && cardRect && sub.style?.display !== 'none' && sub.style?.visibility !== 'hidden') {
                  const clampedH = 32 / safeZoom;
                  out.push({ x: cardRect.x, y: cardRect.y - clampedH, width: cardRect.width, height: clampedH });
                  if (cardChromeTopById && cardId) {
                    cardChromeTopById.set(cardId, Math.max(cardChromeTopById.get(cardId) || 0, clampedH));
                  }
                }
              }
            } else if (cl.contains('egd-card-chrome-subbar')) {
              if (subbarVisible || !cardRect) pushMeasuredNode(sub);
            } else if (cl.contains('egd-card-chrome-minimized-tile')) {
              if (minMode !== 'hidden') pushMeasuredNode(sub);
            }
          }
        }
      }
      if (!usedFastScan && typeof l2.querySelectorAll === 'function') {
        for (const el of Array.from(l2.querySelectorAll('.egd-card-chrome-bar, .egd-card-chrome-subbar, .egd-card-chrome-minimized-tile, #egd-card-scroll-rail[data-visible="1"]') || [])) {
          pushMeasuredNode(el);
        }
      }
    } catch {}
    if (hasFrames) try {
      const frameNodes = Array.from(efLayer.children || []);
      for (let i = 0; i < frameNodes.length; i += 1) {
        const frameEl = frameNodes[i];
        if (!frameEl || frameEl.hidden || frameEl.style?.display === 'none' || frameEl.style?.visibility === 'hidden') continue;
        const headerEl = frameEl.querySelector?.('.egd-entity-frame-header') || null;
        if (!headerEl || headerEl.hidden || headerEl.style?.display === 'none' || headerEl.style?.visibility === 'hidden') continue;
        // Arithmetic world-bounds fast path: zero getComputedStyle() and zero getBoundingClientRect() per frame header.
        const fid = frameEl.getAttribute?.('data-frame-id') || frameEl.dataset?.frameId || frameEl.id || '';
        const nameBox = typeof getFrameNameBox === 'function' ? getFrameNameBox(fid) : null;
        if (nameBox) {
          out.push(nameBox);
          continue;
        }
        const knownRect = fid && frameRectById ? frameRectById.get(fid) : null;
        const fx = knownRect ? knownRect.x : Number.parseFloat(frameEl.style?.left);
        const fy = knownRect ? knownRect.y : Number.parseFloat(frameEl.style?.top);
        const fw = knownRect ? knownRect.width : Number.parseFloat(frameEl.style?.width);
        if (Number.isFinite(fx) && Number.isFinite(fy) && Number.isFinite(fw) && fw > 0) {
          const zoomLift = Number.parseFloat(headerEl.dataset?.egdZoomHeaderOffset);
          const liftPx = Number.isFinite(zoomLift) && zoomLift > 0 ? zoomLift : 0;
          out.push({
            x: fx,
            y: fy - liftPx - (34 / safeZoom),
            width: Math.min(fw, 340 / safeZoom),
            height: 36 / safeZoom,
          });
        } else {
          pushMeasuredNode(headerEl);
        }
      }
    } catch {}
    return out;
  }

  function syncPillOcclusion() {
    if (disposed || !labelsLayerEl) return 0;
    const pills = Array.from(labelsLayerEl.children || []).filter(
      node => node?.classList?.contains?.('egd-desk-connector-pill'),
    );
    if (pills.length === 0) return 0;
    const liveTargets = [];
    const cardRectById = new Map();
    const frameRectById = new Map();
    if (typeof listTargets === 'function') {
      try {
        for (const t of listTargets() || []) {
          if (!t) continue;
          liveTargets.push(t);
          if (t.kind === 'card' && t.id && t.rect) {
            const nr = normalizeConnectorRect(t.rect);
            if (nr) cardRectById.set(t.id, nr);
          } else if (t.kind === 'frame' && t.id && t.rect) {
            const nr = normalizeConnectorRect(t.rect);
            if (nr) frameRectById.set(t.id, nr);
          }
        }
      } catch {}
    }
    const editingConnectorId = findEditingConnectorId();
    const currentZoom = readCurrentZoom();
    const worldFixedOn = isWorldFixedCanvasOn();
    const screenLabelsOn = isScreenLabelsModeOn();
    const screenBelowOn = !worldFixedOn && doc?.documentElement?.getAttribute?.('data-egd-card-chrome-pill') === '1';
    const layer2Obstacles = collectLayer2ChromeObstacleRects(currentZoom, cardRectById, frameRectById);
    let occludedCount = 0;
    for (let i = 0; i < pills.length; i += 1) {
      const pillWrap = pills[i];
      const cid = pillWrap.getAttribute?.('data-connector-id');
      const item = cid ? store.getConnector(cid) : null;
      if (!item) continue;
      const placement = pillWrap._egdPillPlacement || {
        x: Number.parseFloat(pillWrap.style?.left) || 0,
        y: Number.parseFloat(pillWrap.style?.top) || 0,
        tight: pillWrap.getAttribute?.('data-connector-tight') === 'true',
        placement: pillWrap.dataset?.connectorPlacement || 'center',
        maxWidthPx: Number.parseFloat(pillWrap.style?.maxWidth) || 0,
      };
      const pillBox = computeConnectorPillWorldBox(placement, {
        label: item.label,
        zoom: currentZoom,
        screenLabels: screenLabelsOn,
        screenBelow: screenBelowOn,
        worldFixed: worldFixedOn,
      });
      const occluded = !isQuietConnector(item) && isConnectorPillOccluded(pillBox, item, liveTargets, {
        connectMode,
        editing: editingConnectorId === item.id,
        includeEndpoints: true,
        minAreaRatio: 0.15,
        extraObstacleRects: layer2Obstacles,
        zoom: currentZoom,
      });
      applyPillOcclusionState(pillWrap, occluded);
      const cachedPill = renderedPillById.get(cid);
      if (cachedPill && cachedPill.occluded !== Boolean(occluded)) {
        cachedPill.occluded = Boolean(occluded);
        cachedPill.sig = '';
      }
      if (occluded) occludedCount += 1;
    }
    return occludedCount;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPortDrag();
    setConnectMode(false);
    unmountPillLayer(); // 임시 이름 (Lane P7CHROME-E)
    win?.removeEventListener?.('mousemove', onPointerOverLines, true);
    if (nameUnderPointer) doc?.documentElement?.removeAttribute?.(NAME_UNDER_POINTER_ATTR);
    win?.removeEventListener?.('mouseout', onPointerLeftWindow);
    for (const type of relatedEvents) win?.removeEventListener?.(type, onRelated, true);
    relatedTargets.clear();
    syncRelated();
    renderedSvgById.clear();
    renderedPillById.clear();
    lastSvgBoxKey = '';
    safeChromeCache.key = '';
    safeChromeCache.rev = 0;
    safeChromeCache.railEl = null;
    safeChromeCache.hudEl = null;
    safeChromeCache.bagEl = null;
    try { safeChromeCache.observer?.disconnect?.(); } catch {}
    safeChromeCache.observer = null;
    safeChromeCache.observedEls.clear();
    safeChromeCache.topHudBottom = 0;
    safeChromeCache.leftHudRight = 0;
    layerEl?.remove?.();
    layerEl = null;
    svgEl = null;
    labelsLayerEl = null;
    rubberPathEl = null;
    rubberSnapDotEl = null;
  }

  return {
    store,
    ensureLayer,
    syncAll,
    attachMagneticPorts,
    beginPortDrag,
    cancelPortDrag,
    setConnectMode,
    isConnectMode: () => connectMode,
    getConnectSource: () => connectSource,
    handleTargetClickInConnectMode,
    clearTargetInteraction,
    isDragging: () => Boolean(dragState),
    syncPillLayer, // 임시 이름 (Lane P7CHROME-E)
    pillLayerEditHost, // 임시 이름 (Lane P7CHROME-E)
    syncPillOcclusion,
    invalidateSafeChromeCache,
    dispose,
  };
}
