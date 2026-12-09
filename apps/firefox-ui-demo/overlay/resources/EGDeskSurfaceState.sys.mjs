// Pure surface state. No browser, filesystem, network, or execution side effects.
// Browser-first is a camera pose on the actual Desk, not a second surface mode.
import { BRIDGE_PROGRAM_NAME, COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
import { withRo } from './EGDeskPlaceNav.sys.mjs';
import { CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';
import { TIME_SLICE_LABELS } from './EGDeskPlaceTopics.sys.mjs';

export function initialSurfaceMode() { return 'desk'; }

export function shouldFocusInitialBrowser({ lifecycle, deskSession, legacyStore, recoveryProtected = false } = {}) {
  if (recoveryProtected) return false;
  if (lifecycle?.mode === 'browser' || deskSession?.surface?.mode === 'browser' || deskSession?.surface?.initialBrowserFocus === true) return true;
  return !deskSession && !legacyStore && (!lifecycle || lifecycle.mode === 'desk');
}

export function fitSurfaceCamera(rect, available, maxZoom = 0.85) {
  const zoom = Math.min(maxZoom, available.width / Math.max(1, rect.width), available.height / Math.max(1, rect.height));
  return {
    zoom,
    pan: {
      x: available.left + (available.width - rect.width * zoom) / 2 - rect.x * zoom,
      y: available.top + (available.height - rect.height * zoom) / 2 - rect.y * zoom,
    },
  };
}

// Inputs are projected CSS pixels, not world dimensions. Only presentation
// changes at these boundaries; the View and its runtime keep their identity.
// Existing callers supply 240x180 reference dimensions. Detail now enters at
// 42% of those dimensions (100.8x75.6) and 3.3px font; it stays to 88% of the
// entry dimensions and 2.9px font. A 320x420 Chat enters at 31.5% and stays
// to 27.72%; a 448x343 Browser with 11px UI enters at 30% and stays to 26.36%.
// The exit width (88.704px) remains above outline entry (88px), so gradual
// zoom-out still visits outline before marker. These are visibility, NOT
// reading/action thresholds. Larger cards/fonts can stay detailed deeper.
export function surfaceSemanticLevel({
  width, height, fontPx, previous = null,
  detailWidth = 240, detailHeight = 180,
  outlineWidth = 88, outlineHeight = 52,
} = {}) {
  if (![width, height, fontPx].every(value => Number.isFinite(value) && value > 0)) return 'marker';
  const detailEnterWidth = detailWidth * 0.42;
  const detailEnterHeight = detailHeight * 0.42;
  const detailEnter = fontPx >= 3.3 && width >= detailEnterWidth && height >= detailEnterHeight;
  const detailStay = previous === 'detail' && fontPx >= 2.9
    && width >= detailEnterWidth * 0.88 && height >= detailEnterHeight * 0.88;
  if (detailEnter || detailStay) return 'detail';
  const outlineEnter = width >= outlineWidth && height >= outlineHeight;
  const outlineStay = previous === 'outline' && width >= outlineWidth * 0.88
    && height >= outlineHeight * 0.88;
  return outlineEnter || outlineStay ? 'outline' : 'marker';
}

// Connected components, not a single global count: a chain of nearby markers
// forms one local region, while unrelated markers remain independent.
export function surfaceProximityClusters(items, distance = 42) {
  if (!Array.isArray(items)) return [];
  if (arguments[2]?.perfBoardScale === true || (arguments[2]?.perfBoardScale !== false && perfBoardScaleActive)) return surfaceProximityClustersSpatial(items, distance); // EGDESK_PERF_BOARD_SCALE-P1
  const threshold = Number.isFinite(distance) && distance > 0 ? distance : 42;
  const valid = items.filter(item => item && item.id != null
    && Number.isFinite(item.cx) && Number.isFinite(item.cy)
    && (item.width == null || (Number.isFinite(item.width) && item.width > 0))
    && (item.height == null || (Number.isFinite(item.height) && item.height > 0)));
  const seen = new Set();
  const groups = [];
  const near = (a, b) => {
    const dx = Math.abs(a.cx - b.cx);
    const dy = Math.abs(a.cy - b.cy);
    const overlap = dx <= ((a.width || 0) + (b.width || 0)) / 2
      && dy <= ((a.height || 0) + (b.height || 0)) / 2;
    return overlap || Math.hypot(dx, dy) < threshold;
  };
  for (let index = 0; index < valid.length; index += 1) {
    if (seen.has(index)) continue;
    const queue = [index];
    const members = [];
    seen.add(index);
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      members.push(valid[current].id);
      for (let next = 0; next < valid.length; next += 1) {
        if (seen.has(next) || !near(valid[current], valid[next])) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    if (members.length > 1) groups.push(members);
  }
  return groups;
}

export function surfaceSemanticAccessibleLabel({
  identity = '', typeLabel = '화면', marker = null, briefingReading = false, partial = '',
} = {}) {
  const idText = String(identity ?? '').replace(/\s+/g, ' ').trim();
  const suffix = String(partial ?? '');
  if (marker?.identity) {
    const action = briefingReading ? '읽기 중 · Escape로 카드 탐색' : 'Enter로 카드 읽기';
    return `${idText} · ${action}${suffix}`;
  }
  const target = String(typeLabel ?? '').replace(/\s+/g, ' ').trim() || '화면';
  if (!idText) return `${withRo(target)} 이동${suffix}`;
  if (idText === target || idText.endsWith(` · ${target}`)) return `${withRo(idText)} 이동${suffix}`;
  return `${idText} · ${withRo(target)} 이동${suffix}`;
}

// CTX-03 screen signals for POST /context/resolve. Only opaque screen ids,
// viewport fractions, focus and recency times and account-scope tokens leave
// the screen: titles, URLs, paths and captured text are never in the body.
export const CONTEXT_SIGNAL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/;
export const CONTEXT_SIGNAL_KINDS = Object.freeze(['browser', 'file', 'board-element']);
export const CONTEXT_SIGNAL_LIMITS = Object.freeze({ explicit: 16, visible: 64, clusters: 32, clusterSize: 64, recent: 32, scopes: 8 });
export const CONTEXT_RECENT_WINDOW_MS = 30 * 60 * 1000;
// Cards closer than this many screen pixels count as one group.
export const CONTEXT_CLUSTER_GAP = 24;

const signalToken = value => typeof value === 'string' && CONTEXT_SIGNAL_TOKEN.test(value) ? value : null;

function clippedScreenRect(rect, viewport) {
  if (!rect || !viewport) return null;
  const [left, top, width, height, vw, vh] = [rect.left, rect.top, rect.width, rect.height, viewport.width, viewport.height].map(Number);
  if (![left, top, width, height, vw, vh].every(Number.isFinite) || width <= 0 || height <= 0 || vw <= 0 || vh <= 0) return null;
  const x1 = Math.max(0, left);
  const y1 = Math.max(0, top);
  const x2 = Math.min(vw, left + width);
  const y2 = Math.min(vh, top + height);
  return x2 > x1 && y2 > y1 ? { left: x1, top: y1, width: x2 - x1, height: y2 - y1 } : null;
}

// The visible fraction of the Desk viewport a card covers (0..1).
export function contextVisibleArea(rect, viewport) {
  const clip = clippedScreenRect(rect, viewport);
  if (!clip) return 0;
  return Math.min(1, Math.round(clip.width * clip.height / (viewport.width * viewport.height) * 1000) / 1000);
}

// views: [{ ref, kind, rect, boardId?, focused?, accountScope?, signedIn?, permission?, lastInteractedAt? }]
// explicit: [{ kind, ref, accountScope? }] already attached; recent: [{ kind, ref, at }].
// One ref keeps one kind and one account scope across the lists, as the helper requires.
export function contextResolverSignals({
  views = [], explicit = [], recent = [], activeBoardId = null, scopes = [], viewport = null,
  now = Date.now(), clusterGap = CONTEXT_CLUSTER_GAP,
} = {}) {
  const gap = Number.isFinite(clusterGap) && clusterGap >= 0 ? clusterGap : CONTEXT_CLUSTER_GAP;
  const known = new Map();
  const visible = [];
  const markers = [];
  let focusTaken = false;
  const ordered = (Array.isArray(views) ? views : [])
    .map((view, order) => ({ view, order, ref: signalToken(view?.ref) }))
    .filter(({ view, ref }) => ref && CONTEXT_SIGNAL_KINDS.includes(view.kind))
    .map(item => ({ ...item, clip: clippedScreenRect(item.view.rect, viewport), area: contextVisibleArea(item.view.rect, viewport) }))
    .filter(item => item.area > 0 || item.view.focused === true)
    .sort((a, b) => (b.view.focused === true) - (a.view.focused === true)
      || (a.view.kind === 'board-element') - (b.view.kind === 'board-element')
      || b.area - a.area || a.order - b.order);
  for (const { view, ref, clip, area } of ordered) {
    if (known.has(ref) || visible.length >= CONTEXT_SIGNAL_LIMITS.visible) continue;
    const item = { kind: view.kind, ref };
    const accountScope = signalToken(view.accountScope);
    if (accountScope) item.accountScope = accountScope;
    if (view.permission === 'allowed' || view.permission === 'denied') item.permission = view.permission;
    if (typeof view.signedIn === 'boolean') item.signedIn = view.signedIn;
    // CTX-03 'never suggest': the screen matches its own list and sends only
    // this boolean; the site, URL and folder path never leave the screen.
    if (view.userExcluded === true) item.userExcluded = true;
    const boardId = signalToken(view.boardId);
    if (boardId) item.boardId = boardId;
    if (view.focused === true && !focusTaken) { item.focused = true; focusTaken = true; }
    item.area = area;
    if (Number.isSafeInteger(view.lastInteractedAt) && view.lastInteractedAt >= 0) item.lastInteractedAt = view.lastInteractedAt;
    visible.push(item);
    known.set(ref, item);
    if (clip) markers.push({ id: ref, cx: clip.left + clip.width / 2, cy: clip.top + clip.height / 2,
      width: clip.width + 2 * gap, height: clip.height + 2 * gap });
  }
  const cluster = surfaceProximityClusters(markers)
    .map(group => group.slice(0, CONTEXT_SIGNAL_LIMITS.clusterSize)).slice(0, CONTEXT_SIGNAL_LIMITS.clusters);
  const resource = item => {
    const ref = signalToken(item?.ref);
    if (!ref) return null;
    const current = known.get(ref);
    if (current) return { kind: current.kind, ref, ...(current.accountScope ? { accountScope: current.accountScope } : {}) };
    if (!CONTEXT_SIGNAL_KINDS.includes(item.kind)) return null;
    const out = { kind: item.kind, ref };
    const accountScope = signalToken(item.accountScope);
    if (accountScope) out.accountScope = accountScope;
    if (typeof item.signedIn === 'boolean') out.signedIn = item.signedIn;
    known.set(ref, out);
    return out;
  };
  const explicitList = [];
  for (const item of Array.isArray(explicit) ? explicit : []) {
    if (explicitList.length >= CONTEXT_SIGNAL_LIMITS.explicit) break;
    const out = resource(item);
    if (out && !explicitList.some(entry => entry.ref === out.ref)) explicitList.push(out);
  }
  const recentByRef = new Map();
  for (const item of Array.isArray(recent) ? recent : []) {
    const at = item?.at;
    if (!Number.isSafeInteger(at) || at < now - CONTEXT_RECENT_WINDOW_MS || at > now + 5 * 60 * 1000) continue;
    const out = resource(item);
    if (out && !(recentByRef.get(out.ref)?.at >= at)) recentByRef.set(out.ref, { ...out, at });
  }
  const recentList = [...recentByRef.values()]
    .sort((a, b) => b.at - a.at || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)).slice(0, CONTEXT_SIGNAL_LIMITS.recent);
  const scopeList = [...new Set((Array.isArray(scopes) ? scopes : []).map(signalToken).filter(Boolean))].slice(0, CONTEXT_SIGNAL_LIMITS.scopes);
  const body = {};
  const boardId = signalToken(activeBoardId);
  if (boardId) body.boardId = boardId;
  Object.assign(body, { explicit: explicitList, visible, cluster, recent: recentList });
  if (scopeList.length) body.account = { scopes: scopeList };
  return body;
}

// Canvas marks are plain JSON records. An unknown or older type opens as the
// original rectangle instead of an invisible element.
export const CANVAS_SHAPE_TYPES = Object.freeze(['rect', 'ellipse', 'line', 'arrow', 'path', 'label', 'highlight']);
const CANVAS_TOOL_SHAPES = Object.freeze({
  square: 'rect', ellipse: 'ellipse', line: 'line', arrow: 'arrow',
  pencil: 'path', label: 'label', highlight: 'highlight',
});
// 'arrow' is the arrow mark; the selection pointer is 'select'. The active tool
// was never persisted, so no stored state carries the former pointer id.
export const CANVAS_TOOL_IDS = Object.freeze(['select', 'hand', ...Object.keys(CANVAS_TOOL_SHAPES)]);
export const CANVAS_PATH_MAX_POINTS = 2000;
export const CANVAS_LABEL_MAX_LENGTH = 1000;

export function canvasToolShapeType(tool) {
  return Object.hasOwn(CANVAS_TOOL_SHAPES, tool) ? CANVAS_TOOL_SHAPES[tool] : null;
}

export function normalizeCanvasTool(tool) {
  return CANVAS_TOOL_IDS.includes(tool) ? tool : 'select';
}

const round1 = value => Math.round(value * 10) / 10;

export function normalizeCanvasPathPoints(points, max = CANVAS_PATH_MAX_POINTS) {
  if (!Array.isArray(points)) return [];
  const clean = [];
  for (const point of points) {
    const x = Array.isArray(point) ? point[0] : point?.x;
    const y = Array.isArray(point) ? point[1] : point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const next = [round1(x), round1(y)];
    const last = clean[clean.length - 1];
    if (!last || last[0] !== next[0] || last[1] !== next[1]) clean.push(next);
  }
  const limit = Number.isInteger(max) && max >= 2 ? max : CANVAS_PATH_MAX_POINTS;
  if (clean.length <= limit) return clean;
  // Even thinning keeps the stroke's whole extent, including its last point.
  return Array.from({ length: limit }, (_, index) => clean[Math.round(index * (clean.length - 1) / (limit - 1))]);
}

// Ramer–Douglas–Peucker over pointer samples; tolerance is in world pixels.
export function simplifyCanvasPath(points, tolerance = 1) {
  const clean = normalizeCanvasPathPoints(points);
  if (clean.length <= 2) return clean;
  const limit = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 1;
  const keep = new Uint8Array(clean.length);
  keep[0] = 1;
  keep[clean.length - 1] = 1;
  const stack = [[0, clean.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    const [ax, ay] = clean[first];
    const [bx, by] = clean[last];
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy);
    let index = -1;
    let farthest = limit;
    for (let current = first + 1; current < last; current += 1) {
      const [px, py] = clean[current];
      const distance = length === 0 ? Math.hypot(px - ax, py - ay)
        : Math.abs(dy * px - dx * py + bx * ay - by * ax) / length;
      if (distance > farthest) {
        farthest = distance;
        index = current;
      }
    }
    if (index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return clean.filter((_, index) => keep[index]);
}

// World box for a freehand stroke and its points relative to that box, so
// moving the mark only moves the box.
export function canvasPathBox(points, pad = 6) {
  const clean = normalizeCanvasPathPoints(points);
  if (!clean.length) return null;
  const xs = clean.map(point => point[0]);
  const ys = clean.map(point => point[1]);
  const x = Math.floor(Math.min(...xs) - pad);
  const y = Math.floor(Math.min(...ys) - pad);
  return {
    x, y,
    width: Math.max(12, Math.ceil(Math.max(...xs) + pad) - x),
    height: Math.max(12, Math.ceil(Math.max(...ys) + pad) - y),
    points: clean.map(([px, py]) => [round1(px - x), round1(py - y)]),
  };
}

export function normalizeCanvasLabelText(value, max = CANVAS_LABEL_MAX_LENGTH) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

const LINE_FIELDS = ['x1', 'y1', 'x2', 'y2'];
const ROTATE_TRANSFORM = /^rotate\(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?deg\)$/i;

// Saved runtime fields keep the original line keys for every mark and add
// points only for a freehand path and text only for a label.
export function canvasShapeRuntime(type, fields = {}) {
  const runtime = { transform: typeof fields.transform === 'string' ? fields.transform : '' };
  for (const key of LINE_FIELDS) runtime[key] = fields[key] != null && fields[key] !== '' ? String(fields[key]) : null;
  if (type === 'path') runtime.points = normalizeCanvasPathPoints(fields.points);
  if (type === 'label') runtime.text = normalizeCanvasLabelText(fields.text);
  return runtime;
}

export function restoreCanvasShape(record) {
  const type = CANVAS_SHAPE_TYPES.includes(record?.type) ? record.type : 'rect';
  const runtime = record?.runtimeState && typeof record.runtimeState === 'object' ? record.runtimeState : {};
  const line = {};
  for (const key of LINE_FIELDS) line[key] = runtime[key] != null && runtime[key] !== '' ? String(runtime[key]) : null;
  return {
    type,
    transform: typeof runtime.transform === 'string' && ROTATE_TRANSFORM.test(runtime.transform) ? runtime.transform : '',
    line,
    points: type === 'path' ? normalizeCanvasPathPoints(runtime.points) : null,
    text: type === 'label' ? normalizeCanvasLabelText(runtime.text) : null,
  };
}

// Board region: 24px inner padding around its members and a 36px title row.
export function boardRegionRect(memberRects, { padding = 24, titleHeight = 36, fallback = { x: 40, y: 80 } } = {}) {
  const rects = (Array.isArray(memberRects) ? memberRects : []).filter(rect => rect
    && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite));
  if (!rects.length) {
    const x = Number.isFinite(fallback?.x) ? fallback.x : 40;
    const y = Number.isFinite(fallback?.y) ? fallback.y : 80;
    return { x, y, width: 340, height: titleHeight + padding * 2 };
  }
  const x = Math.min(...rects.map(rect => rect.x)) - padding;
  const y = Math.min(...rects.map(rect => rect.y)) - padding - titleHeight;
  const right = Math.max(...rects.map(rect => rect.x + rect.width)) + padding;
  const bottom = Math.max(...rects.map(rect => rect.y + rect.height)) + padding;
  return { x, y, width: right - x, height: bottom - y };
}

// Below this camera zoom the 11.5px Board name would drop under the 9px that
// keeps a View in detail; it leaves the shrinking title row, sits above the
// region and is counter-scaled to stay at its readable screen size.
export function boardRegionLabelScale(zoom, farBelow = 0.8) {
  if (!Number.isFinite(zoom) || zoom <= 0) return { far: false, scale: 1 };
  return zoom < farBelow ? { far: true, scale: 1 / zoom } : { far: false, scale: 1 };
}

// Viewport Board Detection (VIEWPORT_LAYOUT_INTERACTION_MODEL.md): visible
// active Board → largest viewport overlap → active card's Board → most recent
// Board → Desk. A region counts as in view when the shared area is at least
// `minShare` of the smaller of the region and the viewport, so a sliver at the
// screen edge is not announced as another Board in view.
export function resolveViewportBoard({
  viewport, regions = [], activeId = null, activeEntityBoardId = null, recentIds = [], minShare = 0.05,
} = {}) {
  const box = rect => rect && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
    && rect.right > rect.left && rect.bottom > rect.top ? rect : null;
  const view = box(viewport);
  const valid = (Array.isArray(regions) ? regions : []).filter(region => region?.id != null && box(region.rect));
  const known = new Set(valid.map(region => region.id));
  const area = rect => (rect.right - rect.left) * (rect.bottom - rect.top);
  const visible = view ? valid.map((region, order) => {
    const width = Math.min(view.right, region.rect.right) - Math.max(view.left, region.rect.left);
    const height = Math.min(view.bottom, region.rect.bottom) - Math.max(view.top, region.rect.top);
    const overlap = width > 0 && height > 0 ? width * height : 0;
    return { id: region.id, order, overlap, share: overlap / Math.min(area(region.rect), area(view)) };
  }).filter(item => item.overlap > 0 && item.share >= minShare)
    .sort((a, b) => b.overlap - a.overlap || a.order - b.order) : [];
  const visibleIds = visible.map(item => item.id);
  let primaryId = null;
  let reason = 'desk';
  if (activeId != null && visibleIds.includes(activeId)) {
    primaryId = activeId;
    reason = 'active-visible';
  } else if (visibleIds.length) {
    primaryId = visibleIds[0];
    reason = 'largest-overlap';
  } else if (activeEntityBoardId != null && known.has(activeEntityBoardId)) {
    primaryId = activeEntityBoardId;
    reason = 'active-card';
  } else {
    const recent = (Array.isArray(recentIds) ? recentIds : []).find(id => known.has(id));
    if (recent != null) {
      primaryId = recent;
      reason = 'recent';
    }
  }
  const extraCount = primaryId != null && visibleIds.includes(primaryId) ? visibleIds.length - 1 : visibleIds.length;
  return { primaryId, reason, visibleIds, extraCount };
}

// Card placement policy (CNV-02). Outer logical px per View type, from
// egdesk-ux-realization-proposals.md '유형별 최소 크기'. A type not listed
// opens at 640×480 with the common 320×240 minimum.
const viewSize = (width, height, minWidth = 320, minHeight = 240) => Object.freeze({ width, height, minWidth, minHeight });
export const CANVAS_VIEW_SIZES = Object.freeze({
  browser: viewSize(960, 640),
  file: viewSize(720, 640),
  chat: viewSize(420, 600, 320, 420),
  terminal: viewSize(800, 400),
  settings: viewSize(600, 600),
  // The map fills the view up to its former 1760×900 cap.
  ontology: viewSize(1760, 900, 680, 440),
  'input-evidence': viewSize(640, 480),
  // CHAT-04: an Agent answer kept on the Canvas reads like a page beside the Chat.
  result: viewSize(560, 560, 360, 280),
});
const OTHER_VIEW_SIZE = viewSize(640, 480);

// The type's size shrunk to `room` (world px of the visible safe area), never
// below its minimum. Only the new View gives way; existing Views keep theirs.
export function canvasViewSize(kind, room = null) {
  const base = Object.hasOwn(CANVAS_VIEW_SIZES, kind) ? CANVAS_VIEW_SIZES[kind] : OTHER_VIEW_SIZE;
  const fit = (value, min, limit) => Number.isFinite(limit) && limit > 0 ? Math.max(min, Math.min(value, Math.floor(limit))) : value;
  return {
    width: fit(base.width, base.minWidth, room?.width),
    height: fit(base.height, base.minHeight, room?.height),
    minWidth: base.minWidth,
    minHeight: base.minHeight,
  };
}

// c35 (UX-1): a View whose minimum height is larger than the room above the dock would end partly under it (the Settings card at 600 px in a 720 px window hid its lower controls and a
// Terminal's last lines). It gives up the overflow when it can stay at least `floor` px high; a View that cannot (a Chat at its minimum) keeps its size, as before.
export function trimToSafeBottom(placed, safe, { floor = 320 } = {}) {
  if (!placed || !safe || ![placed.y, placed.height, safe.bottom].every(Number.isFinite)) return placed;
  const overflow = placed.y + placed.height - safe.bottom;
  if (overflow <= 0 || placed.height - overflow < floor) return placed;
  return { ...placed, height: Math.floor(placed.height - overflow) };
}

const worldBox = rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
  && rect.width > 0 && rect.height > 0;

// Top-left of the spot closest to `target` where a width×height rect keeps
// `gap` px clear of every occupied rect, inside `bounds` when given. The
// closest free point lies on the target's own axis or on an edge of a grown
// obstacle, so only those coordinates are tried. Null when bounds hold none.
// `reach` ({ width, height } of the view) measures closeness in view
// proportions, so spots spread to the sides of a wide view as readily as
// below it instead of stacking in one column.
export function nearestFreeCanvasSpot({ width, height, target, occupied = [], gap = 24, bounds = null, reach = null } = {}) {
  if (![width, height, target?.x, target?.y, gap].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  if (arguments[0]?.perfBoardScale === true || (arguments[0]?.perfBoardScale !== false && perfBoardScaleActive)) return nearestFreeCanvasSpotSpatial(arguments[0]); // EGDESK_PERF_BOARD_SCALE (default off)
  const limited = !!bounds && [bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite);
  // Whole px inside the bounds. A rect wider or taller than the bounds keeps
  // its top or left edge, where its bar is.
  const minX = limited ? Math.ceil(bounds.left) : -Infinity;
  const maxX = limited ? Math.max(minX, Math.floor(bounds.right - width)) : Infinity;
  const minY = limited ? Math.ceil(bounds.top) : -Infinity;
  const maxY = limited ? Math.max(minY, Math.floor(bounds.bottom - height)) : Infinity;
  // Each block is the open range of top-left spots its rect rules out; one
  // that rules out nothing inside the bounds is left out of the search.
  const blocks = (Array.isArray(occupied) ? occupied : []).filter(worldBox).map(rect => ({
    left: rect.x - gap - width, right: rect.x + rect.width + gap,
    top: rect.y - gap - height, bottom: rect.y + rect.height + gap,
  })).filter(block => block.left < maxX && block.right > minX && block.top < maxY && block.bottom > minY);
  const axis = (start, edges, min, max) => [...new Set([Math.min(max, Math.max(min, start)), ...(limited ? [min, max] : []), ...edges])]
    .filter(value => value >= min && value <= max);
  const xs = axis(Math.round(target.x), blocks.flatMap(block => [block.left, block.right]), minX, maxX);
  const ys = axis(Math.round(target.y), blocks.flatMap(block => [block.top, block.bottom]), minY, maxY);
  const proportional = reach?.width > 0 && reach?.height > 0;
  const reachX = proportional ? reach.width : 1;
  const reachY = proportional ? reach.height : 1;
  const candidates = [];
  for (const x of xs) for (const y of ys) candidates.push({ x, y, distance: Math.hypot((x - target.x) / reachX, (y - target.y) / reachY) });
  candidates.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x);
  const spot = candidates.find(({ x, y }) => blocks.every(block => x <= block.left || x >= block.right || y <= block.top || y >= block.bottom));
  return spot ? { x: spot.x, y: spot.y } : null;
}

// A new View or reopened Board takes the closest empty spot inside the visible
// safe area (world px), centred on `anchor` when given. Without room there it
// takes the closest empty Canvas spot with inView false, so the camera can
// follow it; closest is measured in proportions of the safe area, so Views
// opened one after another gather in the shape of the view, not in a column.
// Occupied rects never move.
export function placeCanvasView({ size, safe, occupied = [], anchor = null, gap = 24 } = {}) {
  const width = size?.width;
  const height = size?.height;
  if (!(width > 0 && height > 0) || !safe || ![safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite)) return null;
  const center = Number.isFinite(anchor?.x) && Number.isFinite(anchor?.y)
    ? anchor : { x: (safe.left + safe.right) / 2, y: (safe.top + safe.bottom) / 2 };
  const fits = width <= safe.right - safe.left && height <= safe.bottom - safe.top;
  const target = { x: Math.round(center.x - width / 2), y: Math.round(center.y - height / 2) };
  const inside = nearestFreeCanvasSpot({ width, height, target, occupied, gap, bounds: safe });
  if (inside) return { x: Math.round(inside.x), y: Math.round(inside.y), width, height, inView: fits };
  const outside = nearestFreeCanvasSpot({ width, height, target, occupied, gap, reach: { width: safe.right - safe.left, height: safe.bottom - safe.top } });
  return { x: Math.round(outside.x), y: Math.round(outside.y), width, height, inView: false };
}

// u1: a View a program asked for (the sign-in page the Claude CLI opens) opens beside the View it came from, not in "the closest empty spot of the visible area", which with a large Terminal
// is off screen. Order: right of the opener, left, below, above (aligned with its top or left edge, slid along the edge to stay inside `safe` when the room allows), the first spot that
// is free of every `occupied` rect by `gap` and fully inside `safe` (inView true). When no such spot exists (the opener fills the view) the first FREE one is returned with inView false:
// the caller then frames both. Occupied rects never move. Null for unusable input.
export function placeBesideOpener({ size, opener, safe, occupied = [], gap = 24 } = {}) {
  const width = size?.width, height = size?.height;
  if (!(width > 0 && height > 0) || !worldBox(opener) || !safe || ![safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite)) return null;
  const clamp = (value, low, high) => Math.round(high < low ? low : Math.min(high, Math.max(low, value)));
  const rects = (Array.isArray(occupied) ? occupied : []).filter(worldBox);
  const free = (x, y) => rects.every(r => x + width + gap <= r.x || x >= r.x + r.width + gap || y + height + gap <= r.y || y >= r.y + r.height + gap);
  const inside = (x, y) => x >= safe.left && y >= safe.top && x + width <= safe.right && y + height <= safe.bottom;
  const spots = [
    { x: opener.x + opener.width + gap, y: clamp(opener.y, safe.top, safe.bottom - height) },
    { x: opener.x - gap - width, y: clamp(opener.y, safe.top, safe.bottom - height) },
    { x: clamp(opener.x, safe.left, safe.right - width), y: opener.y + opener.height + gap },
    { x: clamp(opener.x, safe.left, safe.right - width), y: opener.y - gap - height },
  ].map(spot => ({ x: Math.round(spot.x), y: Math.round(spot.y) }));
  const visible = spots.find(spot => free(spot.x, spot.y) && inside(spot.x, spot.y));
  if (visible) return { ...visible, width, height, inView: true };
  const first = spots.find(spot => free(spot.x, spot.y));
  if (first) return { ...first, width, height, inView: false };
  const near = nearestFreeCanvasSpot({ width, height, target: spots[0], occupied: rects, gap, reach: { width: safe.right - safe.left, height: safe.bottom - safe.top } });
  return near ? { x: Math.round(near.x), y: Math.round(near.y), width, height, inView: false } : null;
}

// The smallest camera pan that shows a world rect inside the safe area
// (client px). On an axis where the rect is larger than the area, its top or
// left edge, where the bar is, is aligned instead.
export function revealRectPan(rect, safe, { pan, zoom } = {}) {
  if (!pan || !Number.isFinite(pan.x) || !Number.isFinite(pan.y)) return null;
  if (!worldBox(rect) || !(zoom > 0) || !safe || ![safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite)) {
    return { x: pan.x, y: pan.y };
  }
  const axis = (start, size, offset, low, high) => {
    const near = start * zoom + offset;
    const far = near + size * zoom;
    if (far - near > high - low || near < low) return offset + low - near;
    return far > high ? offset - (far - high) : offset;
  };
  return { x: axis(rect.x, rect.width, pan.x, safe.left, safe.right), y: axis(rect.y, rect.height, pan.y, safe.top, safe.bottom) };
}

// The lowest camera zoom at which every given View (world px, with its kind
// and body font) opens in semantic detail, by the floors the projection focus
// uses: a Browser 0.83 until its page font is measured, any other View 0.76
// and a 10.6px body font, and each at least the 240×180px detail box.
export function semanticDetailZoomFloor(views = []) {
  let floor = 0;
  for (const view of Array.isArray(views) ? views : []) {
    if (!(view?.width > 0 && view?.height > 0)) continue;
    const fontPx = view.fontPx > 0 ? view.fontPx : 14;
    floor = Math.max(floor, view.kind === 'browser' ? 0.83 : 0.76, 10.6 / fontPx, 241 / view.width, 181 / view.height);
  }
  return floor;
}

// A View opened from a Chat (an artifact chip) is framed with that Chat:
// the smallest pan when both fit at the current zoom, else a zoom out centred
// on both. The zoom never rises, and never drops below `minZoom` (the
// semantic detail floor) nor below a current zoom already under that floor.
// Null when they cannot share the safe area, so the new View shows alone.
export function pairedRevealCamera(rects, safe, { pan, zoom, minZoom = 0 } = {}) {
  const boxes = (Array.isArray(rects) ? rects : []).filter(worldBox);
  if (boxes.length < 2 || !(zoom > 0) || !pan || !Number.isFinite(pan.x) || !Number.isFinite(pan.y)
    || !safe || ![safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite)) return null;
  const left = Math.min(...boxes.map(rect => rect.x));
  const top = Math.min(...boxes.map(rect => rect.y));
  const union = { x: left, y: top,
    width: Math.max(...boxes.map(rect => rect.x + rect.width)) - left,
    height: Math.max(...boxes.map(rect => rect.y + rect.height)) - top };
  const area = { left: safe.left, top: safe.top, width: safe.right - safe.left, height: safe.bottom - safe.top };
  const fitZoom = Math.min(zoom, area.width / union.width, area.height / union.height);
  const floor = Math.min(zoom, Number.isFinite(minZoom) ? minZoom : 0);
  if (!(fitZoom > 0) || fitZoom < floor) return null;
  if (fitZoom >= zoom) return { zoom, pan: revealRectPan(union, safe, { pan, zoom }) };
  return fitSurfaceCamera(union, area, fitZoom);
}

// Words the Desk shows. Internal identifiers (state.agenda, data-testid,
// search result `type`) keep their names; only the visible copy is Korean,
// and product nouns (Board, Canvas, Chat, Browser) stay as the user knows them.
export function boardEntryStatusLabel(entry = {}) {
  if (entry.dirty) return '저장 안 됨';
  if (entry.closed) return '닫힘';
  if (entry.current) return '현재';
  if (entry.saved) return '저장됨';
  return '초안';
}

export function boardEntryRecencyLabel(entry = {}) {
  if (entry.closed) return '닫은 기록';
  return entry.lastOpenedAt ? '최근' : '보관됨';
}

export function boardItemCountLabel(count) {
  return `항목 ${Math.max(0, Math.round(Number(count) || 0))}개`;
}

export function boardSaveStatusTitle(dirty) {
  return dirty ? '저장하지 않은 변경이 있습니다' : '저장됨';
}

const RAIL_SEARCH_SECTIONS = Object.freeze({
  agenda: '보드', card: '캔버스', history: '방문 기록', file: CARD_KIND_LABELS.file, thread: CARD_KIND_LABELS.chat, web: '웹',
});
export function railSearchSectionLabel(type) {
  return Object.hasOwn(RAIL_SEARCH_SECTIONS, type) ? RAIL_SEARCH_SECTIONS[type] : '기타';
}

export function deskMinimapCaption(zoom, count) {
  const percent = Number.isFinite(zoom) ? Math.round(zoom * 100) : 100;
  return `${percent}% · 대상 ${Math.max(0, Number(count) || 0)}개`;
}

// Desk Minimap (UX-02). A world rect ({ left, top, width, height }) in the
// minimap's pixel frame: `bounds`, `scale` and offsets come from its model.
export function minimapBox(rect, model, minSize = 3) {
  return {
    left: Math.round(model.offsetX + (rect.left - model.bounds.left) * model.scale),
    top: Math.round(model.offsetY + (rect.top - model.bounds.top) * model.scale),
    width: Math.max(minSize, Math.round(rect.width * model.scale)),
    height: Math.max(minSize, Math.round(rect.height * model.scale)),
  };
}

// Each Board's region on the minimap. Its name is written only when the box
// is wide enough to read it; a smaller box keeps a name-less handle.
export function minimapBoardRegions({ regions = [], model, activeId = null, labelMinWidth = 48, labelMinHeight = 14 } = {}) {
  if (!model?.bounds || ![model.bounds.left, model.bounds.top, model.offsetX, model.offsetY].every(Number.isFinite)
      || !(model.scale > 0)) return [];
  return (Array.isArray(regions) ? regions : []).filter(region => region?.id != null && region.rect
    && [region.rect.left, region.rect.top, region.rect.width, region.rect.height].every(Number.isFinite)
    && region.rect.width > 0 && region.rect.height > 0).map(region => {
    const box = minimapBox(region.rect, model, 8);
    return {
      id: region.id, title: String(region.title || 'Board'), ...box,
      active: region.id === activeId, showLabel: box.width >= labelMinWidth && box.height >= labelMinHeight,
    };
  });
}

// Boards and Views whose minimap box holds a point (map px), in the given
// order. A View inside a Board it belongs to (`projectionId`) is picked through
// that Board, so pressing a Board's region goes to the Board. More than one
// left over opens the '이 위치의 N개' list.
export function minimapTargetsAt(point, targets = [], slop = 2) {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return [];
  const hits = (Array.isArray(targets) ? targets : []).filter(target => {
    const box = target?.box;
    return !!box && [box.left, box.top, box.width, box.height].every(Number.isFinite)
      && point.x >= box.left - slop && point.x <= box.left + box.width + slop
      && point.y >= box.top - slop && point.y <= box.top + box.height + slop;
  });
  const boards = new Set(hits.filter(target => target.kind === 'board').map(target => target.id));
  return hits.filter(target => target.kind === 'board' || target.projectionId == null || !boards.has(target.projectionId));
}

export function minimapStackTitle(count) {
  return `이 위치의 ${Math.max(0, Math.round(Number(count) || 0))}개`;
}

// Bridge connection, said by state. A short drop reads '다시 연결 중…' while
// the overlay retries; only after `quietAttempts` failed reconnects does it say
// the connection is lost and offer one retry. The raw transport error, the
// round-trip time and the build fields go to the folded '자세히'. A bridge that
// does not report `bridge` yet (older build) is read as matching.
export const BRIDGE_QUIET_RECONNECTS = 3;
export function bridgeConnectionNotice({
  connected = false, failures = 0, error = null, latencyMs = null, bridge = null, quietAttempts = BRIDGE_QUIET_RECONNECTS,
} = {}) {
  const build = bridge && typeof bridge === 'object' ? bridge : {};
  const details = [];
  if (typeof error === 'string' && error.trim()) details.push(`오류: ${error.trim()}`);
  if (Number.isFinite(latencyMs)) details.push(`응답 시간 ${Math.round(latencyMs)}ms`);
  if (typeof build.buildHash === 'string' && build.buildHash) details.push(`${BRIDGE_PROGRAM_NAME} 빌드 ${build.buildHash.slice(0, 12)}`);
  if (Number.isFinite(build.startedAt)) details.push(`${BRIDGE_PROGRAM_NAME} 시작 ${new Date(build.startedAt).toISOString()}`);
  if (connected && build.sourceMismatch === true) {
    return { state: 'mismatch', text: `${BRIDGE_PROGRAM_NAME} 버전이 맞지 않습니다 · 다시 시작 필요`, action: null, details };
  }
  if (connected) return { state: 'online', text: '연결됨', action: null, details };
  if ((Number(failures) || 0) < quietAttempts) return { state: 'reconnecting', text: '다시 연결 중…', action: null, details };
  return { state: 'offline', text: '연결이 끊겼습니다', action: COMMON_STATUS_COPY.retry, details };
}

// Browser card events for workflow gates (BRW-04; helper contract: POST
// /events/browser {cardId, kind:'navigated'|'oauthCompleted'|'loaded'|'popupClosed',
// url, openerCardId?, closedBy?}, and task
// SSE gates {kind:'oauth', origin, pathPrefix, cardId?, status}). Only an
// http(s) top-level location leaves the screen, and only as origin + path: the
// query, fragment and sign-in part never reach a body, state, log or data-*.
const WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const URL_CONTROL = /[\u0000-\u001f\u007f]/;
export function browserEventLocation(value) {
  if (typeof value !== 'string' || !value || value.length > 8192 || URL_CONTROL.test(value)) return null;
  let url = null;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const path = url.pathname || '/';
  return path.length > 2048 ? null : { origin: url.origin, path };
}

// A gate is open while its task has not started and the graph is not cancelled
// (helper openGates). Only exact, well-formed targets are kept.
const GATE_OPEN_TASK_STATUSES = ['queued', 'waiting-on-dependency', 'approval-required', 'ready'];
function oauthGateTarget(gate) {
  if (gate?.kind !== 'oauth' || gate.status !== 'waiting' || typeof gate.origin !== 'string') return null;
  if (browserEventLocation(gate.origin)?.origin !== gate.origin) return null;
  const prefix = gate.pathPrefix;
  if (typeof prefix !== 'string' || prefix.length < 2 || prefix.length > 512 || !prefix.startsWith('/') || /[?#\\\u0000-\u001f\u007f]/.test(prefix)) return null;
  if (gate.cardId !== undefined && !(typeof gate.cardId === 'string' && WORKFLOW_ID.test(gate.cardId))) return null;
  return { origin: gate.origin, pathPrefix: prefix, ...(gate.cardId === undefined ? {} : { cardId: gate.cardId }) };
}
export function waitingOAuthGates(graph) {
  if (!graph || typeof graph !== 'object' || graph.cancelRequested === true || !Array.isArray(graph.tasks)) return [];
  return graph.tasks.filter(task => GATE_OPEN_TASK_STATUSES.includes(task?.status) && Array.isArray(task.gates))
    .flatMap(task => task.gates.map(oauthGateTarget).filter(Boolean));
}
/** Same origin, the prefix itself or below it on a '/' boundary, and the same card when the gate names one. */
export function oauthGateMatches(gate, cardId, location) {
  if (!gate || !location || gate.origin !== location.origin) return false;
  const prefix = gate.pathPrefix;
  const within = location.path === prefix || location.path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);
  return within && (gate.cardId === undefined || gate.cardId === cardId);
}

// One report per new location of a card, sent in order. The bridge refuses more
// than 20 a second; the screen stays under it and keeps room for a sign-in report.
// A popup card names the card that opened it (openerCardId); a finished top-level
// load is 'loaded' (one per load, repeats within BROWSER_LOADED_REPEAT_MS fold);
// a popup's close is 'popupClosed' once, closedBy 'page' (window.close by the
// site) or 'user' (D-B11: the bridge decides whether a close finished a sign-in).
export const BROWSER_NAVIGATED_PER_SECOND = 8;
export const BROWSER_EVENTS_PER_SECOND = 12;
export const BROWSER_LOADED_REPEAT_MS = 1000;
export function createBrowserWorkflowReporter({ post, now = Date.now, onError = null, maxCards = 256 } = {}) {
  const gatesByGraph = new Map();
  const lastLocation = new Map();
  const lastLoaded = new Map();
  const closedPopups = new Set();
  const remember = (map, key, value) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > maxCards) map.delete(map.keys().next().value);
  };
  const openerOf = (openerCardId, cardId) => typeof openerCardId === 'string' && WORKFLOW_ID.test(openerCardId)
    && openerCardId !== cardId ? openerCardId : null;
  let budget = { start: -Infinity, navigated: 0, total: 0 };
  let tail = Promise.resolve();
  const take = kind => {
    const at = now();
    if (at - budget.start >= 1000) budget = { start: at, navigated: 0, total: 0 };
    if (budget.total >= BROWSER_EVENTS_PER_SECOND || (kind === 'navigated' && budget.navigated >= BROWSER_NAVIGATED_PER_SECOND)) return false;
    budget.total += 1;
    if (kind === 'navigated') budget.navigated += 1;
    return true;
  };
  const send = events => {
    const sent = events.filter(event => take(event.kind));
    for (const event of sent) {
      tail = tail.then(() => post(event)).catch(error => { try { onError?.(error); } catch {} });
    }
    return sent;
  };
  return {
    /** A task.graph frame: keeps that graph's open sign-in gates (none drops it). */
    graph(graph) {
      if (typeof graph?.graphId !== 'string' || !WORKFLOW_ID.test(graph.graphId)) return;
      const gates = waitingOAuthGates(graph);
      if (gates.length) gatesByGraph.set(graph.graphId, gates);
      else gatesByGraph.delete(graph.graphId);
    },
    openGateCount: () => [...gatesByGraph.values()].reduce((sum, gates) => sum + gates.length, 0),
    /** A card's arrived top-level URL; returns the bodies it sends. */
    location(cardId, url, { openerCardId = null } = {}) {
      if (typeof cardId !== 'string' || !WORKFLOW_ID.test(cardId)) return [];
      const location = browserEventLocation(url);
      if (!location) return [];
      const shown = `${location.origin}${location.path}`;
      if (lastLocation.get(cardId) === shown) return [];
      remember(lastLocation, cardId, shown);
      const opener = openerOf(openerCardId, cardId);
      const extra = opener ? { openerCardId: opener } : {};
      const events = [{ cardId, kind: 'navigated', url: shown, ...extra }];
      if ([...gatesByGraph.values()].some(gates => gates.some(gate => oauthGateMatches(gate, cardId, location)))) {
        events.push({ cardId, kind: 'oauthCompleted', url: shown, ...extra });
      }
      return send(events);
    },
    /** A card's top-level page finished loading (a reload of the same page too). */
    loaded(cardId, url, { openerCardId = null } = {}) {
      if (typeof cardId !== 'string' || !WORKFLOW_ID.test(cardId) || closedPopups.has(cardId)) return [];
      const location = browserEventLocation(url);
      if (!location) return [];
      const shown = `${location.origin}${location.path}`;
      const at = now(), last = lastLoaded.get(cardId);
      if (last && last.shown === shown && at - last.at >= 0 && at - last.at < BROWSER_LOADED_REPEAT_MS) return [];
      const opener = openerOf(openerCardId, cardId);
      const sent = send([{ cardId, kind: 'loaded', url: shown, ...(opener ? { openerCardId: opener } : {}) }]);
      if (sent.length) remember(lastLoaded, cardId, { shown, at });
      return sent;
    },
    /** A popup card closed: once per card, only with its opener and a public last location. */
    popupClosed(cardId, url, { openerCardId = null, closedBy = 'user' } = {}) {
      if (typeof cardId !== 'string' || !WORKFLOW_ID.test(cardId) || closedPopups.has(cardId)) return [];
      const opener = openerOf(openerCardId, cardId);
      // The last reported location stands in when the closing page is no longer readable.
      const location = browserEventLocation(url) || browserEventLocation(lastLocation.get(cardId));
      if (!opener || !location || (closedBy !== 'page' && closedBy !== 'user')) return [];
      closedPopups.add(cardId);
      if (closedPopups.size > maxCards) closedPopups.delete(closedPopups.values().next().value);
      return send([{ cardId, kind: 'popupClosed', url: `${location.origin}${location.path}`, openerCardId: opener, closedBy }]);
    },
    forget(cardId) { lastLocation.delete(cardId); lastLoaded.delete(cardId); },
    settled: () => tail,
  };
}

// Camera moves settle at once when the system asks for reduced motion, unless
// the caller chose explicitly.
export function cameraMoveImmediate(options = {}, reducedMotion = false) {
  return typeof options?.immediate === 'boolean' ? options.immediate : reducedMotion === true;
}

// BRW-13: what an Agent did on a Browser Card, in 대표님's words. These are
// display projections only: none reads or grants authority, and a row never
// carries typed text (only its length), a field value, or a URL beyond its host.
export const BROWSER_AGENT_TIMELINE_LIMIT = 30;
export const BROWSER_AGENT_RECENT_MS = 60000;
export const BROWSER_AGENT_POLL_MS = 1000;
const AGENT_ACTION_WORDS = Object.freeze({ observe: '보기', snapshot: '보기', click: '클릭', fill: '입력', type: '입력',
  scroll: '스크롤', press: '키', navigate: '이동', wait: '대기' });
const AGENT_OUTCOME_WORDS = Object.freeze({ confirmed: '성공', unknown: '확인 필요', refused: '거부됨' });
const AGENT_ROLE_WORDS = Object.freeze({ button: '버튼', link: '링크', textbox: '입력란', searchbox: '검색란',
  combobox: '선택 상자', checkbox: '체크박스', radio: '선택 버튼', tab: '탭', menuitem: '메뉴', option: '항목',
  switch: '스위치', slider: '슬라이더' });
const AGENT_TAG_ROLES = Object.freeze({ a: 'link', button: 'button', input: 'textbox', textarea: 'textbox', select: 'combobox' });
const AGENT_KEY_WORDS = Object.freeze({ Enter: 'Enter', Escape: 'Esc', Tab: 'Tab', Space: 'Space', Backspace: 'Backspace',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' });
const AGENT_SCROLL_WORDS = Object.freeze({ down: '아래로', up: '위로', bottom: '맨 아래로', top: '맨 위로' });
const AGENT_WAIT_WORDS = Object.freeze({ load: '페이지 로드', idle: '화면 안정' });

/** The Card's Agent badge: 대표님's hold, then a live lease the Agent is using,
 * then a count that fades. `recheckMs` says when to look again (0: on events). */
export function browserAgentBadge({ hold = false, taskWorking = false, permission = null, inFlight = 0, count = 0, lastActiveAt = 0,
  now = Date.now(), recentMs = BROWSER_AGENT_RECENT_MS } = {}) {
  if (hold) return { mode: 'user', label: '대표님이 직접 조작 중', control: 'handback', recheckMs: 0 };
  if (taskWorking) return { mode: 'operating', label: 'Agent 작업 중', control: 'pause', recheckMs: 0 };
  const live = permission === 'interact' || permission === 'observe';
  if (inFlight > 0 || (live && count > 0)) {
    return { mode: 'operating', label: permission === 'observe' ? 'Agent 읽는 중' : 'Agent 조작 중',
      control: 'pause', recheckMs: BROWSER_AGENT_POLL_MS };
  }
  const left = lastActiveAt + recentMs - now;
  if (count > 0 && left > 0) return { mode: 'recent', label: `최근 Agent 활동 ${count}건`, control: null, recheckMs: left };
  return { mode: 'hidden', label: '', control: null, recheckMs: 0 };
}

function agentConditionSeen(condition, snapshot, ref) {
  if (!condition || !snapshot || typeof condition.value !== 'string') return false;
  if (condition.kind === 'url') {
    try { return new URL(snapshot.url).href === new URL(condition.value).href; } catch { return false; }
  }
  if (condition.kind === 'visible-text') {
    return !!condition.value && Array.isArray(snapshot.text) && snapshot.text.some(text => String(text).includes(condition.value));
  }
  if (condition.kind === 'target-value') {
    return Array.isArray(snapshot.interactiveElements) &&
      snapshot.interactiveElements.some(item => item?.ref === ref && item.value === condition.value);
  }
  return false;
}

/** The last reading a Card returned, kept only to tell whether an action's
 * stated result was already true before it. Memory only; never shown. */
export function browserAgentPriorReading(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  return {
    documentId: snapshot.documentId ?? null, revision: snapshot.revision ?? null,
    url: typeof snapshot.url === 'string' ? snapshot.url : '',
    text: Array.isArray(snapshot.text) ? snapshot.text.slice(0, 200).map(String) : [],
    interactiveElements: Array.isArray(snapshot.interactiveElements)
      ? snapshot.interactiveElements.slice(0, 200).map(item => ({ ref: item?.ref, value: item?.value })) : [],
  };
}

/** One Agent request as the Card saw it (REA EG-01/03). '성공' is a returned
 * reading, a met wait, or an action whose target received it and whose stated
 * result newly appeared in the same document. A dispatched action without that
 * readback is '확인 필요'; a request stopped before any input is '거부됨'. */
export function browserAgentActivityOutcome({ request, response, inputAuthorized = false, prior = null } = {}) {
  const status = response?.status;
  if (status === 'rejected') return inputAuthorized === true ? 'unknown' : 'refused';
  if (request?.kind === 'observe') {
    const snapshot = response?.snapshot;
    if (status !== 'observed' || !snapshot || typeof snapshot !== 'object') return 'unknown';
    const wait = request.options?.wait;
    if (!wait) return 'confirmed';
    const met = snapshot.wait?.outcome === 'met' &&
      (wait.for === 'selector-visible' || snapshot.readyState === 'complete') &&
      (!wait.notDocumentId || snapshot.documentId !== wait.notDocumentId) &&
      (!wait.documentId || snapshot.documentId === wait.documentId);
    return met ? 'confirmed' : 'unknown';
  }
  if (request?.kind !== 'act' || status !== 'acted') return 'unknown';
  const action = request.action || {};
  const receipt = response.receipt || {};
  const dispatch = receipt.dispatchReceipt || {};
  const after = receipt.after;
  if (dispatch.eventDispatched !== true || dispatch.documentStillCurrent !== true || !after || typeof after !== 'object') return 'unknown';
  // A dispatched navigation does not prove the load (helper: pageLoadVerified false).
  if (action.type === 'navigate' || after.documentId !== request.guard?.documentId) return 'unknown';
  if (action.type === 'scroll') {
    if (dispatch.inputRoute !== 'dom-scroll-api') return 'unknown';
    if (dispatch.scrollMode === 'into-view') return dispatch.targetInView === true ? 'confirmed' : 'unknown';
    const before = request.guard?.scroll?.y, now = after.scroll?.y;
    if (![before, now].every(Number.isFinite)) return 'unknown';
    const down = ['down', 'bottom'].includes(action.direction), up = ['up', 'top'].includes(action.direction);
    return (down && now > before) || (up && now < before) ? 'confirmed' : 'unknown';
  }
  const received = action.type === 'click'
    ? dispatch.clickInputRoute === 'dom-click-no-pointerdown' && dispatch.targetClickObserved === true
    : action.type === 'fill' ? dispatch.egdeskWroteContent === true && dispatch.readbackMatches === true
      : action.type === 'press' ? dispatch.inputRoute === 'dom-keyboard-event' && dispatch.targetKeyObserved === true
        : false;
  const condition = request.postcondition;
  if (!received || !condition || !agentConditionSeen(condition, after, action.ref)) return 'unknown';
  // A result that was already true before the action proves nothing about it.
  const samePrior = prior && prior.documentId === request.guard?.documentId && prior.revision === request.guard?.revision;
  return samePrior && !agentConditionSeen(condition, prior, action.ref) ? 'confirmed' : 'unknown';
}

function agentShortText(value, max) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}
function agentHost(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url.hostname.replace(/^www\./, '') : '';
  } catch { return ''; }
}

/** The history record of one Agent request: its kind, the target's role and
 * short name, and typed-text length — never the text, a value or a URL path. */
export function browserAgentActivityRecord(request) {
  const raw = request?.action || {};
  const type = request?.kind === 'observe' ? (request.options?.wait ? 'wait' : 'observe') : String(raw.type || '');
  const action = { type };
  if (typeof raw.ref === 'string' && raw.ref.length <= 160) action.ref = raw.ref;
  if (type === 'fill' || type === 'type') action.textLength = [...String(raw.text ?? raw.value ?? '')].length;
  if (type === 'press' && Object.hasOwn(AGENT_KEY_WORDS, raw.key)) action.key = raw.key;
  if (type === 'scroll') {
    if (Object.hasOwn(AGENT_SCROLL_WORDS, raw.direction)) action.direction = raw.direction;
    if (raw.amount === 'half' || raw.amount === 'page') action.amount = raw.amount;
  }
  if (type === 'navigate') action.host = agentHost(raw.url);
  const waitFor = request?.options?.wait?.for;
  if (type === 'wait' && ['load', 'idle', 'selector-visible'].includes(waitFor)) action.waitFor = waitFor;
  const guardTarget = request?.guard?.target;
  const target = guardTarget && typeof guardTarget === 'object' ? {
    role: typeof guardTarget.role === 'string' ? guardTarget.role.slice(0, 40) : '',
    tag: typeof guardTarget.tag === 'string' ? guardTarget.tag.slice(0, 20) : '',
    label: agentShortText(guardTarget.label, 80),
  } : null;
  return { action, target };
}

function agentClock(ms) {
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
}
function agentTargetName(entry) {
  const ref = entry?.action?.ref;
  const target = entry?.target || (Array.isArray(entry?.before?.interactiveElements)
    ? entry.before.interactiveElements.find(item => item?.ref === ref) : null);
  if (!target) return '';
  const role = AGENT_ROLE_WORDS[target.role] || AGENT_ROLE_WORDS[AGENT_TAG_ROLES[String(target.tag || '').toLowerCase()]] || '요소';
  let label = agentShortText(target.label, 24);
  // An older record may still hold what was typed; a name that repeats it is dropped.
  const typed = String(entry?.action?.text ?? entry?.action?.value ?? '');
  if (label && typed && (label.includes(typed) || typed.includes(label))) label = '';
  return label ? `"${label}" ${role}` : role;
}

/** Newest first, at most `limit` rows: time, action, a short target summary and
 * the result in 대표님's words. Older developer records read the same way. */
export function browserAgentTimelineRows(entries = [], { limit = BROWSER_AGENT_TIMELINE_LIMIT, formatTime = agentClock } = {}) {
  if (!Array.isArray(entries) || limit <= 0) return [];
  return entries.slice(-limit).reverse().map((entry, index) => {
    const action = entry?.action || {};
    const type = String(action.type || action.action || 'snapshot');
    const outcome = Object.hasOwn(AGENT_OUTCOME_WORDS, entry?.outcome) ? entry.outcome
      : type === 'snapshot' && entry?.ok === true ? 'confirmed' : 'unknown';
    const startedMs = Date.parse(entry?.startedAt);
    const name = agentTargetName(entry);
    let target = '';
    if (type === 'observe' || type === 'snapshot') target = agentHost(entry?.url) || '이 페이지';
    else if (type === 'click') target = name;
    else if (type === 'fill' || type === 'type') {
      const length = Number.isSafeInteger(action.textLength) ? action.textLength : [...String(action.text ?? action.value ?? '')].length;
      target = [name, `${length}자`].filter(Boolean).join(' · ');
    } else if (type === 'press') target = [name, AGENT_KEY_WORDS[action.key] || ''].filter(Boolean).join(' · ');
    else if (type === 'scroll') {
      target = action.ref && name ? `${name}까지`
        : `${AGENT_SCROLL_WORDS[action.direction] || ''}${action.amount === 'half' ? ' 반 화면' : ''}`.trim();
    } else if (type === 'navigate') target = action.host || agentHost(action.url);
    else if (type === 'wait') target = action.waitFor === 'selector-visible' ? [name, '표시'].filter(Boolean).join(' ') : AGENT_WAIT_WORDS[action.waitFor] || '';
    return {
      id: typeof entry?.id === 'string' ? entry.id : `agent-activity-${index}`,
      iso: Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : '',
      time: formatTime(startedMs),
      action: AGENT_ACTION_WORDS[type] || '기타',
      target,
      outcome,
      outcomeLabel: AGENT_OUTCOME_WORDS[outcome],
    };
  });
}

const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
export function ownedProjectionMembers(projection, ownership) {
  return projection.members.map(member => member.viewId).filter(id => ownership[id] === projection.id);
}
export function missingProjectionMembers(projection, existingIds) {
  const present = new Set(existingIds);
  return projection.members.filter(member => !present.has(member.viewId));
}
// These are view-reference fields in Board payloads. Resource identity,
// labels, URLs and arbitrary object keys are opaque, even when they equal a view ID.
const VIEW_FIELDS = new Set(['cardId', 'sourceCardId', 'targetCardId', 'viewId', 'sourceViewId', 'targetViewId', 'entityId', 'cardIds', 'viewIds', 'memberCardIds']);
export function remapMemberReferences(value, ids, field = '') {
  if (typeof value === 'string') return VIEW_FIELDS.has(field) && Object.hasOwn(ids, value) ? ids[value] : value;
  if (Array.isArray(value)) return value.map(item => remapMemberReferences(item, ids, field));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapMemberReferences(item, ids, key)]));
}

export function recoverDeskSnapshot(snapshot, restore) {
  if (snapshot == null) return { restored: false, protected: false, reason: null };
  const validRecord = record => record && typeof record.id === 'string' && typeof record.type === 'string';
  if (snapshot.unreadable || !snapshot.agenda?.id || !Array.isArray(snapshot.cards) || !Array.isArray(snapshot.shapes)
      || !snapshot.cards.every(validRecord) || !snapshot.shapes.every(validRecord)) {
    return { restored: false, protected: true, reason: '책상 기록을 읽을 수 없습니다.' };
  }
  const projections = snapshot.boardProjections?.projections;
  if (snapshot.boardProjections && (!projections || typeof projections !== 'object' || Array.isArray(projections)
      || Object.values(projections).some(projection => !projection?.id || !projection.boardId || !projection.source?.agenda?.id
        || !projection.idMap || !Array.isArray(projection.members)
        || projection.members.some(member => !member?.viewId || !member.sourceId || !member.record)))) {
    return { restored: false, protected: true, reason: '책상의 보드 구성 기록을 읽을 수 없습니다.' };
  }
  if (snapshot.chat && (!Array.isArray(snapshot.chat.threads)
      || snapshot.chat.threads.some(thread => !thread?.id || !Array.isArray(thread.messages)))) {
    return { restored: false, protected: true, reason: '책상의 대화 기록을 읽을 수 없습니다.' };
  }
  try {
    const restored = restore(snapshot) === true;
    return { restored, protected: !restored, reason: restored ? null : '책상 기록을 모두 복원하지 못했습니다.' };
  } catch (error) {
    return { restored: false, protected: true, reason: error.message || '책상 복원 중 오류가 발생했습니다.' };
  }
}

export function canPersistDeskSession(surface) {
  return !surface.restoring && !surface.recoveryProtected;
}

// CODE-02 (D-X3): a saved Board remembers its project folder by identifier and
// display title only. The folder, its path and its dev/ino live in the bridge's
// project store; this reference never grants a root or supplies a cwd.
export function boardProjectReference(project) {
  if (!project || typeof project !== 'object' || typeof project.projectId !== 'string' || !project.projectId) return null;
  return { projectId: project.projectId, title: typeof project.title === 'string' && project.title ? project.title.slice(0, 120) : '프로젝트' };
}

export function planBoardProjection(snapshot, projectionId) {
  if (!snapshot?.agenda?.id || !projectionId) throw new Error('Board and projection IDs are required');
  const cards = snapshot.cards || [];
  const shapes = snapshot.shapes || [];
  const ids = [...new Set([...(snapshot.agenda.memberCardIds || []), ...cards.map(x => x.id), ...shapes.map(x => x.id)].filter(Boolean))];
  const idMap = Object.fromEntries(ids.map((id, index) => [id, `${projectionId}-member-${index}`]));
  // An anchor outside the saved membership stays missing in this opening,
  // even if another Board has a live card with that old ID. Keep its inverse
  // mapping for the next save, but never invent a target member to mount.
  const absentAnchors = [...new Set(cards.filter(card => card.type === 'memo' && card.runtimeState?.anchor?.kind === 'card')
    .map(card => card.runtimeState.anchor.cardId).filter(id => typeof id === 'string' && id && !Object.hasOwn(idMap, id)))];
  for (const [index, id] of absentAnchors.entries()) idMap[id] = `${projectionId}-missing-anchor-${index}`;
  const project = boardProjectReference(snapshot.agenda.project);
  return {
    id: projectionId, boardId: snapshot.agenda.id, title: snapshot.agenda.title || '보드',
    ...(project ? { project } : {}),
    source: copy(snapshot), idMap,
    bindings: remapMemberReferences(copy(snapshot.agenda.contextBindings || []), idMap),
    members: ids.map(id => {
      const card = cards.find(x => x.id === id);
      const shape = shapes.find(x => x.id === id);
      return { sourceId: id, viewId: idMap[id], kind: shape ? 'shape' : 'card', record: copy(card || shape || { id, type: 'missing' }) };
    }),
  };
}

// Only explicitly owned members are considered. Unrelated Canvas records cannot leak in.
export function snapshotBoardProjection(projection, records, now = Date.now()) {
  const snapshot = copy(projection.source);
  const inverse = Object.fromEntries(Object.entries(projection.idMap).map(([source, view]) => [view, source]));
  snapshot.savedAt = now;
  snapshot.cards = [];
  snapshot.shapes = [];
  for (const member of projection.members) {
    const live = records[member.viewId];
    const record = copy(live || member.record);
    // Fallback records already use saved source IDs; only live memo records
    // need the inverse translation. Text, reply IDs and source refs are opaque.
    if (live && record.type === 'memo') record.runtimeState = remapMemberReferences(record.runtimeState, inverse);
    record.id = member.sourceId;
    (member.kind === 'shape' ? snapshot.shapes : snapshot.cards).push(record);
  }
  snapshot.agenda = {
    ...snapshot.agenda, title: projection.title,
    memberCardIds: projection.members.filter(x => x.kind !== 'shape').map(x => x.sourceId),
    contextBindings: remapMemberReferences(copy(projection.bindings), inverse),
  };
  const project = boardProjectReference(projection.project);
  if (project) snapshot.agenda.project = project; else delete snapshot.agenda.project;
  return snapshot;
}

// ---- c36: stale sign-in cards (flag EGDESK_TERMINAL_OPEN_URL; capability 'terminal-open-url') ----
// A Browser Card left over from an earlier CLI login can finish the sign-in after its CLI is gone: the provider redirects to the CLI's loopback listener (http://localhost:<port>/callback?code=...),
// Firefox shows "can't connect" and the AUTHORIZATION CODE sits in the address bar, the history and the saved session. None of that may be kept.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const CREDENTIAL_PARAMS = ['code', 'state', 'access_token', 'id_token', 'token', 'refresh_token'];
// the AI providers' sign-in domains (the same list as helper/egdesk-auth-opaque.mjs AUTH_OPAQUE_HOSTS; a test keeps them equal)
export const SIGNIN_HOSTS = Object.freeze(['claude.ai', 'claude.com', 'anthropic.com', 'auth.openai.com', 'auth0.openai.com', 'platform.openai.com', 'chatgpt.com']);

/** true for a loopback http(s) address whose query or fragment carries an authorization code, state or token. */
export function loopbackCredentialUrl(value) {
  try {
    const url = new URL(String(value));
    if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return false;
    const names = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.replace(/^#/, '')).keys()].map(name => name.toLowerCase());
    return CREDENTIAL_PARAMS.some(name => names.includes(name));
  } catch { return false; }
}
/** Firefox's error page for a failed load keeps the original address in its u= parameter (about:neterror?e=connectionFailure&u=http%3A//localhost...): that address, or null. */
export function errorPageOriginalUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'about:' || !/^(neterror|certerror|blocked)$/.test(url.pathname)) return null;
    return url.searchParams.get('u');
  } catch { return null; }
}
/** the address, or the address an error page stands for, carries a credential to a loopback callback */
export const credentialBearingUrl = value => loopbackCredentialUrl(value) || loopbackCredentialUrl(errorPageOriginalUrl(value));
/** an AI provider's sign-in or authorization page (host and subdomains, an /oauth/ path) */
export function signinPageUrl(value) {
  try {
    const url = new URL(String(value));
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return SIGNIN_HOSTS.some(h => host === h || host.endsWith(`.${h}`)) && /\/(oauth|login|log-in|signin|sign-in|authorize)\b/i.test(url.pathname);
  } catch { return false; }
}
/** u1: the sign-in page of Claude (not OpenAI's): the login card whose success is read from the Claude engine's state. */
export function claudeSigninPageUrl(value) {
  try {
    if (!signinPageUrl(value)) return false;
    const host = new URL(String(value)).hostname.toLowerCase().replace(/\.$/, '');
    return ['claude.ai', 'claude.com', 'anthropic.com'].some(h => host === h || host.endsWith(`.${h}`));
  } catch { return false; }
}
/** What a restored Browser Card may load: never a sign-in page left from an earlier login (guard on) and never an address carrying a loopback credential: those restore blank. */
export function restorableBrowserUri(uri, { guard = false } = {}) {
  if (credentialBearingUrl(uri)) return 'about:blank';
  if (guard && signinPageUrl(uri)) return 'about:blank';
  return uri;
}
/** A saved Browser Card record without such an address (blank instead), the same record object when nothing needed changing. */
export function scrubBrowserRecord(record, { guard = false } = {}) {
  if (!record || record.type !== 'browser') return record;
  const bad = value => typeof value === 'string' && restorableBrowserUri(value, { guard }) !== value;
  const runtime = record.runtimeState, source = record.sourceRef;
  const urlFields = [runtime?.uri, runtime?.homeUrl, source?.uri, ...(Array.isArray(runtime?.history) ? runtime.history : [])];
  if (!urlFields.some(bad)) return record;
  const clean = value => (bad(value) ? 'about:blank' : value);
  return { ...record,
    ...(runtime ? { runtimeState: { ...runtime, ...(runtime.uri !== undefined ? { uri: clean(runtime.uri) } : {}), ...(runtime.homeUrl !== undefined ? { homeUrl: clean(runtime.homeUrl) } : {}),
      ...(Array.isArray(runtime.history) ? { history: runtime.history.map(clean) } : {}), ...(runtime.title !== undefined && urlFields.some(bad) ? { title: '' } : {}) } } : {}),
    ...(source ? { sourceRef: { ...source, ...(source.uri !== undefined ? { uri: clean(source.uri) } : {}) } } : {}) };
}

// EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN (W6, default off): visual landmark LOD
// transition buffering and pure card content outline view-models.
export const ZOOM_LANDMARK_ROOT_CLASS = 'egd-zoom-content-landmarks';
export const ZOOM_LANDMARK_ACCENT_SLOTS = 6;
export const ZOOM_LANDMARK_TEXT = Object.freeze({
  kindBrowser: CARD_KIND_LABELS.browser,
  kindChat: CARD_KIND_LABELS.chat,
  kindMemo: CARD_KIND_LABELS.memo,
  kindTerminal: CARD_KIND_LABELS.terminal,
  kindFile: CARD_KIND_LABELS.file,
  kindOntology: CARD_KIND_LABELS.ontology,
  kindResult: CARD_KIND_LABELS.result,
  kindEvidence: CARD_KIND_LABELS['input-evidence'],
  kindSettings: CARD_KIND_LABELS.settings,
  kindRestore: '복원 대기',
  kindView: CARD_KIND_LABELS.card,
  sensitiveProtected: '보호된 페이지',
  emptyChat: '대화 시작 전',
  emptyMemo: '빈 메모',
  emptyTerminal: '대기 중',
  restorePending: '다시 연결 필요',
  terminalEndedPrefix: '이전 터미널 연결은 이어지지',
});

const LANDMARK_KIND_KEYS = Object.freeze({
  browser: 'kindBrowser',
  chat: 'kindChat',
  memo: 'kindMemo',
  terminal: 'kindTerminal',
  file: 'kindFile',
  ontology: 'kindOntology',
  result: 'kindResult',
  'input-evidence': 'kindEvidence',
  settings: 'kindSettings',
  restore: 'kindRestore',
});

export function zoomContentLandmarksEnabled(bridgeState) {
  return bridgeState?.capabilities?.zoomContentLandmarks === true;
}

export function normalizeLandmarkKind(kind, { isRestore = false } = {}) {
  if (isRestore === true || kind === 'restore') return 'restore';
  return typeof kind === 'string' && Object.hasOwn(LANDMARK_KIND_KEYS, kind) ? kind : 'view';
}

export function landmarkKindLabel(kind) {
  const normalized = normalizeLandmarkKind(kind);
  return ZOOM_LANDMARK_TEXT[LANDMARK_KIND_KEYS[normalized] || 'kindView'];
}

export function landmarkAccentSlot(key, slots = ZOOM_LANDMARK_ACCENT_SLOTS) {
  const count = Number.isInteger(slots) && slots > 0 ? slots : ZOOM_LANDMARK_ACCENT_SLOTS;
  const text = typeof key === 'string' ? key.trim().toLowerCase() : '';
  if (!text) return 0;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % count;
}

// Buffered semantic LOD level for W6:
// - Keeps restore cards (.egd-board-missing) in lockstep with browser/chat/memo
//   cards by normalizing their nominal font scale (11px * zoom), so restore cards
//   never linger in detail with a tiny action button while neighbours are tiled.
// - Widens stay hysteresis slightly (0.84 vs 0.88) to prevent flicker when zooming
//   across the detail <-> outline <-> marker boundaries.
export function semanticLandmarkLevel({
  width, height, fontPx, previous = null, kind = 'view', zoom = null,
  detailWidth = 240, detailHeight = 180,
  outlineWidth = 88, outlineHeight = 52,
} = {}) {
  if (![width, height, fontPx].every(value => Number.isFinite(value) && value > 0)) return 'marker';
  const normalizedKind = normalizeLandmarkKind(kind);
  const effectiveFont = normalizedKind === 'restore' && Number.isFinite(zoom) && zoom > 0
    ? Math.min(fontPx, zoom * 11)
    : fontPx;
  const detailEnterWidth = detailWidth * 0.42;
  const detailEnterHeight = detailHeight * 0.42;
  const detailEnter = effectiveFont >= 3.3 && width >= detailEnterWidth && height >= detailEnterHeight;
  const detailStay = previous === 'detail' && effectiveFont >= 2.75
    && width >= detailEnterWidth * 0.84 && height >= detailEnterHeight * 0.84;
  if (detailEnter || detailStay) return 'detail';
  const outlineEnter = width >= outlineWidth && height >= outlineHeight;
  const outlineStay = previous === 'outline' && width >= outlineWidth * 0.84
    && height >= outlineHeight * 0.84;
  return outlineEnter || outlineStay ? 'outline' : 'marker';
}

export function semanticLandmarkLayoutMode({ width, height, level } = {}) {
  if (level === 'marker') return 'marker';
  if (!Number.isFinite(width) || !Number.isFinite(height)) return 'compact';
  if (height < 56 || width < 96) return 'compact';
  if (height < 96 || width < 136) return 'summary';
  return 'rich';
}

function landmarkTrimLine(value, maxChars = 90) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('').trimEnd()}\u2026` : clean;
}

const LANDMARK_FAVICON_BLOCKED_HOSTS = Object.freeze([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'accounts.google.com',
  'myaccount.google.com',
  'pay.google.com',
  'payments.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'account.microsoft.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'nid.naver.com',
  'naverpay.com',
  'accounts.kakao.com',
  'kakaopay.com',
  'kakaobank.com',
  'toss.im',
  'tossbank.com',
  'kbanknow.com',
  'kbstar.com',
  'shinhan.com',
  'wooribank.com',
  'hanabank.com',
  'ibk.co.kr',
  'nhbank.com',
  'nonghyup.com',
  'sc.co.kr',
  'citibank.co.kr',
  'citibank.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'capitalone.com',
  'americanexpress.com',
  'hsbc.com',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
  'paypal.com',
  'stripe.com',
  'coinbase.com',
  'binance.com',
  'upbit.com',
  'bithumb.com',
  '1password.com',
  'bitwarden.com',
  'lastpass.com',
  'okta.com',
  'auth0.com',
  'duosecurity.com',
  'auth.openai.com',
  'auth0.openai.com',
  'platform.openai.com',
  'chatgpt.com',
  'claude.ai',
  'claude.com',
  'anthropic.com',
  'console.anthropic.com',
  'signin.aws.amazon.com',
]);
const LANDMARK_FAVICON_BLOCKED_SUFFIXES = Object.freeze(['.localhost', '.local', '.internal', '.home.arpa', '.localdomain', '.lan', '.corp', '.intranet', '.private']);
const LANDMARK_FAVICON_SENSITIVE_HOST_LABEL_RE = /(?:^|[.-])(?:bank|banking|ibanking|ebank|mybank|creditcard|cardpay|pay|payment|payments|billing|checkout|wallet|vault|auth|oauth|oauth2|sso|signin|sign-in|login|log-in|account|accounts|identity|passkey|2fa|mfa|security|brokerage|securities|crypto)(?:$|[.-])/i;
const LANDMARK_FAVICON_SENSITIVE_PATH_RE = /\/(?:login|log-in|signin|sign-in|sign_in|signup|sign-up|auth|oauth|oauth2|oauth2?[-_]?callback|auth[-_]?callback|sso[-_]?callback|saml[-_]?callback|oidc[-_]?callback|authorize|sso|saml|oidc|session|password|passwd|reset-password|forgot-password|account|accounts|billing|payment|payments|checkout|wallet|transfer|wire|bank|banking|statement|tax|verify|verification|2fa|mfa|otp|totp|security|tokens|settings\/tokens|api-keys|credentials)(?:\/|$|\.[a-z0-9]{1,8}(?:\/|$))/i;
const LANDMARK_FAVICON_SENSITIVE_PARAM_NAMES = new Set([
  'code', 'token', 'access_token', 'id_token', 'refresh_token', 'auth',
  'session', 'session_id', 'sid', 'jwt', 'client_secret', 'state', 'otp', 'totp',
  'password', 'passwd', 'secret', 'apikey', 'api_key', 'key', 'card', 'cvv', 'cvc',
]);

const LANDMARK_FAVICON_SVG_PATH_RE = /\.svgz?(?:$|[/?#;\s\u0000-\u001f\u007f])/i;

function landmarkSafeDecode(raw) {
  let current = typeof raw === 'string' ? raw : '';
  for (let pass = 0; pass < 4; pass++) {
    let next;
    try {
      next = decodeURIComponent(current);
    } catch {
      next = current.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

function landmarkHasSensitiveQuery(rawQuery) {
  if (!rawQuery) return false;
  try {
    const params = new URLSearchParams(rawQuery);
    for (const key of params.keys()) {
      const normalized = landmarkSafeDecode(key).trim().toLowerCase();
      if (LANDMARK_FAVICON_SENSITIVE_PARAM_NAMES.has(normalized)) return true;
    }
  } catch {}
  return false;
}

function landmarkHasSensitiveHash(rawHash) {
  const candidates = [rawHash];
  const decodedHash = landmarkSafeDecode(rawHash);
  if (decodedHash !== rawHash) candidates.push(decodedHash);
  for (const candidate of candidates) {
    const qIdx = candidate.indexOf('?');
    const hashRoute = (qIdx >= 0 ? candidate.slice(0, qIdx) : candidate).replace(/^!+/, '');
    if (hashRoute) {
      const normalizedRoute = hashRoute.startsWith('/') ? hashRoute : `/${hashRoute}`;
      if (LANDMARK_FAVICON_SENSITIVE_PATH_RE.test(normalizedRoute)
          || LANDMARK_FAVICON_SENSITIVE_PATH_RE.test(landmarkSafeDecode(normalizedRoute))) {
        return true;
      }
    }
    const hashQuery = qIdx >= 0 ? candidate.slice(qIdx + 1) : candidate;
    if (landmarkHasSensitiveQuery(hashQuery)
        || landmarkHasSensitiveQuery(landmarkSafeDecode(hashQuery))) {
      return true;
    }
  }
  return false;
}

function landmarkFaviconHostBlocked(hostname) {
  const rawHost = String(hostname || '').trim().toLowerCase();
  if (!rawHost || rawHost.includes('..')) return true;
  const host = rawHost.replace(/\.+$/, '');
  if (!host || !host.includes('.') || host.startsWith('.') || host.includes('..')) return true;
  if (host.startsWith('[') || host.includes(':')) return true;
  if (/^\d+(?:\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  if (LANDMARK_FAVICON_BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) return true;
  if (LANDMARK_FAVICON_BLOCKED_HOSTS.some(blocked => host === blocked || host.endsWith(`.${blocked}`))) return true;
  if (LANDMARK_FAVICON_SENSITIVE_HOST_LABEL_RE.test(host)) return true;
  return false;
}

function landmarkSafeFavicon(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096 || /[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  if (/^data:image\/(?:png|jpeg|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+=*$/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '443') return '';
    if (landmarkFaviconHostBlocked(parsed.hostname)) return '';
    const rawPath = parsed.pathname || '/';
    const decodedPath = landmarkSafeDecode(rawPath);
    if (LANDMARK_FAVICON_SVG_PATH_RE.test(rawPath)
        || LANDMARK_FAVICON_SVG_PATH_RE.test(decodedPath)) {
      return '';
    }
    if (LANDMARK_FAVICON_SENSITIVE_PATH_RE.test(rawPath)
        || LANDMARK_FAVICON_SENSITIVE_PATH_RE.test(decodedPath)) {
      return '';
    }
    const decodedPathQueryIdx = decodedPath.indexOf('?');
    if (decodedPathQueryIdx >= 0 && landmarkHasSensitiveQuery(decodedPath.slice(decodedPathQueryIdx + 1))) {
      return '';
    }
    for (const key of parsed.searchParams.keys()) {
      const normalized = landmarkSafeDecode(key).trim().toLowerCase();
      if (LANDMARK_FAVICON_SENSITIVE_PARAM_NAMES.has(normalized)) return '';
    }
    if (parsed.search && parsed.search.length > 1) {
      const decodedSearch = landmarkSafeDecode(parsed.search.slice(1));
      if (landmarkHasSensitiveQuery(decodedSearch)) return '';
    }
    if (parsed.hash && parsed.hash.length > 1) {
      if (landmarkHasSensitiveHash(parsed.hash.slice(1))) return '';
    }
    parsed.hash = '';
    return parsed.href;
  } catch {}
  return '';
}

function landmarkWidthBand(text) {
  const len = Array.from(String(text || '').trim()).length;
  if (len <= 18) return 'short';
  if (len <= 48) return 'mid';
  return 'long';
}

export function extractChatLandmark(messages = []) {
  const list = (Array.isArray(messages) ? messages : [])
    .map(item => ({
      role: item?.role === 'user' ? 'user' : 'assistant',
      text: landmarkTrimLine(item?.text ?? item?.content ?? '', 96),
    }))
    .filter(item => item.text.length > 0);
  if (!list.length) {
    return {
      empty: true,
      bubbles: [
        { role: 'user', widthBand: 'short' },
        { role: 'assistant', widthBand: 'mid' },
      ],
      conclusion: ZOOM_LANDMARK_TEXT.emptyChat,
    };
  }
  const recent = list.slice(-4);
  const lastAssistant = [...list].reverse().find(item => item.role === 'assistant');
  const conclusion = (lastAssistant || list[list.length - 1]).text;
  return {
    empty: false,
    bubbles: recent.map(item => ({ role: item.role, widthBand: landmarkWidthBand(item.text) })),
    conclusion,
  };
}

export function extractMemoLandmark(text = '') {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = raw
    .split('\n')
    .map(line => landmarkTrimLine(line, 76))
    .filter(Boolean);
  if (!lines.length) {
    return { empty: true, lines: [ZOOM_LANDMARK_TEXT.emptyMemo] };
  }
  if (lines.length === 1) {
    const sentences = lines[0].split(/(?<=[.!?])\s+/).map(s => landmarkTrimLine(s, 76)).filter(Boolean);
    if (sentences.length >= 2) return { empty: false, lines: sentences.slice(0, 2) };
  }
  return { empty: false, lines: lines.slice(0, 2) };
}

const TERMINAL_SECRET_ASSIGN_RE = /\b([A-Za-z0-9_]*(?:PASS(?:WORD|WD)?|SECRET|TOKEN|API_?KEY|AUTH)[A-Za-z0-9_]*\s*[=:]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;

function sanitizeTerminalLine(value, maxChars = 68) {
  const redacted = String(value ?? '').replace(TERMINAL_SECRET_ASSIGN_RE, '$1***');
  return landmarkTrimLine(redacted, maxChars);
}

export function extractTerminalLandmark({ bufferText = '', sessionText = '', runLabel = '' } = {}) {
  const rawLines = String(bufferText ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => sanitizeTerminalLine(line, 68))
    .filter(Boolean);
  const tail = rawLines.slice(-4);
  const promptCandidate = [...tail].reverse().find(line => /^[$%>#]\s*\S|@\S+[:\s].*[$%>#]/.test(line))
    || (runLabel ? `$ ${sanitizeTerminalLine(runLabel, 64)}` : '')
    || (tail.length ? tail[tail.length - 1] : '');
  const session = landmarkTrimLine(sessionText, 40);
  const prompt = promptCandidate || (session ? `$ ${session}` : `$ ${ZOOM_LANDMARK_TEXT.emptyTerminal}`);
  const outputLines = tail.filter(line => line !== promptCandidate).slice(-2);
  return {
    empty: !rawLines.length && !runLabel,
    prompt,
    lines: outputLines.map(line => ({ text: line, widthBand: landmarkWidthBand(line) })),
    session: session || ZOOM_LANDMARK_TEXT.emptyTerminal,
  };
}

export function buildCardLandmarkModel({
  kind = 'view',
  isRestore = false,
  title = '',
  host = '',
  faviconUrl = '',
  snapshotUrl = '',
  sensitive = false,
  protectedReason = '',
  messages = [],
  memoText = '',
  terminalBuffer = '',
  terminalSession = '',
  terminalRunLabel = '',
  fileLines = [],
  fileStatus = '',
  restoreReason = '',
  snippetText = '',
  ontologySummary = '',
} = {}) {
  const resolvedKind = normalizeLandmarkKind(kind, { isRestore });
  const kindLabel = landmarkKindLabel(resolvedKind);
  const safeHost = landmarkTrimLine(host, 64).toLowerCase();
  const cleanTitle = landmarkTrimLine(title, 72) || safeHost || kindLabel;

  if (resolvedKind === 'browser') {
    const reason = String(protectedReason || 'sensitive-url');
    const hideHost = sensitive === true && (reason === 'private-browsing' || reason === 'auth-card' || reason === 'user-excluded');
    const visibleHost = hideHost ? '' : safeHost;
    const accentSlot = landmarkAccentSlot(visibleHost || (sensitive === true ? ZOOM_LANDMARK_TEXT.sensitiveProtected : cleanTitle));
    if (sensitive === true) {
      return {
        kind: 'browser',
        kindLabel,
        sensitive: true,
        protectedReason: reason,
        accentSlot,
        title: visibleHost || ZOOM_LANDMARK_TEXT.sensitiveProtected,
        host: visibleHost,
        badgeText: ZOOM_LANDMARK_TEXT.sensitiveProtected,
        faviconUrl: '',
        snapshotUrl: '',
        previewKind: 'protected',
      };
    }
    const cleanSnapshot = typeof snapshotUrl === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(snapshotUrl)
      ? snapshotUrl : '';
    return {
      kind: 'browser',
      kindLabel,
      sensitive: false,
      protectedReason: '',
      accentSlot,
      title: cleanTitle,
      host: safeHost,
      badgeText: '',
      faviconUrl: landmarkSafeFavicon(faviconUrl),
      snapshotUrl: cleanSnapshot,
      previewKind: cleanSnapshot ? 'snapshot' : 'wireframe',
    };
  }

  if (resolvedKind === 'chat') {
    const chat = extractChatLandmark(messages);
    return {
      kind: 'chat',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      empty: chat.empty,
      bubbles: chat.bubbles,
      conclusion: chat.conclusion,
    };
  }

  if (resolvedKind === 'memo') {
    const memo = extractMemoLandmark(memoText);
    return {
      kind: 'memo',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      empty: memo.empty,
      lines: memo.lines,
    };
  }

  if (resolvedKind === 'terminal') {
    const term = extractTerminalLandmark({
      bufferText: terminalBuffer,
      sessionText: terminalSession,
      runLabel: terminalRunLabel,
    });
    return {
      kind: 'terminal',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      empty: term.empty,
      prompt: term.prompt,
      lines: term.lines,
      session: term.session,
    };
  }

  if (resolvedKind === 'restore') {
    const rawReason = String(restoreReason || '').trim();
    const compactTerminal = rawReason.includes(ZOOM_LANDMARK_TEXT.terminalEndedPrefix)
      ? ZOOM_LANDMARK_TEXT.restorePending
      : rawReason;
    const reason = landmarkTrimLine(compactTerminal, 84) || ZOOM_LANDMARK_TEXT.restorePending;
    return {
      kind: 'restore',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      statusLine: reason,
    };
  }

  if (resolvedKind === 'file') {
    const lines = (Array.isArray(fileLines) ? fileLines : String(snippetText || '').split('\n'))
      .map(line => landmarkTrimLine(line, 64))
      .filter(Boolean)
      .slice(0, 2);
    return {
      kind: 'file',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      statusLine: landmarkTrimLine(fileStatus, 40),
      lines,
    };
  }

  if (resolvedKind === 'ontology') {
    return {
      kind: 'ontology',
      kindLabel,
      sensitive: false,
      title: cleanTitle,
      summary: landmarkTrimLine(ontologySummary || snippetText, 76),
    };
  }

  const lines = String(snippetText || '').replace(/\r\n?/g, '\n').split('\n')
    .map(line => landmarkTrimLine(line, 72))
    .filter(Boolean)
    .slice(0, 2);
  return {
    kind: resolvedKind,
    kindLabel,
    sensitive: false,
    title: cleanTitle,
    lines,
  };
}

export function landmarkRectOverlapPx(a, b) {
  if (!a || !b) return { x: 0, y: 0, area: 0 };
  const ax = Number(a.x) || 0, ay = Number(a.y) || 0, aw = Math.max(0, Number(a.width) || 0), ah = Math.max(0, Number(a.height) || 0);
  const bx = Number(b.x) || 0, by = Number(b.y) || 0, bw = Math.max(0, Number(b.width) || 0), bh = Math.max(0, Number(b.height) || 0);
  const ox = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const oy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  return { x: ox, y: oy, area: ox * oy };
}

function landmarkRectOverlapsAny(rect, obstacles, pad = 0) {
  const probe = pad > 0
    ? { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }
    : rect;
  for (const obs of obstacles) {
    if (!obs || !(obs.width > 0 && obs.height > 0)) continue;
    if (landmarkRectOverlapPx(probe, obs).area > 0) return obs;
  }
  return null;
}

function landmarkPickClearCandidate(origin, candidates, obstacles, gap) {
  let bestGap = null;
  let bestZero = null;
  const distSq = (c) => {
    const dx = c.x - origin.x;
    const dy = c.y - origin.y;
    return dx * dx + dy * dy;
  };
  for (const cand of candidates) {
    if (!Number.isFinite(cand.x) || !Number.isFinite(cand.y)) continue;
    const rect = { x: cand.x, y: cand.y, width: origin.width, height: origin.height };
    if (landmarkRectOverlapsAny(rect, obstacles, 0)) continue;
    const d = distSq(cand);
    if (!landmarkRectOverlapsAny(rect, obstacles, gap)) {
      if (!bestGap || d < bestGap.d) bestGap = { rect, d };
    } else if (!bestZero || d < bestZero.d) {
      bestZero = { rect, d };
    }
  }
  return bestGap?.rect || bestZero?.rect || null;
}

function landmarkSpiralCandidates(origin, obstacles, gap, maxRings = 14) {
  const stepX = Math.max(24, Math.ceil(origin.width) + gap);
  const stepY = Math.max(24, Math.ceil(origin.height) + gap);
  const dirs = [
    [0, -1], [1, 0], [0, 1], [-1, 0],
    [1, -1], [-1, -1], [1, 1], [-1, 1],
  ];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    const batch = [];
    for (const [ux, uy] of dirs) {
      batch.push({ x: origin.x + ux * stepX * ring, y: origin.y + uy * stepY * ring });
    }
    const found = landmarkPickClearCandidate(origin, batch, obstacles, gap);
    if (found) return found;
  }
  return null;
}

export function resolveLandmarkRailClearance(tiles = [], rails = [], { gap = 8 } = {}) {
  const validRails = (Array.isArray(rails) ? rails : []).filter(r => r && r.width > 0 && r.height > 0);
  const validTiles = (Array.isArray(tiles) ? tiles : []).map(t => ({
    id: t.id,
    x: Number(t.x) || 0,
    y: Number(t.y) || 0,
    width: Math.max(0, Number(t.width) || 0),
    height: Math.max(0, Number(t.height) || 0),
    shifted: false,
  }));
  if (!validRails.length || !validTiles.length) return validTiles;

  const placed = validTiles.map(t => ({ ...t }));
  for (let i = 0; i < placed.length; i += 1) {
    const tile = placed[i];
    if (!(tile.width > 0 && tile.height > 0)) continue;
    const hitRail = landmarkRectOverlapsAny(tile, validRails, 0);
    if (!hitRail) continue;
    // Do not yank tiles that have already panned completely behind/off the left edge of a vertical rail.
    if (hitRail.width < hitRail.height && tile.x + tile.width <= hitRail.x + hitRail.width && tile.x < hitRail.x) continue;

    const others = placed.filter((_, idx) => idx !== i);
    const allBlockers = [...validRails, ...others];
    const candidates = [
      { x: hitRail.x + hitRail.width + gap, y: tile.y },
      { x: tile.x, y: hitRail.y + hitRail.height + gap },
      { x: tile.x, y: hitRail.y - tile.height - gap },
      { x: hitRail.x + hitRail.width + gap, y: hitRail.y + hitRail.height + gap },
      { x: hitRail.x + hitRail.width + gap, y: hitRail.y - tile.height - gap },
    ];
    let resolved = landmarkPickClearCandidate(tile, candidates, allBlockers, gap);
    if (!resolved) resolved = landmarkSpiralCandidates(tile, allBlockers, gap, 10);
    if (!resolved) resolved = landmarkPickClearCandidate(tile, candidates, validRails, gap);
    if (!resolved) resolved = landmarkSpiralCandidates(tile, validRails, gap, 10);
    if (resolved) {
      placed[i] = { ...tile, x: resolved.x, y: resolved.y, shifted: resolved.x !== tile.x || resolved.y !== tile.y };
    }
  }
  return placed;
}

export function resolveLandmarkMarkerPlacements(markers = [], obstacles = [], { gap = 6 } = {}) {
  if (arguments[2]?.perfBoardScale === true || (arguments[2]?.perfBoardScale !== false && perfBoardScaleActive)) return resolveLandmarkMarkerPlacementsSpatial(markers, obstacles, arguments[2]); // EGDESK_PERF_BOARD_SCALE-P1
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(o => o && o.width > 0 && o.height > 0);
  const placed = [];
  const results = [];
  for (const raw of (Array.isArray(markers) ? markers : [])) {
    const m = {
      id: raw.id,
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      width: Math.max(0, Number(raw.width) || 0),
      height: Math.max(0, Number(raw.height) || 0),
    };
    const blockers = [...staticObs, ...placed];
    const hit = landmarkRectOverlapsAny(m, blockers, 0);
    if (!hit) {
      const kept = { ...m, shifted: false };
      placed.push(kept);
      results.push(kept);
      continue;
    }
    const colliding = blockers.filter(obs => landmarkRectOverlapPx(m, obs).area > 0);
    const candidates = [];
    for (const obs of colliding) {
      const aboveY = obs.y - m.height - gap;
      const belowY = obs.y + obs.height + gap;
      const leftX = obs.x - m.width - gap;
      const rightX = obs.x + obs.width + gap;
      candidates.push(
        { x: m.x, y: aboveY },
        { x: obs.x, y: aboveY },
        { x: obs.x + obs.width - m.width, y: aboveY },
        { x: rightX, y: m.y },
        { x: rightX, y: obs.y },
        { x: rightX, y: aboveY },
        { x: leftX, y: m.y },
        { x: leftX, y: obs.y },
        { x: leftX, y: aboveY },
        { x: m.x, y: belowY },
        { x: obs.x, y: belowY },
        { x: obs.x + obs.width - m.width, y: belowY },
        { x: rightX, y: belowY },
        { x: leftX, y: belowY },
      );
    }
    const resolved = landmarkPickClearCandidate(m, candidates, blockers, gap)
      || landmarkSpiralCandidates(m, blockers, gap, 16)
      || m;
    const item = { ...m, x: resolved.x, y: resolved.y, shifted: resolved.x !== m.x || resolved.y !== m.y };
    placed.push(item);
    results.push(item);
  }
  return results;
}

function landmarkBoardLabelBounds(rect, region, { gap = 6, viewport = null, maxDx = null } = {}) {
  const boardLeft = Math.min(rect.x, region.x, region.x + region.width - rect.width);
  const boardRight = Math.max(rect.x, region.x, region.x + region.width - rect.width);
  const slackX = Math.min(Math.min(region.width, rect.width) * 0.35, 48);
  let minX = boardLeft - slackX;
  let maxX = boardRight + slackX;
  if (typeof maxDx === 'number' && Number.isFinite(maxDx) && maxDx >= 0) {
    minX = Math.max(minX, rect.x - maxDx);
    maxX = Math.min(maxX, rect.x + maxDx);
  }
  const slackY = Math.max(region.height, rect.height * 4, 140);
  let minY = Math.min(rect.y, region.y) - slackY;
  let maxY = Math.max(rect.y, region.y + region.height) + slackY;
  const vpW = Number(viewport?.width);
  const vpH = Number(viewport?.height);
  if (Number.isFinite(vpW) && vpW > 0 && Number.isFinite(vpH) && vpH > 0) {
    const regionInView = region.x < vpW && region.x + region.width > 0
      && region.y < vpH && region.y + region.height > 0;
    const rectInView = rect.x < vpW && rect.x + rect.width > 0
      && rect.y < vpH && rect.y + rect.height > 0;
    if (regionInView || rectInView) {
      const padX = rect.width + gap * 2 <= vpW ? gap : 0;
      const vpMinX = padX;
      const vpMaxX = Math.max(vpMinX, vpW - rect.width - padX);
      const clampedMinX = Math.max(minX, vpMinX);
      const clampedMaxX = Math.min(maxX, vpMaxX);
      if (clampedMinX <= clampedMaxX) {
        minX = clampedMinX;
        maxX = clampedMaxX;
      } else {
        const nearest = Math.min(Math.max(rect.x, vpMinX), vpMaxX);
        minX = Math.min(minX, nearest);
        maxX = Math.min(maxX, vpMaxX);
        if (minX > maxX) { minX = nearest; maxX = nearest; }
      }
      const padY = rect.height + gap * 2 <= vpH ? gap : 0;
      const vpMinY = padY;
      const vpMaxY = Math.max(vpMinY, vpH - rect.height - padY);
      const clampedMinY = Math.max(minY, vpMinY);
      const clampedMaxY = Math.min(maxY, vpMaxY);
      if (clampedMinY <= clampedMaxY) {
        minY = clampedMinY;
        maxY = clampedMaxY;
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

function landmarkInBounds(cand, bounds) {
  return Number.isFinite(cand?.x) && Number.isFinite(cand?.y)
    && cand.x >= bounds.minX - 0.01 && cand.x <= bounds.maxX + 0.01
    && cand.y >= bounds.minY - 0.01 && cand.y <= bounds.maxY + 0.01;
}

function landmarkBoundedSpiralCandidates(origin, obstacles, gap, bounds, maxRings = 12) {
  const spanX = Math.max(0, bounds.maxX - bounds.minX);
  const stepX = Math.max(20, Math.min(Math.ceil(origin.width / 2) + gap, spanX > 0 ? Math.ceil(spanX / 2) : 20));
  const stepY = Math.max(16, Math.ceil(origin.height) + gap);
  const dirs = [
    [0, 1], [0, -1], [-1, 0], [1, 0],
    [-1, 1], [1, 1], [-1, -1], [1, -1],
  ];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    const batch = [];
    for (const [ux, uy] of dirs) {
      const cand = {
        x: Math.min(bounds.maxX, Math.max(bounds.minX, origin.x + ux * stepX * ring)),
        y: origin.y + uy * stepY * ring,
      };
      if (landmarkInBounds(cand, bounds)) batch.push(cand);
    }
    if (!batch.length) continue;
    const found = landmarkPickClearCandidate(origin, batch, obstacles, gap);
    if (found) return found;
  }
  return null;
}

function landmarkPickMinOverlapCandidate(origin, candidates, obstacles) {
  let best = null;
  for (const cand of candidates) {
    if (!Number.isFinite(cand?.x) || !Number.isFinite(cand?.y)) continue;
    const box = { x: cand.x, y: cand.y, width: origin.width, height: origin.height };
    let area = 0;
    for (const obs of obstacles) {
      if (!obs || !(obs.width > 0 && obs.height > 0)) continue;
      area += landmarkRectOverlapPx(box, obs).area;
    }
    const dx = cand.x - origin.x;
    const dy = cand.y - origin.y;
    const d = dx * dx + dy * dy;
    if (!best || area < best.area - 0.5 || (Math.abs(area - best.area) <= 0.5 && d < best.d)) {
      best = { rect: box, area, d };
    }
  }
  return best?.rect || origin;
}

export function resolveLandmarkBoardLabelPlacements(labels = [], obstacles = [], { gap = 6, viewport = null, maxDx = null } = {}) {
  if (arguments[2]?.perfBoardScale === true || (arguments[2]?.perfBoardScale !== false && perfBoardScaleActive)) return resolveLandmarkBoardLabelPlacementsSpatial(labels, obstacles, arguments[2]); // EGDESK_PERF_BOARD_SCALE-P1
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(o => o && o.width > 0 && o.height > 0);
  const placed = [];
  const results = [];
  for (const raw of (Array.isArray(labels) ? labels : [])) {
    const r = raw?.rect || {};
    const reg = raw?.region || r;
    const rect = {
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      width: Math.max(0, Number(r.width) || 0),
      height: Math.max(0, Number(r.height) || 0),
    };
    const region = {
      x: Number(reg.x) || 0,
      y: Number(reg.y) || 0,
      width: Math.max(0, Number(reg.width) || 0),
      height: Math.max(0, Number(reg.height) || 0),
    };
    const blockers = [...staticObs, ...placed];
    const hit = landmarkRectOverlapsAny(rect, blockers, 0);
    if (!hit) {
      const kept = { id: raw.id, ...rect, dx: 0, dy: 0, shifted: false };
      placed.push(kept);
      results.push(kept);
      continue;
    }
    const bounds = landmarkBoardLabelBounds(rect, region, { gap, viewport, maxDx });
    const clampX = (x) => Math.min(bounds.maxX, Math.max(bounds.minX, x));
    const colliding = blockers.filter(obs => landmarkRectOverlapPx(rect, obs).area > 0);
    const alignedXs = [
      region.x,
      region.x + region.width - rect.width,
      region.x + (region.width - rect.width) / 2,
      clampX(rect.x),
    ];
    const belowY = region.y + region.height + gap;
    const insideTopY = region.y + gap;
    const insideBottomY = region.y + Math.max(gap, region.height - rect.height - gap);
    const candidates = [
      { x: region.x + region.width - rect.width, y: rect.y },
      { x: region.x + (region.width - rect.width) / 2, y: rect.y },
      { x: region.x, y: belowY },
      { x: region.x + region.width - rect.width, y: belowY },
      { x: region.x + (region.width - rect.width) / 2, y: belowY },
      { x: region.x, y: insideTopY },
      { x: region.x + region.width - rect.width, y: insideTopY },
      { x: region.x + (region.width - rect.width) / 2, y: insideTopY },
      { x: region.x, y: insideBottomY },
      { x: region.x + region.width - rect.width, y: insideBottomY },
      { x: region.x + (region.width - rect.width) / 2, y: insideBottomY },
      { x: region.x - rect.width - gap, y: region.y },
      { x: region.x + region.width + gap, y: region.y },
      { x: region.x - rect.width - gap, y: rect.y },
      { x: region.x + region.width + gap, y: rect.y },
    ];
    for (const obs of colliding) {
      candidates.push(
        { x: obs.x + obs.width + gap, y: rect.y },
        { x: obs.x - rect.width - gap, y: rect.y },
        { x: rect.x, y: obs.y - rect.height - gap },
        { x: region.x, y: obs.y - rect.height - gap },
        { x: rect.x, y: obs.y + obs.height + gap },
        { x: region.x, y: obs.y + obs.height + gap },
        { x: obs.x + obs.width + gap, y: obs.y },
        { x: obs.x - rect.width - gap, y: obs.y },
      );
      for (const ax of alignedXs) {
        candidates.push(
          { x: clampX(ax), y: obs.y - rect.height - gap },
          { x: clampX(ax), y: obs.y + obs.height + gap },
        );
      }
    }
    const boundedCandidates = candidates.filter(c => landmarkInBounds(c, bounds));
    const clampedAnchor = {
      x: clampX(rect.x),
      y: Math.min(bounds.maxY, Math.max(bounds.minY, rect.y)),
    };
    const resolved = landmarkPickClearCandidate(rect, boundedCandidates, blockers, gap)
      || landmarkBoundedSpiralCandidates(rect, blockers, gap, bounds, 12)
      || landmarkPickMinOverlapCandidate(rect, [clampedAnchor, ...boundedCandidates], blockers);
    const dx = resolved.x - rect.x;
    const dy = resolved.y - rect.y;
    const item = { id: raw.id, x: resolved.x, y: resolved.y, width: rect.width, height: rect.height, dx, dy, shifted: dx !== 0 || dy !== 0 };
    placed.push(item);
    results.push(item);
  }
  return results;
}
// EGDESK_ZOOM_CONTENT_LANDMARKS-END

// EGDESK_PLACE_OBJECT_ONTOLOGY-BEGIN (W8, default off): place (Board) x object (Card)
// visual ontology, Desk principle 5 unaffiliated clarity, 1:N object-place references
// without copies, and lightweight place switcher (<= 4 decision chunks). Pure rules only.
export const PLACE_OBJECT_ONTOLOGY_FLAG = 'EGDESK_PLACE_OBJECT_ONTOLOGY';
export const PLACE_OBJECT_ONTOLOGY_ROOT_CLASS = 'egd-place-object-ontology';
export const PLACE_SWITCHER_MAX_CHUNKS = 4;
export const PLACE_TOPIC_MAX_SUMMARY = 3;

export const PLACE_OBJECT_ONTOLOGY_COPY = Object.freeze({
  placeKinds: Object.freeze({
    personal: '개인 보드',
    shared: '공유 보드',
    library: '참고 보드',
  }),
  placeAttributes: Object.freeze({
    personal: '내 책상',
    shared: '함께 보는 공간',
    library: '보관·참고 공간',
  }),
  topicSeparator: ' · ',
  unaffiliatedLabel: '미소속',
  unaffiliatedOverBoardHint: '보드 영역 위에 놓여 있으나 소속과 공유 권한은 바뀌지 않습니다',
  foreignBoardPrefix: '소속',
  multiPlacePrefix: '연결된 보드',
  multiPlaceCountSuffix: '곳',
  multiPlaceNoCopyHint: '복사본 없이 참조로 연결됨',
  switcherTitle: '보드',
  switcherSearchPlaceholder: '보드 검색…',
  switcherSearchLabel: '보드 검색',
  switcherDrawAction: '영역 그리기',
  switcherDrawTitle: '캔버스에서 영역을 직접 그려 새 보드 만들기',
  switcherNewAction: '새 보드',
  switcherMoreLabel: '더보기',
  switcherMoreTitle: '저장·정리·공유·필터 더보기',
  switcherRowMenuLabel: '보드 작업',
  switcherRename: '이름 변경',
  switcherDuplicate: '복제',
  switcherDelete: '휴지통으로',
  switcherSave: '현재 보드 저장',
  switcherArrange: '책상 빠른 정리',
  switcherShare: '사람과 공유',
  switcherTrashPrefix: '휴지통',
  switcherRestore: '복구',
  switcherPurge: '완전히 삭제',
  switcherTrashEmpty: '휴지통이 비어 있습니다.',
  switcherEmpty: '저장된 보드가 없습니다.',
  switcherNoMatch: '일치하는 보드가 없습니다.',
  switcherFilterAll: '전체',
  switcherFilterRecent: '최근',
  switcherFilterClosed: '닫힘',
  switcherFilterArchived: '보관함',
  switcherCurrent: '현재',
  switcherCountUnit: '개',
  slices: TIME_SLICE_LABELS,
});

const PLACE_IMPLICIT_ATTRIBUTES = Object.freeze({
  personal: Object.freeze({ scale: 'desk', access: 'private', visibility: 'private', persistence: 'active', sharing: 'none' }),
  shared: Object.freeze({ scale: 'room', access: 'members', visibility: 'shared', persistence: 'active', sharing: 'collaborative' }),
  library: Object.freeze({ scale: 'library', access: 'reference', visibility: 'indexed', persistence: 'archive', sharing: 'read-only' }),
});

export function placeObjectOntologyEnabled(bridgeState) {
  return bridgeState?.capabilities?.placeObjectOntology === true;
}

function placeNormText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function placeNormUri(value) {
  const raw = placeNormText(value);
  return raw ? raw.replace(/#.*$/, '').replace(/\/+$/, '') : '';
}

function placeFiniteRect(rect) {
  return !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
}

function placeRectsIntersect(a, b) {
  if (!placeFiniteRect(a) || !placeFiniteRect(b)) return false;
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function placeNormalizeTopics(list, limit = PLACE_TOPIC_MAX_SUMMARY) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const title = placeNormText(typeof raw === 'string' ? raw : (raw?.title || raw?.name || ''));
    if (!title) continue;
    const slice = typeof raw === 'object' && raw ? (PLACE_OBJECT_ONTOLOGY_COPY.slices[raw.timeSlice] || PLACE_OBJECT_ONTOLOGY_COPY.slices[raw.slice] || placeNormText(raw.label)) : '';
    const cleanTitle = slice ? title.replace(new RegExp(`\\s*[·・]\\s*${slice}$`), '').trim() || title : title;
    const key = `${cleanTitle}\u0000${slice}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof raw === 'object' && typeof raw?.id === 'string' ? raw.id : `topic:${cleanTitle}`,
      title: cleanTitle,
      sliceLabel: slice,
      display: slice ? `${cleanTitle} · ${slice}` : cleanTitle,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Classify a Board projection or saved Board entry into a quiet visual place ontology
 * (personal studio / shared Board / reference library) and summarize its place_topics
 * without nested boxes (P6) or fabricated guesses (P7).
 */
export function classifyBoardPlace(board, { topics = [], pathLabel = '' } = {}) {
  const src = board && typeof board === 'object' ? board : {};
  const agenda = src.source?.agenda && typeof src.source.agenda === 'object' ? src.source.agenda : {};
  const explicitKind = placeNormText(src.placeKind || agenda.placeKind || '').toLowerCase();
  const isShared = explicitKind === 'shared'
    || src.jointAccess === true
    || src.joint === true
    || src.shared === true
    || agenda.shared === true;
  const members = Array.isArray(src.members) ? src.members : [];
  const memberKinds = members
    .map(m => placeNormText(m?.kind || m?.record?.kind || m?.cardKind || '').toLowerCase())
    .filter(Boolean);
  const allReferenceMembers = memberKinds.length > 0
    && memberKinds.every(k => k === 'ontology' || k === 'input-evidence' || k === 'reference');
  const isLibrary = !isShared && (
    explicitKind === 'library'
    || src.archived === true
    || Boolean(src.archivedAt || agenda.archivedAt)
    || src.readOnly === true
    || agenda.readOnly === true
    || src.referenceOnly === true
    || agenda.referenceOnly === true
    || allReferenceMembers
  );
  const kind = isShared ? 'shared' : isLibrary ? 'library' : 'personal';
  const kindLabel = PLACE_OBJECT_ONTOLOGY_COPY.placeKinds[kind];
  const attributeHint = PLACE_OBJECT_ONTOLOGY_COPY.placeAttributes[kind];
  const attributes = PLACE_IMPLICIT_ATTRIBUTES[kind];
  const normTopics = placeNormalizeTopics(topics.length ? topics : (src.placeTopics || agenda.placeTopics || []));
  const topicSummary = normTopics.map(t => t.display).join(PLACE_OBJECT_ONTOLOGY_COPY.topicSeparator);
  const nested = Boolean(src.parentBoardId || agenda.parentBoardId);
  const cleanPath = placeNormText(pathLabel);
  const memberCount = Number.isFinite(src.count) ? Math.max(0, Math.round(src.count)) : members.length;
  const title = placeNormText(src.title || agenda.title || '') || 'Board';
  const summaryParts = [title, kindLabel];
  if (topicSummary) summaryParts.push(topicSummary);
  return {
    kind,
    kindLabel,
    attributeHint,
    attributes,
    topics: normTopics,
    topicSummary,
    nested,
    pathLabel: cleanPath,
    memberCount,
    accessibleSummary: summaryParts.join(PLACE_OBJECT_ONTOLOGY_COPY.topicSeparator),
  };
}

/**
 * Desk Principle 5 invariant evaluator: physical placement or overlap with any Board
 * region NEVER changes a card's recorded Board membership or sharing permissions.
 * Distinguishes actual Board members from unaffiliated cards resting over a Board,
 * and from members of another Board resting over a foreign Board.
 */
export function evaluateCardPlacePlacement(card, regions = [], projections = {}) {
  if (arguments[3]?.perfBoardScale === true || (arguments[3]?.perfBoardScale !== false && perfBoardScaleActive)) return evaluateCardPlacePlacementFast(card, regions, projections, arguments[3]); // EGDESK_PERF_BOARD_SCALE-P1
  const c = card && typeof card === 'object' ? card : {};
  const cardId = placeNormText(c.id);
  const projMap = projections && typeof projections.get === 'function' && typeof projections.size === 'number'
    ? projections
    : new Map(
      (Array.isArray(projections) ? projections : Object.values(projections || {}))
        .filter(p => p && p.id)
        .map(p => [p.id, p]),
    );
  const rawOwnerId = placeNormText(c.projectionId);
  const ownerProj = rawOwnerId ? (projMap.get(rawOwnerId) || null) : null;
  const ownerProjectionId = rawOwnerId && (projMap.size === 0 || ownerProj) ? rawOwnerId : null;
  const ownerBoardId = ownerProjectionId ? placeNormText(ownerProj?.boardId || c.boardId || '') || null : null;
  const ownerTitle = ownerProjectionId ? placeNormText(ownerProj?.title || c.ownerTitle || '') : '';

  const overlapping = [];
  for (const reg of Array.isArray(regions) ? regions : []) {
    if (!reg?.id || !placeRectsIntersect(c.rect, reg.rect)) continue;
    overlapping.push(reg);
  }
  const overlappingRegionIds = overlapping.map(r => r.id);
  const overlappingBoardIds = overlapping.map(r => r.boardId).filter(Boolean);

  let state = 'free';
  let badgeText = '';
  let accessibleHint = '';
  if (ownerProjectionId) {
    const foreign = overlapping.some(r => r.id !== ownerProjectionId);
    state = foreign ? 'member-over-foreign-board' : 'member';
    if (foreign && ownerTitle) {
      badgeText = `${PLACE_OBJECT_ONTOLOGY_COPY.foreignBoardPrefix} ${ownerTitle}`;
      accessibleHint = `${PLACE_OBJECT_ONTOLOGY_COPY.foreignBoardPrefix} ${ownerTitle}`;
    }
  } else if (overlapping.length > 0) {
    state = 'unaffiliated-over-board';
    badgeText = PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedLabel;
    accessibleHint = `${PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedLabel} · ${PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedOverBoardHint}`;
  }

  return {
    cardId,
    state,
    ownerProjectionId,
    ownerBoardId,
    ownerTitle,
    overlappingRegionIds,
    overlappingBoardIds,
    badgeText,
    accessibleHint,
    membershipMutated: false,
    permissionInherited: false,
  };
}

/**
 * Resolve 1:N object-to-place references (ontology-bridge.md section 1.4) without
 * duplicating the card. Only explicit links, shared file/URI references in another
 * Board, or explicit context bindings qualify; physical proximity never creates a link.
 */
export function resolveCardPlaceReferences(card, { projections = {}, cards = [] } = {}) {
  if (arguments[1]?.perfBoardScale === true || (arguments[1]?.perfBoardScale !== false && perfBoardScaleActive)) { const fast = resolveCardPlaceReferencesIndexed(card, arguments[1]); if (fast) return fast; } // EGDESK_PERF_BOARD_SCALE-P1
  const c = card && typeof card === 'object' ? card : {};
  const cardId = placeNormText(c.id);
  const projList = Array.isArray(projections)
    ? projections.filter(p => p?.id)
    : projections && typeof projections.values === 'function'
      ? [...projections.values()].filter(p => p?.id)
      : Object.values(projections || {}).filter(p => p?.id);
  const projById = new Map(projList.map(p => [p.id, p]));
  const projByBoardId = new Map(projList.filter(p => p.boardId).map(p => [p.boardId, p]));

  const ownerProjId = placeNormText(c.projectionId) || null;
  const ownerProj = ownerProjId ? (projById.get(ownerProjId) || null) : null;
  const owner = ownerProj
    ? { projectionId: ownerProj.id, boardId: ownerProj.boardId || null, title: placeNormText(ownerProj.title) || 'Board' }
    : (ownerProjId ? { projectionId: ownerProjId, boardId: placeNormText(c.boardId) || null, title: placeNormText(c.ownerTitle) || 'Board' } : null);

  const cardFile = placeNormText(c.filePath);
  const cardUri = placeNormUri(c.browserUri);
  const refMap = new Map(); // projectionId -> { projectionId, boardId, title, kind, viaCardIds: Set, reasons: Set }
  const addRef = (proj, reason, viaCardId = null) => {
    if (!proj?.id) return;
    if (owner && (proj.id === owner.projectionId || (owner.boardId && proj.boardId && proj.boardId === owner.boardId))) return;
    let entry = refMap.get(proj.id);
    if (!entry) {
      entry = {
        projectionId: proj.id,
        boardId: proj.boardId || null,
        title: placeNormText(proj.title) || 'Board',
        kind: classifyBoardPlace(proj).kind,
        viaCardIds: new Set(),
        reasons: new Set(),
      };
      refMap.set(proj.id, entry);
    }
    if (viaCardId) entry.viaCardIds.add(viaCardId);
    if (reason) entry.reasons.add(reason);
  };

  // 1. Explicit referencedBoardIds / referencedProjectionIds on card
  for (const bid of Array.isArray(c.referencedBoardIds) ? c.referencedBoardIds : []) {
    const proj = projByBoardId.get(bid) || projById.get(bid);
    if (proj) addRef(proj, 'explicit-ref');
  }
  for (const pid of Array.isArray(c.referencedProjectionIds) ? c.referencedProjectionIds : []) {
    const proj = projById.get(pid);
    if (proj) addRef(proj, 'explicit-ref');
  }

  // 2. Projection bindings / agenda referencedCards pointing to this card or its file/URI
  for (const proj of projList) {
    const bindings = [
      ...(Array.isArray(proj.bindings) ? proj.bindings : []),
      ...(Array.isArray(proj.source?.agenda?.contextBindings) ? proj.source.agenda.contextBindings : []),
      ...(Array.isArray(proj.source?.agenda?.referencedCards) ? proj.source.agenda.referencedCards : []),
    ];
    for (const b of bindings) {
      if (!b) continue;
      if (typeof b === 'string') {
        if (b === cardId || (cardFile && b === cardFile) || (cardUri && placeNormUri(b) === cardUri)) {
          addRef(proj, 'board-binding');
        }
        continue;
      }
      const bViewId = placeNormText(b.viewId || b.cardId || b.sourceRef?.viewId || '');
      const bPath = placeNormText(b.path || b.filePath || b.sourceRef?.path || '');
      const bUri = placeNormUri(b.uri || b.browserUri || b.sourceRef?.uri || '');
      if ((cardId && bViewId === cardId)
          || (cardFile && bPath === cardFile)
          || (cardUri && bUri === cardUri)) {
        addRef(proj, 'board-binding');
      }
    }
  }

  // 3. Explicit cross-board card links and shared resource references (never proximity)
  for (const other of Array.isArray(cards) ? cards : []) {
    if (!other?.id || other.id === cardId) continue;
    const otherProjId = placeNormText(other.projectionId);
    const otherProj = otherProjId ? projById.get(otherProjId) : null;
    if (!otherProj) continue;

    const linksCard = other.memoAnchorCardId === cardId
      || (Array.isArray(other.memoLinkIds) && other.memoLinkIds.includes(cardId))
      || other.resultChatCardId === cardId
      || other.evidenceSourceViewId === cardId
      || other.evidenceChatCardId === cardId
      || (Array.isArray(other.chatAttachedViewIds) && other.chatAttachedViewIds.includes(cardId))
      || c.memoAnchorCardId === other.id
      || (Array.isArray(c.memoLinkIds) && c.memoLinkIds.includes(other.id))
      || c.resultChatCardId === other.id
      || c.evidenceSourceViewId === other.id
      || c.evidenceChatCardId === other.id
      || (Array.isArray(c.chatAttachedViewIds) && c.chatAttachedViewIds.includes(other.id));
    if (linksCard) {
      addRef(otherProj, 'card-link', other.id);
      continue;
    }

    if (cardFile) {
      const otherFiles = [
        placeNormText(other.filePath),
        placeNormText(other.evidenceSourcePath),
        ...(Array.isArray(other.resultFilePaths) ? other.resultFilePaths.map(placeNormText) : []),
        ...(Array.isArray(other.chatArtifactPaths) ? other.chatArtifactPaths.map(placeNormText) : []),
      ].filter(Boolean);
      if (otherFiles.includes(cardFile)) {
        addRef(otherProj, 'shared-file', other.id);
        continue;
      }
    }

    if (cardUri) {
      const otherUris = [
        placeNormUri(other.browserUri),
        placeNormUri(other.evidenceSourceUri),
      ].filter(Boolean);
      if (otherUris.includes(cardUri)) {
        addRef(otherProj, 'shared-uri', other.id);
      }
    }
  }

  const references = [...refMap.values()]
    .map(item => ({
      projectionId: item.projectionId,
      boardId: item.boardId,
      title: item.title,
      kind: item.kind,
      viaCardIds: [...item.viaCardIds].sort(),
      reason: [...item.reasons][0] || 'explicit-ref',
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ko') || a.projectionId.localeCompare(b.projectionId));

  const isMultiPlace = references.length > 0;
  let contextSummary = '';
  let accessibleHint = '';
  if (references.length === 1) {
    contextSummary = `${PLACE_OBJECT_ONTOLOGY_COPY.multiPlacePrefix}${PLACE_OBJECT_ONTOLOGY_COPY.topicSeparator}${references[0].title}`;
    accessibleHint = `${contextSummary} (${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceNoCopyHint})`;
  } else if (references.length > 1) {
    contextSummary = `${PLACE_OBJECT_ONTOLOGY_COPY.multiPlacePrefix} ${references.length}${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceCountSuffix}`;
    accessibleHint = `${contextSummary}: ${references.map(r => r.title).join(', ')} (${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceNoCopyHint})`;
  }

  return {
    cardId,
    owner,
    references,
    isMultiPlace,
    contextSummary,
    accessibleHint,
    copyCount: 0,
  };
}

/**
 * Compute lightweight Place Switcher box coordinates guaranteed to produce 0px horizontal
 * overflow at 1280x720 and narrow viewports.
 */
export function computePlaceSwitcherBox({ viewportWidth = 1280, viewportHeight = 720, anchorLeft = 88, margin = 12 } = {}) {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.round(viewportWidth) : 1280;
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? Math.round(viewportHeight) : 720;
  const pad = Math.max(8, Math.round(margin));
  const width = Math.max(220, Math.min(340, vw - pad * 2));
  const preferredLeft = Number.isFinite(anchorLeft) ? Math.round(anchorLeft) : pad;
  const left = Math.max(pad, Math.min(preferredLeft, vw - width - pad));
  const top = 64;
  const maxHeight = Math.max(200, Math.min(440, vh - top - pad * 2));
  const overflowX = Math.max(0, left + width - vw, -left);
  return { left, top, width, maxHeight, overflowX };
}

/**
 * Lightweight Place Switcher view-model (V1 Wall of Options fix):
 * keeps visible top-level decision chunks <= 4 (header primary create, search input,
 * scannable place list with 1 quiet row menu trigger instead of 4 icons, and collapsed
 * more-tools toggle) and connects primary creation directly to canvas drawing.
 */
export function buildLightweightPlaceSwitcherModel({
  entries = [],
  query = '',
  filter = 'all',
  moreOpen = false,
  boardDrawAvailable = true,
  canSave = true,
  canShare = false,
  trashedCount = 0,
  trashOpen = false,
  viewportWidth = 1280,
  viewportHeight = 720,
  placeTopicsByBoard = null,
} = {}) {
  const normalizedQuery = placeNormText(query);
  const primaryAction = boardDrawAvailable
    ? { id: 'draw', label: PLACE_OBJECT_ONTOLOGY_COPY.switcherDrawAction, title: PLACE_OBJECT_ONTOLOGY_COPY.switcherDrawTitle, mode: 'canvas-draw' }
    : { id: 'new', label: PLACE_OBJECT_ONTOLOGY_COPY.switcherNewAction, title: PLACE_OBJECT_ONTOLOGY_COPY.switcherNewAction, mode: 'dialog' };

  const topicLookup = boardId => {
    if (!boardId || !placeTopicsByBoard) return [];
    if (typeof placeTopicsByBoard.get === 'function') return placeTopicsByBoard.get(boardId)?.topics || placeTopicsByBoard.get(boardId) || [];
    if (typeof placeTopicsByBoard === 'object') return placeTopicsByBoard[boardId]?.topics || placeTopicsByBoard[boardId] || [];
    return [];
  };

  const rows = (Array.isArray(entries) ? entries : []).map(entry => {
    const place = classifyBoardPlace(entry, { topics: topicLookup(entry.id) });
    const count = Number.isFinite(entry.count) ? Math.max(0, Math.round(entry.count)) : 0;
    const metaParts = [place.kindLabel];
    if (entry.current) metaParts.push(PLACE_OBJECT_ONTOLOGY_COPY.switcherCurrent);
    if (count > 0) metaParts.push(`${count}${PLACE_OBJECT_ONTOLOGY_COPY.switcherCountUnit}`);
    if (place.topicSummary) metaParts.push(place.topicSummary);
    return {
      id: entry.id,
      title: placeNormText(entry.title) || 'Board',
      current: entry.current === true,
      joint: entry.joint === true,
      archived: entry.archived === true,
      placeKind: place.kind,
      placeKindLabel: place.kindLabel,
      topicSummary: place.topicSummary,
      metaText: metaParts.join(PLACE_OBJECT_ONTOLOGY_COPY.topicSeparator),
      inlineActionCount: entry.joint ? 0 : 1,
    };
  });

  const secondaryActions = [];
  if (canSave) secondaryActions.push({ id: 'save', label: PLACE_OBJECT_ONTOLOGY_COPY.switcherSave });
  secondaryActions.push({ id: 'arrange', label: PLACE_OBJECT_ONTOLOGY_COPY.switcherArrange });
  if (canShare) secondaryActions.push({ id: 'share', label: PLACE_OBJECT_ONTOLOGY_COPY.switcherShare });

  const chunks = ['header-primary', 'search', 'list', 'more-toggle'];
  const layout = computePlaceSwitcherBox({ viewportWidth, viewportHeight });

  return {
    title: PLACE_OBJECT_ONTOLOGY_COPY.switcherTitle,
    chunks,
    visibleChunkCount: chunks.length,
    maxChunks: PLACE_SWITCHER_MAX_CHUNKS,
    primaryAction,
    moreToggle: {
      id: 'more',
      label: PLACE_OBJECT_ONTOLOGY_COPY.switcherMoreLabel,
      title: PLACE_OBJECT_ONTOLOGY_COPY.switcherMoreTitle,
      expanded: moreOpen === true,
    },
    search: {
      query: normalizedQuery,
      placeholder: PLACE_OBJECT_ONTOLOGY_COPY.switcherSearchPlaceholder,
      ariaLabel: PLACE_OBJECT_ONTOLOGY_COPY.switcherSearchLabel,
    },
    rows,
    emptyMessage: normalizedQuery ? PLACE_OBJECT_ONTOLOGY_COPY.switcherNoMatch : PLACE_OBJECT_ONTOLOGY_COPY.switcherEmpty,
    moreOpen: moreOpen === true,
    filter,
    secondaryActions,
    trashedCount: Number.isFinite(trashedCount) ? Math.max(0, Math.round(trashedCount)) : 0,
    trashOpen: moreOpen === true && trashOpen === true,
    layout,
  };
}

/**
 * Pure keyboard navigation reducer for the lightweight Place Switcher.
 */
export function placeSwitcherKeyAction(key, { index = -1, count = 0, query = '', moreOpen = false, rowMenuOpen = false, shiftKey = false, editing = false } = {}) {
  if (editing === true) return { action: 'none' };
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (key === 'ArrowDown') return n > 0 ? { action: 'focus-row', index: index < 0 ? 0 : (index + 1) % n } : { action: 'none' };
  if (key === 'ArrowUp') return n > 0 ? { action: 'focus-row', index: index <= 0 ? n - 1 : index - 1 } : { action: 'none' };
  if (key === 'Home') return index >= 0 && n > 0 ? { action: 'focus-row', index: 0 } : { action: 'none' };
  if (key === 'End') return index >= 0 && n > 0 ? { action: 'focus-row', index: n - 1 } : { action: 'none' };
  if (key === 'Enter' || key === ' ') return index >= 0 && index < n ? { action: 'open', index } : { action: 'none' };
  if (key === 'Escape') {
    if (rowMenuOpen === true) return { action: 'close-row-menu' };
    if (moreOpen === true) return { action: 'close-more' };
    if (placeNormText(query)) return { action: 'clear-query' };
    return { action: 'close' };
  }
  if (key === 'F2') return index >= 0 && index < n ? { action: 'rename', index } : { action: 'none' };
  if (key === 'Delete') return index >= 0 && index < n ? { action: 'delete', index } : { action: 'none' };
  if (key === 'F10' && shiftKey === true) return index >= 0 && index < n ? { action: 'row-menu', index } : { action: 'none' };
  return { action: 'none' };
}
// EGDESK_PLACE_OBJECT_ONTOLOGY-END

// EGDESK_FOCUS_VIEW_QUIET_CHROME-BEGIN (W14, default off): hide resource rings inside
// focus-view browser toolbar (with P7 warning/error/critical exception), dismiss lingering
// zoom tooltips, and avoid 35% zoom board label overlaps while preserving 20% landmark
// 0px non-overlap and invariant card coordinates. Pure rules only.
export const FOCUS_VIEW_QUIET_CHROME_FLAG = 'EGDESK_FOCUS_VIEW_QUIET_CHROME';
export const FOCUS_VIEW_QUIET_CHROME_CAPABILITY = 'focusViewQuietChrome';
export const FOCUS_VIEW_QUIET_CHROME_ROOT_CLASS = 'egd-focus-view-quiet-chrome';
export const FOCUS_VIEW_QUIET_CHROME_ATTR = 'data-egd-focus-quiet-chrome';

export const FOCUS_QUIET_RESOURCE_THRESHOLDS = Object.freeze({
  cpuPercent: 90,
  cpuCriticalPercent: 98,
  memoryPercent: 90,
  memoryCriticalPercent: 98,
  diskPercent: 95,
  diskCriticalPercent: 99,
});

export const FOCUS_QUIET_BOARD_LABEL_DEFAULTS = Object.freeze({
  gap: 8,
  detectMargin: 2,
  maxSpiralSteps: 20,
});

export const FOCUS_VIEW_QUIET_CHROME_COPY = Object.freeze({
  resourceWarningLabel: '자원 주의',
  resourceCriticalLabel: '자원 경고',
  resourceErrorLabel: '자원 오류',
  focusHiddenState: '집중 보기 동안 숨김',
});

export function focusViewQuietChromeEnabled(bridgeState) {
  return bridgeState?.capabilities?.[FOCUS_VIEW_QUIET_CHROME_CAPABILITY] === true;
}

const FOCUS_QUIET_ALERT_STATES = Object.freeze(['warn', 'warning', 'error', 'critical']);
const FOCUS_QUIET_MEMORY_CACHE_BASIS = 'total-minus-os-free';
const FOCUS_QUIET_TOOLTIP_DISMISS_EVENTS = Object.freeze([
  'pointerleave', 'mouseleave', 'click', 'pointerdown', 'mousedown',
  'focusout', 'blur', 'wheel', 'zoom-change', 'zoom-input-close',
  'visibility-hidden', 'escape',
]);

export function classifyResourceGadgetAlert(snapshot, thresholds = FOCUS_QUIET_RESOURCE_THRESHOLDS) {
  const th = {
    cpuPercent: Number.isFinite(thresholds?.cpuPercent) ? thresholds.cpuPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.cpuPercent,
    cpuCriticalPercent: Number.isFinite(thresholds?.cpuCriticalPercent) ? thresholds.cpuCriticalPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.cpuCriticalPercent,
    memoryPercent: Number.isFinite(thresholds?.memoryPercent) ? thresholds.memoryPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.memoryPercent,
    memoryCriticalPercent: Number.isFinite(thresholds?.memoryCriticalPercent) ? thresholds.memoryCriticalPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.memoryCriticalPercent,
    diskPercent: Number.isFinite(thresholds?.diskPercent) ? thresholds.diskPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.diskPercent,
    diskCriticalPercent: Number.isFinite(thresholds?.diskCriticalPercent) ? thresholds.diskCriticalPercent : FOCUS_QUIET_RESOURCE_THRESHOLDS.diskCriticalPercent,
  };
  if (!snapshot || typeof snapshot !== 'object') {
    return { alert: false, severity: 'normal', label: '', reasons: [] };
  }
  const reasons = [];
  let rank = 0; // 0: normal, 1: warning, 2: error, 3: critical
  const bump = (nextRank, reason) => {
    if (nextRank > rank) rank = nextRank;
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  };
  const topLevel = typeof snapshot.level === 'string' ? snapshot.level.trim().toLowerCase() : '';
  if (topLevel === 'critical') bump(3, 'snapshot:critical');
  else if (topLevel === 'error') bump(2, 'snapshot:error');
  else if (topLevel === 'warn' || topLevel === 'warning') bump(1, 'snapshot:warning');
  if (snapshot.alert === true) bump(1, 'snapshot:alert');
  if (snapshot.error) bump(2, 'snapshot:error');

  for (const key of ['cpu', 'memory', 'disk', 'diskIo', 'network']) {
    const metric = snapshot[key];
    if (!metric || typeof metric !== 'object') continue;
    const st = typeof metric.status === 'string' ? metric.status.trim().toLowerCase() : '';
    const lv = typeof metric.level === 'string' ? metric.level.trim().toLowerCase() : '';
    if (st === 'critical' || lv === 'critical') bump(3, `${key}:critical`);
    else if (st === 'error' || lv === 'error' || metric.error) bump(2, `${key}:error`);
    else if (st === 'warn' || st === 'warning' || lv === 'warn' || lv === 'warning' || metric.alert === true) bump(1, `${key}:warning`);

    if (key === 'memory') {
      const pressure = typeof metric.pressure === 'string' ? metric.pressure.trim().toLowerCase() : '';
      if (pressure === 'critical') bump(3, 'memory:pressure-critical');
      else if (pressure === 'error') bump(2, 'memory:pressure-error');
      else if (pressure === 'warn' || pressure === 'warning') bump(1, 'memory:pressure-warning');
    }

    if (st !== 'ok') continue;
    const pct = typeof metric.percent === 'number' && Number.isFinite(metric.percent) ? metric.percent : null;
    if (key === 'cpu' && pct !== null) {
      if (pct >= th.cpuCriticalPercent) bump(3, 'cpu:critical');
      else if (pct >= th.cpuPercent) bump(1, 'cpu:threshold');
    } else if (key === 'memory') {
      // On macOS, total-minus-os-free includes reclaimable file cache and routinely sits at 95-99%.
      // Do not trigger P7 threshold alerts from cached percent alone; honor cache-excluded metrics instead.
      const basis = typeof metric.basis === 'string' ? metric.basis.trim().toLowerCase() : '';
      const includesCache = basis === FOCUS_QUIET_MEMORY_CACHE_BASIS;
      if (!includesCache && pct !== null) {
        if (pct >= th.memoryCriticalPercent) bump(3, 'memory:critical');
        else if (pct >= th.memoryPercent) bump(1, 'memory:threshold');
      }
      const activePct = typeof metric.activePercent === 'number' && Number.isFinite(metric.activePercent)
        ? metric.activePercent
        : null;
      if (activePct !== null) {
        if (activePct >= th.memoryCriticalPercent) bump(3, 'memory:active-critical');
        else if (activePct >= th.memoryPercent) bump(1, 'memory:active-threshold');
      }
      const availPct = typeof metric.availablePercent === 'number' && Number.isFinite(metric.availablePercent)
        && metric.availablePercent >= 0 && metric.availablePercent <= 100
        ? metric.availablePercent
        : (typeof metric.availableBytes === 'number' && Number.isFinite(metric.availableBytes)
          && typeof metric.totalBytes === 'number' && Number.isFinite(metric.totalBytes) && metric.totalBytes > 0
          && metric.availableBytes >= 0 && metric.availableBytes <= metric.totalBytes
          ? (metric.availableBytes / metric.totalBytes) * 100
          : null);
      if (availPct !== null) {
        const usedWithoutCachePct = 100 - availPct;
        if (usedWithoutCachePct >= th.memoryCriticalPercent) bump(3, 'memory:available-critical');
        else if (usedWithoutCachePct >= th.memoryPercent) bump(1, 'memory:available-threshold');
      }
    } else if (key === 'disk' && pct !== null) {
      if (pct >= th.diskCriticalPercent) bump(3, 'disk:critical');
      else if (pct >= th.diskPercent) bump(1, 'disk:threshold');
    }
  }

  if (rank === 0) return { alert: false, severity: 'normal', label: '', reasons: [] };
  const severity = rank >= 3 ? 'critical' : rank === 2 ? 'error' : 'warning';
  const label = severity === 'critical'
    ? FOCUS_VIEW_QUIET_CHROME_COPY.resourceCriticalLabel
    : severity === 'error'
      ? FOCUS_VIEW_QUIET_CHROME_COPY.resourceErrorLabel
      : FOCUS_VIEW_QUIET_CHROME_COPY.resourceWarningLabel;
  return { alert: true, severity, label, reasons };
}

export function isFocusQuietAlertStateName(value) {
  return typeof value === 'string' && FOCUS_QUIET_ALERT_STATES.includes(value.trim().toLowerCase());
}

export function shouldHideFocusResourceGadget({ inFocus = false, resourceAlert = false, domAttention = false } = {}) {
  return Boolean(inFocus && !resourceAlert && !domAttention);
}

export function shouldDismissZoomTooltipEvent(eventType) {
  return typeof eventType === 'string' && FOCUS_QUIET_TOOLTIP_DISMISS_EVENTS.includes(eventType.trim().toLowerCase());
}

function focusQuietRectValid(r) {
  return Boolean(r && Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0);
}

export function resolveFocusQuietBoardLabelPlacements(
  labels = [],
  obstacles = [],
  {
    gap = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap,
    detectMargin = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.detectMargin,
    maxSpiralSteps = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.maxSpiralSteps,
    viewport = null,
    maxDx = null,
  } = {},
) {
  if (arguments[2]?.perfBoardScale === true || (arguments[2]?.perfBoardScale !== false && perfBoardScaleActive)) return resolveFocusQuietBoardLabelPlacementsSpatial(labels, obstacles, arguments[2]); // EGDESK_PERF_BOARD_SCALE-P1
  const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap;
  const safeDetect = Number.isFinite(detectMargin) && detectMargin >= 0 ? detectMargin : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.detectMargin;
  const safeSteps = Number.isInteger(maxSpiralSteps) && maxSpiralSteps > 0 ? maxSpiralSteps : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.maxSpiralSteps;
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(focusQuietRectValid);
  const placed = [];
  const results = [];

  const rawLabels = Array.isArray(labels) ? labels : [];
  const labelRegions = rawLabels.map((raw) => {
    const r = raw?.rect || {};
    const reg = raw?.region || r;
    return {
      x: Number(reg.x) || 0,
      y: Number(reg.y) || 0,
      width: Math.max(0, Number(reg.width) || 0),
      height: Math.max(0, Number(reg.height) || 0),
    };
  });

  for (let idx = 0; idx < rawLabels.length; idx += 1) {
    const raw = rawLabels[idx];
    const r = raw?.rect || {};
    const rect = {
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      width: Math.max(0, Number(r.width) || 0),
      height: Math.max(0, Number(r.height) || 0),
    };
    const region = labelRegions[idx];
    const blockers = [...staticObs, ...placed];
    const foreignBoardObs = [];
    const headerCollar = Math.max(rect.height + safeGap, 32);
    for (let j = 0; j < labelRegions.length; j += 1) {
      if (j === idx) continue;
      const other = labelRegions[j];
      if (!focusQuietRectValid(other)) continue;
      if (landmarkRectOverlapPx(region, other).area > 0) continue;
      foreignBoardObs.push({
        x: other.x,
        y: other.y - headerCollar,
        width: other.width,
        height: other.height + headerCollar,
      });
    }
    const candidateBlockers = foreignBoardObs.length ? [...blockers, ...foreignBoardObs] : blockers;
    const hasValidViewport = Number(viewport?.width) > 0 && Number(viewport?.height) > 0;
    const baseBounds = landmarkBoardLabelBounds(rect, region, { gap: safeGap, viewport: hasValidViewport ? viewport : null, maxDx });
    const attachSlackX = Math.min(Math.min(region.width, rect.width) * 0.35, 48);
    const minAttachOverlap = Math.min(region.width, rect.width) * 0.45;
    const dockClearMaxX = Math.min(region.x + region.width - minAttachOverlap, Math.max(rect.x, region.x) + 115);
    let minX = Math.max(baseBounds.minX, Math.min(rect.x, region.x) - attachSlackX);
    let maxX = Math.max(baseBounds.maxX, dockClearMaxX);
    if (typeof maxDx === 'number' && Number.isFinite(maxDx) && maxDx >= 0) {
      minX = Math.max(minX, rect.x - maxDx);
      maxX = Math.min(maxX, rect.x + maxDx);
    }
    const maxVertSlack = Math.min(Math.max(region.height * 0.5, rect.height * 2 + safeGap), 72);
    let minY = Math.max(baseBounds.minY, Math.min(rect.y, region.y - rect.height - safeGap) - maxVertSlack);
    let maxY = Math.min(baseBounds.maxY, Math.max(rect.y, region.y + region.height + safeGap) + maxVertSlack);
    if (hasValidViewport) {
      const vpW = Number(viewport.width);
      const vpH = Number(viewport.height);
      const regionInView = region.x < vpW && region.x + region.width > 0
        && region.y < vpH && region.y + region.height > 0;
      const rectInView = rect.x < vpW && rect.x + rect.width > 0
        && rect.y < vpH && rect.y + rect.height > 0;
      if (regionInView || rectInView) {
        const padX = rect.width + safeGap * 2 <= vpW ? safeGap : 0;
        const vpMinX = padX;
        const vpMaxX = Math.max(vpMinX, vpW - rect.width - padX);
        minX = Math.min(Math.max(minX, vpMinX), vpMaxX);
        maxX = Math.max(minX, Math.min(maxX, vpMaxX));
        const padY = rect.height + safeGap * 2 <= vpH ? safeGap : 0;
        const vpMinY = padY;
        const vpMaxY = Math.max(vpMinY, vpH - rect.height - padY);
        minY = Math.min(Math.max(minY, vpMinY), vpMaxY);
        maxY = Math.max(minY, Math.min(maxY, vpMaxY));
      }
    } else if (region.y >= 0 && minY < safeGap) {
      minY = safeGap;
      if (maxY < minY) maxY = minY;
    }
    if (maxX < minX) maxX = minX;
    if (maxY < minY) maxY = minY;
    const bounds = { minX, maxX, minY, maxY };
    const clampX = (x) => Math.min(bounds.maxX, Math.max(bounds.minX, x));
    const clampY = (y) => Math.min(bounds.maxY, Math.max(bounds.minY, y));
    const overlapAreaFor = (box, obsList = candidateBlockers) => {
      let area = 0;
      for (const obs of obsList) area += landmarkRectOverlapPx(box, obs).area;
      return area;
    };

    // Preserve a non-overlapping, in-bounds existing placement (e.g. W6 20% landmark label placement).
    const existing = focusQuietRectValid(raw?.existingPlacement) ? {
      x: Number(raw.existingPlacement.x),
      y: Number(raw.existingPlacement.y),
      width: Math.max(0, Number(raw.existingPlacement.width)),
      height: Math.max(0, Number(raw.existingPlacement.height)),
    } : null;
    const existingInBounds = Boolean(existing && landmarkInBounds(existing, bounds));
    if (existingInBounds && !landmarkRectOverlapsAny(existing, candidateBlockers, 0)) {
      const dx = existing.x - rect.x;
      const dy = existing.y - rect.y;
      const keptExisting = {
        id: raw.id,
        x: existing.x,
        y: existing.y,
        width: existing.width,
        height: existing.height,
        dx,
        dy,
        shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
        keepExisting: true,
        keepOffset: false,
      };
      placed.push(keptExisting);
      results.push(keptExisting);
      continue;
    }

    const hit = landmarkRectOverlapsAny(rect, blockers, safeDetect);
    const outOfTop = rect.y < bounds.minY - 0.01;
    if (!hit && !outOfTop) {
      const unoffsetRect = focusQuietRectValid(raw?.unoffsetRect) ? {
        x: Number(raw.unoffsetRect.x),
        y: Number(raw.unoffsetRect.y),
        width: Math.max(0, Number(raw.unoffsetRect.width)),
        height: Math.max(0, Number(raw.unoffsetRect.height)),
      } : null;
      const keepOffset = Boolean(unoffsetRect && landmarkRectOverlapsAny(unoffsetRect, blockers, safeDetect));
      const kept = { id: raw.id, ...rect, dx: 0, dy: 0, shifted: false, keepExisting: false, keepOffset };
      placed.push(kept);
      results.push(kept);
      continue;
    }

    const colliding = candidateBlockers.filter(obs => landmarkRectOverlapsAny(rect, [obs], safeDetect));
    const alignedXs = [
      region.x,
      region.x + region.width - rect.width,
      region.x + (region.width - rect.width) / 2,
      clampX(rect.x),
    ];
    const belowY = region.y + region.height + safeGap;
    const insideTopY = region.y + safeGap;
    const insideBottomY = region.y + Math.max(safeGap, region.height - rect.height - safeGap);
    const candidates = [
      { x: region.x, y: region.y - rect.height - safeGap },
      { x: region.x + region.width - rect.width, y: rect.y },
      { x: region.x + (region.width - rect.width) / 2, y: rect.y },
      { x: region.x, y: belowY },
      { x: region.x + region.width - rect.width, y: belowY },
      { x: region.x + (region.width - rect.width) / 2, y: belowY },
      { x: region.x, y: insideTopY },
      { x: region.x + region.width - rect.width, y: insideTopY },
      { x: region.x + (region.width - rect.width) / 2, y: insideTopY },
      { x: region.x, y: insideBottomY },
      { x: region.x + region.width - rect.width, y: insideBottomY },
      { x: region.x + (region.width - rect.width) / 2, y: insideBottomY },
      { x: region.x - rect.width - safeGap, y: region.y },
      { x: region.x + region.width + safeGap, y: region.y },
      { x: region.x - rect.width - safeGap, y: rect.y },
      { x: region.x + region.width + safeGap, y: rect.y },
    ];
    const belowProbe = { x: region.x, y: belowY, width: Math.max(region.width, rect.width), height: rect.height };
    const belowColliding = candidateBlockers.filter(obs => landmarkRectOverlapsAny(belowProbe, [obs], safeDetect));
    for (const obs of belowColliding) {
      candidates.push(
        { x: obs.x + obs.width + safeGap, y: belowY },
        { x: obs.x - rect.width - safeGap, y: belowY },
        { x: clampX(obs.x + obs.width + safeGap), y: belowY },
        { x: clampX(obs.x - rect.width - safeGap), y: belowY },
        { x: region.x, y: obs.y - rect.height - safeGap },
        { x: clampX(obs.x + obs.width + safeGap), y: obs.y - rect.height - safeGap },
      );
    }
    for (const obs of colliding) {
      candidates.push(
        { x: rect.x, y: obs.y + obs.height + safeGap },
        { x: region.x, y: obs.y + obs.height + safeGap },
        { x: obs.x + obs.width + safeGap, y: rect.y },
        { x: obs.x - rect.width - safeGap, y: rect.y },
        { x: rect.x, y: obs.y - rect.height - safeGap },
        { x: region.x, y: obs.y - rect.height - safeGap },
        { x: obs.x + obs.width + safeGap, y: obs.y + obs.height + safeGap },
        { x: obs.x - rect.width - safeGap, y: obs.y + obs.height + safeGap },
        { x: obs.x + obs.width + safeGap, y: obs.y },
        { x: obs.x - rect.width - safeGap, y: obs.y },
      );
      for (const ax of alignedXs) {
        candidates.push(
          { x: clampX(ax), y: obs.y + obs.height + safeGap },
          { x: clampX(ax), y: obs.y - rect.height - safeGap },
        );
      }
    }
    const boundedCandidates = candidates.filter(c => landmarkInBounds(c, bounds));
    const clampedAnchor = { x: clampX(rect.x), y: clampY(rect.y) };
    const clearResolved = landmarkPickClearCandidate(rect, boundedCandidates, candidateBlockers, safeGap)
      || landmarkPickClearCandidate(rect, boundedCandidates, candidateBlockers, 2)
      || landmarkBoundedSpiralCandidates(rect, candidateBlockers, safeGap, bounds, safeSteps)
      || landmarkBoundedSpiralCandidates(rect, candidateBlockers, 2, bounds, safeSteps);
    let resolved = clearResolved;
    if (!resolved) {
      const fallback = landmarkPickMinOverlapCandidate(rect, [clampedAnchor, ...boundedCandidates], candidateBlockers);
      if (existingInBounds && overlapAreaFor(existing) <= overlapAreaFor(fallback) + 0.5) {
        const dx = existing.x - rect.x;
        const dy = existing.y - rect.y;
        const keptExisting = {
          id: raw.id,
          x: existing.x,
          y: existing.y,
          width: existing.width,
          height: existing.height,
          dx,
          dy,
          shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
          keepExisting: true,
          keepOffset: false,
        };
        placed.push(keptExisting);
        results.push(keptExisting);
        continue;
      }
      resolved = fallback;
    }
    const dx = resolved.x - rect.x;
    const dy = resolved.y - rect.y;
    const item = {
      id: raw.id,
      x: resolved.x,
      y: resolved.y,
      width: rect.width,
      height: rect.height,
      dx,
      dy,
      shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
      keepExisting: false,
      keepOffset: false,
    };
    placed.push(item);
    results.push(item);
  }
  return results;
}
// EGDESK_FOCUS_VIEW_QUIET_CHROME-END

// EGDESK_ZOOM_RAIL_CARD_CLEARANCE-BEGIN (default off): at zoomed-out levels (e.g. 35%),
// detects overlap between the left rail (#egd-preset-bag) and left-side cards (both detail
// cards and landmark proxies) and computes a visual-only rail yield state without ever
// changing stored card coordinates (Desk Principle 4). Restores immediately on hover,
// focus, drag, or open menu. Pure rules only.
export const ZOOM_RAIL_CARD_CLEARANCE_FLAG = 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE';
export const ZOOM_RAIL_CARD_CLEARANCE_ROOT_CLASS = 'egd-zoom-rail-card-clearance';
export const ZOOM_RAIL_CARD_CLEARANCE_ROOT_ATTR = 'data-egd-zoom-rail-clearance';
export const ZOOM_RAIL_CARD_CLEARANCE_RAIL_ATTR = 'data-egd-zoom-rail-yield';
export const ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS = Object.freeze({
  maxZoom: 0.75,
  padPx: 6,
  minOverlapPx: 2,
  minVisibleEdgePx: 14,
  minShiftPx: 24,
  yieldScale: 0.94,
});

export function zoomRailCardClearanceEnabled(bridgeState) {
  return bridgeState?.capabilities?.zoomRailCardClearance === true;
}

export function normalizeZoomRailRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const left = Number.isFinite(rect.left) ? rect.left : (Number.isFinite(rect.x) ? rect.x : NaN);
  const top = Number.isFinite(rect.top) ? rect.top : (Number.isFinite(rect.y) ? rect.y : NaN);
  const width = Number.isFinite(rect.width)
    ? rect.width
    : (Number.isFinite(rect.right) && Number.isFinite(left) ? rect.right - left : NaN);
  const height = Number.isFinite(rect.height)
    ? rect.height
    : (Number.isFinite(rect.bottom) && Number.isFinite(top) ? rect.bottom - top : NaN);
  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (!(width > 0 && height > 0)) return null;
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

export function computeZoomRailCardOverlap(
  railRect,
  cardRects = [],
  {
    padPx = ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.padPx,
    minOverlapPx = ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minOverlapPx,
  } = {},
) {
  const rail = normalizeZoomRailRect(railRect);
  const safePad = Number.isFinite(padPx) && padPx >= 0 ? padPx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.padPx;
  const safeMin = Number.isFinite(minOverlapPx) && minOverlapPx > 0 ? minOverlapPx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minOverlapPx;
  if (!rail || !Array.isArray(cardRects) || cardRects.length === 0) {
    return {
      overlapped: false,
      overlapCount: 0,
      directOverlapCount: 0,
      overlappingCardIds: [],
      maxOverlapWidthPx: 0,
      maxOverlapAreaPx: 0,
      minCardLeft: null,
    };
  }
  const overlappingCardIds = [];
  let directOverlapCount = 0;
  let maxOverlapWidthPx = 0;
  let maxOverlapAreaPx = 0;
  let minCardLeft = null;

  for (let i = 0; i < cardRects.length; i += 1) {
    const raw = cardRects[i];
    const card = normalizeZoomRailRect(raw?.rect || raw);
    if (!card) continue;
    const overlapW = Math.min(rail.right + safePad, card.right) - Math.max(rail.left, card.left);
    const overlapH = Math.min(rail.bottom + safePad, card.bottom) - Math.max(rail.top - safePad, card.top);
    if (overlapW >= safeMin && overlapH >= safeMin) {
      const id = raw?.id != null && String(raw.id).trim() !== '' ? String(raw.id) : `card-${i}`;
      overlappingCardIds.push(id);
      const area = overlapW * overlapH;
      if (overlapW > maxOverlapWidthPx) maxOverlapWidthPx = overlapW;
      if (area > maxOverlapAreaPx) maxOverlapAreaPx = area;
      if (minCardLeft === null || card.left < minCardLeft) minCardLeft = card.left;
      const directW = Math.min(rail.right, card.right) - Math.max(rail.left, card.left);
      const directH = Math.min(rail.bottom, card.bottom) - Math.max(rail.top, card.top);
      if (directW > 0 && directH > 0) directOverlapCount += 1;
    }
  }

  return {
    overlapped: overlappingCardIds.length > 0,
    overlapCount: overlappingCardIds.length,
    directOverlapCount,
    overlappingCardIds,
    maxOverlapWidthPx: Math.round(maxOverlapWidthPx * 100) / 100,
    maxOverlapAreaPx: Math.round(maxOverlapAreaPx * 100) / 100,
    minCardLeft,
  };
}

export function computeZoomRailCardClearanceState({
  zoom,
  railRect,
  cardRects = [],
  hovered = false,
  focused = false,
  dragging = false,
  menuOpen = false,
  fullscreen = false,
  focusMode = false,
  config = {},
} = {}) {
  const maxZoom = Number.isFinite(config?.maxZoom) && config.maxZoom > 0
    ? config.maxZoom : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.maxZoom;
  const padPx = Number.isFinite(config?.padPx) && config.padPx >= 0
    ? config.padPx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.padPx;
  const minOverlapPx = Number.isFinite(config?.minOverlapPx) && config.minOverlapPx > 0
    ? config.minOverlapPx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minOverlapPx;
  const minVisibleEdgePx = Number.isFinite(config?.minVisibleEdgePx) && config.minVisibleEdgePx >= 0
    ? config.minVisibleEdgePx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minVisibleEdgePx;
  const minShiftPx = Number.isFinite(config?.minShiftPx) && config.minShiftPx >= 0
    ? config.minShiftPx : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.minShiftPx;
  const yieldScale = Number.isFinite(config?.yieldScale) && config.yieldScale > 0 && config.yieldScale <= 1
    ? config.yieldScale : ZOOM_RAIL_CARD_CLEARANCE_DEFAULTS.yieldScale;

  const empty = (active, state, reason, extra = {}) => ({
    active,
    overlapped: false,
    yielded: false,
    state,
    reason,
    shiftX: 0,
    effectiveRailRight: null,
    clearedFully: true,
    overlappingCardIds: [],
    overlapCount: 0,
    directOverlapCount: 0,
    maxOverlapWidthPx: 0,
    ...extra,
  });

  if (fullscreen || focusMode) return empty(false, 'none', 'fullscreen');
  if (!Number.isFinite(zoom) || zoom <= 0 || zoom > maxZoom) return empty(false, 'none', 'disabled-zoom');

  const rail = normalizeZoomRailRect(railRect);
  if (!rail) return empty(true, 'none', 'no-rail');

  const overlap = computeZoomRailCardOverlap(rail, cardRects, { padPx, minOverlapPx });
  if (!overlap.overlapped) {
    return empty(true, 'clear', 'no-overlap', { effectiveRailRight: rail.right, clearedFully: true });
  }

  const restoreReason = menuOpen
    ? 'menu-open'
    : dragging
      ? 'drag'
      : focused
        ? 'focus'
        : hovered
          ? 'hover'
          : null;
  if (restoreReason) {
    return {
      active: true,
      overlapped: true,
      yielded: false,
      state: 'restored',
      reason: restoreReason,
      shiftX: 0,
      effectiveRailRight: rail.right,
      clearedFully: false,
      overlappingCardIds: overlap.overlappingCardIds,
      overlapCount: overlap.overlapCount,
      directOverlapCount: overlap.directOverlapCount,
      maxOverlapWidthPx: overlap.maxOverlapWidthPx,
    };
  }

  const scaledRightAtZero = rail.left + rail.width * yieldScale;
  const maxRetreat = Math.max(0, Math.floor(scaledRightAtZero - minVisibleEdgePx));
  const neededRetreat = overlap.minCardLeft !== null
    ? Math.ceil((scaledRightAtZero + padPx) - overlap.minCardLeft)
    : maxRetreat;
  const retreat = maxRetreat > 0
    ? Math.max(Math.min(minShiftPx, maxRetreat), Math.min(maxRetreat, Math.max(0, neededRetreat)))
    : 0;
  const shiftX = retreat > 0 ? -retreat : 0;
  const effectiveRailRight = Math.round((scaledRightAtZero + shiftX) * 100) / 100;
  const clearedFully = overlap.minCardLeft === null || overlap.minCardLeft >= effectiveRailRight;

  return {
    active: true,
    overlapped: true,
    yielded: true,
    state: 'yield',
    reason: 'overlap-yield',
    shiftX,
    effectiveRailRight,
    clearedFully,
    overlappingCardIds: overlap.overlappingCardIds,
    overlapCount: overlap.overlapCount,
    directOverlapCount: overlap.directOverlapCount,
    maxOverlapWidthPx: overlap.maxOverlapWidthPx,
  };
}
// EGDESK_ZOOM_RAIL_CARD_CLEARANCE-END

// EGDESK_IDLE_QUIET_POLLING-BEGIN (default on): pure scheduling, backoff, and
// MutationObserver relevance rules for w-perf-a idle quiet polling.
export const IDLE_QUIET_POLLING_FLAG = 'EGDESK_IDLE_QUIET_POLLING';
export const IDLE_QUIET_COPY = Object.freeze({
  helperDormantStatus: '입력 보조: 대기 중',
});
export const IDLE_QUIET_POLL_DEFAULTS = Object.freeze({
  detailMs: 3000,
  idleMs: 5000,
  unfocusedMs: 10000,
  staleMarginMs: 5000,
});
export const IDLE_QUIET_RECONNECT_DELAYS_MS = Object.freeze([1200, 2400, 5000, 10000, 30000, 60000]);
export const IDLE_QUIET_WAKE_RETRY_COOLDOWN_MS = 60000;

export function idleQuietPollingEnabled(bridgeState) {
  return bridgeState?.capabilities?.idleQuietPolling === true;
}

export function computeIdleQuietPollMs({ detailOpen = false, occluded = false, focused = true } = {}, opts = {}) {
  if (occluded) return null;
  const detailMs = Number.isFinite(opts.detailMs) ? opts.detailMs : IDLE_QUIET_POLL_DEFAULTS.detailMs;
  const idleMs = Number.isFinite(opts.idleMs) ? opts.idleMs : IDLE_QUIET_POLL_DEFAULTS.idleMs;
  const unfocusedMs = Number.isFinite(opts.unfocusedMs) ? opts.unfocusedMs : IDLE_QUIET_POLL_DEFAULTS.unfocusedMs;
  if (detailOpen) return detailMs;
  return focused ? idleMs : unfocusedMs;
}

export function computeIdleQuietReconnect({ consecutiveFailures = 0, occluded = false } = {}, delays = IDLE_QUIET_RECONNECT_DELAYS_MS) {
  if (occluded) return { delayMs: null, dormant: true, reason: 'occluded' };
  const list = Array.isArray(delays) && delays.length ? delays : IDLE_QUIET_RECONNECT_DELAYS_MS;
  const count = Number.isFinite(consecutiveFailures) && consecutiveFailures > 0 ? Math.floor(consecutiveFailures) : 1;
  if (count > list.length) return { delayMs: null, dormant: true, reason: 'max-failures' };
  return { delayMs: list[count - 1], dormant: false, reason: 'backoff' };
}

export function canIdleQuietWakeRetry({ dormant = false, occluded = false, nowMs = 0, lastAttemptAt = -Infinity, cooldownMs = IDLE_QUIET_WAKE_RETRY_COOLDOWN_MS } = {}) {
  if (!dormant || occluded) return false;
  if (!Number.isFinite(lastAttemptAt)) return true;
  return (nowMs - lastAttemptAt) >= cooldownMs;
}

export function isRovingMutationRelevant(records, itemSelector = 'button, [role="button"]') {
  if (!Array.isArray(records)) return true;
  if (records.length === 0) return false;
  const nodeHasItem = (node) => {
    if (!node || node.nodeType !== 1) return false;
    try {
      if (typeof node.matches === 'function' && node.matches(itemSelector)) return true;
      if (typeof node.querySelector === 'function' && node.querySelector(itemSelector)) return true;
    } catch { return true; }
    return false;
  };
  for (const record of records) {
    if (!record) continue;
    if (record.type === 'attributes') {
      if (nodeHasItem(record.target)) return true;
      continue;
    }
    if (record.type === 'childList') {
      for (const node of record.addedNodes || []) {
        if (nodeHasItem(node)) return true;
      }
      for (const node of record.removedNodes || []) {
        if (nodeHasItem(node)) return true;
      }
      continue;
    }
    return true;
  }
  return false;
}
// EGDESK_IDLE_QUIET_POLLING-END

// EGDESK_PERF_BOARD_SCALE-BEGIN (default off): 2D spatial grid hash exact nearest free canvas spot search.
export const PERF_BOARD_SCALE_FLAG = 'EGDESK_PERF_BOARD_SCALE';
let perfBoardScaleActive = false;

export function perfBoardScaleEnabled(bridgeState) {
  return bridgeState?.capabilities?.perfBoardScale === true;
}

export function setPerfBoardScaleEnabled(on) {
  perfBoardScaleActive = on === true;
}

export function isPerfBoardScaleEnabled() {
  return perfBoardScaleActive === true;
}

function nearestFreeCanvasSpotSpatial(opts = {}) {
  const { width, height, target, occupied = [], gap = 24, bounds = null, reach = null } = opts;
  const limited = !!bounds && [bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite);
  const minX = limited ? Math.ceil(bounds.left) : -Infinity;
  const maxX = limited ? Math.max(minX, Math.floor(bounds.right - width)) : Infinity;
  const minY = limited ? Math.ceil(bounds.top) : -Infinity;
  const maxY = limited ? Math.max(minY, Math.floor(bounds.bottom - height)) : Infinity;
  const proportional = reach?.width > 0 && reach?.height > 0;
  const reachX = proportional ? reach.width : 1;
  const reachY = proportional ? reach.height : 1;
  if (!Number.isFinite(reachX) || !Number.isFinite(reachY) || gap < 0) {
    return nearestFreeCanvasSpot({ ...opts, perfBoardScale: false });
  }
  const rawList = Array.isArray(occupied) ? occupied : [];
  const blocks = [];
  const seenBlocks = new Set();
  let sumW = 0, sumH = 0;
  for (let i = 0; i < rawList.length; i++) {
    const rect = rawList[i];
    if (!worldBox(rect)) continue;
    const left = rect.x - gap - width;
    const right = rect.x + rect.width + gap;
    const top = rect.y - gap - height;
    const bottom = rect.y + rect.height + gap;
    if (!(left < maxX && right > minX && top < maxY && bottom > minY)) continue;
    const sig = `${left},${right},${top},${bottom}`;
    if (seenBlocks.has(sig)) continue;
    seenBlocks.add(sig);
    blocks.push({ left, right, top, bottom, minD: 0 });
    sumW += right - left;
    sumH += bottom - top;
  }
  const tx = Math.min(maxX, Math.max(minX, Math.round(target.x)));
  const ty = Math.min(maxY, Math.max(minY, Math.round(target.y)));
  if (blocks.length === 0) {
    if (!limited || (tx === target.x && ty === target.y)) return { x: tx, y: ty };
    const bxs = Array.from(new Set([tx, minX, maxX]));
    const bys = Array.from(new Set([ty, minY, maxY]));
    let pick = null, pickD = Infinity;
    for (const x of bxs) for (const y of bys) {
      const d = Math.hypot((x - target.x) / reachX, (y - target.y) / reachY);
      if (d < pickD || (d === pickD && (!pick || y < pick.y || (y === pick.y && x < pick.x)))) {
        pick = { x, y }; pickD = d;
      }
    }
    return pick;
  }
  if (tx === target.x && ty === target.y) {
    let blocked = false;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.left < tx && tx < b.right && b.top < ty && ty < b.bottom) { blocked = true; break; }
    }
    if (!blocked) return { x: tx, y: ty };
  }
  const cellW = Math.max(256, Math.min(4096, Math.round(sumW / blocks.length) || 512));
  const cellH = Math.max(256, Math.min(4096, Math.round(sumH / blocks.length) || 512));
  const cellKey = (cx, cy) => (cx > -1048576 && cx < 1048576 && cy > -1048576 && cy < 1048576)
    ? (cx + 1048576) * 2097152 + (cy + 1048576)
    : `${cx},${cy}`;
  const grid = new Map();
  const largeBlocks = [];
  let gridMinCy = Infinity;
  let gridMaxCy = -Infinity;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const cMinX = Math.floor(b.left / cellW);
    const cMaxX = Math.floor(b.right / cellW);
    const cMinY = Math.floor(b.top / cellH);
    const cMaxY = Math.floor(b.bottom / cellH);
    const span = (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1);
    if (!(span <= 25)) {
      largeBlocks.push(b);
    } else {
      if (cMinY < gridMinCy) gridMinCy = cMinY;
      if (cMaxY > gridMaxCy) gridMaxCy = cMaxY;
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        for (let cy = cMinY; cy <= cMaxY; cy++) {
          const k = cellKey(cx, cy);
          let bucket = grid.get(k);
          if (!bucket) { bucket = []; grid.set(k, bucket); }
          bucket.push(b);
        }
      }
    }
    const clL = limited && b.left < minX ? minX : b.left;
    const clR = limited && b.right > maxX ? maxX : b.right;
    const clT = limited && b.top < minY ? minY : b.top;
    const clB = limited && b.bottom > maxY ? maxY : b.bottom;
    const minDx = (target.x < clL ? clL - target.x : target.x > clR ? target.x - clR : 0) / reachX;
    const minDy = (target.y < clT ? clT - target.y : target.y > clB ? target.y - clB : 0) / reachY;
    b.minD = Math.hypot(minDx, minDy);
  }
  const isFree = (x, y) => {
    for (let i = 0; i < largeBlocks.length; i++) {
      const b = largeBlocks[i];
      if (b.left < x && x < b.right && b.top < y && y < b.bottom) return false;
    }
    const bucket = grid.get(cellKey(Math.floor(x / cellW), Math.floor(y / cellH)));
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const b = bucket[i];
        if (b.left < x && x < b.right && b.top < y && y < b.bottom) return false;
      }
    }
    return true;
  };
  let best = null;
  let bestD = Infinity;
  const consider = (x, y) => {
    if (x < minX || x > maxX || y < minY || y > maxY) return;
    const d = Math.hypot((x - target.x) / reachX, (y - target.y) / reachY);
    if (d > bestD) return;
    if (d === bestD && best && (y > best.y || (y === best.y && x >= best.x))) return;
    if (!isFree(x, y)) return;
    best = { x, y };
    bestD = d;
  };
  const baseXSet = new Set([tx]);
  const baseYSet = new Set([ty]);
  if (limited) {
    baseXSet.add(minX); baseXSet.add(maxX);
    baseYSet.add(minY); baseYSet.add(maxY);
  }
  const fracX = tx !== target.x;
  const fracY = ty !== target.y;
  if (fracX || fracY) {
    const tolX = Math.abs(tx - target.x);
    const tolY = Math.abs(ty - target.y);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (fracX) {
        if (b.left >= minX && b.left <= maxX && Math.abs(b.left - target.x) <= tolX) baseXSet.add(b.left);
        if (b.right >= minX && b.right <= maxX && Math.abs(b.right - target.x) <= tolX) baseXSet.add(b.right);
      }
      if (fracY) {
        if (b.top >= minY && b.top <= maxY && Math.abs(b.top - target.y) <= tolY) baseYSet.add(b.top);
        if (b.bottom >= minY && b.bottom <= maxY && Math.abs(b.bottom - target.y) <= tolY) baseYSet.add(b.bottom);
      }
    }
  }
  const baseXs = Array.from(baseXSet);
  const baseYs = Array.from(baseYSet);
  for (let i = 0; i < baseXs.length; i++) {
    for (let j = 0; j < baseYs.length; j++) consider(baseXs[i], baseYs[j]);
  }
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    for (let k = 0; k < baseXs.length; k++) {
      const x = baseXs[k];
      if (b.left <= x && x <= b.right) {
        consider(x, b.top);
        consider(x, b.bottom);
      }
    }
    for (let k = 0; k < baseYs.length; k++) {
      const y = baseYs[k];
      if (b.top <= y && y <= b.bottom) {
        consider(b.left, y);
        consider(b.right, y);
      }
    }
  }
  blocks.sort((a, b) => a.minD - b.minD);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.minD > bestD * (1 + 1e-12) + 1e-12) break;
    consider(b.left, b.top);
    consider(b.left, b.bottom);
    consider(b.right, b.top);
    consider(b.right, b.bottom);
    const vEdges = [b.left, b.right];
    for (let e = 0; e < 2; e++) {
      const x = vEdges[e];
      if (x < minX || x > maxX) continue;
      const dx = Math.abs(x - target.x) / reachX;
      if (dx > bestD * (1 + 1e-12) + 1e-12) continue;
      const r = bestD > 0 ? dx / bestD : 0;
      const maxDy = Number.isFinite(bestD) ? bestD * Math.sqrt(Math.max(0, 1 - r * r)) * reachY * (1 + 1e-9) + 1e-6 : Infinity;
      const yLo = Math.max(b.top, minY, target.y - maxDy);
      const yHi = Math.min(b.bottom, maxY, target.y + maxDy);
      if (yLo > yHi) continue;
      for (let l = 0; l < largeBlocks.length; l++) {
        const o = largeBlocks[l];
        if (o === b || o.left > x || o.right < x) continue;
        if (o.top >= yLo && o.top <= yHi) consider(x, o.top);
        if (o.bottom >= yLo && o.bottom <= yHi) consider(x, o.bottom);
      }
      if (grid.size > 0) {
        const cx = Math.floor(x / cellW);
        const cyStart = Math.max(gridMinCy, Math.floor(yLo / cellH));
        const cyEnd = Math.min(gridMaxCy, Math.floor(yHi / cellH));
        if (cyStart <= cyEnd) {
          if ((cyEnd - cyStart) > grid.size) {
            for (const bucket of grid.values()) {
              for (let k = 0; k < bucket.length; k++) {
                const o = bucket[k];
                if (o === b || o.left > x || o.right < x) continue;
                if (o.top >= yLo && o.top <= yHi) consider(x, o.top);
                if (o.bottom >= yLo && o.bottom <= yHi) consider(x, o.bottom);
              }
            }
          } else {
            for (let cy = cyStart; cy <= cyEnd; cy++) {
              const bucket = grid.get(cellKey(cx, cy));
              if (!bucket) continue;
              for (let k = 0; k < bucket.length; k++) {
                const o = bucket[k];
                if (o === b || o.left > x || o.right < x) continue;
                if (o.top >= yLo && o.top <= yHi) consider(x, o.top);
                if (o.bottom >= yLo && o.bottom <= yHi) consider(x, o.bottom);
              }
            }
          }
        }
      }
    }
  }
  return best;
}
// EGDESK_PERF_BOARD_SCALE-END

// EGDESK_PERF_BOARD_SCALE-P1-BEGIN (default off): 2D spatial grid for zoom label/marker/cluster collision
// and inverted Map index for resolveCardPlaceReferences / evaluateCardPlacePlacement.
let activeCardPlaceBatch = null;

function perfCellKey(cx, cy) {
  return (cx > -1048576 && cx < 1048576 && cy > -1048576 && cy < 1048576)
    ? (cx + 1048576) * 2097152 + (cy + 1048576)
    : `${cx},${cy}`;
}

function createRectSpatialGrid(initialRects = [], { mode = 'overlapPx', skipInitialInsert = false } = {}) {
  let sumW = 0;
  let sumH = 0;
  let validCount = 0;
  for (let i = 0; i < initialRects.length; i += 1) {
    const r = initialRects[i];
    if (r && Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) {
      sumW += r.width;
      sumH += r.height;
      validCount += 1;
    }
  }
  const cellW = validCount > 0 ? Math.max(128, Math.min(2048, Math.round(sumW / validCount) || 256)) : 256;
  const cellH = validCount > 0 ? Math.max(128, Math.min(2048, Math.round(sumH / validCount) || 256)) : 256;
  const grid = new Map();
  const large = [];
  const all = [];
  let stamps = new Int32Array(Math.max(64, initialRects.length + 32));
  let stampId = 0;

  const ensureStamps = (len) => {
    if (stamps.length >= len) return;
    let nextLen = stamps.length;
    while (nextLen < len) nextLen *= 2;
    stamps = new Int32Array(nextLen);
    stampId = 0;
  };

  const nextStamp = () => {
    ensureStamps(all.length);
    stampId += 1;
    if (stampId >= 2147483640) {
      stamps.fill(0);
      stampId = 1;
    }
    return stampId;
  };

  const insert = (rect, payload = rect) => {
    if (mode === 'placeRects') {
      if (!placeFiniteRect(rect)) return;
    } else if (!rect || !(rect.width > 0 && rect.height > 0)) {
      return;
    }
    const entry = { rect, payload, seq: all.length };
    all.push(entry);
    const rx = mode === 'placeRects' ? rect.x : (Number(rect.x) || 0);
    const ry = mode === 'placeRects' ? rect.y : (Number(rect.y) || 0);
    const rw = mode === 'placeRects' ? rect.width : Math.max(0, Number(rect.width) || 0);
    const rh = mode === 'placeRects' ? rect.height : Math.max(0, Number(rect.height) || 0);
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rw) || !Number.isFinite(rh)) {
      large.push(entry);
      return;
    }
    const cMinX = Math.floor(rx / cellW);
    const cMaxX = Math.floor((rx + rw) / cellW);
    const cMinY = Math.floor(ry / cellH);
    const cMaxY = Math.floor((ry + rh) / cellH);
    const span = (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1);
    if (!Number.isFinite(cMinX) || !Number.isFinite(cMaxX) || !Number.isFinite(cMinY) || !Number.isFinite(cMaxY) || !(span > 0 && span <= 25)) {
      large.push(entry);
      return;
    }
    for (let cx = cMinX; cx <= cMaxX; cx += 1) {
      for (let cy = cMinY; cy <= cMaxY; cy += 1) {
        const k = perfCellKey(cx, cy);
        let bucket = grid.get(k);
        if (!bucket) { bucket = []; grid.set(k, bucket); }
        bucket.push(entry);
      }
    }
  };

  if (!skipInitialInsert) {
    for (let i = 0; i < initialRects.length; i += 1) insert(initialRects[i], initialRects[i]);
  }

  const intersects = mode === 'placeRects'
    ? (probe, target) => placeRectsIntersect(probe, target)
    : (probe, target) => landmarkRectOverlapPx(probe, target).area > 0;

  const overlapsAny = (rect, pad = 0) => {
    const probe = pad > 0
      ? { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }
      : rect;
    const px = mode === 'placeRects' ? probe.x : (Number(probe.x) || 0);
    const py = mode === 'placeRects' ? probe.y : (Number(probe.y) || 0);
    const pw = mode === 'placeRects' ? probe.width : Math.max(0, Number(probe.width) || 0);
    const ph = mode === 'placeRects' ? probe.height : Math.max(0, Number(probe.height) || 0);
    if (mode === 'placeRects' ? !placeFiniteRect(probe) : !(pw > 0 && ph > 0)) return false;
    for (let i = 0; i < large.length; i += 1) {
      if (intersects(probe, large[i].rect)) return true;
    }
    if (grid.size === 0) return false;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pw) || !Number.isFinite(ph)) {
      for (let i = 0; i < all.length; i += 1) {
        if (intersects(probe, all[i].rect)) return true;
      }
      return false;
    }
    const cMinX = Math.floor(px / cellW);
    const cMaxX = Math.floor((px + pw) / cellW);
    const cMinY = Math.floor(py / cellH);
    const cMaxY = Math.floor((py + ph) / cellH);
    const span = (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1);
    if (!Number.isFinite(cMinX) || !Number.isFinite(cMaxX) || !Number.isFinite(cMinY) || !Number.isFinite(cMaxY) || !(span > 0 && span <= all.length + 16)) {
      for (let i = 0; i < all.length; i += 1) {
        if (intersects(probe, all[i].rect)) return true;
      }
      return false;
    }
    const sid = nextStamp();
    for (let cx = cMinX; cx <= cMaxX; cx += 1) {
      for (let cy = cMinY; cy <= cMaxY; cy += 1) {
        const bucket = grid.get(perfCellKey(cx, cy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k += 1) {
          const entry = bucket[k];
          if (stamps[entry.seq] === sid) continue;
          stamps[entry.seq] = sid;
          if (intersects(probe, entry.rect)) return true;
        }
      }
    }
    return false;
  };

  const collectOverlapping = (rect, pad = 0) => {
    const probe = pad > 0
      ? { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }
      : rect;
    const px = mode === 'placeRects' ? probe.x : (Number(probe.x) || 0);
    const py = mode === 'placeRects' ? probe.y : (Number(probe.y) || 0);
    const pw = mode === 'placeRects' ? probe.width : Math.max(0, Number(probe.width) || 0);
    const ph = mode === 'placeRects' ? probe.height : Math.max(0, Number(probe.height) || 0);
    if (mode === 'placeRects' ? !placeFiniteRect(probe) : !(pw > 0 && ph > 0)) return [];
    const hits = [];
    const sid = nextStamp();
    for (let i = 0; i < large.length; i += 1) {
      const entry = large[i];
      if (stamps[entry.seq] === sid) continue;
      stamps[entry.seq] = sid;
      if (intersects(probe, entry.rect)) hits.push(entry);
    }
    if (grid.size > 0) {
      const finiteProbe = Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pw) && Number.isFinite(ph);
      const cMinX = finiteProbe ? Math.floor(px / cellW) : NaN;
      const cMaxX = finiteProbe ? Math.floor((px + pw) / cellW) : NaN;
      const cMinY = finiteProbe ? Math.floor(py / cellH) : NaN;
      const cMaxY = finiteProbe ? Math.floor((py + ph) / cellH) : NaN;
      const span = (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1);
      if (!finiteProbe || !Number.isFinite(cMinX) || !Number.isFinite(cMaxX) || !Number.isFinite(cMinY) || !Number.isFinite(cMaxY) || !(span > 0 && span <= all.length + 16)) {
        for (let i = 0; i < all.length; i += 1) {
          const entry = all[i];
          if (stamps[entry.seq] === sid) continue;
          stamps[entry.seq] = sid;
          if (intersects(probe, entry.rect)) hits.push(entry);
        }
      } else {
        for (let cx = cMinX; cx <= cMaxX; cx += 1) {
          for (let cy = cMinY; cy <= cMaxY; cy += 1) {
            const bucket = grid.get(perfCellKey(cx, cy));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const entry = bucket[k];
              if (stamps[entry.seq] === sid) continue;
              stamps[entry.seq] = sid;
              if (intersects(probe, entry.rect)) hits.push(entry);
            }
          }
        }
      }
    }
    if (hits.length > 1) hits.sort((a, b) => a.seq - b.seq);
    return hits.map(h => h.payload);
  };

  return { insert, overlapsAny, collectOverlapping };
}

function landmarkPickClearCandidateSpatial(origin, candidates, spatial, gap) {
  let bestGap = null;
  let bestZero = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (!Number.isFinite(cand.x) || !Number.isFinite(cand.y)) continue;
    const dx = cand.x - origin.x;
    const dy = cand.y - origin.y;
    const d = dx * dx + dy * dy;
    if (bestGap && !(d < bestGap.d)) continue;
    const rect = { x: cand.x, y: cand.y, width: origin.width, height: origin.height };
    if (spatial.overlapsAny(rect, 0)) continue;
    if (!spatial.overlapsAny(rect, gap)) {
      bestGap = { rect, d };
    } else if (!bestZero || d < bestZero.d) {
      bestZero = { rect, d };
    }
  }
  return bestGap?.rect || bestZero?.rect || null;
}

function landmarkSpiralCandidatesSpatial(origin, spatial, gap, maxRings = 14) {
  const stepX = Math.max(24, Math.ceil(origin.width) + gap);
  const stepY = Math.max(24, Math.ceil(origin.height) + gap);
  const dirs = [
    [0, -1], [1, 0], [0, 1], [-1, 0],
    [1, -1], [-1, -1], [1, 1], [-1, 1],
  ];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    const batch = [];
    for (let i = 0; i < dirs.length; i += 1) {
      const [ux, uy] = dirs[i];
      batch.push({ x: origin.x + ux * stepX * ring, y: origin.y + uy * stepY * ring });
    }
    const found = landmarkPickClearCandidateSpatial(origin, batch, spatial, gap);
    if (found) return found;
  }
  return null;
}

function surfaceProximityClustersSpatial(items, distance = 42) {
  const threshold = Number.isFinite(distance) && distance > 0 ? distance : 42;
  const valid = items.filter(item => item && item.id != null
    && Number.isFinite(item.cx) && Number.isFinite(item.cy)
    && (item.width == null || (Number.isFinite(item.width) && item.width > 0))
    && (item.height == null || (Number.isFinite(item.height) && item.height > 0)));
  const n = valid.length;
  if (n <= 1) return [];
  const near = (a, b) => {
    const dx = Math.abs(a.cx - b.cx);
    const dy = Math.abs(a.cy - b.cy);
    const overlap = dx <= ((a.width || 0) + (b.width || 0)) / 2
      && dy <= ((a.height || 0) + (b.height || 0)) / 2;
    return overlap || Math.hypot(dx, dy) < threshold;
  };
  const halfThresh = threshold / 2;
  const rx = new Float64Array(n);
  const ry = new Float64Array(n);
  let sumW = 0;
  let sumH = 0;
  for (let i = 0; i < n; i += 1) {
    const w = valid[i].width || 0;
    const h = valid[i].height || 0;
    const rxi = Math.max(w / 2, halfThresh);
    const ryi = Math.max(h / 2, halfThresh);
    rx[i] = rxi;
    ry[i] = ryi;
    sumW += rxi * 2;
    sumH += ryi * 2;
  }
  const avgW = sumW / n;
  const avgH = sumH / n;
  const cellW = Number.isFinite(avgW) ? Math.max(threshold, Math.min(4096, Math.ceil(avgW) || threshold)) : threshold;
  const cellH = Number.isFinite(avgH) ? Math.max(threshold, Math.min(4096, Math.ceil(avgH) || threshold)) : threshold;
  if (!Number.isFinite(cellW) || !Number.isFinite(cellH) || cellW <= 0 || cellH <= 0) {
    return surfaceProximityClusters(items, distance, { perfBoardScale: false });
  }
  const grid = new Map();
  const large = [];
  const isLarge = new Uint8Array(n);
  const cMinXs = new Array(n);
  const cMaxXs = new Array(n);
  const cMinYs = new Array(n);
  const cMaxYs = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const item = valid[i];
    const epsX = Math.max(1e-6, Math.abs(item.cx) * 1e-12);
    const epsY = Math.max(1e-6, Math.abs(item.cy) * 1e-12);
    const minX = Math.floor((item.cx - rx[i] - epsX) / cellW);
    const maxX = Math.floor((item.cx + rx[i] + epsX) / cellW);
    const minY = Math.floor((item.cy - ry[i] - epsY) / cellH);
    const maxY = Math.floor((item.cy + ry[i] + epsY) / cellH);
    const span = (maxX - minX + 1) * (maxY - minY + 1);
    if (!(span > 0 && span <= 25)) {
      isLarge[i] = 1;
      large.push(i);
      continue;
    }
    cMinXs[i] = minX;
    cMaxXs[i] = maxX;
    cMinYs[i] = minY;
    cMaxYs[i] = maxY;
    for (let cx = minX; cx <= maxX; cx += 1) {
      for (let cy = minY; cy <= maxY; cy += 1) {
        const k = perfCellKey(cx, cy);
        let bucket = grid.get(k);
        if (!bucket) { bucket = []; grid.set(k, bucket); }
        bucket.push(i);
      }
    }
  }
  const seen = new Uint8Array(n);
  const stamp = new Int32Array(n);
  let stampId = 0;
  const groups = [];
  for (let index = 0; index < n; index += 1) {
    if (seen[index]) continue;
    const queue = [index];
    const members = [];
    seen[index] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      const curItem = valid[current];
      members.push(curItem.id);
      if (isLarge[current]) {
        for (let next = 0; next < n; next += 1) {
          if (seen[next] || !near(curItem, valid[next])) continue;
          seen[next] = 1;
          queue.push(next);
        }
        continue;
      }
      stampId += 1;
      if (stampId >= 2147483640) {
        stamp.fill(0);
        stampId = 1;
      }
      const neighbors = [];
      for (let l = 0; l < large.length; l += 1) {
        const next = large[l];
        if (seen[next] || stamp[next] === stampId) continue;
        stamp[next] = stampId;
        if (near(curItem, valid[next])) neighbors.push(next);
      }
      for (let cx = cMinXs[current]; cx <= cMaxXs[current]; cx += 1) {
        for (let cy = cMinYs[current]; cy <= cMaxYs[current]; cy += 1) {
          const bucket = grid.get(perfCellKey(cx, cy));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const next = bucket[k];
            if (seen[next] || stamp[next] === stampId) continue;
            stamp[next] = stampId;
            if (near(curItem, valid[next])) neighbors.push(next);
          }
        }
      }
      if (neighbors.length > 1) neighbors.sort((a, b) => a - b);
      for (let k = 0; k < neighbors.length; k += 1) {
        const next = neighbors[k];
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (members.length > 1) groups.push(members);
  }
  return groups;
}

function resolveFocusQuietBoardLabelPlacementsSpatial(
  labels = [],
  obstacles = [],
  {
    gap = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap,
    detectMargin = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.detectMargin,
    maxSpiralSteps = FOCUS_QUIET_BOARD_LABEL_DEFAULTS.maxSpiralSteps,
    viewport = null,
    maxDx = null,
  } = {},
) {
  const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.gap;
  const safeDetect = Number.isFinite(detectMargin) && detectMargin >= 0 ? detectMargin : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.detectMargin;
  const safeSteps = Number.isInteger(maxSpiralSteps) && maxSpiralSteps > 0 ? maxSpiralSteps : FOCUS_QUIET_BOARD_LABEL_DEFAULTS.maxSpiralSteps;
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(focusQuietRectValid);
  const spatial = createRectSpatialGrid(staticObs);
  const rawLabels = Array.isArray(labels) ? labels : [];
  const labelRegions = rawLabels.map((raw, j) => {
    const r = raw?.rect || {};
    const reg = raw?.region || r;
    return {
      x: Number(reg.x) || 0,
      y: Number(reg.y) || 0,
      width: Math.max(0, Number(reg.width) || 0),
      height: Math.max(0, Number(reg.height) || 0),
      _idx: j,
    };
  });
  const regionGrid = createRectSpatialGrid(labelRegions.filter(focusQuietRectValid));
  const results = [];

  for (let idx = 0; idx < rawLabels.length; idx += 1) {
    const raw = rawLabels[idx];
    const r = raw?.rect || {};
    const rect = {
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      width: Math.max(0, Number(r.width) || 0),
      height: Math.max(0, Number(r.height) || 0),
    };
    const region = labelRegions[idx];
    const headerCollar = Math.max(rect.height + safeGap, 32);
    const collectForeign = (box, margin = 0) => {
      if (!box || !(box.width > 0 && box.height > 0)) return [];
      const expandedQuery = { x: box.x, y: box.y, width: box.width, height: box.height + headerCollar };
      const hits = regionGrid.collectOverlapping(expandedQuery, margin);
      if (!hits.length) return [];
      const out = [];
      for (let h = 0; h < hits.length; h += 1) {
        const other = hits[h];
        if (other._idx === idx) continue;
        if (landmarkRectOverlapPx(region, other).area > 0) continue;
        const expandedOther = { x: other.x, y: other.y - headerCollar, width: other.width, height: other.height + headerCollar };
        if (landmarkRectOverlapsAny(box, [expandedOther], margin)) out.push(expandedOther);
      }
      return out;
    };
    const candidateSpatial = {
      overlapsAny: (box, margin = 0) => spatial.overlapsAny(box, margin) || collectForeign(box, margin).length > 0,
      collectOverlapping: (box, margin = 0) => {
        const baseHits = spatial.collectOverlapping(box, margin);
        const foreignHits = collectForeign(box, margin);
        return foreignHits.length ? [...baseHits, ...foreignHits] : baseHits;
      },
    };
    const hasValidViewport = Number(viewport?.width) > 0 && Number(viewport?.height) > 0;
    const baseBounds = landmarkBoardLabelBounds(rect, region, { gap: safeGap, viewport: hasValidViewport ? viewport : null, maxDx });
    const attachSlackX = Math.min(Math.min(region.width, rect.width) * 0.35, 48);
    const minAttachOverlap = Math.min(region.width, rect.width) * 0.45;
    const dockClearMaxX = Math.min(region.x + region.width - minAttachOverlap, Math.max(rect.x, region.x) + 115);
    let minX = Math.max(baseBounds.minX, Math.min(rect.x, region.x) - attachSlackX);
    let maxX = Math.max(baseBounds.maxX, dockClearMaxX);
    if (typeof maxDx === 'number' && Number.isFinite(maxDx) && maxDx >= 0) {
      minX = Math.max(minX, rect.x - maxDx);
      maxX = Math.min(maxX, rect.x + maxDx);
    }
    const maxVertSlack = Math.min(Math.max(region.height * 0.5, rect.height * 2 + safeGap), 72);
    let minY = Math.max(baseBounds.minY, Math.min(rect.y, region.y - rect.height - safeGap) - maxVertSlack);
    let maxY = Math.min(baseBounds.maxY, Math.max(rect.y, region.y + region.height + safeGap) + maxVertSlack);
    if (hasValidViewport) {
      const vpW = Number(viewport.width);
      const vpH = Number(viewport.height);
      const regionInView = region.x < vpW && region.x + region.width > 0
        && region.y < vpH && region.y + region.height > 0;
      const rectInView = rect.x < vpW && rect.x + rect.width > 0
        && rect.y < vpH && rect.y + rect.height > 0;
      if (regionInView || rectInView) {
        const padX = rect.width + safeGap * 2 <= vpW ? safeGap : 0;
        const vpMinX = padX;
        const vpMaxX = Math.max(vpMinX, vpW - rect.width - padX);
        minX = Math.min(Math.max(minX, vpMinX), vpMaxX);
        maxX = Math.max(minX, Math.min(maxX, vpMaxX));
        const padY = rect.height + safeGap * 2 <= vpH ? safeGap : 0;
        const vpMinY = padY;
        const vpMaxY = Math.max(vpMinY, vpH - rect.height - padY);
        minY = Math.min(Math.max(minY, vpMinY), vpMaxY);
        maxY = Math.max(minY, Math.min(maxY, vpMaxY));
      }
    } else if (region.y >= 0 && minY < safeGap) {
      minY = safeGap;
      if (maxY < minY) maxY = minY;
    }
    if (maxX < minX) maxX = minX;
    if (maxY < minY) maxY = minY;
    const bounds = { minX, maxX, minY, maxY };
    const clampX = (x) => Math.min(bounds.maxX, Math.max(bounds.minX, x));
    const clampY = (y) => Math.min(bounds.maxY, Math.max(bounds.minY, y));
    const overlapAreaFor = (box) => {
      const hits = candidateSpatial.collectOverlapping(box, 0);
      let area = 0;
      for (let h = 0; h < hits.length; h += 1) area += landmarkRectOverlapPx(box, hits[h]).area;
      return area;
    };

    const existing = focusQuietRectValid(raw?.existingPlacement) ? {
      x: Number(raw.existingPlacement.x),
      y: Number(raw.existingPlacement.y),
      width: Math.max(0, Number(raw.existingPlacement.width)),
      height: Math.max(0, Number(raw.existingPlacement.height)),
    } : null;
    const existingInBounds = Boolean(existing && landmarkInBounds(existing, bounds));
    if (existingInBounds && !candidateSpatial.overlapsAny(existing, 0)) {
      const dx = existing.x - rect.x;
      const dy = existing.y - rect.y;
      const keptExisting = {
        id: raw.id,
        x: existing.x,
        y: existing.y,
        width: existing.width,
        height: existing.height,
        dx,
        dy,
        shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
        keepExisting: true,
        keepOffset: false,
      };
      spatial.insert(keptExisting);
      results.push(keptExisting);
      continue;
    }

    const hit = spatial.overlapsAny(rect, safeDetect);
    const outOfTop = rect.y < bounds.minY - 0.01;
    if (!hit && !outOfTop) {
      const unoffsetRect = focusQuietRectValid(raw?.unoffsetRect) ? {
        x: Number(raw.unoffsetRect.x),
        y: Number(raw.unoffsetRect.y),
        width: Math.max(0, Number(raw.unoffsetRect.width)),
        height: Math.max(0, Number(raw.unoffsetRect.height)),
      } : null;
      const keepOffset = Boolean(unoffsetRect && spatial.overlapsAny(unoffsetRect, safeDetect));
      const kept = { id: raw.id, ...rect, dx: 0, dy: 0, shifted: false, keepExisting: false, keepOffset };
      spatial.insert(kept);
      results.push(kept);
      continue;
    }

    const colliding = candidateSpatial.collectOverlapping(rect, safeDetect);
    const alignedXs = [
      region.x,
      region.x + region.width - rect.width,
      region.x + (region.width - rect.width) / 2,
      clampX(rect.x),
    ];
    const belowY = region.y + region.height + safeGap;
    const insideTopY = region.y + safeGap;
    const insideBottomY = region.y + Math.max(safeGap, region.height - rect.height - safeGap);
    const candidates = [
      { x: region.x, y: region.y - rect.height - safeGap },
      { x: region.x + region.width - rect.width, y: rect.y },
      { x: region.x + (region.width - rect.width) / 2, y: rect.y },
      { x: region.x, y: belowY },
      { x: region.x + region.width - rect.width, y: belowY },
      { x: region.x + (region.width - rect.width) / 2, y: belowY },
      { x: region.x, y: insideTopY },
      { x: region.x + region.width - rect.width, y: insideTopY },
      { x: region.x + (region.width - rect.width) / 2, y: insideTopY },
      { x: region.x, y: insideBottomY },
      { x: region.x + region.width - rect.width, y: insideBottomY },
      { x: region.x + (region.width - rect.width) / 2, y: insideBottomY },
      { x: region.x - rect.width - safeGap, y: region.y },
      { x: region.x + region.width + safeGap, y: region.y },
      { x: region.x - rect.width - safeGap, y: rect.y },
      { x: region.x + region.width + safeGap, y: rect.y },
    ];
    const belowProbe = { x: region.x, y: belowY, width: Math.max(region.width, rect.width), height: rect.height };
    const belowColliding = candidateSpatial.collectOverlapping(belowProbe, safeDetect);
    for (let i = 0; i < belowColliding.length; i += 1) {
      const obs = belowColliding[i];
      candidates.push(
        { x: obs.x + obs.width + safeGap, y: belowY },
        { x: obs.x - rect.width - safeGap, y: belowY },
        { x: clampX(obs.x + obs.width + safeGap), y: belowY },
        { x: clampX(obs.x - rect.width - safeGap), y: belowY },
        { x: region.x, y: obs.y - rect.height - safeGap },
        { x: clampX(obs.x + obs.width + safeGap), y: obs.y - rect.height - safeGap },
      );
    }
    for (let i = 0; i < colliding.length; i += 1) {
      const obs = colliding[i];
      candidates.push(
        { x: rect.x, y: obs.y + obs.height + safeGap },
        { x: region.x, y: obs.y + obs.height + safeGap },
        { x: obs.x + obs.width + safeGap, y: rect.y },
        { x: obs.x - rect.width - safeGap, y: rect.y },
        { x: rect.x, y: obs.y - rect.height - safeGap },
        { x: region.x, y: obs.y - rect.height - safeGap },
        { x: obs.x + obs.width + safeGap, y: obs.y + obs.height + safeGap },
        { x: obs.x - rect.width - safeGap, y: obs.y + obs.height + safeGap },
        { x: obs.x + obs.width + safeGap, y: obs.y },
        { x: obs.x - rect.width - safeGap, y: obs.y },
      );
      for (let a = 0; a < alignedXs.length; a += 1) {
        candidates.push(
          { x: clampX(alignedXs[a]), y: obs.y + obs.height + safeGap },
          { x: clampX(alignedXs[a]), y: obs.y - rect.height - safeGap },
        );
      }
    }
    const boundedCandidates = candidates.filter(c => landmarkInBounds(c, bounds));
    const clampedAnchor = { x: clampX(rect.x), y: clampY(rect.y) };
    const clearResolved = landmarkPickClearCandidateSpatial(rect, boundedCandidates, candidateSpatial, safeGap)
      || landmarkPickClearCandidateSpatial(rect, boundedCandidates, candidateSpatial, 2)
      || landmarkBoundedSpiralCandidatesSpatial(rect, candidateSpatial, safeGap, bounds, safeSteps)
      || landmarkBoundedSpiralCandidatesSpatial(rect, candidateSpatial, 2, bounds, safeSteps);
    let resolved = clearResolved;
    if (!resolved) {
      const fallback = landmarkPickMinOverlapCandidateSpatial(rect, [clampedAnchor, ...boundedCandidates], candidateSpatial);
      if (existingInBounds && overlapAreaFor(existing) <= overlapAreaFor(fallback) + 0.5) {
        const dx = existing.x - rect.x;
        const dy = existing.y - rect.y;
        const keptExisting = {
          id: raw.id,
          x: existing.x,
          y: existing.y,
          width: existing.width,
          height: existing.height,
          dx,
          dy,
          shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
          keepExisting: true,
          keepOffset: false,
        };
        spatial.insert(keptExisting);
        results.push(keptExisting);
        continue;
      }
      resolved = fallback;
    }
    const dx = resolved.x - rect.x;
    const dy = resolved.y - rect.y;
    const item = {
      id: raw.id,
      x: resolved.x,
      y: resolved.y,
      width: rect.width,
      height: rect.height,
      dx,
      dy,
      shifted: Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5,
      keepExisting: false,
      keepOffset: false,
    };
    spatial.insert(item);
    results.push(item);
  }
  return results;
}

function landmarkBoundedSpiralCandidatesSpatial(origin, spatial, gap, bounds, maxRings = 12) {
  const spanX = Math.max(0, bounds.maxX - bounds.minX);
  const stepX = Math.max(20, Math.min(Math.ceil(origin.width / 2) + gap, spanX > 0 ? Math.ceil(spanX / 2) : 20));
  const stepY = Math.max(16, Math.ceil(origin.height) + gap);
  const dirs = [
    [0, 1], [0, -1], [-1, 0], [1, 0],
    [-1, 1], [1, 1], [-1, -1], [1, -1],
  ];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    const batch = [];
    for (let i = 0; i < dirs.length; i += 1) {
      const [ux, uy] = dirs[i];
      const cand = {
        x: Math.min(bounds.maxX, Math.max(bounds.minX, origin.x + ux * stepX * ring)),
        y: origin.y + uy * stepY * ring,
      };
      if (landmarkInBounds(cand, bounds)) batch.push(cand);
    }
    if (!batch.length) continue;
    const found = landmarkPickClearCandidateSpatial(origin, batch, spatial, gap);
    if (found) return found;
  }
  return null;
}

function landmarkPickMinOverlapCandidateSpatial(origin, candidates, spatial) {
  let best = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (!Number.isFinite(cand?.x) || !Number.isFinite(cand?.y)) continue;
    const box = { x: cand.x, y: cand.y, width: origin.width, height: origin.height };
    const overlapping = spatial.collectOverlapping(box, 0);
    let area = 0;
    for (let j = 0; j < overlapping.length; j += 1) {
      area += landmarkRectOverlapPx(box, overlapping[j]).area;
    }
    const dx = cand.x - origin.x;
    const dy = cand.y - origin.y;
    const d = dx * dx + dy * dy;
    if (!best || area < best.area - 0.5 || (Math.abs(area - best.area) <= 0.5 && d < best.d)) {
      best = { rect: box, area, d };
    }
  }
  return best?.rect || origin;
}

function resolveLandmarkBoardLabelPlacementsSpatial(labels = [], obstacles = [], { gap = 6, viewport = null, maxDx = null } = {}) {
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(o => o && o.width > 0 && o.height > 0);
  const spatial = createRectSpatialGrid(staticObs);
  const results = [];
  for (const raw of (Array.isArray(labels) ? labels : [])) {
    const r = raw?.rect || {};
    const reg = raw?.region || r;
    const rect = {
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      width: Math.max(0, Number(r.width) || 0),
      height: Math.max(0, Number(r.height) || 0),
    };
    const region = {
      x: Number(reg.x) || 0,
      y: Number(reg.y) || 0,
      width: Math.max(0, Number(reg.width) || 0),
      height: Math.max(0, Number(reg.height) || 0),
    };
    if (!spatial.overlapsAny(rect, 0)) {
      const kept = { id: raw.id, ...rect, dx: 0, dy: 0, shifted: false };
      spatial.insert(kept);
      results.push(kept);
      continue;
    }
    const bounds = landmarkBoardLabelBounds(rect, region, { gap, viewport, maxDx });
    const clampX = (x) => Math.min(bounds.maxX, Math.max(bounds.minX, x));
    const colliding = spatial.collectOverlapping(rect, 0);
    const alignedXs = [
      region.x,
      region.x + region.width - rect.width,
      region.x + (region.width - rect.width) / 2,
      clampX(rect.x),
    ];
    const belowY = region.y + region.height + gap;
    const insideTopY = region.y + gap;
    const insideBottomY = region.y + Math.max(gap, region.height - rect.height - gap);
    const candidates = [
      { x: region.x + region.width - rect.width, y: rect.y },
      { x: region.x + (region.width - rect.width) / 2, y: rect.y },
      { x: region.x, y: belowY },
      { x: region.x + region.width - rect.width, y: belowY },
      { x: region.x + (region.width - rect.width) / 2, y: belowY },
      { x: region.x, y: insideTopY },
      { x: region.x + region.width - rect.width, y: insideTopY },
      { x: region.x + (region.width - rect.width) / 2, y: insideTopY },
      { x: region.x, y: insideBottomY },
      { x: region.x + region.width - rect.width, y: insideBottomY },
      { x: region.x + (region.width - rect.width) / 2, y: insideBottomY },
      { x: region.x - rect.width - gap, y: region.y },
      { x: region.x + region.width + gap, y: region.y },
      { x: region.x - rect.width - gap, y: rect.y },
      { x: region.x + region.width + gap, y: rect.y },
    ];
    for (let i = 0; i < colliding.length; i += 1) {
      const obs = colliding[i];
      candidates.push(
        { x: obs.x + obs.width + gap, y: rect.y },
        { x: obs.x - rect.width - gap, y: rect.y },
        { x: rect.x, y: obs.y - rect.height - gap },
        { x: region.x, y: obs.y - rect.height - gap },
        { x: rect.x, y: obs.y + obs.height + gap },
        { x: region.x, y: obs.y + obs.height + gap },
        { x: obs.x + obs.width + gap, y: obs.y },
        { x: obs.x - rect.width - gap, y: obs.y },
      );
      for (let j = 0; j < alignedXs.length; j += 1) {
        const ax = alignedXs[j];
        candidates.push(
          { x: clampX(ax), y: obs.y - rect.height - gap },
          { x: clampX(ax), y: obs.y + obs.height + gap },
        );
      }
    }
    const boundedCandidates = candidates.filter(c => landmarkInBounds(c, bounds));
    const clampedAnchor = {
      x: clampX(rect.x),
      y: Math.min(bounds.maxY, Math.max(bounds.minY, rect.y)),
    };
    const resolved = landmarkPickClearCandidateSpatial(rect, boundedCandidates, spatial, gap)
      || landmarkBoundedSpiralCandidatesSpatial(rect, spatial, gap, bounds, 12)
      || landmarkPickMinOverlapCandidateSpatial(rect, [clampedAnchor, ...boundedCandidates], spatial);
    const dx = resolved.x - rect.x;
    const dy = resolved.y - rect.y;
    const item = { id: raw.id, x: resolved.x, y: resolved.y, width: rect.width, height: rect.height, dx, dy, shifted: dx !== 0 || dy !== 0 };
    spatial.insert(item);
    results.push(item);
  }
  return results;
}

function resolveLandmarkMarkerPlacementsSpatial(markers = [], obstacles = [], { gap = 6 } = {}) {
  const staticObs = (Array.isArray(obstacles) ? obstacles : []).filter(o => o && o.width > 0 && o.height > 0);
  const spatial = createRectSpatialGrid(staticObs);
  const results = [];
  for (const raw of (Array.isArray(markers) ? markers : [])) {
    const m = {
      id: raw.id,
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      width: Math.max(0, Number(raw.width) || 0),
      height: Math.max(0, Number(raw.height) || 0),
    };
    if (!spatial.overlapsAny(m, 0)) {
      const kept = { ...m, shifted: false };
      spatial.insert(kept);
      results.push(kept);
      continue;
    }
    const colliding = spatial.collectOverlapping(m, 0);
    const candidates = [];
    for (let i = 0; i < colliding.length; i += 1) {
      const obs = colliding[i];
      const aboveY = obs.y - m.height - gap;
      const belowY = obs.y + obs.height + gap;
      const leftX = obs.x - m.width - gap;
      const rightX = obs.x + obs.width + gap;
      candidates.push(
        { x: m.x, y: aboveY },
        { x: obs.x, y: aboveY },
        { x: obs.x + obs.width - m.width, y: aboveY },
        { x: rightX, y: m.y },
        { x: rightX, y: obs.y },
        { x: rightX, y: aboveY },
        { x: leftX, y: m.y },
        { x: leftX, y: obs.y },
        { x: leftX, y: aboveY },
        { x: m.x, y: belowY },
        { x: obs.x, y: belowY },
        { x: obs.x + obs.width - m.width, y: belowY },
        { x: rightX, y: belowY },
        { x: leftX, y: belowY },
      );
    }
    const resolved = landmarkPickClearCandidateSpatial(m, candidates, spatial, gap)
      || landmarkSpiralCandidatesSpatial(m, spatial, gap, 16)
      || m;
    const item = { ...m, x: resolved.x, y: resolved.y, shifted: resolved.x !== m.x || resolved.y !== m.y };
    spatial.insert(item);
    results.push(item);
  }
  return results;
}

export function buildCardPlaceReferenceIndex({ projections = {}, cards = [], regions = null } = {}) {
  const projList = Array.isArray(projections)
    ? projections.filter(p => p?.id)
    : projections && typeof projections.values === 'function'
      ? [...projections.values()].filter(p => p?.id)
      : Object.values(projections || {}).filter(p => p?.id);
  const projById = new Map();
  const projByBoardId = new Map();
  const projKindByObj = new WeakMap();
  const bindingByExactStr = new Map();
  const bindingByCardId = new Map();
  const bindingByFile = new Map();
  const bindingByUri = new Map();
  const pushMap = (map, key, val) => {
    let list = map.get(key);
    if (!list) { list = []; map.set(key, list); }
    list.push(val);
  };

  for (let i = 0; i < projList.length; i += 1) {
    const proj = projList[i];
    projById.set(proj.id, proj);
    if (proj.boardId) projByBoardId.set(proj.boardId, proj);
    projKindByObj.set(proj, classifyBoardPlace(proj).kind);

    const sources = [proj.bindings, proj.source?.agenda?.contextBindings, proj.source?.agenda?.referencedCards];
    for (let s = 0; s < sources.length; s += 1) {
      const list = sources[s];
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j += 1) {
        const b = list[j];
        if (!b) continue;
        if (typeof b === 'string') {
          pushMap(bindingByExactStr, b, proj);
          const bu = placeNormUri(b);
          if (bu) pushMap(bindingByUri, bu, proj);
          continue;
        }
        const bViewId = placeNormText(b.viewId || b.cardId || b.sourceRef?.viewId || '');
        const bPath = placeNormText(b.path || b.filePath || b.sourceRef?.path || '');
        const bUri = placeNormUri(b.uri || b.browserUri || b.sourceRef?.uri || '');
        if (bViewId) pushMap(bindingByCardId, bViewId, proj);
        if (bPath) pushMap(bindingByFile, bPath, proj);
        if (bUri) pushMap(bindingByUri, bUri, proj);
      }
    }
  }

  const cardsById = new Map();
  const cardsLinkingTo = new Map();
  const cardsByFile = new Map();
  const cardsByUri = new Map();
  const cardList = Array.isArray(cards) ? cards : [];
  for (let i = 0; i < cardList.length; i += 1) {
    const other = cardList[i];
    if (!other?.id) continue;
    const otherProjId = placeNormText(other.projectionId);
    const otherProj = otherProjId ? projById.get(otherProjId) : null;
    if (!otherProj) continue;
    const entry = { idx: i, id: other.id, proj: otherProj };
    pushMap(cardsById, other.id, entry);

    if (other.memoAnchorCardId) pushMap(cardsLinkingTo, other.memoAnchorCardId, entry);
    if (Array.isArray(other.memoLinkIds)) {
      for (let k = 0; k < other.memoLinkIds.length; k += 1) {
        if (other.memoLinkIds[k]) pushMap(cardsLinkingTo, other.memoLinkIds[k], entry);
      }
    }
    if (other.resultChatCardId) pushMap(cardsLinkingTo, other.resultChatCardId, entry);
    if (other.evidenceSourceViewId) pushMap(cardsLinkingTo, other.evidenceSourceViewId, entry);
    if (other.evidenceChatCardId) pushMap(cardsLinkingTo, other.evidenceChatCardId, entry);
    if (Array.isArray(other.chatAttachedViewIds)) {
      for (let k = 0; k < other.chatAttachedViewIds.length; k += 1) {
        if (other.chatAttachedViewIds[k]) pushMap(cardsLinkingTo, other.chatAttachedViewIds[k], entry);
      }
    }

    const f1 = placeNormText(other.filePath);
    const f2 = placeNormText(other.evidenceSourcePath);
    if (f1) pushMap(cardsByFile, f1, entry);
    if (f2 && f2 !== f1) pushMap(cardsByFile, f2, entry);
    if (Array.isArray(other.resultFilePaths)) {
      for (let k = 0; k < other.resultFilePaths.length; k += 1) {
        const fp = placeNormText(other.resultFilePaths[k]);
        if (fp) pushMap(cardsByFile, fp, entry);
      }
    }
    if (Array.isArray(other.chatArtifactPaths)) {
      for (let k = 0; k < other.chatArtifactPaths.length; k += 1) {
        const fp = placeNormText(other.chatArtifactPaths[k]);
        if (fp) pushMap(cardsByFile, fp, entry);
      }
    }

    const u1 = placeNormUri(other.browserUri);
    const u2 = placeNormUri(other.evidenceSourceUri);
    if (u1) pushMap(cardsByUri, u1, entry);
    if (u2 && u2 !== u1) pushMap(cardsByUri, u2, entry);
  }

  let regionIndex = null;
  if (Array.isArray(regions)) {
    const validRegionRects = [];
    for (let i = 0; i < regions.length; i += 1) {
      const reg = regions[i];
      if (reg?.id && placeFiniteRect(reg.rect)) validRegionRects.push(reg.rect);
    }
    regionIndex = createRectSpatialGrid(validRegionRects, { mode: 'placeRects', skipInitialInsert: true });
    for (let i = 0; i < regions.length; i += 1) {
      const reg = regions[i];
      if (reg?.id && placeFiniteRect(reg.rect)) regionIndex.insert(reg.rect, reg);
    }
  }

  return {
    projections,
    cards,
    regions,
    projById,
    projByBoardId,
    projKindByObj,
    bindingByExactStr,
    bindingByCardId,
    bindingByFile,
    bindingByUri,
    cardsById,
    cardsLinkingTo,
    cardsByFile,
    cardsByUri,
    regionIndex,
  };
}

export function withCardPlaceBatch(batchInput, fn) {
  const batch = batchInput && batchInput.projById && batchInput.cardsByFile
    ? batchInput
    : buildCardPlaceReferenceIndex(batchInput || {});
  const prev = activeCardPlaceBatch;
  activeCardPlaceBatch = batch;
  try {
    return fn(batch);
  } finally {
    activeCardPlaceBatch = prev;
  }
}

function evaluateCardPlacePlacementFast(card, regions = [], projections = {}, opts = null) {
  const c = card && typeof card === 'object' ? card : {};
  const cardId = placeNormText(c.id);
  const batch = activeCardPlaceBatch && activeCardPlaceBatch.projections === projections ? activeCardPlaceBatch : null;
  const projMap = opts?.projMap && typeof opts.projMap.get === 'function'
    ? opts.projMap
    : projections && typeof projections.get === 'function' && typeof projections.size === 'number'
      ? projections
      : batch
        ? batch.projById
        : new Map(
          (Array.isArray(projections) ? projections : Object.values(projections || {}))
            .filter(p => p && p.id)
            .map(p => [p.id, p]),
        );
  const rawOwnerId = placeNormText(c.projectionId);
  const ownerProj = rawOwnerId ? (projMap.get(rawOwnerId) || null) : null;
  const ownerProjectionId = rawOwnerId && (projMap.size === 0 || ownerProj) ? rawOwnerId : null;
  const ownerBoardId = ownerProjectionId ? placeNormText(ownerProj?.boardId || c.boardId || '') || null : null;
  const ownerTitle = ownerProjectionId ? placeNormText(ownerProj?.title || c.ownerTitle || '') : '';

  const regionIndex = opts?.regionIndex
    || (activeCardPlaceBatch && activeCardPlaceBatch.regions === regions ? activeCardPlaceBatch.regionIndex : null);
  let overlapping;
  if (regionIndex) {
    overlapping = placeFiniteRect(c.rect) ? regionIndex.collectOverlapping(c.rect, 0) : [];
  } else {
    overlapping = [];
    for (const reg of Array.isArray(regions) ? regions : []) {
      if (!reg?.id || !placeRectsIntersect(c.rect, reg.rect)) continue;
      overlapping.push(reg);
    }
  }
  const overlappingRegionIds = overlapping.map(r => r.id);
  const overlappingBoardIds = overlapping.map(r => r.boardId).filter(Boolean);

  let state = 'free';
  let badgeText = '';
  let accessibleHint = '';
  if (ownerProjectionId) {
    const foreign = overlapping.some(r => r.id !== ownerProjectionId);
    state = foreign ? 'member-over-foreign-board' : 'member';
    if (foreign && ownerTitle) {
      badgeText = `${PLACE_OBJECT_ONTOLOGY_COPY.foreignBoardPrefix} ${ownerTitle}`;
      accessibleHint = `${PLACE_OBJECT_ONTOLOGY_COPY.foreignBoardPrefix} ${ownerTitle}`;
    }
  } else if (overlapping.length > 0) {
    state = 'unaffiliated-over-board';
    badgeText = PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedLabel;
    accessibleHint = `${PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedLabel} · ${PLACE_OBJECT_ONTOLOGY_COPY.unaffiliatedOverBoardHint}`;
  }

  return {
    cardId,
    state,
    ownerProjectionId,
    ownerBoardId,
    ownerTitle,
    overlappingRegionIds,
    overlappingBoardIds,
    badgeText,
    accessibleHint,
    membershipMutated: false,
    permissionInherited: false,
  };
}

function resolveCardPlaceReferencesIndexed(card, opts = {}) {
  const idx = opts?.refIndex
    || (activeCardPlaceBatch && activeCardPlaceBatch.projections === opts?.projections && activeCardPlaceBatch.cards === opts?.cards
      ? activeCardPlaceBatch
      : null);
  if (!idx) return null;

  const c = card && typeof card === 'object' ? card : {};
  const cardId = placeNormText(c.id);
  if (!cardId) return null;
  const {
    projById,
    projByBoardId,
    projKindByObj,
    bindingByExactStr,
    bindingByCardId,
    bindingByFile,
    bindingByUri,
    cardsById,
    cardsLinkingTo,
    cardsByFile,
    cardsByUri,
  } = idx;

  const ownerProjId = placeNormText(c.projectionId) || null;
  const ownerProj = ownerProjId ? (projById.get(ownerProjId) || null) : null;
  const owner = ownerProj
    ? { projectionId: ownerProj.id, boardId: ownerProj.boardId || null, title: placeNormText(ownerProj.title) || 'Board' }
    : (ownerProjId ? { projectionId: ownerProjId, boardId: placeNormText(c.boardId) || null, title: placeNormText(c.ownerTitle) || 'Board' } : null);

  const cardFile = placeNormText(c.filePath);
  const cardUri = placeNormUri(c.browserUri);
  const refMap = new Map();
  const addRef = (proj, reason, viaCardId = null) => {
    if (!proj?.id) return;
    if (owner && (proj.id === owner.projectionId || (owner.boardId && proj.boardId && proj.boardId === owner.boardId))) return;
    let entry = refMap.get(proj.id);
    if (!entry) {
      entry = {
        projectionId: proj.id,
        boardId: proj.boardId || null,
        title: placeNormText(proj.title) || 'Board',
        kind: projKindByObj.get(proj) || classifyBoardPlace(proj).kind,
        viaCardIds: new Set(),
        reasons: new Set(),
      };
      refMap.set(proj.id, entry);
    }
    if (viaCardId) entry.viaCardIds.add(viaCardId);
    if (reason) entry.reasons.add(reason);
  };

  // 1. Explicit referencedBoardIds / referencedProjectionIds on card
  for (const bid of Array.isArray(c.referencedBoardIds) ? c.referencedBoardIds : []) {
    const proj = projByBoardId.get(bid) || projById.get(bid);
    if (proj) addRef(proj, 'explicit-ref');
  }
  for (const pid of Array.isArray(c.referencedProjectionIds) ? c.referencedProjectionIds : []) {
    const proj = projById.get(pid);
    if (proj) addRef(proj, 'explicit-ref');
  }

  // 2. Projection bindings / agenda referencedCards via inverted maps
  const addBindingList = (list) => {
    if (!list) return;
    for (let i = 0; i < list.length; i += 1) addRef(list[i], 'board-binding');
  };
  if (cardId) {
    addBindingList(bindingByExactStr.get(cardId));
    addBindingList(bindingByCardId.get(cardId));
  }
  if (cardFile) {
    addBindingList(bindingByExactStr.get(cardFile));
    addBindingList(bindingByFile.get(cardFile));
  }
  if (cardUri) {
    addBindingList(bindingByUri.get(cardUri));
  }

  // 3. Explicit cross-board card links and shared resource references (ordered by cards array index)
  const step3Matches = new Map();
  const recordStep3 = (list, prio, reason) => {
    if (!list) return;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item.id === cardId) continue;
      const existing = step3Matches.get(item.idx);
      if (!existing || prio < existing.prio) {
        step3Matches.set(item.idx, { item, prio, reason });
      }
    }
  };
  if (cardId) recordStep3(cardsLinkingTo.get(cardId), 1, 'card-link');
  if (c.memoAnchorCardId) recordStep3(cardsById.get(c.memoAnchorCardId), 1, 'card-link');
  if (Array.isArray(c.memoLinkIds)) {
    for (let i = 0; i < c.memoLinkIds.length; i += 1) {
      if (c.memoLinkIds[i]) recordStep3(cardsById.get(c.memoLinkIds[i]), 1, 'card-link');
    }
  }
  if (c.resultChatCardId) recordStep3(cardsById.get(c.resultChatCardId), 1, 'card-link');
  if (c.evidenceSourceViewId) recordStep3(cardsById.get(c.evidenceSourceViewId), 1, 'card-link');
  if (c.evidenceChatCardId) recordStep3(cardsById.get(c.evidenceChatCardId), 1, 'card-link');
  if (Array.isArray(c.chatAttachedViewIds)) {
    for (let i = 0; i < c.chatAttachedViewIds.length; i += 1) {
      if (c.chatAttachedViewIds[i]) recordStep3(cardsById.get(c.chatAttachedViewIds[i]), 1, 'card-link');
    }
  }
  if (cardFile) recordStep3(cardsByFile.get(cardFile), 2, 'shared-file');
  if (cardUri) recordStep3(cardsByUri.get(cardUri), 3, 'shared-uri');

  if (step3Matches.size > 0) {
    const ordered = step3Matches.size > 1
      ? [...step3Matches.values()].sort((a, b) => a.item.idx - b.item.idx)
      : [...step3Matches.values()];
    for (let i = 0; i < ordered.length; i += 1) {
      const m = ordered[i];
      addRef(m.item.proj, m.reason, m.item.id);
    }
  }

  const references = [...refMap.values()]
    .map(item => ({
      projectionId: item.projectionId,
      boardId: item.boardId,
      title: item.title,
      kind: item.kind,
      viaCardIds: [...item.viaCardIds].sort(),
      reason: [...item.reasons][0] || 'explicit-ref',
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ko') || a.projectionId.localeCompare(b.projectionId));

  const isMultiPlace = references.length > 0;
  let contextSummary = '';
  let accessibleHint = '';
  if (references.length === 1) {
    contextSummary = `${PLACE_OBJECT_ONTOLOGY_COPY.multiPlacePrefix}${PLACE_OBJECT_ONTOLOGY_COPY.topicSeparator}${references[0].title}`;
    accessibleHint = `${contextSummary} (${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceNoCopyHint})`;
  } else if (references.length > 1) {
    contextSummary = `${PLACE_OBJECT_ONTOLOGY_COPY.multiPlacePrefix} ${references.length}${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceCountSuffix}`;
    accessibleHint = `${contextSummary}: ${references.map(r => r.title).join(', ')} (${PLACE_OBJECT_ONTOLOGY_COPY.multiPlaceNoCopyHint})`;
  }

  return {
    cardId,
    owner,
    references,
    isMultiPlace,
    contextSummary,
    accessibleHint,
    copyCount: 0,
  };
}
// EGDESK_PERF_BOARD_SCALE-P1-END
